package dev.angularlynx.shell

import android.content.Intent
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

/**
 * Keeps `LynxAudioPlayer` playing with the app in the background and the
 * phone locked: a Media3 `MediaSessionService`, which shows the session of
 * [AudioPlayerModule] in a media notification (and so on the lock screen and
 * in Quick Settings' media controls) and goes to the foreground, of the
 * `mediaPlayback` type, while it plays.
 *
 * Only an app whose angular.json sets `backgroundAudio` has this file, and
 * a manifest that declares it with `FOREGROUND_SERVICE`,
 * `FOREGROUND_SERVICE_MEDIA_PLAYBACK` and `WAKE_LOCK`: the generator deletes
 * it from every other app, whose Play Console listing then has no
 * foreground service to explain. So [AudioPlayerModule] finds it by name.
 *
 * The module owns the player and the session, which live as long as the
 * page: it starts this service when the track first plays, and stops it
 * when the app stops the track or the page closes.
 */
class AudioPlaybackService : MediaSessionService() {
    override fun onCreate() {
        super.onCreate()
        val session = AudioPlayerModule.session
        // Android restarted the service on its own, after the page that
        // played closed: there's nothing to show.
        if (session == null) {
            stopSelf()
            return
        }
        addSession(session)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? =
        AudioPlayerModule.session

    // The module starts the service again for the session of each new track
    // after a stop(). An instance Android hasn't destroyed yet still holds
    // the released one, so it takes the current session here too, not only
    // in onCreate.
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        AudioPlayerModule.session?.let { if (!isSessionAdded(it)) addSession(it) }
        return super.onStartCommand(intent, flags, startId)
    }

    override fun onDestroy() {
        AudioPlayerModule.serviceRunning = false
        super.onDestroy()
    }
}
