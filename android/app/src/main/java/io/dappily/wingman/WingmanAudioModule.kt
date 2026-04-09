package io.dappily.wingman

import android.Manifest
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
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

    private var audioRecord: AudioRecord? = null
    private var isRecording = false
    private var recordingThread: Thread? = null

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
