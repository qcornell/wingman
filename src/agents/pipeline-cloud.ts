/**
 * ╔══════════════════════════════════════════════════╗
 * ║  Wingman AI — Cloud Pipeline                     ║
 * ║                                                  ║
 * ║  Same interface as local pipeline but:           ║
 * ║  - Audio streams direct to Deepgram (temp token) ║
 * ║  - Brain calls go through our backend            ║
 * ║  - Memory/summary handled server-side            ║
 * ╚══════════════════════════════════════════════════╝
 */

import { startDeepgramStream, isDeepgramListening } from './deepgram-ear';
import { Config, RuntimeConfig } from '../config';
import {
  startSession,
  getSuggestion,
  endSession,
  getDeepgramToken,
  getActiveSession,
} from '../api/client';

export interface PipelineCallbacks {
  onTranscript: (text: string, isFinal: boolean) => void;
  onSuggestion: (suggestion: string, latencyMs: number) => void;
  onStatus: (status: CloudPipelineStatus) => void;
  onError: (error: string) => void;
  onLimitsUpdate?: (remaining: number) => void;
}

export type CloudPipelineStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'error';

interface ConversationTurn {
  speaker: 'other' | 'user';
  text: string;
  timestamp: number;
}

class CloudWingmanPipeline {
  private callbacks: PipelineCallbacks | null = null;
  private status: CloudPipelineStatus = 'idle';
  private deepgramControls: {
    sendAudio: (chunk: ArrayBuffer) => void;
    sendBase64: (b64: string) => void;
    stop: () => void;
  } | null = null;

  private conversationHistory: ConversationTurn[] = [];
  private lastFinalTranscript = '';
  private pendingBrainCall = false;
  private brainTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly BRAIN_DEBOUNCE_MS = 800;

  init(callbacks: PipelineCallbacks) {
    this.callbacks = callbacks;
  }

  /**
   * Start a cloud session:
   * 1. Call our backend to get a temp Deepgram token
   * 2. Connect directly to Deepgram with that token
   */
  async start(mode: string) {
    if (this.status === 'listening' || this.status === 'connecting') return;

    this.setStatus('connecting');
    this.conversationHistory = [];
    this.lastFinalTranscript = '';

    try {
      // Step 1: Get session + temp Deepgram token from our backend
      const session = await startSession(mode);
      console.log(`[cloud-pipeline] Session started: ${session.sessionId}, ${session.suggestionsRemaining} suggestions remaining`);

      // Step 2: Override Deepgram key with the temp token
      RuntimeConfig.deepgramApiKey = session.deepgramToken;

      // Step 3: Connect to Deepgram directly with the temp token
      this.deepgramControls = startDeepgramStream(
        (data) => {
          this.handleTranscript(data.text, data.isFinal, data.confidence, data.speaker);
        },
        (status) => {
          switch (status) {
            case 'connected':
              this.setStatus('listening');
              break;
            case 'disconnected':
              if (this.status !== 'idle') this.setStatus('idle');
              break;
            case 'error':
              this.setStatus('error');
              this.callbacks?.onError('Audio connection failed');
              break;
          }
        },
      );
    } catch (e: any) {
      console.error('[cloud-pipeline] Start failed:', e?.message);
      this.setStatus('error');
      this.callbacks?.onError(e?.message || 'Failed to start session');
    }
  }

  feedAudio(pcmChunk: ArrayBuffer) {
    this.deepgramControls?.sendAudio(pcmChunk);
  }

  feedAudioBase64(base64: string) {
    this.deepgramControls?.sendBase64(base64);
  }

  stop() {
    if (this.brainTimer) clearTimeout(this.brainTimer);
    this.deepgramControls?.stop();
    this.deepgramControls = null;
    this.setStatus('idle');
  }

  addUserSpeech(text: string) {
    if (!text.trim()) return;
    this.conversationHistory.push({
      speaker: 'user',
      text: text.trim(),
      timestamp: Date.now(),
    });
    if (this.conversationHistory.length > 20) {
      this.conversationHistory = this.conversationHistory.slice(-15);
    }
  }

  getStatus(): CloudPipelineStatus {
    return this.status;
  }

  getTranscriptHistory(): string {
    return this.conversationHistory
      .map(t => `${t.speaker === 'user' ? 'You' : 'Them'}: ${t.text}`)
      .join('\n');
  }

  /**
   * End session and trigger server-side summary
   */
  async endSession(durationSec: number, personName?: string) {
    this.stop();
    try {
      const result = await endSession({
        transcript: this.getTranscriptHistory(),
        durationSec,
        personName,
      });
      return result;
    } catch (e: any) {
      console.warn('[cloud-pipeline] End session failed:', e?.message);
      return { ok: false, summary: null, followUps: [] };
    }
  }

  // ─── Internal ───

  private handleTranscript(text: string, isFinal: boolean, confidence: number, speaker?: number) {
    this.callbacks?.onTranscript(text, isFinal);

    if (isFinal && text.trim()) {
      this.conversationHistory.push({
        speaker: 'other',
        text: text.trim(),
        timestamp: Date.now(),
      });
      this.lastFinalTranscript = text.trim();

      if (this.conversationHistory.length > 20) {
        this.conversationHistory = this.conversationHistory.slice(-15);
      }

      this.scheduleBrainCall();
    }
  }

  private scheduleBrainCall() {
    if (this.brainTimer) clearTimeout(this.brainTimer);

    this.brainTimer = setTimeout(async () => {
      if (!this.lastFinalTranscript || this.pendingBrainCall) return;

      this.pendingBrainCall = true;
      this.setStatus('thinking');

      try {
        const recentHistory = this.conversationHistory
          .slice(-6)
          .map(t => `${t.speaker === 'user' ? 'You' : 'Them'}: ${t.text}`)
          .join('\n');

        const userContext = this.conversationHistory
          .filter(t => t.speaker === 'user')
          .slice(-1)[0]?.text;

        // Call our backend instead of Groq directly
        const result = await getSuggestion({
          recentTranscript: recentHistory,
          latestUtterance: this.lastFinalTranscript,
          userContext,
        });

        if (result.shouldDisplay && result.suggestion) {
          this.callbacks?.onSuggestion(result.suggestion, result.latencyMs);
        }

        // Update remaining suggestions count
        this.callbacks?.onLimitsUpdate?.(result.suggestionsRemaining);
      } catch (e: any) {
        console.error('[cloud-pipeline] Brain call failed:', e?.message);
      } finally {
        this.pendingBrainCall = false;
        if (this.status === 'thinking') {
          this.setStatus('listening');
        }
      }
    }, this.BRAIN_DEBOUNCE_MS);
  }

  private setStatus(status: CloudPipelineStatus) {
    this.status = status;
    this.callbacks?.onStatus(status);
  }
}

export const cloudPipeline = new CloudWingmanPipeline();
