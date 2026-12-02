package dev.angularlynx.shell

import android.app.Activity
import android.app.Application
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.BitmapLoader
import androidx.media3.session.MediaSession
import androidx.media3.session.SimpleBitmapLoader
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.tasm.behavior.LynxContext
import java.io.File
import java.util.concurrent.Executors

/**
 * The native module behind the runtime's `LynxAudioPlayer`, which calls it
 * as `NativeModules.AngularLynxAudioPlayer` (from the background thread,
 * where NativeModules lives). The iOS shell has one of the same name.
 *
 * It plays one track at a time with Media3's `ExoPlayer`, which takes audio
 * focus (another app's music pauses, a call pauses it) and pauses when
 * headphones are unplugged, through a Media3 `MediaSession`, whose controls
 * (headphones', a watch's, a car's, and in the background the notification's
 * and the lock screen's) act on it:
 *
 * - `load` takes `{ track, url, title, artist?, album?, artwork?, duration? }`
 *   (`track` is the runtime's id for it) and answers `{ status }` once it's
 *   ready to play, or `{ error, message }`: `network`, `unsupported-format`,
 *   `aborted` when a newer load or a stop replaced it, or `failed`.
 * - `play`, `pause` and `seek` (`{ position }`, in seconds) answer
 *   `{ status }`; `play` with nothing loaded answers `failed`.
 * - `stop` lets go of the track and its notification and answers `{}`.
 * - `setRemoteCommands` takes `{ commands }`, the commands the app takes
 *   itself (`play`, `pause`, `next`, `previous`, `seek`). Those go to the
 *   app; the rest act here. `next` and `previous` show only while taken.
 *
 * A status is `{ track, seq, state, position, duration }`: `state` is
 * `loading`, `playing`, `paused` or `ended`, the times are in seconds (0
 * while unknown), and `seq` only grows, so the runtime can tell the newest
 * when an answer and an event cross. What the app didn't ask for at that
 * moment arrives as the `angularLynxAudioPlayer` global event: `status`
 * whenever the state changes and about four times a second while it plays
 * (once a second in the background), `error` (`{ track, error, message }`)
 * when it can't play on, and `remote` (`{ command, position }`) for a
 * command the app takes.
 *
 * Playing needs no permission, so every app has this module. It plays on in
 * the background only in an app whose angular.json sets `backgroundAudio`:
 * the generator keeps [AUDIO_PLAYBACK_SERVICE] (`AudioPlaybackService.kt`, a
 * `MediaSessionService` of the `mediaPlayback` type, which shows the
 * notification and keeps the app running) and declares it, with its
 * permissions, only then, so this module finds it by name. Without it, the
 * module pauses the track when the app leaves the screen, as iOS's does.
 *
 * Everything here runs on the main thread, ExoPlayer's application thread:
 * the methods, which Lynx calls from its JavaScript thread, post there.
 */
@OptIn(UnstableApi::class)
class AudioPlayerModule : LynxContextModule {
    // Lynx creates a module through whichever of its constructors it finds.
    constructor(context: LynxContext) : super(context) {
        activity = null
        main.post { watchLifecycle() }
    }

    constructor(context: LynxContext, param: Any?) : super(context, param) {
        activity = param as? Activity
        main.post { watchLifecycle() }
    }

    /** MainActivity, whose leaving the screen pauses the track without the service. */
    private val activity: Activity?

    private val appContext: Context = mContext.applicationContext
    private val main = Handler(Looper.getMainLooper())

    @Volatile
    private var destroyed = false

    private var exo: ExoPlayer? = null
    private var remote: RemotePlayer? = null
    private var session: MediaSession? = null

    /** The runtime's id for the loaded track. */
    private var trackId = 0

    /** The load that waits for its track to be ready. */
    private var pendingLoad: Callback? = null

    /** The count statuses carry. */
    private var seq = 0

    /** The state the last status said, so a change is sent at once. */
    private var lastState = ""

    /** The commands the app takes itself. */
    private var taken: Set<String> = emptySet()

    /**
     * Whether the track failed, after which no status is sent: ExoPlayer
     * goes idle after the error, which would read as `loading` and replace
     * the runtime's `error` state. A new load clears it.
     */
    private var hasFailed = false

    private var inBackground = false

    /** The service that plays on in the background, or null without `backgroundAudio`. */
    private val serviceClass: Class<*>? = try {
        Class.forName(AUDIO_PLAYBACK_SERVICE)
    } catch (_: ClassNotFoundException) {
        null
    }

    private val tick = object : Runnable {
        override fun run() {
            if (exo?.isPlaying != true) return
            sendStatus()
            main.postDelayed(this, if (inBackground) BACKGROUND_INTERVAL else INTERVAL)
        }
    }

    private val listener = object : Player.Listener {
        override fun onPlaybackStateChanged(playbackState: Int) {
            if (playbackState == Player.STATE_READY) {
                pendingLoad?.let {
                    pendingLoad = null
                    it.invoke(JavaOnlyMap().apply { putMap("status", status()) })
                }
            }
            changed()
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            main.removeCallbacks(tick)
            if (isPlaying) main.postDelayed(tick, INTERVAL)
            changed()
        }

        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) = changed()

        override fun onPositionDiscontinuity(
            oldPosition: Player.PositionInfo,
            newPosition: Player.PositionInfo,
            reason: Int,
        ) {
            // A seek, from the app or the notification's slider.
            sendStatus()
        }

        override fun onPlayerError(error: PlaybackException) = failed(error)
    }

    // Leaving the screen: without the service, Android would let an app in
    // the background play on until it's killed, so the track pauses, as on
    // iOS. With it, the statuses slow to once a second.
    private val lifecycle = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityStarted(started: Activity) {
            if (started === activity) inBackground = false
        }

        override fun onActivityStopped(stopped: Activity) {
            if (stopped === activity) enteredBackground()
        }

        override fun onActivityCreated(created: Activity, state: Bundle?) = Unit

        override fun onActivityResumed(resumed: Activity) = Unit

        override fun onActivityPaused(paused: Activity) = Unit

        override fun onActivitySaveInstanceState(saved: Activity, state: Bundle) = Unit

        override fun onActivityDestroyed(destroyed: Activity) = Unit
    }

    private fun watchLifecycle() {
        if (destroyed) return
        inBackground = (activity as? LifecycleOwner)
            ?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) == false
        (appContext as? Application)?.registerActivityLifecycleCallbacks(lifecycle)
    }

    override fun destroy() {
        destroyed = true
        main.post {
            (appContext as? Application)?.unregisterActivityLifecycleCallbacks(lifecycle)
            pendingLoad = null
            // The page closed: nobody can control the track now.
            release()
            exo?.release()
            exo = null
            remote = null
        }
        super.destroy()
    }

    @LynxMethod
    fun load(options: ReadableMap?, callback: Callback) {
        main.post {
            pendingLoad?.invoke(failure(ABORTED, "A newer load replaced the track before it was ready."))
            pendingLoad = null
            val uri = options?.getString("url", null)?.let(::resolve)
            if (options == null || uri == null) {
                // The runtime has moved on to this track, so the one before
                // stops and leaves the notification, as a stop() does.
                release()
                callback.invoke(failure(FAILED, "The track's url isn't a URL."))
                return@post
            }
            trackId = options.getDouble("track", 0.0).toInt()
            lastState = ""
            hasFailed = false
            val player = player()
            pendingLoad = callback
            player.playWhenReady = false
            player.setMediaItem(
                MediaItem.Builder()
                    .setUri(uri)
                    .setMediaMetadata(metadata(options))
                    .build(),
            )
            player.prepare()
            openSession()
        }
    }

    @LynxMethod
    fun play(callback: Callback) {
        main.post {
            val player = exo
            if (player == null || player.mediaItemCount == 0) {
                callback.invoke(failure(FAILED, "Nothing is loaded to play."))
                return@post
            }
            player.playerError?.let {
                callback.invoke(failureOf(it))
                return@post
            }
            if (!startPlaying()) {
                callback.invoke(
                    failure(
                        FAILED,
                        if (hasFailed) {
                            "The track failed: load it again to play it."
                        } else {
                            "The app is in the background, where it plays only with angular.json's backgroundAudio."
                        },
                    ),
                )
                return@post
            }
            callback.invoke(answer())
        }
    }

    @LynxMethod
    fun pause(callback: Callback) {
        main.post {
            exo?.pause()
            callback.invoke(answer())
        }
    }

    @LynxMethod
    fun seek(options: ReadableMap?, callback: Callback) {
        main.post {
            val player = exo
            if (player == null || player.mediaItemCount == 0) {
                callback.invoke(JavaOnlyMap())
                return@post
            }
            moveTo(options?.getDouble("position", 0.0) ?: 0.0)
            callback.invoke(answer())
        }
    }

    @LynxMethod
    fun stop(callback: Callback) {
        main.post {
            pendingLoad?.invoke(failure(ABORTED, "A stop came before the track was ready."))
            pendingLoad = null
            release()
            callback.invoke(JavaOnlyMap())
        }
    }

    @LynxMethod
    fun setRemoteCommands(options: ReadableMap?, callback: Callback) {
        main.post {
            val commands = options?.getArray("commands")
            taken = (0 until (commands?.size() ?: 0)).mapNotNull { commands?.getString(it) }.toSet()
            remote?.commandsChanged()
            callback.invoke(JavaOnlyMap())
        }
    }

    // Playback

    private fun player(): ExoPlayer = exo ?: ExoPlayer.Builder(appContext)
        // Taking audio focus pauses other apps' music, and a call pauses
        // this; ExoPlayer resumes after a short interruption by itself.
        .setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                .build(),
            /* handleAudioFocus= */ true,
        )
        .setHandleAudioBecomingNoisy(true)
        // With the screen off, Android lets the CPU and Wi-Fi sleep, which
        // would stop a stream: the service's WAKE_LOCK keeps them up while
        // it plays. An app without it has no permission to.
        .setWakeMode(if (serviceClass != null) C.WAKE_MODE_NETWORK else C.WAKE_MODE_NONE)
        .build()
        .also {
            it.addListener(listener)
            exo = it
            remote = RemotePlayer(it)
        }

    /**
     * Plays from where it is, or from the start once it ended, and says
     * whether it did. Without the service, not while the app is in the
     * background: the track paused as the app left (as iOS's does, which
     * suspends the app), and the app's own play() or a headset's Play then
     * would play from an app that isn't on the screen.
     */
    private fun startPlaying(): Boolean {
        val player = exo ?: return false
        // A failed track doesn't play again until a new load, whichever asks:
        // the session's Play would prepare it again under the runtime's error.
        if (hasFailed) return false
        if (inBackground && serviceClass == null) return false
        if (player.playbackState == Player.STATE_ENDED) player.seekToDefaultPosition()
        if (player.playbackState == Player.STATE_IDLE) player.prepare()
        startService()
        player.play()
        return true
    }

    private fun moveTo(seconds: Double) {
        val player = exo ?: return
        val duration = player.duration
        val target = (seconds.coerceAtLeast(0.0) * 1000).toLong()
        player.seekTo(if (duration != C.TIME_UNSET) target.coerceAtMost(duration) else target)
    }

    /**
     * The session the notification, the lock screen and headphones' buttons
     * control, whose player is [RemotePlayer]. Tapping the notification opens
     * the app.
     */
    private fun openSession() {
        if (session != null) return
        val remote = remote ?: return
        val launch = appContext.packageManager.getLaunchIntentForPackage(appContext.packageName)
        session = MediaSession.Builder(appContext, remote)
            .setBitmapLoader(ArtworkLoader(appContext))
            .apply {
                if (launch != null) {
                    setSessionActivity(
                        PendingIntent.getActivity(
                            appContext,
                            0,
                            launch,
                            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                        ),
                    )
                }
            }
            .build()
        Companion.session = session
    }

    /**
     * Starts the service, which takes the session and goes to the foreground
     * once it plays. Started from the app, while it's on the screen, as
     * Android 12 and later require; an app without `backgroundAudio` has
     * none.
     */
    private fun startService() {
        val service = serviceClass ?: return
        if (serviceRunning || session == null) return
        try {
            appContext.startService(Intent(appContext, service))
            serviceRunning = true
        } catch (_: IllegalStateException) {
            // The app is in the background, where Android 8 and later won't
            // start a service: the track plays while the app keeps running.
        }
    }

    /** Lets go of the track, its notification and the service. */
    private fun release() {
        hasFailed = false
        main.removeCallbacks(tick)
        exo?.stop()
        exo?.clearMediaItems()
        session?.release()
        session = null
        Companion.session = null
        // Always, not only while serviceRunning says so: an instance's
        // onDestroy can clear the flag after a newer start, and stopping a
        // service that isn't running does nothing.
        serviceClass?.let { appContext.stopService(Intent(appContext, it)) }
        serviceRunning = false
    }

    private fun enteredBackground() {
        inBackground = true
        if (serviceClass != null) return
        val player = exo ?: return
        if (!player.playWhenReady) return
        player.pause()
    }

    private fun changed() {
        if (state() != lastState) sendStatus()
    }

    /** The track couldn't load, or play on. */
    private fun failed(error: PlaybackException) {
        hasFailed = true
        val failure = failureOf(error)
        pendingLoad?.let {
            pendingLoad = null
            it.invoke(failure)
            return
        }
        failure.putString("type", "error")
        failure.putInt("track", trackId)
        send(failure)
    }

    // Status

    private fun state(): String {
        val player = exo ?: return "paused"
        return when {
            player.playbackState == Player.STATE_ENDED -> "ended"
            player.isPlaying -> "playing"
            player.playbackState == Player.STATE_BUFFERING -> "loading"
            player.playbackState == Player.STATE_IDLE -> "loading"
            else -> "paused"
        }
    }

    private fun status(): JavaOnlyMap {
        val player = exo
        val state = state()
        lastState = state
        seq += 1
        val duration = player?.duration ?: C.TIME_UNSET
        return JavaOnlyMap().apply {
            putInt("track", trackId)
            putInt("seq", seq)
            putString("state", state)
            putDouble("position", (player?.currentPosition ?: 0L).coerceAtLeast(0L) / 1000.0)
            putDouble("duration", if (duration == C.TIME_UNSET) 0.0 else duration / 1000.0)
        }
    }

    /** What play, pause and seek answer: the status, except once the track failed or with nothing loaded. */
    private fun answer(): JavaOnlyMap =
        if (hasFailed || (exo?.mediaItemCount ?: 0) == 0) JavaOnlyMap()
        else JavaOnlyMap().apply { putMap("status", status()) }

    private fun sendStatus() {
        if (hasFailed || pendingLoad != null || (exo?.mediaItemCount ?: 0) == 0) return
        send(status().apply { putString("type", "status") })
    }

    private fun send(payload: JavaOnlyMap) {
        if (destroyed) return
        mLynxContext.sendGlobalEvent(EVENT, JavaOnlyArray().apply { pushMap(payload) })
    }

    /** The track's title, artist, album and artwork, which the notification shows. */
    private fun metadata(options: ReadableMap): MediaMetadata = MediaMetadata.Builder()
        .setTitle(options.getString("title", ""))
        .apply {
            options.getString("artist", null)?.let { setArtist(it) }
            options.getString("album", null)?.let { setAlbumTitle(it) }
            options.getString("artwork", null)?.let(::resolve)?.let { setArtworkUri(it) }
        }
        .build()

    /**
     * The player the session controls: ExoPlayer, except for the commands
     * the app takes, which go to it instead, and next and previous, which
     * show only while it takes them (ExoPlayer offers "previous" for one
     * track, as a restart, and never "next").
     */
    private inner class RemotePlayer(player: ExoPlayer) : ForwardingPlayer(player) {
        private val listeners = mutableMapOf<Player.Listener, Player.Listener>()

        override fun play() {
            if (!takenBy("play")) startPlaying()
        }

        override fun pause() {
            if (!takenBy("pause")) wrappedPlayer.pause()
        }

        override fun setPlayWhenReady(playWhenReady: Boolean) {
            if (playWhenReady) play() else pause()
        }

        override fun seekTo(positionMs: Long) {
            if (!takenBy("seek", positionMs)) wrappedPlayer.seekTo(positionMs)
        }

        override fun seekTo(mediaItemIndex: Int, positionMs: Long) {
            if (!takenBy("seek", positionMs)) wrappedPlayer.seekTo(mediaItemIndex, positionMs)
        }

        override fun seekToNext() {
            takenBy("next")
        }

        override fun seekToNextMediaItem() {
            takenBy("next")
        }

        override fun seekToPrevious() {
            takenBy("previous")
        }

        override fun seekToPreviousMediaItem() {
            takenBy("previous")
        }

        override fun getAvailableCommands(): Player.Commands = adjusted(super.getAvailableCommands())

        override fun isCommandAvailable(command: Int): Boolean = availableCommands.contains(command)

        // The session hears ExoPlayer's commands changing through its
        // listener, so each one hears them adjusted too.
        override fun addListener(listener: Player.Listener) {
            val adjusting = object : Player.Listener by listener {
                override fun onAvailableCommandsChanged(availableCommands: Player.Commands) =
                    listener.onAvailableCommandsChanged(adjusted(availableCommands))
            }
            listeners[listener] = adjusting
            super.addListener(adjusting)
        }

        override fun removeListener(listener: Player.Listener) {
            listeners.remove(listener)?.let { super.removeListener(it) }
        }

        /** Tells the session the app took or let go of next or previous. */
        fun commandsChanged() {
            val commands = availableCommands
            for (listener in listeners.keys.toList()) listener.onAvailableCommandsChanged(commands)
        }

        private fun adjusted(commands: Player.Commands): Player.Commands =
            commands.buildUpon().apply {
                for ((name, both) in listOf("next" to NEXT_COMMANDS, "previous" to PREVIOUS_COMMANDS)) {
                    if (name in taken) addAll(*both) else removeAll(*both)
                }
            }.build()

        /** Sends a command the app takes to it; false when it doesn't take it. */
        private fun takenBy(command: String, positionMs: Long = wrappedPlayer.currentPosition): Boolean {
            if (command !in taken) return false
            send(
                JavaOnlyMap().apply {
                    putString("type", "remote")
                    putString("command", command)
                    putDouble("position", positionMs.coerceAtLeast(0L) / 1000.0)
                },
            )
            return true
        }
    }

    /**
     * The artwork's loader: a file the app bundles (`asset:///`) or a
     * recording's (`file://`) from the disk, which Media3's own loader only
     * fetches over http(s), and the rest through it.
     */
    private class ArtworkLoader(private val context: Context) : BitmapLoader {
        private val web = SimpleBitmapLoader()
        // Every session's loader shares one thread (ARTWORK_EXECUTOR): one of
        // its own would outlive the session it was made for.
        private val executor = ARTWORK_EXECUTOR

        override fun decodeBitmap(data: ByteArray): ListenableFuture<Bitmap> = web.decodeBitmap(data)

        override fun loadBitmap(uri: Uri): ListenableFuture<Bitmap> = when (uri.scheme) {
            "asset" -> executor.submit<Bitmap> {
                decode(context.assets.open(uri.path.orEmpty().trimStart('/')).use { it.readBytes() })
            }
            "file" -> executor.submit<Bitmap> { decode(File(uri.path.orEmpty()).readBytes()) }
            else -> web.loadBitmap(uri)
        }

        private fun decode(bytes: ByteArray): Bitmap =
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                ?: throw IllegalArgumentException("The artwork isn't an image.")
    }

    /**
     * The track's URI: the dev server's copy in the development build, a
     * file the app bundles (`/static/media/x.mp3`, in the APK's assets), or
     * the URL as it is (`https:`, or `file://`, such as a recording's).
     */
    private fun resolve(url: String): Uri? {
        DevServer.remoteUrl(url)?.let { return Uri.parse(it) }
        BundleAssets.assetPath(url)?.let { return Uri.parse("asset:///$it") }
        val uri = Uri.parse(url)
        return if (uri.scheme.isNullOrEmpty()) null else uri
    }

    /** What went wrong, by ExoPlayer's kind of error. */
    private fun failureOf(error: PlaybackException): JavaOnlyMap {
        val code = when (error.errorCode) {
            // ERROR_CODE_IO_*: the network, an HTTP status, a missing file.
            in 2000..2999 -> "network"
            // ERROR_CODE_PARSING_* and ERROR_CODE_DECODER_* / DECODING_*.
            in 3000..4999 -> "unsupported-format"
            else -> FAILED
        }
        return failure(code, error.message ?: "The track couldn't be played.")
    }

    private fun failure(code: String, message: String) = JavaOnlyMap().apply {
        putString("error", code)
        putString("message", message)
    }

    companion object {
        /** The name the runtime calls it by, and MainActivity registers it with. */
        const val NAME = "AngularLynxAudioPlayer"

        /**
         * The service only an app with angular.json's `backgroundAudio` has,
         * which this module finds by name (Android keeps a service's name,
         * since the manifest declares it).
         */
        const val AUDIO_PLAYBACK_SERVICE = "dev.angularlynx.shell.AudioPlaybackService"

        /** The session the service shows, while a track is loaded. */
        @Volatile
        var session: MediaSession? = null
            private set

        /** Whether the service runs, which it clears when Android stops it. */
        @Volatile
        var serviceRunning = false

        private const val EVENT = "angularLynxAudioPlayer"

        /**
         * The thread bundled and recorded artwork is read on, for every
         * session. A daemon, so it never keeps the process alive.
         */
        private val ARTWORK_EXECUTOR by lazy {
            MoreExecutors.listeningDecorator(
                Executors.newSingleThreadExecutor { task ->
                    Thread(task, "AngularLynxArtwork").apply { isDaemon = true }
                },
            )
        }
        private val NEXT_COMMANDS =
            intArrayOf(Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
        private val PREVIOUS_COMMANDS =
            intArrayOf(Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
        private const val INTERVAL = 250L
        private const val BACKGROUND_INTERVAL = 1000L
        private const val ABORTED = "aborted"
        private const val FAILED = "failed"
    }
}
