/**
 * Wingman AI — Pipeline Orchestrator
 * 
 * Connects all agents together:
 *   Agent 1 (Separator) → Agent 2 (Ear/Deepgram) → Agent 3 (Brain/Groq) → UI
 *                                                                    ↘ Agent 4 (Memory)
 * 
 * This is the central coordinator that manages the real-time flow.
 */

import { startDeepgramStream, isDeepgramListening } from './deepgram-ear';
import { askBrain, BrainInput } from './groq-brain';
import { Config } from '../config';

export interface PipelineCallbacks {
  /** Live transcript update (partial or final) */
  onTranscript: (text: string, isFinal: boolean) => void;
  /** AI suggestion ready to display */
  onSuggestion: (suggestion: string, latencyMs: number) => void;
  /** Pipeline status change */
  onStatus: (status: PipelineStatus) => void;
  /** Error occurred */
  onError: (error: string) => void;
}

export type PipelineStatus = 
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

class WingmanPipeline {
  private callbacks: PipelineCallbacks | null = null;
  private status: PipelineStatus = 'idle';
  private deepgramControls: { sendAudio: (chunk: ArrayBuffer) => void; sendBase64: (b64: string) => void; stop: () => void } | null = null;
  
  // Conversation state
  private conversationHistory: ConversationTurn[] = [];
  private currentUtterance = '';
  private lastFinalTranscript = '';
  private pendingBrainCall = false;

  // Debounce timer for triggering the Brain
  private brainTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly BRAIN_DEBOUNCE_MS = 800; // Wait 800ms after last word before asking Brain

  /**
   * Initialize the pipeline with callbacks
   */
  init(callbacks: PipelineCallbacks) {
    this.callbacks = callbacks;
  }

  /**
   * Start listening — connects to Deepgram and begins processing
   */
  start() {
    if (this.status === 'listening' || this.status === 'connecting') return;

    this.setStatus('connecting');
    this.conversationHistory = [];
    this.currentUtterance = '';

    this.deepgramControls = startDeepgramStream(
      // onTranscript
      (data) => {
        this.handleTranscript(data.text, data.isFinal, data.confidence, data.speaker);
      },
      // onStatus
      (status) => {
        switch (status) {
          case 'connected':
            this.setStatus('listening');
            break;
          case 'disconnected':
            this.setStatus('idle');
            break;
          case 'error':
            this.setStatus('error');
            this.callbacks?.onError('Deepgram connection failed');
            break;
        }
      },
    );
  }

  /**
   * Send raw PCM audio data to the pipeline
   * Called from the audio capture layer
   */
  feedAudio(pcmChunk: ArrayBuffer) {
    this.deepgramControls?.sendAudio(pcmChunk);
  }

  /**
   * Send base64-encoded PCM audio to the pipeline
   * Called from native module events
   */
  feedAudioBase64(base64: string) {
    this.deepgramControls?.sendBase64(base64);
  }

  /**
   * Stop listening and clean up
   */
  stop() {
    if (this.brainTimer) clearTimeout(this.brainTimer);
    this.deepgramControls?.stop();
    this.deepgramControls = null;
    this.setStatus('idle');
  }

  /**
   * Add user's own speech to context (from separate mic tracking)
   */
  addUserSpeech(text: string) {
    if (!text.trim()) return;
    this.conversationHistory.push({
      speaker: 'user',
      text: text.trim(),
      timestamp: Date.now(),
    });
    // Keep history manageable
    if (this.conversationHistory.length > 20) {
      this.conversationHistory = this.conversationHistory.slice(-15);
    }
  }

  /**
   * Get current pipeline status
   */
  getStatus(): PipelineStatus {
    return this.status;
  }

  /**
   * Get conversation history as formatted string
   */
  getTranscriptHistory(): string {
    return this.conversationHistory
      .map(t => `${t.speaker === 'user' ? 'You' : 'Them'}: ${t.text}`)
      .join('\n');
  }

  // ─── Internal ───

  private handleTranscript(text: string, isFinal: boolean, confidence: number, speaker?: number) {
    // Update live transcript display
    this.currentUtterance = text;
    this.callbacks?.onTranscript(text, isFinal);

    if (isFinal && text.trim()) {
      // Add to conversation history
      this.conversationHistory.push({
        speaker: 'other',
        text: text.trim(),
        timestamp: Date.now(),
      });
      this.lastFinalTranscript = text.trim();

      // Keep history manageable
      if (this.conversationHistory.length > 20) {
        this.conversationHistory = this.conversationHistory.slice(-15);
      }

      // Debounce the Brain call — wait for the person to finish their thought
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

        const input: BrainInput = {
          recentTranscript: recentHistory,
          latestUtterance: this.lastFinalTranscript,
          userContext,
        };

        const result = await askBrain(input);

        if (result.shouldDisplay && result.suggestion) {
          this.callbacks?.onSuggestion(result.suggestion, result.latencyMs);
        }
      } catch (e: any) {
        console.error('[pipeline] Brain call failed:', e?.message);
      } finally {
        this.pendingBrainCall = false;
        if (this.status === 'thinking') {
          this.setStatus('listening');
        }
      }
    }, this.BRAIN_DEBOUNCE_MS);
  }

  private setStatus(status: PipelineStatus) {
    this.status = status;
    this.callbacks?.onStatus(status);
  }
}

// Singleton instance
export const pipeline = new WingmanPipeline();
