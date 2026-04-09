/**
 * Agent 2: The Ear — Deepgram Streaming STT
 * 
 * Connects to Deepgram's WebSocket API for real-time speech-to-text.
 * Produces a live transcript of the other person's speech.
 * 
 * Performance: ~150ms first-word latency, ~674ms total latency
 * Cost: ~$0.0043/min (Pay As You Go)
 */

import { Config, RuntimeConfig } from '../config';

export type TranscriptCallback = (data: {
  text: string;
  isFinal: boolean;
  confidence: number;
  speaker?: number;
}) => void;

export type StatusCallback = (status: 'connecting' | 'connected' | 'disconnected' | 'error') => void;

let ws: WebSocket | null = null;
let isListening = false;

/**
 * Start streaming STT connection to Deepgram.
 * Returns functions to send audio chunks and stop.
 */
export function startDeepgramStream(
  onTranscript: TranscriptCallback,
  onStatus: StatusCallback,
): {
  sendAudio: (pcmChunk: ArrayBuffer) => void;
  sendBase64: (base64: string) => void;
  stop: () => void;
} {
  const apiKey = RuntimeConfig.deepgramApiKey;
  if (!apiKey) {
    onStatus('error');
    console.error('[deepgram] No API key configured');
    return { sendAudio: () => {}, sendBase64: () => {}, stop: () => {} };
  }

  const params = new URLSearchParams({
    model: Config.deepgram.model,
    language: Config.deepgram.language,
    encoding: Config.deepgram.encoding,
    sample_rate: String(Config.deepgram.sampleRate),
    channels: String(Config.deepgram.channels),
    smart_format: String(Config.deepgram.smartFormat),
    interim_results: String(Config.deepgram.interimResults),
    utterance_end_ms: String(Config.deepgram.utteranceEndMs),
    vad_events: String(Config.deepgram.vadEvents),
    // Diarization for speaker separation
    diarize: 'true',
    // Punctuation for better readability
    punctuate: 'true',
  });

  const url = `${Config.deepgram.wsUrl}?${params}`;

  onStatus('connecting');
  console.log('[deepgram] Connecting...');

  // React Native WebSocket doesn't support custom headers.
  // Deepgram supports auth via Sec-WebSocket-Protocol: ['token', '<key>']
  ws = new WebSocket(url, ['token', apiKey]);

  ws.binaryType = 'arraybuffer';

  ws.onopen = () => {
    isListening = true;
    onStatus('connected');
    console.log('[deepgram] ✅ Connected — streaming STT active');
  };

  ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data as string);

      // Utterance end event
      if (data.type === 'UtteranceEnd') {
        console.log('[deepgram] Utterance end detected');
        return;
      }

      // Speech started event  
      if (data.type === 'SpeechStarted') {
        console.log('[deepgram] Speech started');
        return;
      }

      // Transcript result
      if (data.type === 'Results' && data.channel?.alternatives?.length > 0) {
        const alt = data.channel.alternatives[0];
        const text = alt.transcript?.trim();
        
        if (text) {
          const isFinal = data.is_final === true;
          const confidence = alt.confidence || 0;
          
          // Get speaker from first word if diarization is on
          const speaker = alt.words?.[0]?.speaker;

          onTranscript({
            text,
            isFinal,
            confidence,
            speaker,
          });

          if (isFinal) {
            console.log(`[deepgram] FINAL: "${text}" (conf: ${(confidence * 100).toFixed(0)}%, speaker: ${speaker ?? '?'})`);
          }
        }
      }
    } catch (e) {
      console.warn('[deepgram] Parse error:', e);
    }
  };

  ws.onerror = (error) => {
    console.error('[deepgram] WebSocket error:', error);
    onStatus('error');
  };

  ws.onclose = (event) => {
    isListening = false;
    onStatus('disconnected');
    console.log(`[deepgram] Disconnected (code: ${event.code})`);
    ws = null;
  };

  return {
    sendAudio: (pcmChunk: ArrayBuffer) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(pcmChunk);
      }
    },
    sendBase64: (base64: string) => {
      // Convert base64 to binary and send — used when native module sends base64 chunks
      if (ws && ws.readyState === WebSocket.OPEN) {
        // In React Native we can use the ArrayBuffer approach
        const binary = base64ToArrayBuffer(base64);
        ws.send(binary);
      }
    },
    stop: () => {
      isListening = false;
      if (ws) {
        // Send close signal to Deepgram
        try {
          ws.send(JSON.stringify({ type: 'CloseStream' }));
        } catch (e) {}
        setTimeout(() => {
          ws?.close();
          ws = null;
        }, 500);
      }
    },
  };
}

/**
 * Check if actively listening
 */
export function isDeepgramListening(): boolean {
  return isListening && ws !== null && ws.readyState === WebSocket.OPEN;
}

/**
 * Convert base64 string to ArrayBuffer.
 */
function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup = new Uint8Array(256);
  for (let i = 0; i < chars.length; i++) {
    lookup[chars.charCodeAt(i)] = i;
  }
  let bufferLength = Math.floor(base64.length * 0.75);
  if (base64[base64.length - 1] === '=') bufferLength--;
  if (base64[base64.length - 2] === '=') bufferLength--;
  const bytes = new Uint8Array(bufferLength);
  let p = 0;
  for (let i = 0; i < base64.length; i += 4) {
    const e1 = lookup[base64.charCodeAt(i)];
    const e2 = lookup[base64.charCodeAt(i + 1)];
    const e3 = lookup[base64.charCodeAt(i + 2)];
    const e4 = lookup[base64.charCodeAt(i + 3)];
    bytes[p++] = (e1 << 2) | (e2 >> 4);
    bytes[p++] = ((e2 & 15) << 4) | (e3 >> 2);
    bytes[p++] = ((e3 & 3) << 6) | (e4 & 63);
  }
  return bytes.buffer;
}
