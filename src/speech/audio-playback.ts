/**
 * ╔══════════════════════════════════════════════════════╗
 * ║  Wingman AI — Audio Playback for Gemini Live        ║
 * ║                                                      ║
 * ║  Plays 24kHz PCM audio chunks from Gemini through   ║
 * ║  the speaker/earpiece.                               ║
 * ║                                                      ║
 * ║  Android: Native AudioTrack via WingmanAudioModule  ║
 * ║    — no file I/O, no expo-file-system dependency    ║
 * ║  iOS: expo-av with temp WAV file                    ║
 * ╚══════════════════════════════════════════════════════╝
 */

import { Platform, NativeModules } from 'react-native';

// ─── Types ───

export interface AudioPlaybackOptions {
  /** Target sample rate of incoming audio (Gemini sends 24kHz) */
  sampleRate: number;
  /** Output through earpiece (true) or speaker (false) */
  earpiece: boolean;
}

// ─── Constants ───

const DEFAULT_SAMPLE_RATE = 24000;
// Buffer ~0.5s of 24kHz 16-bit mono before sending to native player
const BUFFER_THRESHOLD_BYTES = 24000;
const MAX_QUEUE_SIZE = 50;

// ─── State ───

let pendingChunks: Uint8Array[] = [];
let pendingSize = 0;
let isPlaying = false;
let currentOptions: AudioPlaybackOptions = {
  sampleRate: DEFAULT_SAMPLE_RATE,
  earpiece: false,
};

let playbackQueue: string[] = [];
let isProcessingQueue = false;

// ─── Public API ───

export function initAudioPlayback(options?: Partial<AudioPlaybackOptions>) {
  if (options) {
    currentOptions = { ...currentOptions, ...options };
  }
  pendingChunks = [];
  pendingSize = 0;
  playbackQueue = [];
  isProcessingQueue = false;
  isPlaying = false;

  if (Platform.OS === 'ios') {
    configureIOSAudioSession();
  }
}

export function enqueueAudioChunk(base64Pcm: string) {
  if (!base64Pcm) return;

  const bytes = base64ToUint8Array(base64Pcm);
  if (bytes.length === 0) return;

  pendingChunks.push(bytes);
  pendingSize += bytes.length;

  if (pendingSize >= BUFFER_THRESHOLD_BYTES) {
    flushBuffer();
  }
}

export function flushAudioBuffer() {
  if (pendingSize > 0) {
    flushBuffer();
  }
}

export function stopAudioPlayback() {
  pendingChunks = [];
  pendingSize = 0;
  playbackQueue = [];
  isProcessingQueue = false;
  isPlaying = false;

  if (Platform.OS === 'android') {
    try {
      NativeModules.WingmanAudio?.stopPlayback?.();
    } catch {}
  } else {
    stopCurrentIOSSound();
  }
}

export function isAudioPlaying(): boolean {
  return isPlaying || playbackQueue.length > 0;
}

// ─── Internal: Buffering ───

function flushBuffer() {
  if (pendingChunks.length === 0) return;

  const merged = new Uint8Array(pendingSize);
  let offset = 0;
  for (const chunk of pendingChunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  const base64 = uint8ArrayToBase64(merged);
  pendingChunks = [];
  pendingSize = 0;

  if (playbackQueue.length > MAX_QUEUE_SIZE) {
    console.warn('[audio-playback] Queue overflow, dropping old buffers');
    playbackQueue = playbackQueue.slice(-10);
  }

  playbackQueue.push(base64);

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
      if (Platform.OS === 'android') {
        await playPcmAndroid(base64Pcm);
      } else {
        await playPcmIOS(base64Pcm);
      }
    } catch (e: any) {
      console.warn('[audio-playback] Play error:', e?.message);
    }
  }

  isPlaying = false;
  isProcessingQueue = false;
}

// ─── Android: Native AudioTrack playback ───

async function playPcmAndroid(base64Pcm: string): Promise<void> {
  const { WingmanAudio } = NativeModules;
  if (!WingmanAudio?.playPcmBase64) {
    console.warn('[audio-playback] WingmanAudio.playPcmBase64 not available');
    return;
  }

  // React Native bridge turns the Kotlin Promise parameter into a JS Promise automatically
  await WingmanAudio.playPcmBase64(base64Pcm, currentOptions.sampleRate);
}

// ─── iOS: expo-av WAV file playback ───

let currentIOSSound: any = null;

async function playPcmIOS(base64Pcm: string): Promise<void> {
  try {
    const { Audio } = require('expo-av');
    const FileSystem = require('expo-file-system');

    const pcmBytes = base64ToUint8Array(base64Pcm);
    const wavBase64 = createWavBase64(pcmBytes, currentOptions.sampleRate);

    const tempPath = `${FileSystem.cacheDirectory}wingman_playback_${Date.now()}.wav`;
    await FileSystem.writeAsStringAsync(tempPath, wavBase64, { encoding: 'base64' });

    await Audio.setAudioModeAsync({
      allowsRecordingIOS: true,
      playsInSilentModeIOS: true,
      staysActiveInBackground: true,
      ...(currentOptions.earpiece
        ? { interruptionModeIOS: 1 }
        : { defaultToSpeaker: true, interruptionModeIOS: 1 }),
    });

    const durationMs = (pcmBytes.length / (currentOptions.sampleRate * 2)) * 1000;

    await new Promise<void>((resolve) => {
      let resolved = false;
      const done = () => { if (!resolved) { resolved = true; resolve(); } };

      const timeout = setTimeout(() => {
        console.warn('[audio-playback] iOS playback timeout — advancing queue');
        done();
      }, durationMs + 1500);

      Audio.Sound.createAsync(
        { uri: tempPath },
        { shouldPlay: true, volume: 1.0 },
        (status: any) => {
          if (status.didJustFinish || status.error) {
            clearTimeout(timeout);
            done();
          }
        },
      ).then(({ sound }: any) => {
        currentIOSSound = sound;
      }).catch((err: any) => {
        clearTimeout(timeout);
        console.warn('[audio-playback] iOS createAsync failed:', err?.message);
        done();
      });
    });

    if (currentIOSSound) {
      try { await currentIOSSound.unloadAsync(); } catch {}
      currentIOSSound = null;
    }
    try { await FileSystem.deleteAsync(tempPath, { idempotent: true }); } catch {}
  } catch (e: any) {
    console.error('[audio-playback] iOS playPcm failed:', e?.message);
    throw e;
  }
}

async function stopCurrentIOSSound() {
  if (currentIOSSound) {
    try {
      await currentIOSSound.stopAsync();
      await currentIOSSound.unloadAsync();
    } catch {}
    currentIOSSound = null;
  }
}

async function configureIOSAudioSession() {
  try {
    const { Audio } = require('expo-av');
    await Audio.setAudioModeAsync({
      allowsRecordingIOS: true,
      playsInSilentModeIOS: true,
      staysActiveInBackground: true,
    });
  } catch (e: any) {
    console.warn('[audio-playback] iOS audio session config failed:', e?.message);
  }
}

// ─── Utility: WAV creation ───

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

  writeString(view, 0, 'RIFF');
  view.setUint32(4, fileSize - 8, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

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

  let len = base64.length;
  if (base64[len - 1] === '=') len--;
  if (base64[len - 1] === '=') len--;

  const bufferLength = Math.floor(len * 3 / 4);
  const bytes = new Uint8Array(bufferLength);
  let p = 0;

  for (let i = 0; i < len; i += 4) {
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
