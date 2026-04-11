package io.dappily.wingman

import android.Manifest
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.util.Base64
import android.util.Log
import androidx.core.app.ActivityCompat
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule
import kotlin.concurrent.thread

class WingmanAudioModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    companion object {
        private const val TAG = "WingmanAudio"
        private const val EVENT_AUDIO_CHUNK = "onAudioChunk"
    }

    override fun getName(): String = "WingmanAudio"

    // ─── Recording state ───

    private var audioRecord: AudioRecord? = null
    private var isRecording = false
    private var recordingThread: Thread? = null

    // ─── Playback state ───

    private var audioTrack: AudioTrack? = null
    private var isPlayingBack = false
    private var playbackThread: Thread? = null

    // ─── Recording ───

    @ReactMethod
    fun startCapture(options: ReadableMap, promise: Promise) {
        if (isRecording) {
            promise.resolve("Already recording")
            return
        }

        if (ActivityCompat.checkSelfPermission(
                reactApplicationContext,
                Manifest.permission.RECORD_AUDIO
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            promise.reject("PERMISSION_DENIED", "RECORD_AUDIO permission not granted")
            return
        }

        val sampleRate = if (options.hasKey("sampleRate")) options.getInt("sampleRate") else 16000
        val channels = if (options.hasKey("channels")) options.getInt("channels") else 1
        val chunkSizeBytes = if (options.hasKey("chunkSizeBytes")) options.getInt("chunkSizeBytes") else 4096

        val channelConfig = if (channels == 1)
            AudioFormat.CHANNEL_IN_MONO
        else
            AudioFormat.CHANNEL_IN_STEREO

        val minBufferSize = AudioRecord.getMinBufferSize(
            sampleRate,
            channelConfig,
            AudioFormat.ENCODING_PCM_16BIT
        )

        if (minBufferSize == AudioRecord.ERROR || minBufferSize == AudioRecord.ERROR_BAD_VALUE) {
            promise.reject("AUDIO_ERROR", "Invalid audio configuration")
            return
        }

        val bufferSize = maxOf(minBufferSize * 2, chunkSizeBytes * 2)

        try {
            audioRecord = AudioRecord(
                MediaRecorder.AudioSource.MIC,
                sampleRate,
                channelConfig,
                AudioFormat.ENCODING_PCM_16BIT,
                bufferSize
            )

            if (audioRecord?.state != AudioRecord.STATE_INITIALIZED) {
                promise.reject("AUDIO_ERROR", "AudioRecord failed to initialize")
                audioRecord?.release()
                audioRecord = null
                return
            }

            audioRecord?.startRecording()
            isRecording = true

            recordingThread = thread(start = true, name = "WingmanAudioCapture") {
                Log.d(TAG, "Recording thread started (rate=$sampleRate, chunk=$chunkSizeBytes)")
                val buffer = ByteArray(chunkSizeBytes)

                while (isRecording) {
                    val bytesRead = audioRecord?.read(buffer, 0, chunkSizeBytes) ?: -1

                    if (bytesRead > 0) {
                        val base64Data = Base64.encodeToString(
                            buffer, 0, bytesRead, Base64.NO_WRAP
                        )

                        val params = Arguments.createMap().apply {
                            putString("data", base64Data)
                        }

                        sendEvent(EVENT_AUDIO_CHUNK, params)
                    } else if (bytesRead < 0) {
                        Log.e(TAG, "AudioRecord.read returned $bytesRead")
                        break
                    }
                }

                Log.d(TAG, "Recording thread exiting")
            }

            Log.i(TAG, "Capture started: ${sampleRate}Hz, ${channels}ch, ${chunkSizeBytes}b chunks")
            promise.resolve("Capture started")

        } catch (e: Exception) {
            Log.e(TAG, "startCapture failed: ${e.message}")
            isRecording = false
            audioRecord?.release()
            audioRecord = null
            promise.reject("AUDIO_ERROR", e.message)
        }
    }

    @ReactMethod
    fun stopCapture(promise: Promise) {
        isRecording = false

        try {
            recordingThread?.join(2000)
        } catch (_: InterruptedException) {}

        recordingThread = null

        try {
            audioRecord?.stop()
            audioRecord?.release()
        } catch (e: Exception) {
            Log.w(TAG, "Error stopping AudioRecord: ${e.message}")
        }
        audioRecord = null

        Log.i(TAG, "Capture stopped")
        promise.resolve("Capture stopped")
    }

    @ReactMethod
    fun isCapturing(promise: Promise) {
        promise.resolve(isRecording)
    }

    // ─── Playback ───

    /**
     * Play raw PCM audio (base64-encoded, 16-bit signed little-endian mono)
     * directly via AudioTrack — no file I/O needed.
     *
     * @param base64Pcm  Base64-encoded PCM bytes from Gemini (24kHz, 16-bit, mono)
     * @param sampleRate Sample rate of the audio (typically 24000 for Gemini)
     */
    @ReactMethod
    fun playPcmBase64(base64Pcm: String, sampleRate: Int, promise: Promise) {
        // Stop any currently playing audio first
        stopPlaybackInternal()

        val pcmBytes = try {
            Base64.decode(base64Pcm, Base64.NO_WRAP)
        } catch (e: Exception) {
            promise.reject("DECODE_ERROR", "Failed to decode base64 PCM: ${e.message}")
            return
        }

        if (pcmBytes.isEmpty()) {
            promise.resolve("Empty audio, skipped")
            return
        }

        val minBufSize = AudioTrack.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )

        if (minBufSize <= 0) {
            promise.reject("AUDIO_ERROR", "Cannot determine AudioTrack buffer size")
            return
        }

        val bufSize = maxOf(minBufSize, pcmBytes.size)

        try {
            val track = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setSampleRate(sampleRate)
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build()
                )
                .setBufferSizeInBytes(bufSize)
                .setTransferMode(AudioTrack.MODE_STATIC)
                .build()

            track.write(pcmBytes, 0, pcmBytes.size)
            track.play()
            audioTrack = track
            isPlayingBack = true

            playbackThread = thread(start = true, name = "WingmanAudioPlayback") {
                try {
                    // Wait for playback to finish
                    while (isPlayingBack && track.playState == AudioTrack.PLAYSTATE_PLAYING) {
                        Thread.sleep(20)
                    }
                } catch (_: InterruptedException) {}

                try {
                    track.stop()
                    track.release()
                } catch (_: Exception) {}

                if (audioTrack === track) {
                    audioTrack = null
                }
                isPlayingBack = false
                Log.d(TAG, "Playback finished (${pcmBytes.size} bytes at ${sampleRate}Hz)")
                promise.resolve("Playback complete")
            }

        } catch (e: Exception) {
            Log.e(TAG, "playPcmBase64 failed: ${e.message}")
            promise.reject("AUDIO_ERROR", e.message)
        }
    }

    @ReactMethod
    fun stopPlayback(promise: Promise) {
        stopPlaybackInternal()
        promise.resolve("Playback stopped")
    }

    private fun stopPlaybackInternal() {
        isPlayingBack = false
        try {
            playbackThread?.interrupt()
            playbackThread?.join(500)
        } catch (_: InterruptedException) {}
        playbackThread = null

        try {
            audioTrack?.stop()
            audioTrack?.release()
        } catch (_: Exception) {}
        audioTrack = null
    }

    // ─── Events ───

    private fun sendEvent(eventName: String, params: WritableMap) {
        reactApplicationContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(eventName, params)
    }

    @ReactMethod
    fun addListener(eventName: String) {}

    @ReactMethod
    fun removeListeners(count: Int) {}
}
