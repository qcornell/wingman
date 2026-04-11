/**
 * ╔══════════════════════════════════════════════════╗
 * ║  Wingman AI — Gemini Live Native Audio Agent     ║
 * ║                                                  ║
 * ║  Single bidirectional WebSocket replaces:        ║
 * ║  - Deepgram STT (The Ear)                       ║
 * ║  - Groq LLM (The Brain)                         ║
 * ║  - Separate TTS step                            ║
 * ║                                                  ║
 * ║  Audio in → Gemini → Audio out (+ transcripts)  ║
 * ║  Latency: ~300-500ms end-to-end                 ║
 * ╚══════════════════════════════════════════════════╝
 */

import { RuntimeConfig } from '../config';

// ─── Types ───

export interface GeminiLiveCallbacks {
  /** Transcription of what was heard (input audio) */
  onInputTranscript: (text: string, isFinal: boolean) => void;
  /** Transcription of what Gemini said (output audio) */
  onOutputTranscript: (text: string) => void;
  /** Raw audio response chunk to play through earpiece (base64 PCM 24kHz) */
  onAudioResponse: (base64Pcm: string) => void;
  /** Text-only response (when responseModalities includes TEXT) */
  onTextResponse: (text: string) => void;
  /** Connection status change */
  onStatus: (status: GeminiLiveStatus) => void;
  /** Turn complete — Gemini finished speaking */
  onTurnComplete: () => void;
  /** Error */
  onError: (error: string) => void;
}

export type GeminiLiveStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'listening'
  | 'speaking'
  | 'error';

export interface GeminiLiveConfig {
  /** Gemini model to use */
  model: string;
  /** System instruction (coaching prompt) */
  systemInstruction: string;
  /** Voice name for output audio */
  voiceName: string;
  /** Response modalities — AUDIO, TEXT, or both */
  responseModalities: ('AUDIO' | 'TEXT')[];
  /** Enable input audio transcription */
  inputTranscription: boolean;
  /** Enable output audio transcription */
  outputTranscription: boolean;
  /** 
   * Activity handling mode:
   *  - 'SERVER_VAD': Gemini decides when user is done speaking (default)
   *  - 'NO_INTERRUPTION': Don't let user interrupt Gemini
   */
  activityHandling?: 'SERVER_VAD' | 'NO_INTERRUPTION';
  /**
   * Proactive audio: let Gemini speak without being prompted.
   * This is the key feature for "always listening" wingman mode.
   */
  proactiveAudio?: boolean;
}

// ─── Constants ───

// Google AI Studio endpoint (API key auth)
const GEMINI_WS_BASE = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

// Vertex AI endpoint (for Google Cloud with service account)
// const VERTEX_WS_BASE = 'wss://us-central1-aiplatform.googleapis.com/ws/google.cloud.aiplatform.v1beta1.LlmBidiService/BidiGenerateContent';

// Available voices for Gemini Live native audio
export const GEMINI_VOICES = [
  'Puck',     // Energetic, playful
  'Charon',   // Deep, calm
  'Kore',     // Friendly, warm
  'Fenrir',   // Bold, confident
  'Aoede',    // Musical, smooth
  'Leda',     // Soothing, measured
  'Orus',     // Authoritative
  'Zephyr',   // Light, airy
] as const;

export type GeminiVoice = typeof GEMINI_VOICES[number];

// ─── State ───

let ws: WebSocket | null = null;
let callbacks: GeminiLiveCallbacks | null = null;
let currentStatus: GeminiLiveStatus = 'disconnected';
let isSetupComplete = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 3;

// ─── Public API ───

/**
 * Connect to Gemini Live API and start a bidirectional audio session.
 */
export function connectGeminiLive(
  config: GeminiLiveConfig,
  cbs: GeminiLiveCallbacks,
): {
  sendAudio: (base64Pcm: string) => void;
  sendText: (text: string) => void;
  interrupt: () => void;
  disconnect: () => void;
} {
  callbacks = cbs;
  isSetupComplete = false;
  reconnectAttempts = 0;

  const apiKey = RuntimeConfig.geminiApiKey;
  if (!apiKey) {
    setStatus('error');
    cbs.onError('No Gemini API key configured. Add your Google AI API key in Settings.');
    return {
      sendAudio: () => {},
      sendText: () => {},
      interrupt: () => {},
      disconnect: () => {},
    };
  }

  // Connect to Gemini Live WebSocket
  const wsUrl = `${GEMINI_WS_BASE}?key=${apiKey}`;
  doConnect(wsUrl, config);

  return {
    sendAudio: (base64Pcm: string) => sendAudioChunk(base64Pcm),
    sendText: (text: string) => sendTextMessage(text),
    interrupt: () => sendInterrupt(),
    disconnect: () => disconnect(),
  };
}

/**
 * Check current connection status
 */
export function getGeminiLiveStatus(): GeminiLiveStatus {
  return currentStatus;
}

// ─── Internal: Connection ───

function doConnect(wsUrl: string, config: GeminiLiveConfig) {
  setStatus('connecting');

  try {
    ws = new WebSocket(wsUrl);
  } catch (e: any) {
    setStatus('error');
    callbacks?.onError(`WebSocket creation failed: ${e?.message}`);
    return;
  }

  ws.onopen = () => {
    console.log('[gemini-live] WebSocket connected, sending setup...');
    sendSetup(config);
  };

  ws.onmessage = async (event) => {
    try {
      let text: string;
      const raw = event.data;

      if (typeof raw === 'string') {
        text = raw;
      } else if (raw && typeof raw.text === 'function') {
        // Blob — React Native WebSocket sends Blobs for JSON frames
        text = await raw.text();
      } else if (raw && raw.constructor && raw.constructor.name === 'Blob') {
        // Blob fallback via Response API
        text = await new Response(raw).text();
      } else if (raw instanceof ArrayBuffer) {
        // ArrayBuffer
        text = new TextDecoder().decode(raw);
      } else {
        console.warn('[gemini-live] Unknown message type:', typeof raw);
        return;
      }

      const msg = JSON.parse(text);
      handleServerMessage(msg);
    } catch (e) {
      console.warn('[gemini-live] Failed to parse message:', e);
    }
  };

  ws.onerror = (error) => {
    console.error('[gemini-live] WebSocket error:', error);
    setStatus('error');
    callbacks?.onError('Connection error');
  };

  ws.onclose = (event) => {
    console.log(`[gemini-live] WebSocket closed (code: ${event.code}, reason: ${event.reason})`);
    isSetupComplete = false;

    if (currentStatus !== 'disconnected') {
      // Unexpected close — try to reconnect
      if (reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
        reconnectAttempts++;
        console.log(`[gemini-live] Reconnecting... attempt ${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS}`);
        reconnectTimer = setTimeout(() => doConnect(wsUrl, config), 1000 * reconnectAttempts);
      } else {
        setStatus('error');
        callbacks?.onError('Connection lost after max reconnection attempts');
      }
    }
  };
}

function sendSetup(config: GeminiLiveConfig) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;

  // NOTE: Gemini Live API field placement is critical:
  // - generation_config: response_modalities, speech_config ONLY
  // - input_audio_transcription, output_audio_transcription: setup level
  // - realtime_input_config: setup level (NOT inside generation_config)
  // - proactive_audio: setup level

  const setupMsg: Record<string, any> = {
    setup: {
      model: `models/${config.model}`,
      generation_config: {
        response_modalities: config.responseModalities,
        speech_config: {
          voice_config: {
            prebuilt_voice_config: {
              voice_name: config.voiceName,
            },
          },
        },
      },
    },
  };

  // System instruction
  if (config.systemInstruction) {
    setupMsg.setup.system_instruction = {
      parts: [{ text: config.systemInstruction }],
    };
  }

  // Input transcription — at setup level, NOT inside generation_config
  if (config.inputTranscription) {
    setupMsg.setup.input_audio_transcription = {};
  }

  // Output transcription — at setup level
  if (config.outputTranscription) {
    setupMsg.setup.output_audio_transcription = {};
  }

  // NOTE: proactive_audio and activity_handling are NOT supported on
  // gemini-2.5-flash-native-audio via the Google AI Studio endpoint.
  // These features may be available on Vertex AI or future model versions.
  // Barge-in (SERVER_VAD) works by default without explicit config.

  console.log('[gemini-live] Sending setup:', JSON.stringify(setupMsg, null, 2));
  ws.send(JSON.stringify(setupMsg));
}

// ─── Internal: Message handling ───

function handleServerMessage(msg: Record<string, any>) {
  // Setup complete confirmation
  if (msg.setupComplete) {
    isSetupComplete = true;
    reconnectAttempts = 0;
    setStatus('listening');
    console.log('[gemini-live] ✅ Setup complete — live session active');
    return;
  }

  // Server content (model response)
  if (msg.serverContent) {
    const content = msg.serverContent;

    // Model turn — audio/text response
    if (content.modelTurn) {
      const parts = content.modelTurn.parts || [];

      for (const part of parts) {
        // Audio response chunk
        if (part.inlineData) {
          const { mimeType, data } = part.inlineData;
          if (mimeType?.startsWith('audio/')) {
            setStatus('speaking');
            callbacks?.onAudioResponse(data);
          }
        }

        // Text response
        if (part.text) {
          callbacks?.onTextResponse(part.text);
        }
      }

      // Input audio transcription (what user said)
      if (content.modelTurn.inputTranscription) {
        const transcript = content.modelTurn.inputTranscription;
        if (transcript.text) {
          callbacks?.onInputTranscript(transcript.text, true);
        }
      }

      // Output audio transcription (what Gemini said)
      if (content.modelTurn.outputTranscription) {
        const transcript = content.modelTurn.outputTranscription;
        if (transcript.text) {
          callbacks?.onOutputTranscript(transcript.text);
        }
      }
    }

    // Input transcription can also come at top level of serverContent
    if (content.inputTranscription) {
      const text = content.inputTranscription.text;
      if (text) {
        callbacks?.onInputTranscript(text, true);
      }
    }

    // Output transcription at top level
    if (content.outputTranscription) {
      const text = content.outputTranscription.text;
      if (text) {
        callbacks?.onOutputTranscript(text);
      }
    }

    // Turn complete signal
    if (content.turnComplete) {
      setStatus('listening');
      callbacks?.onTurnComplete();
    }

    // Interrupted — user talked over Gemini
    if (content.interrupted) {
      console.log('[gemini-live] Interrupted by user (barge-in)');
      setStatus('listening');
    }

    return;
  }

  // Tool call (future: function calling for web search, etc.)
  if (msg.toolCall) {
    console.log('[gemini-live] Tool call received:', JSON.stringify(msg.toolCall));
    // TODO: Handle tool calls for grounding/function calling
    return;
  }

  // Unknown message type
  console.log('[gemini-live] Unknown message:', JSON.stringify(msg).substring(0, 200));
}

// ─── Internal: Sending ───

/**
 * Send a chunk of audio to Gemini (16kHz PCM, base64 encoded)
 */
function sendAudioChunk(base64Pcm: string) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !isSetupComplete) return;

  const msg = {
    realtime_input: {
      media_chunks: [
        {
          mime_type: 'audio/pcm;rate=16000',
          data: base64Pcm,
        },
      ],
    },
  };

  ws.send(JSON.stringify(msg));
}

/**
 * Send a text message to Gemini (for hybrid text+audio modes)
 */
function sendTextMessage(text: string) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !isSetupComplete) return;

  const msg = {
    client_content: {
      turns: [
        {
          role: 'user',
          parts: [{ text }],
        },
      ],
      turn_complete: true,
    },
  };

  ws.send(JSON.stringify(msg));
}

/**
 * Send interrupt signal — tell Gemini to stop speaking immediately
 */
function sendInterrupt() {
  if (!ws || ws.readyState !== WebSocket.OPEN || !isSetupComplete) return;

  // Sending any realtime_input while Gemini is speaking triggers barge-in
  // Send a tiny silent audio chunk to trigger it
  const silentChunk = btoa(String.fromCharCode(...new Uint8Array(320))); // 10ms of silence
  sendAudioChunk(silentChunk);
}

/**
 * Cleanly disconnect the WebSocket
 */
function disconnect() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectAttempts = MAX_RECONNECT_ATTEMPTS; // Prevent auto-reconnect

  setStatus('disconnected');
  isSetupComplete = false;

  if (ws) {
    try {
      ws.close(1000, 'Client disconnect');
    } catch {}
    ws = null;
  }
}

// ─── Internal: Status ───

function setStatus(status: GeminiLiveStatus) {
  if (currentStatus === status) return;
  currentStatus = status;
  callbacks?.onStatus(status);
}

// ─── Utility: Base64 for React Native ───

/**
 * btoa polyfill for React Native (if not available)
 */
function btoa(input: string): string {
  if (typeof globalThis.btoa === 'function') return globalThis.btoa(input);
  
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
  let output = '';
  for (let i = 0; i < input.length; i += 3) {
    const a = input.charCodeAt(i);
    const b = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
    const c = i + 2 < input.length ? input.charCodeAt(i + 2) : 0;
    output += chars[a >> 2];
    output += chars[((a & 3) << 4) | (b >> 4)];
    output += i + 1 < input.length ? chars[((b & 15) << 2) | (c >> 6)] : '=';
    output += i + 2 < input.length ? chars[c & 63] : '=';
  }
  return output;
}
