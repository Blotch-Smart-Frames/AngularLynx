package dev.angularlynx.shell

import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat

/**
 * Keeps `LynxAudioRecorder` recording with the app in the background and the
 * phone locked: a foreground service of the `microphone` type, whose
 * notification shows while it runs. Android gives an app in the background
 * only silence from the microphone, unless a service like this one, started
 * while the app is on the screen, holds it in the foreground.
 *
 * Only an app whose angular.json sets `backgroundRecording` has this file,
 * and a manifest that declares it with `FOREGROUND_SERVICE` and
 * `FOREGROUND_SERVICE_MICROPHONE`: the generator deletes it from every other
 * app, whose Play Console listing then has no foreground service to explain.
 * So [AudioRecorderModule] finds it by name.
 *
 * The module keeps the recorder; this only holds the app in the foreground.
 * The module starts it once a recording records, and stops it as the
 * recording ends or the page closes. When Android refuses it the
 * foreground, it tells the module, which pauses the recording as the app
 * leaves the screen, as it would without the service.
 */
class RecordingService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val notifications = NotificationManagerCompat.from(this)
        // Low importance: shown in the shade without a sound or a heads-up,
        // as a voice recorder's is. The channel's name shows in the app's
        // notification settings.
        notifications.createNotificationChannel(
            NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_LOW)
                .setName(CHANNEL_NAME)
                .build(),
        )
        val title = intent?.getStringExtra(AudioRecorderModule.SERVICE_TITLE)
            ?: applicationInfo.loadLabel(packageManager).toString()
        // Tapping it brings the app back.
        val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
            PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE)
        }
        val notification = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_recording_notification)
            .setContentTitle(title)
            .setContentText(intent?.getStringExtra(AudioRecorderModule.SERVICE_TEXT))
            .setContentIntent(open)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            // Android 12 and later hold a foreground service's notification
            // back for 10 seconds; the person should see at once that the
            // app records them.
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
        try {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification,
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                } else {
                    0
                },
            )
        } catch (error: RuntimeException) {
            // Android 14 refuses a microphone service to an app that has lost
            // RECORD_AUDIO meanwhile, and 12 one started from the background.
            // The recording then pauses as the app leaves the screen, as
            // without the service, rather than recording silence or the
            // exception ending the app.
            Log.w(TAG, "The recording service couldn't go to the foreground", error)
            AudioRecorderModule.foregroundRefused(
                intent?.getIntExtra(AudioRecorderModule.SERVICE_ATTEMPT, 0) ?: 0,
            )
            // Only if no later start has come meanwhile, for a recording
            // that may hold the foreground.
            stopSelf(startId)
        }
        // Not restarted on its own: the page that held the recording has
        // gone with the process.
        return START_NOT_STICKY
    }

    companion object {
        private const val TAG = "AngularLynxAudioRecorder"
        private const val CHANNEL = "angular_lynx_recording"

        // Android shows a channel's name only in the app's notification
        // settings, and a service can't know the app's language there
        // before the app says, so it's the plain word.
        private const val CHANNEL_NAME = "Recording"

        private const val NOTIFICATION_ID = 0x4EC0
    }
}
