/**
 * Wingman AI — Audio Capture Bridge
 * 
 * Captures raw PCM audio from the phone mic and feeds it to the pipeline.
 * 
 * Android: Native WingmanAudio module — records PCM16 at 16kHz, sends base64 chunks.
 * iOS: expo-av Recording — records PCM 16kHz, reads file chunks in intervals.
 */

import { NativeModules, NativeEventEmitter, Platform, PermissionsAndroid } from 'react-native';
import { pipeline } from '../agents/pipeline';
import { cloudPipeline } from '../agents/pipeline-cloud';
import { geminiPipeline } from '../agents/pipeline-gemini';
import { RuntimeConfig } from '../config';

const { WingmanAudio } = NativeModules;

let emitter: NativeEventEmitter | null = null;
let subscription: any = null;
let isCapturing = false;

// iOS specific
let iosRecording: any = null;
let iosChunkTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Request microphone permission (Android needs runtime permission)
 */
async function requestMicPermission(): Promise<boolean> {
  if (Platform.OS === 'android') {
    try {
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        {
          title: 'Microphone Permission',
          message: 'Wingman AI needs microphone access to listen to conversations.',
          buttonPositive: 'Allow',
          buttonNegative: 'Deny',
        },
      );
      return granted === PermissionsAndroid.RESULTS.GRANTED;
    } catch {
      return false;
    }
  }
  // iOS handles permission via Info.plist prompt automatically
  return true;
}

/**
 * Start capturing audio and feeding it to the pipeline.
 */
export async function startAudioCapture(): Promise<boolean> {
  if (isCapturing) return true;

  // Request permission first
  const hasPermission = await requestMicPermission();
  if (!hasPermission) {
    console.error('[audio-capture] Microphone permission denied');
    return false;
  }

  if (Platform.OS === 'android') {
    return startAndroidCapture();
  } else if (Platform.OS === 'ios') {
    return startIOSCapture();
  }

  console.warn('[audio-capture] Unsupported platform');
  return false;
}

/**
 * Android: Native module captures PCM and sends base64 chunks
 */
async function startAndroidCapture(): Promise<boolean> {
  if (!WingmanAudio) {
    console.error('[audio-capture] WingmanAudio native module not available');
    return false;
  }

  try {
    if (!emitter) {
      emitter = new NativeEventEmitter(WingmanAudio);
    }

    subscription = emitter.addListener('onAudioChunk', (event: { data: string }) => {
      // Route to active pipeline
      if (RuntimeConfig.pipelineMode === 'gemini') {
        geminiPipeline.feedAudioBase64(event.data);
      } else if (RuntimeConfig.pipelineMode === 'cloud') {
        cloudPipeline.feedAudioBase64(event.data);
      } else {
        pipeline.feedAudioBase64(event.data);
      }
    });

    await WingmanAudio.startCapture({
      sampleRate: 16000,
      channels: 1,
      bitsPerSample: 16,
      chunkSizeBytes: 4096,
    });

    isCapturing = true;
    console.log('[audio-capture] ✅ Android capture started');
    return true;
  } catch (e: any) {
    console.error('[audio-capture] Android start failed:', e?.message);
    return false;
  }
}

/**
 * iOS: Use expo-av Recording with PCM output, read chunks periodically
 */
async function startIOSCapture(): Promise<boolean> {
  try {
    const { Audio } = require('expo-av');

    // Configure audio session for recording
    await Audio.setAudioModeAsync({
      allowsRecordingIOS: true,
      playsInSilentModeIOS: true,
      staysActiveInBackground: true,
    });

    // Request permissions
    const { granted } = await Audio.requestPermissionsAsync();
    if (!granted) {
      console.error('[audio-capture] iOS mic permission denied');
      return false;
    }

    // Create recording with PCM settings
    const recording = new Audio.Recording();
    await recording.prepareToRecordAsync({
      isMeteringEnabled: false,
      android: {
        extension: '.pcm',
        outputFormat: 0, // DEFAULT
        audioEncoder: 0, // DEFAULT
        sampleRate: 16000,
        numberOfChannels: 1,
        bitRate: 256000,
      },
      ios: {
        extension: '.wav',
        outputFormat: 'linearPCM' as any,
        audioQuality: 0x60, // Medium
        sampleRate: 16000,
        numberOfChannels: 1,
        bitDepth: 16,
        linearPCMBitDepth: 16,
        linearPCMIsBigEndian: false,
        linearPCMIsFloat: false,
      },
      web: {},
    });

    await recording.startAsync();
    iosRecording = recording;
    isCapturing = true;

    // On iOS, expo-av records to a file. We periodically stop+restart
    // and read the file to send chunks. For a better approach we'd need
    // a native streaming module, but this works for MVP.
    let chunkIndex = 0;
    iosChunkTimer = setInterval(async () => {
      if (!isCapturing || !iosRecording) return;

      try {
        const status = await iosRecording.getStatusAsync();
        if (!status.isRecording) return;

        // Stop current recording, get URI, start new one
        await iosRecording.stopAndUnloadAsync();
        const uri = iosRecording.getURI();

        // Start a new recording immediately
        const newRecording = new Audio.Recording();
        await newRecording.prepareToRecordAsync({
          isMeteringEnabled: false,
          android: { extension: '.pcm', outputFormat: 0, audioEncoder: 0, sampleRate: 16000, numberOfChannels: 1, bitRate: 256000 },
          ios: {
            extension: '.wav',
            outputFormat: 'linearPCM' as any,
            audioQuality: 0x60,
            sampleRate: 16000,
            numberOfChannels: 1,
            bitDepth: 16,
            linearPCMBitDepth: 16,
            linearPCMIsBigEndian: false,
            linearPCMIsFloat: false,
          },
          web: {},
        });
        await newRecording.startAsync();
        iosRecording = newRecording;

        // Read the WAV file and send PCM data (skip 44-byte WAV header)
        if (uri) {
          const FileSystem = require('expo-file-system');
          const base64Data = await FileSystem.readAsStringAsync(uri, {
            encoding: FileSystem.EncodingType.Base64,
          });

          if (base64Data && base64Data.length > 80) {
            // Skip WAV header (44 bytes = ~60 base64 chars)
            const pcmBase64 = base64Data.substring(60);
            if (RuntimeConfig.pipelineMode === 'gemini') {
              geminiPipeline.feedAudioBase64(pcmBase64);
            } else if (RuntimeConfig.pipelineMode === 'cloud') {
              cloudPipeline.feedAudioBase64(pcmBase64);
            } else {
              pipeline.feedAudioBase64(pcmBase64);
            }
          }

          // Clean up the temp file
          try { await FileSystem.deleteAsync(uri, { idempotent: true }); } catch {}
        }

        chunkIndex++;
      } catch (e: any) {
        console.warn('[audio-capture] iOS chunk error:', e?.message);
      }
    }, 250); // 250ms chunks — 4 per second

    console.log('[audio-capture] ✅ iOS capture started');
    return true;
  } catch (e: any) {
    console.error('[audio-capture] iOS start failed:', e?.message);
    return false;
  }
}

/**
 * Stop capturing audio.
 */
export async function stopAudioCapture(): Promise<void> {
  if (!isCapturing) return;

  if (Platform.OS === 'android' && WingmanAudio) {
    try {
      await WingmanAudio.stopCapture();
    } catch (e: any) {
      console.warn('[audio-capture] Stop error:', e?.message);
    }
  }

  if (Platform.OS === 'ios') {
    if (iosChunkTimer) {
      clearInterval(iosChunkTimer);
      iosChunkTimer = null;
    }
    if (iosRecording) {
      try {
        const status = await iosRecording.getStatusAsync();
        if (status.isRecording) {
          await iosRecording.stopAndUnloadAsync();
        }
      } catch {}
      iosRecording = null;
    }
    try {
      const { Audio } = require('expo-av');
      await Audio.setAudioModeAsync({ allowsRecordingIOS: false });
    } catch {}
  }

  if (subscription) {
    subscription.remove();
    subscription = null;
  }

  isCapturing = false;
  console.log('[audio-capture] Stopped');
}

/**
 * Check if currently capturing
 */
export function isAudioCapturing(): boolean {
  return isCapturing;
}
