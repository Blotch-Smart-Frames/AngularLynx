package dev.angularlynx.shell

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import kotlin.math.roundToInt

/**
 * Live activities as Android shows them: notifications that stay. Android 16
 * promotes one to a Live Update, which has a place of its own above the others
 * and in the status bar, when the app asks and the person hasn't turned that
 * off. Older versions leave out what they don't know.
 */
internal class LiveActivityNotifications(private val context: Context) : ActivityShade {
    private val manager = NotificationManagerCompat.from(context)

    /** By their IDs. Made before the first notification goes to one. */
    private val channels by lazy { Notifications.createChannels(context).associateBy { it.id } }

    override fun show(activity: LiveActivity, timeout: Long) = post(activity, timeout) {
        goesOn().setDeleteIntent(removed(activity.id))
    }

    override fun showEnded(activity: LiveActivity, timeout: Long) = post(activity, timeout) {
        setAutoCancel(true)
    }

    override fun remove(id: String) = manager.cancel(id, NOTIFICATION_ID)

    override fun shown(): Set<String> =
        manager.activeNotifications.filter { it.id == NOTIFICATION_ID }.mapNotNull { it.tag }.toSet()

    /** Android drops a notification past its limit without a word. */
    fun isFull(): Boolean = manager.activeNotifications.size >= MOST_NOTIFICATIONS

    /**
     * Whether Android would show one of the kinds as a Live Update now: from
     * 16, unless the person turned that off or minimized the channel of each.
     * Android answers for the app and for a notification separately, and
     * promotes only with a yes to both. What it accepts of a notification isn't
     * the same in every version, so this asks about one of these too.
     */
    fun isPromoted(): Boolean = manager.canPostPromotedNotifications() && isPromotable &&
        AngularLynxLiveActivities.channels.keys.any { importance(it) > NotificationManagerCompat.IMPORTANCE_MIN }

    /** What Android says of one made as [show] makes them. Nobody sees it. */
    private val isPromotable by lazy {
        val sample = LiveActivity(id = "", kind = "", route = null, startedAt = 0, content = """{"title":"-"}""")
        NotificationCompat.hasPromotableCharacteristics(draw(sample, channels.values.first()).goesOn().build())
    }

    /** Whether the person left the channel of this kind on. */
    fun isOn(kind: String): Boolean = importance(kind) != NotificationManagerCompat.IMPORTANCE_NONE

    /** What the person made of the importance angular.json gives a kind's channel. */
    private fun importance(kind: String): Int {
        val channel = channels[AngularLynxLiveActivities.channels[kind]] ?: return NotificationManagerCompat.IMPORTANCE_NONE
        // Android 7 has no channels to change.
        return manager.getNotificationChannelCompat(channel.id)?.importance ?: channel.androidImportance
    }

    /**
     * Android shows nothing from an app that may not post, so it isn't an
     * error here: the module says so once the app starts one.
     */
    @SuppressLint("MissingPermission")
    private fun post(activity: LiveActivity, timeout: Long, more: NotificationCompat.Builder.() -> Unit) {
        // An app that was updated may have no such kind any longer.
        val channel = channels[AngularLynxLiveActivities.channels[activity.kind]] ?: return
        if (!Notifications.canPost(context)) return
        val notification = draw(activity, channel).setTimeoutAfter(timeout).apply(more).build()
        try {
            manager.notify(activity.id, NOTIFICATION_ID, notification)
        } catch (error: SecurityException) {
            // The person took the permission back between the check and here.
            Log.w("AngularLynx", "Android refused a live activity", error)
        }
    }

    private fun draw(activity: LiveActivity, channel: Notifications.Channel): NotificationCompat.Builder {
        val content = LiveActivityContent.read(activity.content)
        val builder = NotificationCompat.Builder(context, channel.id)
            .setSmallIcon(R.drawable.ic_angular_lynx_notification)
            .setContentTitle(content.title)
            .setContentText(content.text)
            .setShortCriticalText(content.shortText)
            .setContentIntent(tap(activity))
            // The first one makes the channel's sound, and no change to it does.
            .setOnlyAlertOnce(true)
            .setPriority(channel.priority)
            .setShowWhen(false)
        if (content.endsAt != null && content.endsAt > System.currentTimeMillis()) {
            builder.setShowWhen(true).setWhen(content.endsAt).setUsesChronometer(true).setChronometerCountDown(true)
        }
        if (content.progress != null) {
            builder.setStyle(
                NotificationCompat.ProgressStyle()
                    .addProgressSegment(NotificationCompat.ProgressStyle.Segment(PROGRESS_STEPS))
                    .setProgress((content.progress * PROGRESS_STEPS).roundToInt()),
            )
        } else if (content.text != null) {
            builder.setStyle(NotificationCompat.BigTextStyle().bigText(content.text))
        }
        return builder
    }

    /** What Android asks of a notification before it promotes it. */
    private fun NotificationCompat.Builder.goesOn() = setOngoing(true).setRequestPromotedOngoing(true)

    /**
     * A tap opens the activity's route, or the app where it was. Android tells
     * two intents apart by their addresses and not by their extras, so each has
     * its own.
     */
    private fun tap(activity: LiveActivity): PendingIntent {
        val intent = if (activity.route == null) {
            // As the launcher starts the app, which brings the open one to the front.
            Intent(context, MainActivity::class.java)
                .setAction(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
        } else {
            RouteTap.put(PrivateStart.intent(context).setData(address(activity.id)), activity.route)
        }
        return PendingIntent.getActivity(context, 0, intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), FLAGS)
    }

    private fun removed(id: String): PendingIntent {
        val intent = Intent(context, LiveActivityReceiver::class.java).setData(address(id))
        return PendingIntent.getBroadcast(context, 0, intent, FLAGS)
    }

    private fun address(id: String) = Uri.fromParts("angularlynx-live-activity", id, null)

    private companion object {
        /** Beside its tag, the activity's ID, and not LynxNotifications' own. */
        const val NOTIFICATION_ID = 0x4E08
        const val FLAGS = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        const val PROGRESS_STEPS = 1000

        /** What Android's source allows an app. Its docs don't say. */
        const val MOST_NOTIFICATIONS = 50
    }
}
