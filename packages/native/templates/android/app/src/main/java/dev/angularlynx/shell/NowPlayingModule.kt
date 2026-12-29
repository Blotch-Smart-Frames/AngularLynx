package dev.angularlynx.shell

import android.app.ActivityManager
import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaMetadata
import android.media.session.MediaController
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.os.UserManager
import android.provider.Settings
import android.service.notification.NotificationListenerService
import androidx.activity.ComponentActivity
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.tasm.behavior.LynxContext
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

/**
 * The native module behind the runtime's `LynxNowPlaying`, which calls it as
 * `NativeModules.AngularLynxNowPlaying` (from the background thread, where
 * NativeModules lives). iOS has one by the same name in
 * `AppleMusicModule.swift`.
 *
 * Android tells an app about the other apps' media sessions once the person
 * turns on its notification access, which has no prompt: it's a switch in
 * Settings. [NowPlayingListenerService] is what the switch is for, and reads no
 * notification.
 *
 * - `permission` answers `{ permission }`: `granted`, `denied` (the person
 *   came back from Settings without turning it on), `undetermined`, or
 *   `unsupported` on a phone that never lets an app have it.
 * - `requestPermission` opens the switch in Settings, and answers
 *   `{ permission }` once the person is back in the app. In a page without a
 *   screen, which a background refresh has, it only answers.
 * - `nowPlaying` answers `{ permission, track?, playing?, position?, app? }`,
 *   with what [PlayingSession.choose] picks, and none of it when nothing's on.
 *   A track is `{ id, title, artist?, album?, duration? }`, `app` is
 *   `{ id, name? }`, and times are in seconds.
 * - `artwork` takes `{ id, maxDimension, quality }`, and answers
 *   `{ permission, base64?, width?, height? }`, a JPEG, without one when no app
 *   plays that track any more, or the one that does gives none.
 * - `watch` takes an id and options, and sends [DataWatches]' event after
 *   each change until `unwatch` takes the id.
 *
 * `nowPlaying` and `artwork` answer `{ error, message }` without the access,
 * and don't ask for it.
 *
 * Only an app whose angular.json sets `permissions.nowPlaying` has this
 * module: the generator deletes it, with [PlayingSession], [NowPlayingArtwork]
 * and the lines between `MainActivity.kt`'s `// angular-lynx:now-playing`
 * markers, from the others, whose manifest has no listener either.
 */
class NowPlayingModule(context: LynxContext, param: Any?) : LynxContextModule(context, param) {
    private val appContext: Context = context.applicationContext
    private val manager = appContext.getSystemService(MediaSessionManager::class.java)

    // What the person turns on, which Android asks for with each read.
    private val listener = ComponentName(appContext, NowPlayingListenerService::class.java)

    // The activity Settings opens from, which a background refresh has none of.
    private val activity = param as? ComponentActivity

    // The reads and the watches run here, off the thread Lynx calls from.
    private val thread = HandlerThread(TAG).apply { start() }
    private val handler = Handler(thread.looper)
    private val main = Handler(Looper.getMainLooper())

    // Artwork may come from a server, which the reads shouldn't wait for.
    private val artworkLoader = Executors.newSingleThreadExecutor()

    private val watches by lazy { DataWatches(NAME, mLynxContext, handler, ::follow) }

    // Made as the person is sent to Settings, so the app can tell a refusal
    // from never having asked, also after a restart, when Android can't. Not
    // in a backup, since another phone would be told about this one's.
    private val asked = File(appContext.noBackupFilesDir, "angular-lynx-now-playing-asked")

    // The calls waiting for the person to come back from Settings, and what
    // sees them do so. On the main thread only, as is `closed`.
    private val waiting = mutableListOf<Callback>()
    private var comingBack: DefaultLifecycleObserver? = null
    private var closed = false

    override fun destroy() {
        main.post {
            closed = true
            answerWaiting { failure(FAILED, "The page closed before the person came back.") }
        }
        handler.post {
            watches.clear()
            thread.quitSafely()
        }
        artworkLoader.shutdownNow()
        super.destroy()
    }

    @LynxMethod
    fun permission(callback: Callback) {
        handler.post { callback.invoke(permissionAnswer()) }
    }

    @LynxMethod
    fun requestPermission(callback: Callback) {
        main.post {
            val permission = permissionName()
            if (closed || activity == null || permission == GRANTED || permission == UNSUPPORTED) {
                callback.invoke(permissionAnswer())
                return@post
            }
            waiting += callback
            // A second call while the person is in Settings waits with the first.
            if (comingBack != null) return@post
            val observer = object : DefaultLifecycleObserver {
                // Android tells a new observer about the state the activity is
                // already in, so only a resume after a pause is the person
                // coming back.
                var left = !activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)

                override fun onPause(owner: LifecycleOwner) {
                    left = true
                }

                override fun onResume(owner: LifecycleOwner) {
                    if (left) answerWaiting(::permissionAnswer)
                }
            }
            comingBack = observer
            activity.lifecycle.addObserver(observer)
            if (openSettings(activity)) {
                rememberAsking()
            } else {
                answerWaiting { failure(FAILED, "This phone has no screen to allow notification access on.") }
            }
        }
    }

    @LynxMethod
    fun nowPlaying(callback: Callback) {
        handler.post {
            val playing = try {
                PlayingSession.choose(controllers().mapNotNull(::read))
            } catch (_: SecurityException) {
                return@post callback.invoke(noAccess())
            }
            callback.invoke(
                JavaOnlyMap().apply {
                    putString("permission", GRANTED)
                    if (playing != null) put(playing)
                },
            )
        }
    }

    @LynxMethod
    fun artwork(options: ReadableMap, callback: Callback) {
        val id = options.getString("id")
        val side = options.getInt("maxDimension")
        val quality = options.getDouble("quality")
        handler.post {
            val playing = try {
                controllers().firstOrNull { read(it)?.hasOn(id) == true }
            } catch (_: SecurityException) {
                return@post callback.invoke(noAccess())
            }
            val metadata = playing?.metadata
            try {
                artworkLoader.execute {
                    val jpeg = if (playing != null && metadata != null) {
                        NowPlayingArtwork.read(appContext, playing.packageName, metadata, side, quality)
                    } else {
                        null
                    }
                    callback.invoke(
                        JavaOnlyMap().apply {
                            putString("permission", GRANTED)
                            if (jpeg != null) {
                                putString("base64", jpeg.base64)
                                putInt("width", jpeg.width)
                                putInt("height", jpeg.height)
                            }
                        },
                    )
                }
            } catch (_: RejectedExecutionException) {
                // The page has closed: nobody waits for the answer.
            }
        }
    }

    /**
     * Sends the runtime [DataWatches]' event after another song starts, or one
     * is paused or goes on, until [unwatch] takes the id. The runtime calls it
     * only once the person has turned on the access.
     */
    @LynxMethod
    fun watch(id: Double, options: ReadableMap?) {
        handler.post { watches.add(id.toInt()) }
    }

    @LynxMethod
    fun unwatch(id: Double) {
        handler.post { watches.remove(id.toInt()) }
    }

    /**
     * Follows the media sessions, and calls [changed] when what's on is no
     * longer what it was. [DataWatches] calls it on [handler]'s thread.
     */
    private fun follow(changed: () -> Unit): (() -> Unit)? {
        // Each session with what it last said, which a callback brings: asking
        // for it again would copy its artwork each time.
        var followed = emptyList<Followed>()
        var last: List<Any?>? = null
        val check = {
            val now = PlayingSession.choose(followed.mapNotNull { it.read() })?.summary
            if (now != last) {
                last = now
                changed()
            }
        }
        val unfollow = { followed.forEach { it.controller.unregisterCallback(it) } }
        val followAll = { controllers: List<MediaController> ->
            unfollow()
            followed = controllers.map { Followed(it, check) }
            followed.forEach { it.controller.registerCallback(it, handler) }
        }
        val sessions = MediaSessionManager.OnActiveSessionsChangedListener { controllers ->
            followAll(controllers.orEmpty().filter(::isAnotherApp))
            check()
        }
        return try {
            manager.addOnActiveSessionsChangedListener(sessions, listener, handler)
            followAll(controllers())
            last = PlayingSession.choose(followed.mapNotNull { it.read() })?.summary
            val stop = {
                manager.removeOnActiveSessionsChangedListener(sessions)
                unfollow()
            }
            stop
        } catch (_: SecurityException) {
            manager.removeOnActiveSessionsChangedListener(sessions)
            null
        }
    }

    /** A session [follow] hears from, with what it last said. */
    private inner class Followed(
        val controller: MediaController,
        private val changed: () -> Unit,
    ) : MediaController.Callback() {
        private var metadata = controller.metadata
        private var state = controller.playbackState

        override fun onMetadataChanged(metadata: MediaMetadata?) {
            this.metadata = metadata
            changed()
        }

        override fun onPlaybackStateChanged(state: PlaybackState?) {
            this.state = state
            changed()
        }

        fun read() = read(controller.packageName, metadata, state)
    }

    /**
     * The other apps' sessions, the one that played last first. Throws a
     * SecurityException without the access.
     */
    private fun controllers(): List<MediaController> =
        manager.getActiveSessions(listener).filter(::isAnotherApp)

    /** This app knows what it plays itself, with `LynxAudioPlayer`. */
    private fun isAnotherApp(controller: MediaController) = controller.packageName != appContext.packageName

    private fun read(controller: MediaController) =
        read(controller.packageName, controller.metadata, controller.playbackState)

    /**
     * What a session plays, or null for one that says nothing the app could
     * show, as the phone's own session for the headset's button does.
     */
    private fun read(app: String, metadata: MediaMetadata?, state: PlaybackState?): PlayingSession? {
        if (metadata == null || state == null) return null
        fun text(vararg keys: String) =
            keys.firstNotNullOfOrNull { key -> metadata.getText(key)?.toString()?.takeIf(String::isNotBlank) }
        return PlayingSession(
            app = app,
            title = text(MediaMetadata.METADATA_KEY_TITLE, MediaMetadata.METADATA_KEY_DISPLAY_TITLE) ?: return null,
            artist = text(MediaMetadata.METADATA_KEY_ARTIST, MediaMetadata.METADATA_KEY_ALBUM_ARTIST),
            album = text(MediaMetadata.METADATA_KEY_ALBUM),
            mediaId = text(MediaMetadata.METADATA_KEY_MEDIA_ID),
            duration = metadata.getLong(MediaMetadata.METADATA_KEY_DURATION),
            state = state.state,
            position = state.position,
            positionReadAt = state.lastPositionUpdateTime,
            speed = state.playbackSpeed,
            hasArtwork = NowPlayingArtwork.isIn(metadata),
        )
    }

    private fun JavaOnlyMap.put(playing: PlayingSession) {
        putMap(
            "track",
            JavaOnlyMap().apply {
                putString("id", playing.id)
                putString("title", playing.title)
                playing.artist?.let { putString("artist", it) }
                playing.album?.let { putString("album", it) }
                if (playing.duration > 0) putDouble("duration", playing.duration / 1000.0)
            },
        )
        putBoolean("playing", playing.isPlaying)
        playing.positionAt(SystemClock.elapsedRealtime())?.let { putDouble("position", it / 1000.0) }
        putMap(
            "app",
            JavaOnlyMap().apply {
                putString("id", playing.app)
                nameOf(playing.app)?.let { putString("name", it) }
            },
        )
    }

    /**
     * The name under an app's icon. From Android 11 an app sees only the ones
     * its manifest asks about, which for this one are those that say they play
     * media (`queriesEntries` in the generator).
     */
    private fun nameOf(app: String): String? = try {
        val packages = appContext.packageManager
        packages.getApplicationLabel(packages.getApplicationInfo(app, 0)).toString()
    } catch (_: PackageManager.NameNotFoundException) {
        null
    }

    /** Android's SecurityException, as the runtime reads it. */
    private fun noAccess() =
        failure("permission-denied", "The app has no notification access, which reading what's playing takes.")

    private fun permissionName(): String = when {
        isGranted() -> GRANTED
        !canBeGranted() -> UNSUPPORTED
        asked.exists() -> "denied"
        else -> "undetermined"
    }

    private fun rememberAsking() {
        try {
            asked.createNewFile()
        } catch (_: IOException) {
            // The phone is full: the app hears that it hasn't asked, and can
            // ask again.
        }
    }

    private fun isGranted(): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            appContext.getSystemService(NotificationManager::class.java)
                .isNotificationListenerAccessGranted(listener)
        } else {
            appContext.packageName in NotificationManagerCompat.getEnabledListenerPackages(appContext)
        }

    /**
     * Android gives no app notification access in a work profile, nor, up to
     * Android 10, on a phone with little memory.
     */
    private fun canBeGranted(): Boolean {
        val isLowOnMemory = Build.VERSION.SDK_INT <= Build.VERSION_CODES.Q &&
            appContext.getSystemService(ActivityManager::class.java).isLowRamDevice
        val isInWorkProfile = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
            appContext.getSystemService(UserManager::class.java).isManagedProfile
        return !isLowOnMemory && !isInWorkProfile
    }

    /**
     * Opens the app's own switch, or the list of every app's where Android has
     * no screen for one (before Android 11, and on some phones after).
     */
    private fun openSettings(activity: ComponentActivity): Boolean {
        val screens = buildList {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                add(
                    Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS).putExtra(
                        Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                        listener.flattenToString(),
                    ),
                )
            }
            add(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        }
        return screens.any {
            try {
                activity.startActivity(it)
                true
            } catch (_: ActivityNotFoundException) {
                false
            }
        }
    }

    private fun answerWaiting(answer: () -> JavaOnlyMap) {
        comingBack?.let { activity?.lifecycle?.removeObserver(it) }
        comingBack = null
        val calls = waiting.toList()
        waiting.clear()
        // Each its own, since the bridge may take a map apart as it reads it.
        calls.forEach { it.invoke(answer()) }
    }

    private fun permissionAnswer() = JavaOnlyMap().apply { putString("permission", permissionName()) }

    private fun failure(code: String, message: String) = JavaOnlyMap().apply {
        putString("error", code)
        putString("message", message)
    }

    companion object {
        /** The name the runtime calls it by, and MainActivity registers it with. */
        const val NAME = "AngularLynxNowPlaying"
        private const val TAG = "AngularLynxNowPlaying"
        private const val GRANTED = "granted"
        private const val UNSUPPORTED = "unsupported"
        private const val FAILED = "failed"
    }
}

/**
 * What the person turns on in Settings for [NowPlayingModule]. Android tells an
 * app about the other apps' media sessions only once it has a notification
 * listener they allowed, whether or not it runs.
 *
 * It reads no notification, and has no code that could. From Android 14 the
 * manifest's `default_autobind_listenerservice` keeps Android from ever
 * starting it, and from Android 12 `disabled_filter_types` takes every kind of
 * notification from it for good. Android starts it on older phones, so there it
 * leaves as soon as it's connected.
 */
class NowPlayingListenerService : NotificationListenerService() {
    override fun onListenerConnected() = requestUnbind()
}
