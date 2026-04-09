/**
 * ╔══════════════════════════════════════════════════════╗
 * ║  Wingman AI — Audio Playback for Gemini Live        ║
 * ║                                                      ║
 * ║  Plays 24kHz PCM audio chunks from Gemini through   ║
 * ║  the earpiece/speaker. Handles buffering to avoid    ║
 * ║  the chipmunk effect and crashes.                    ║
 * ║                                                      ║
 * ║  Strategy: Accumulate small chunks into ~0.5s        ║
 * ║  buffers before sending to native audio player.      ║
 * ║  This reduces RN bridge traffic by ~20x.             ║
 * ╚══════════════════════════════════════════════════════╝
 */

import { Platform } from 'react-native';

// ─── Types ───

export interface AudioPlaybackOptions {
  /** Target sample rate of incoming audio (Gemini sends 24kHz) */
  sampleRate: number;
  /** Output through earpiece (true) or speaker (false) */
  earpiece: boolean;
}

// ─── Constants ───

const DEFAULT_SAMPLE_RATE = 24000;
const BUFFER_THRESHOLD_BYTES = 24000; // ~0.5s of 24kHz 16-bit mono = 24000 bytes
const MAX_QUEUE_SIZE = 50; // Safety valve

// ─── State ───

let pendingChunks: Uint8Array[] = [];
let pendingSize = 0;
let isPlaying = false;
let currentOptions: AudioPlaybackOptions = {
  sampleRate: DEFAULT_SAMPLE_RATE,
  earpiece: true,
};

// Queue of ready-to-play buffers
let playbackQueue: string[] = [];
let isProcessingQueue = false;

// ─── Public API ───

/**
 * Initialize the audio playback system
 */
export function initAudioPlayback(options?: Partial<AudioPlaybackOptions>) {
  if (options) {
    currentOptions = { ...currentOptions, ...options };
  }
  pendingChunks = [];
  pendingSize = 0;
  playbackQueue = [];
  isProcessingQueue = false;
  isPlaying = false;

  // Configure audio session for playback through earpiece
  configureAudioSession();
}

/**
 * Enqueue a base64 PCM audio chunk from Gemini (24kHz, 16-bit, mono)
 */
export function enqueueAudioChunk(base64Pcm: string) {
  if (!base64Pcm) return;

  // Decode base64 to bytes
  const bytes = base64ToUint8Array(base64Pcm);
  if (bytes.length === 0) return;

  pendingChunks.push(bytes);
  pendingSize += bytes.length;

  // Flush when we have enough data (~0.5s)
  if (pendingSize >= BUFFER_THRESHOLD_BYTES) {
    flushBuffer();
  }
}

/**
 * Force flush any remaining audio (call on turn complete)
 */
export function flushAudioBuffer() {
  if (pendingSize > 0) {
    flushBuffer();
  }
}

/**
 * Stop all audio playback and clear buffers
 */
export function stopAudioPlayback() {
  pendingChunks = [];
  pendingSize = 0;
  playbackQueue = [];
  isProcessingQueue = false;
  isPlaying = false;

  // Stop any currently playing expo-av sound
  stopCurrentSound();
}

/**
 * Check if audio is currently playing
 */
export function isAudioPlaying(): boolean {
  return isPlaying || playbackQueue.length > 0;
}

// ─── Internal: Buffering ───

function flushBuffer() {
  if (pendingChunks.length === 0) return;

  // Merge all pending chunks into one buffer
  const merged = new Uint8Array(pendingSize);
  let offset = 0;
  for (const chunk of pendingChunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  // Convert to base64 for passing to native player
  const base64 = uint8ArrayToBase64(merged);

  // Reset pending
  pendingChunks = [];
  pendingSize = 0;

  // Safety valve: if queue is too large, drop oldest
  if (playbackQueue.length > MAX_QUEUE_SIZE) {
    console.warn('[audio-playback] Queue overflow, dropping old buffers');
    playbackQueue = playbackQueue.slice(-10);
  }

  // Add to playback queue
  playbackQueue.push(base64);

  // Start processing queue if not already
  if (!isProcessingQueue) {
    processQueue();
  }
}

// ─── Internal: Playback Queue ───

async function processQueue() {
  if (isProcessingQueue) return;
  isProcessingQueue = true;

  while (playbackQueue.length > 0) {
    const base64Pcm = playbackQueue.shift()!;
    isPlaying = true;

    try {
      await playPcmBuffer(base64Pcm);
    } catch (e: any) {
      console.warn('[audio-playback] Play error:', e?.message);
    }
  }

  isPlaying = false;
  isProcessingQueue = false;
}

// ─── Internal: Native Audio ───

let currentSound: any = null;

async function playPcmBuffer(base64Pcm: string): Promise<void> {
  // Strategy: Write PCM to a temp WAV file, play with expo-av
  // This is the most reliable cross-platform approach
  
  try {
    const { Audio } = require('expo-av');
    const FileSystem = require('expo-file-system');

    // Create WAV header for the PCM data
    const pcmBytes = base64ToUint8Array(base64Pcm);
    const wavBase64 = createWavBase64(pcmBytes, currentOptions.sampleRate);

    // Write to temp file
    const tempPath = `${FileSystem.cacheDirectory}wingman_playback_${Date.now()}.wav`;
    await FileSystem.writeAsStringAsync(tempPath, wavBase64, {
      encoding: FileSystem.EncodingType.Base64,
    });

    // Configure audio for earpiece or speaker
    await Audio.setAudioModeAsync({
      allowsRecordingIOS: true, // Needed to keep recording active
      playsInSilentModeIOS: true,
      staysActiveInBackground: true,
      // Earpiece routing: use PlayAndRecord WITHOUT DefaultToSpeaker
      ...(currentOptions.earpiece
        ? {
            // Earpiece/Bluetooth: PlayAndRecord + AllowBluetooth
            interruptionModeIOS: 1, // DoNotMix
          }
        : {
            // Speaker: Default
            interruptionModeIOS: 0, // MixWithOthers
          }),
    });

    // Play the WAV
    const { sound } = await Audio.Sound.createAsync(
      { uri: tempPath },
      { shouldPlay: true, volume: 1.0 },
    );
    currentSound = sound;

    // Wait for playback to finish
    await new Promise<void>((resolve) => {
      sound.setOnPlaybackStatusUpdate((status: any) => {
        if (status.didJustFinish) {
          resolve();
        }
      });
    });

    // Cleanup
    await sound.unloadAsync();
    currentSound = null;
    try { await FileSystem.deleteAsync(tempPath, { idempotent: true }); } catch {}
  } catch (e: any) {
    console.error('[audio-playback] playPcmBuffer failed:', e?.message);
    throw e;
  }
}

async function stopCurrentSound() {
  if (currentSound) {
    try {
      await currentSound.stopAsync();
      await currentSound.unloadAsync();
    } catch {}
    currentSound = null;
  }
}

async function configureAudioSession() {
  try {
    const { Audio } = require('expo-av');
    await Audio.setAudioModeAsync({
      allowsRecordingIOS: true,
      playsInSilentModeIOS: true,
      staysActiveInBackground: true,
    });
  } catch (e: any) {
    console.warn('[audio-playback] Audio session config failed:', e?.message);
  }
}

// ─── Utility: WAV creation ───

/**
 * Create a WAV file (base64) from raw PCM data.
 * Adds the 44-byte WAV header for 16-bit mono PCM.
 */
function createWavBase64(pcmData: Uint8Array, sampleRate: number): string {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = pcmData.length;
  const headerSize = 44;
  const fileSize = headerSize + dataSize;

  const buffer = new ArrayBuffer(fileSize);
  const view = new DataView(buffer);

  // RIFF header
  writeString(view, 0, 'RIFF');
  view.setUint32(4, fileSize - 8, true);
  writeString(view, 8, 'WAVE');

  // fmt chunk
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // chunk size
  view.setUint16(20, 1, true);  // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);

  // data chunk
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  // Copy PCM data
  const wavBytes = new Uint8Array(buffer);
  wavBytes.set(pcmData, headerSize);

  return uint8ArrayToBase64(wavBytes);
}

function writeString(view: DataView, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

// ─── Utility: Base64 ───

function base64ToUint8Array(base64: string): Uint8Array {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup = new Uint8Array(256);
  for (let i = 0; i < chars.length; i++) {
    lookup[chars.charCodeAt(i)] = i;
  }

  // Remove padding
  let len = base64.length;
  if (base64[len - 1] === '=') len--;
  if (base64[len - 1] === '=') len--;

  const bufferLength = Math.floor(len * 3 / 4);
  const bytes = new Uint8Array(bufferLength);
  let p = 0;

  for (let i = 0; i < base64.length; i += 4) {
    const e1 = lookup[base64.charCodeAt(i)];
    const e2 = lookup[base64.charCodeAt(i + 1)];
    const e3 = lookup[base64.charCodeAt(i + 2)];
    const e4 = lookup[base64.charCodeAt(i + 3)];

    bytes[p++] = (e1 << 2) | (e2 >> 4);
    if (p < bufferLength) bytes[p++] = ((e2 & 15) << 4) | (e3 >> 2);
    if (p < bufferLength) bytes[p++] = ((e3 & 3) << 6) | (e4 & 63);
  }

  return bytes;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let result = '';
  const len = bytes.length;

  for (let i = 0; i < len; i += 3) {
    const a = bytes[i];
    const b = i + 1 < len ? bytes[i + 1] : 0;
    const c = i + 2 < len ? bytes[i + 2] : 0;

    result += chars[a >> 2];
    result += chars[((a & 3) << 4) | (b >> 4)];
    result += i + 1 < len ? chars[((b & 15) << 2) | (c >> 6)] : '=';
    result += i + 2 < len ? chars[c & 63] : '=';
  }

  return result;
}
