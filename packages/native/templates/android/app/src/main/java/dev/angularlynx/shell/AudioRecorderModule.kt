package dev.angularlynx.shell

import android.Manifest
import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import androidx.core.content.ContextCompat
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.tasm.behavior.LynxContext
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.log10

/**
 * The native module behind the runtime's `LynxAudioRecorder`, which calls it
 * as `NativeModules.AngularLynxAudioRecorder` (from the background thread,
 * where NativeModules lives). The iOS shell has one of the same name.
 *
 * It records AAC into an MPEG-4 file (`.m4a`) in the app's cache folder with
 * `MediaRecorder`, one recording at a time:
 *
 * - `permission` answers `{ permission }`: `granted`, `denied` (the person
 *   refused when this module asked) or `undetermined`, without asking.
 *   Android can't tell an app whether a permission it doesn't hold was ever
 *   asked for, so until this module has asked, it's `undetermined`.
 * - `requestPermission` asks for `RECORD_AUDIO` through MainActivity's
 *   prompt (the [PermissionHost] MainActivity registers the module with),
 *   and answers `{ permission }` once the person has chosen.
 * - `start` takes `{ recording, maxDuration?, title?, text? }`, asks first if it needs to,
 *   and answers `{}` once it records, or `{ error, message }`: `denied`,
 *   `busy` while another recording is open or the microphone is taken, or
 *   `failed`.
 * - `pause` and `resume` answer `{}`.
 * - `stop` ends the recording and answers `{ clip }`: `{ uri, name,
 *   durationMs, mimeType, size }`. Once it ended by itself, it answers with
 *   that clip.
 * - `cancel` ends it and deletes the file.
 * - `read` takes `{ uri }` and answers `{ base64 }`, the bytes of a clip this
 *   module recorded.
 *
 * What the app didn't ask for at that moment arrives as the
 * `angularLynxAudioRecorder` global event, carrying the `recording` id
 * `start` was given: `level` about ten times a second while it records
 * (`{ level, durationMs }`), `paused` when the app went to the background
 * (Android gives an app in the background only silence from the microphone),
 * and `ended` once it reached `maxDuration` (`{ clip }`) or failed (`{ error,
 * message }`).
 *
 * An app whose angular.json sets `backgroundRecording` has [RecordingService],
 * a foreground service of the `microphone` type: this module starts it as a
 * recording starts, with `title` and `text` for its notification, and the
 * recording goes on as the app leaves the screen. Without it, or when
 * Android refuses it the foreground, the recording pauses there.
 *
 * The generator keeps this file, and the lines in MainActivity that register
 * it, only in an app whose angular.json sets `permissions.microphone`, which
 * also declares `RECORD_AUDIO`. So it's looked up by name.
 */
class AudioRecorderModule : LynxContextModule {
    // Lynx creates a module through whichever of its constructors it finds.
    constructor(context: LynxContext) : super(context)
    constructor(context: LynxContext, param: Any?) : super(context, param)

    private val appContext: Context = mContext.applicationContext

    // Every field below is read and written on this one thread. The methods
    // (which Lynx calls from its JavaScript thread), the meter's ticks, the
    // recorder's errors and the activity's lifecycle all post to it, so
    // nothing needs a lock.
    private val thread = HandlerThread(TAG).apply { start() }
    private val handler = Handler(thread.looper)

    // The activity's permission prompt runs on the UI thread.
    private val main = Handler(Looper.getMainLooper())

    @Volatile
    private var destroyed = false

    // Whether the person refused when this module asked.
    private var refused = false

    // How the person's answer came out for those waiting on it.
    private enum class Answer { GRANTED, DENIED, BUSY, CLOSED }

    // Who's waiting for the prompt this module has open, so a second start
    // joins it instead of opening another.
    private val askers = mutableListOf<(Answer) -> Unit>()

    private class Recording(
        val id: Int,
        val recorder: MediaRecorder,
        val file: File,
        val maxDuration: Long?,
    ) {
        // How long it recorded before its latest start or resume.
        var recorded = 0L

        // When it last started or resumed, or null while it's paused.
        var since: Long? = SystemClock.elapsedRealtime()

        val elapsed: Long
            get() = recorded + (since?.let { SystemClock.elapsedRealtime() - it } ?: 0L)
    }

    private var recording: Recording? = null

    /** The service that keeps a recording going in the background, or null without `backgroundRecording`. */
    private val serviceClass: Class<*>? = try {
        Class.forName(RECORDING_SERVICE)
    } catch (_: ClassNotFoundException) {
        null
    }

    // Whether [RecordingService] holds the open recording in the foreground:
    // started for it, and not refused. The app leaving the screen pauses
    // the recording only while it doesn't.
    private var held = false

    // The start that [held] is for: a refusal that comes for an earlier one,
    // after this one started, mustn't clear it.
    private var attempt = 0

    // Whether the activity is on the screen. The module is made for a page
    // the activity is showing.
    private var onScreen = true

    // The clip of the recording that ended by itself, for the stop after it.
    private var ended: JavaOnlyMap? = null

    private val tick = object : Runnable {
        override fun run() {
            meter()
            if (recording != null) handler.postDelayed(this, LEVEL_INTERVAL)
        }
    }

    // The app going to the background, where Android gives it only silence
    // unless [RecordingService] holds it in the foreground.
    // onActivityStopped rather than paused: Android's own permission prompt
    // pauses the activity.
    private val lifecycle = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityStopped(stopped: Activity) {
            handler.post {
                onScreen = false
                if (!held) systemPaused()
            }
        }

        override fun onActivityCreated(created: Activity, state: Bundle?) = Unit

        override fun onActivityStarted(started: Activity) {
            handler.post { onScreen = true }
        }

        override fun onActivityResumed(resumed: Activity) = Unit

        override fun onActivityPaused(paused: Activity) = Unit

        override fun onActivitySaveInstanceState(saved: Activity, state: Bundle) = Unit

        override fun onActivityDestroyed(destroyed: Activity) = Unit
    }

    init {
        modules += this
        (appContext as? Application)?.registerActivityLifecycleCallbacks(lifecycle)
    }

    override fun destroy() {
        destroyed = true
        modules -= this
        (appContext as? Application)?.unregisterActivityLifecycleCallbacks(lifecycle)
        handler.post {
            // Nobody can stop it into a clip now, so its file goes too.
            recording?.let {
                release(it)
                it.file.delete()
            }
            recording = null
            stopService()
            answerAll(Answer.CLOSED)
            thread.quitSafely()
        }
        super.destroy()
    }

    @LynxMethod
    fun permission(callback: Callback) {
        handler.post {
            callback.invoke(JavaOnlyMap().apply { putString("permission", permissionState()) })
        }
    }

    @LynxMethod
    fun requestPermission(callback: Callback) {
        handler.post {
            whenAnswered { answer ->
                when (answer) {
                    Answer.CLOSED -> callback.invoke(failure(FAILED, PAGE_CLOSED))
                    Answer.BUSY -> callback.invoke(failure(BUSY, PROMPT_OPEN))
                    else -> callback.invoke(JavaOnlyMap().apply { putString("permission", permissionState()) })
                }
            }
        }
    }

    @LynxMethod
    fun start(options: ReadableMap?, callback: Callback) {
        handler.post {
            whenAnswered { answer ->
                when (answer) {
                    Answer.CLOSED -> callback.invoke(failure(FAILED, PAGE_CLOSED))
                    Answer.BUSY -> callback.invoke(failure(BUSY, PROMPT_OPEN))
                    Answer.DENIED -> callback.invoke(failure(DENIED, "The person didn't allow the microphone."))
                    Answer.GRANTED -> callback.invoke(begin(options))
                }
            }
        }
    }

    @LynxMethod
    fun pause(callback: Callback) {
        handler.post {
            pauseRecording()
            callback.invoke(JavaOnlyMap())
        }
    }

    @LynxMethod
    fun resume(callback: Callback) {
        handler.post {
            val current = recording
            if (current == null || current.since != null) {
                callback.invoke(JavaOnlyMap())
                return@post
            }
            try {
                current.recorder.resume()
            } catch (error: IllegalStateException) {
                callback.invoke(failure(FAILED, error.message ?: "The recording couldn't carry on."))
                return@post
            }
            current.since = SystemClock.elapsedRealtime()
            callback.invoke(JavaOnlyMap())
        }
    }

    @LynxMethod
    fun stop(callback: Callback) {
        handler.post {
            val finished = finish()
            val error = finished?.error
            val clip = if (finished != null) finished.clip else ended
            when {
                error != null -> callback.invoke(failure(FAILED, error))
                clip != null -> callback.invoke(JavaOnlyMap().apply { putMap("clip", clip) })
                else -> callback.invoke(failure(FAILED, "Nothing is recording."))
            }
        }
    }

    @LynxMethod
    fun cancel(callback: Callback) {
        handler.post {
            recording?.let {
                recording = null
                release(it)
                it.file.delete()
            }
            stopService()
            ended = null
            callback.invoke(JavaOnlyMap())
        }
    }

    @LynxMethod
    fun read(options: ReadableMap?, callback: Callback) {
        handler.post {
            // Reading can throw too, and the call must answer.
            val bytes = try {
                ownRecording(options)?.takeIf { it.isFile }?.readBytes()
            } catch (_: IOException) {
                null
            }
            if (bytes == null) {
                callback.invoke(failure(FAILED, "The recording couldn't be read."))
            } else {
                callback.invoke(JavaOnlyMap().apply { putString("base64", Base64.encodeToString(bytes, Base64.NO_WRAP)) })
            }
        }
    }

    /**
     * Deletes a stopped recording's file. A file that's already gone, such as
     * one the system cleared from the cache folder, counts as deleted.
     */
    @LynxMethod
    fun delete(options: ReadableMap?, callback: Callback) {
        handler.post {
            val file = try {
                ownRecording(options)
            } catch (_: IOException) {
                null
            }
            when {
                file == null -> callback.invoke(failure(FAILED, "That isn't one of this app's recordings."))
                file.delete() || !file.exists() -> callback.invoke(JavaOnlyMap())
                else -> callback.invoke(failure(FAILED, "The recording couldn't be deleted."))
            }
        }
    }

    // ─── Helpers ────────────────────────────────────────────────────────────

    /**
     * The file `options`' uri names, if it's in this module's recordings
     * folder. The runtime gives back the uri it was handed, and the module
     * reads and deletes no other file. Resolving the path can throw.
     */
    private fun ownRecording(options: ReadableMap?): File? =
        options?.getString("uri", null)
            ?.let { Uri.parse(it) }
            ?.takeIf { it.scheme == "file" }
            ?.path
            ?.let { File(it).canonicalFile }
            ?.takeIf { it.parentFile == folder().canonicalFile }

    private fun granted(): Boolean =
        ContextCompat.checkSelfPermission(appContext, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED

    private fun permissionState(): String = when {
        granted() -> "granted"
        refused -> "denied"
        else -> "undetermined"
    }

    /**
     * Calls [done] with whether the app may record, asking the person first
     * when it doesn't know: [Answer.BUSY] while another module's prompt is
     * open, which says nothing about the microphone, and [Answer.CLOSED] once
     * the page has closed.
     */
    private fun whenAnswered(done: (Answer) -> Unit) {
        if (granted()) return done(Answer.GRANTED)
        askers += done
        if (askers.size > 1) return
        val host = mParam as? PermissionHost
        main.post {
            if (destroyed) return@post
            val asked = try {
                host?.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO)) {
                    handler.post { answered() }
                } ?: false
            } catch (_: IllegalStateException) {
                // The activity's launcher throws once the activity is going.
                handler.post { answerAll(Answer.CLOSED) }
                return@post
            }
            if (asked) return@post
            // No host can't ask, which is as good as refused. Another
            // module's prompt being open (the Wi-Fi module's location prompt)
            // is only for now: the person refused nothing.
            handler.post { if (host == null) answered() else answerAll(Answer.BUSY) }
        }
    }

    private fun answered() {
        val allowed = granted()
        refused = !allowed
        answerAll(if (allowed) Answer.GRANTED else Answer.DENIED)
    }

    private fun answerAll(answer: Answer) {
        val waiting = askers.toList()
        askers.clear()
        waiting.forEach { it(answer) }
    }

    private fun folder(): File = File(appContext.cacheDir, "recordings")

    private fun begin(options: ReadableMap?): JavaOnlyMap {
        if (recording != null) return failure(BUSY, "Another recording is still open: stop it first.")
        val id = options?.getDouble("recording", 0.0)?.toInt() ?: 0
        val maxDuration = options
            ?.takeIf { it.hasKey("maxDuration") }
            ?.getDouble("maxDuration", 0.0)
            ?.toLong()
            ?.takeIf { it > 0 }
        val directory = folder().apply { mkdirs() }
        val file = File(directory, "recording-${System.currentTimeMillis()}.m4a")
        val recorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            MediaRecorder(appContext)
        } else {
            @Suppress("DEPRECATION")
            MediaRecorder()
        }
        try {
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            recorder.setAudioSamplingRate(44_100)
            recorder.setAudioChannels(1)
            // Enough for a voice, at a fraction of music's bit rate.
            recorder.setAudioEncodingBitRate(64_000)
            recorder.setOutputFile(file.absolutePath)
            recorder.prepare()
            recorder.start()
        } catch (error: Exception) {
            recorder.release()
            file.delete()
            // start() throws IllegalStateException when another app holds
            // the microphone, such as a call.
            return if (error is IllegalStateException) {
                failure(BUSY, "The microphone is in use: another app may be recording, or a call is on.")
            } else {
                failure(FAILED, error.message ?: "The recording couldn't start.")
            }
        }
        val current = Recording(id, recorder, file, maxDuration)
        recorder.setOnErrorListener { _, what, _ ->
            handler.post {
                if (recording !== current) return@post
                recording = null
                release(current)
                stopService()
                // It ended without a clip the app can have, so its file goes.
                current.file.delete()
                emit("ended", current.id) {
                    putString("error", FAILED)
                    putString("message", "The recorder failed (error $what).")
                }
            }
        }
        recording = current
        ended = null
        startService(options)
        // getMaxAmplitude() is the loudest sample since it was last read, so
        // the first tick reads from here.
        recorder.maxAmplitude.let { }
        handler.postDelayed(tick, LEVEL_INTERVAL)
        return JavaOnlyMap()
    }

    private fun pauseRecording() {
        val current = recording ?: return
        if (current.since == null) return
        try {
            current.recorder.pause()
        } catch (_: IllegalStateException) {
            return
        }
        current.recorded = current.elapsed
        current.since = null
    }

    private fun systemPaused() {
        val current = recording ?: return
        if (current.since == null) return
        pauseRecording()
        emit("paused", current.id) {}
    }

    /** A stopped recording: its clip, or why its file couldn't be finished. */
    private class Finished(val clip: JavaOnlyMap?, val error: String?)

    /** Stops the recording and describes its file. Null when nothing records. */
    private fun finish(): Finished? {
        val current = recording ?: return null
        val durationMs = current.elapsed
        recording = null
        stopService()
        val stopped = try {
            current.recorder.stop()
            true
        } catch (_: RuntimeException) {
            // stop() throws when the encoder had nothing yet, such as a stop
            // right after start(): the file isn't a playable MPEG-4.
            false
        }
        release(current)
        if (!stopped) {
            current.file.delete()
            return Finished(null, "The recording was too short to keep: nothing had been recorded yet.")
        }
        return Finished(
            JavaOnlyMap().apply {
                putString("uri", Uri.fromFile(current.file).toString())
                putString("name", current.file.name)
                putDouble("durationMs", durationMs.toDouble())
                putString("mimeType", "audio/mp4")
                putDouble("size", current.file.length().toDouble())
            },
            null,
        )
    }

    /**
     * Starts [RecordingService] for the recording that just started, with
     * the notification `options` gives, so it records on in the background.
     * Android refuses to start it from the background, where the recording
     * then pauses as it would without the service.
     */
    private fun startService(options: ReadableMap?) {
        val service = serviceClass ?: return
        attempt = attempts.incrementAndGet()
        val start = Intent(appContext, service)
            .putExtra(SERVICE_TITLE, options?.getString("title", null))
            .putExtra(SERVICE_TEXT, options?.getString("text", null))
            .putExtra(SERVICE_ATTEMPT, attempt)
        held = try {
            appContext.startService(start)
            true
        } catch (_: IllegalStateException) {
            false
        }
    }

    private fun stopService() {
        if (!held) return
        held = false
        serviceClass?.let { appContext.stopService(Intent(appContext, it)) }
    }

    /**
     * Android refused [RecordingService] the foreground for start [start]:
     * the recording now gets only silence once the app leaves the screen, so
     * it pauses there, and now if the app already has. A refusal of an
     * earlier start, which can come after this one, leaves it alone.
     */
    private fun refused(start: Int) {
        if (!held || start != attempt) return
        held = false
        if (!onScreen) systemPaused()
    }

    private fun release(current: Recording) {
        handler.removeCallbacks(tick)
        current.recorder.release()
    }

    private fun meter() {
        val current = recording ?: return
        if (current.since == null) return
        val elapsed = current.elapsed
        val maxDuration = current.maxDuration
        if (maxDuration != null && elapsed >= maxDuration) {
            val finished = finish() ?: return
            ended = finished.clip
            emit("ended", current.id) {
                val clip = finished.clip
                if (clip != null) {
                    putMap("clip", clip)
                } else {
                    putString("error", FAILED)
                    putString("message", finished.error ?: "The recording couldn't be finished.")
                }
            }
            return
        }
        val amplitude = try {
            current.recorder.maxAmplitude
        } catch (_: IllegalStateException) {
            0
        }
        // The loudest sample since the last tick, in dBFS, from -60 to 0 as
        // 0..1, as the iOS shell and the web preview scale it.
        val level = if (amplitude <= 0) {
            0.0
        } else {
            val db = 20 * log10(amplitude / 32767.0)
            ((db - LEVEL_FLOOR_DB) / -LEVEL_FLOOR_DB).coerceIn(0.0, 1.0)
        }
        emit("level", current.id) {
            putDouble("level", level)
            putDouble("durationMs", elapsed.toDouble())
        }
    }

    private fun emit(type: String, recording: Int, fill: JavaOnlyMap.() -> Unit) {
        if (destroyed) return
        val payload = JavaOnlyMap().apply {
            putString("type", type)
            putInt("recording", recording)
            fill()
        }
        mLynxContext.sendGlobalEvent(EVENT, JavaOnlyArray().apply { pushMap(payload) })
    }

    private fun failure(code: String, message: String) = JavaOnlyMap().apply {
        putString("error", code)
        putString("message", message)
    }

    companion object {
        /** The name the runtime calls it by, and MainActivity registers it with. */
        const val NAME = "AngularLynxAudioRecorder"
        private const val EVENT = "angularLynxAudioRecorder"
        private const val TAG = "AngularLynxAudioRecorder"
        private const val LEVEL_INTERVAL = 100L
        private const val LEVEL_FLOOR_DB = -60.0
        private const val DENIED = "denied"
        private const val BUSY = "busy"
        private const val FAILED = "failed"
        private const val PAGE_CLOSED = "The page closed before the person answered."
        private const val PROMPT_OPEN = "Another permission prompt is open: try again once it's answered."

        /** The service that keeps a recording going in the background, which only `backgroundRecording` keeps. */
        private const val RECORDING_SERVICE = "dev.angularlynx.shell.RecordingService"

        // What the service's notification shows, as its start's extras. Here
        // rather than in RecordingService, which an app without
        // `backgroundRecording` doesn't have, though this module still names
        // them.
        const val SERVICE_TITLE = "title"
        const val SERVICE_TEXT = "text"
        const val SERVICE_ATTEMPT = "attempt"

        // Numbers each start of the service, across the modules alive, which
        // all hear a refusal.
        private val attempts = java.util.concurrent.atomic.AtomicInteger()

        // The modules alive.
        private val modules = ConcurrentHashMap.newKeySet<AudioRecorderModule>()

        /**
         * Tells every module, from [RecordingService] on the main thread,
         * that Android refused it the foreground for start [attempt]: Android
         * 14 does once the app has lost RECORD_AUDIO, and 12 for a start from
         * the background. Only the module that made that start acts on it.
         */
        fun foregroundRefused(attempt: Int) {
            modules.forEach { module -> module.handler.post { module.refused(attempt) } }
        }
    }
}
