package dev.angularlynx.shell

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONException
import org.json.JSONObject
import java.util.Calendar
import java.util.UUID

/**
 * The notifications `LynxNotifications.schedule()` sets, kept here so they
 * outlive the app: each is saved in the app's own preferences and set as an
 * alarm, whose broadcast [NotificationAlarmReceiver] hears, which posts it.
 * Android may start the app's process for that, without MainActivity or the
 * Angular app, so none of this needs either.
 *
 * The alarms are inexact (`setAndAllowWhileIdle`), which needs no
 * permission: Android 14 denies exact alarms by default, and Google Play
 * lets only alarm and calendar apps declare `USE_EXACT_ALARM`. A
 * notification may come late while the phone dozes, as Android batches
 * alarms then. A restart clears every alarm, so
 * [NotificationRestoreReceiver] sets them again.
 *
 * Each notification is saved as JSON: `{ id, title, body?, channel?,
 * route?, data?, at }` for one at a time (milliseconds since 1970), or with
 * `hour` and `minute` in place of `at` for one every day at that local time.
 * `data` is the app's JSON, which goes back to it untouched when the person
 * taps. Each also has a `revision`, new each time it's scheduled, which its
 * alarm carries: an alarm for a notification the app has since scheduled
 * again with its id, which was already on its way, posts nothing.
 *
 * The module's thread schedules and cancels while the receivers fire on
 * the UI thread, so each of those runs whole under one lock: a firing
 * can't remove a notification scheduled again meanwhile, nor post one
 * after `cancel()` has returned.
 *
 * Only an app whose angular.json sets `permissions.notifications` has this
 * file, with [NotificationsModule] and the receivers in its manifest.
 */
internal object Notifications {
    private const val TAG = "AngularLynxNotifications"
    private const val PREFERENCES = "angular_lynx_notifications"

    /** Each notification's key in [PREFERENCES]: this, then its id. */
    private const val KEY_PREFIX = "notification:"

    /** NotificationsModule's [SavedAnswer]: whether the person has answered the permission prompt. */
    const val ANSWERED = "answered"
    const val EARLIER_ASKED = "asked"

    /** What MainActivity's intent for a tapped notification carries. */
    const val TAP_ACTION = "dev.angularlynx.shell.NOTIFICATION_TAP"
    const val EXTRA_ID = "angularLynxNotificationId"
    const val EXTRA_ROUTE = "angularLynxNotificationRoute"
    const val EXTRA_DATA = "angularLynxNotificationData"
    // angular-lynx:push-notifications
    /** Marks the tap on a push [show] posted (PushModule). */
    const val EXTRA_PUSH = "angularLynxNotificationPush"
    // /angular-lynx:push-notifications

    /** The revision of the notification an alarm is for. */
    const val EXTRA_REVISION = "angularLynxNotificationRevision"

    private val lock = Any()

    fun preferences(context: Context): SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

    /**
     * Saves [notification] in place of any with its id, and sets its alarm,
     * or posts it now when its time has come.
     *
     * @throws IllegalStateException when Android refuses the alarm, as it
     * does past its limit on an app's alarms (500 from Android 12). Nothing
     * stays saved then, so no alarm finds it later.
     */
    fun schedule(context: Context, notification: JSONObject) = synchronized(lock) {
        val id = notification.getString("id")
        notification.put("revision", UUID.randomUUID().toString())
        preferences(context).edit().putString(KEY_PREFIX + id, notification.toString()).apply()
        // The one it replaces may be on screen: the person sees the new one
        // in its place.
        NotificationManagerCompat.from(context).cancel(id, NOTIFICATION_ID)
        try {
            arm(context, notification)
        } catch (error: IllegalStateException) {
            preferences(context).edit().remove(KEY_PREFIX + id).apply()
            throw error
        }
    }

    /** Takes the notification [id] off: its alarm, and the shade if it's there. */
    fun cancel(context: Context, id: String) = synchronized(lock) {
        preferences(context).edit().remove(KEY_PREFIX + id).apply()
        alarmIntent(context, id, PendingIntent.FLAG_NO_CREATE, null)?.let {
            context.getSystemService(AlarmManager::class.java)?.cancel(it)
            it.cancel()
        }
        NotificationManagerCompat.from(context).cancel(id, NOTIFICATION_ID)
    }

    /**
     * Posts the notification [id], whose alarm went off, and sets the next
     * one for a notification that repeats. One that doesn't is done with.
     * An alarm for another [revision] than the saved one's posts nothing:
     * the notification was scheduled again, and its own alarm stands. An
     * alarm without one, set before revisions, posts only a notification
     * saved without one too, so it can't post a replacement early.
     */
    fun fire(context: Context, id: String, revision: String?) = synchronized(lock) {
        val notification = saved(context, id) ?: return@synchronized
        if (notification.optString("revision") != (revision ?: "")) return@synchronized
        post(context, notification)
        if (notification.has("hour")) {
            arm(context, notification)
        } else {
            preferences(context).edit().remove(KEY_PREFIX + id).apply()
        }
    }

    /**
     * Sets every saved notification's alarm again, after a restart or
     * anything else that cleared them. One whose time passed meanwhile, as
     * the phone was off, is posted now: late, rather than never.
     */
    fun restore(context: Context) = synchronized(lock) {
        val all = preferences(context).all
        for ((key, value) in all) {
            if (!key.startsWith(KEY_PREFIX) || value !is String) continue
            val notification = try {
                JSONObject(value)
            } catch (error: JSONException) {
                Log.w(TAG, "Dropping a notification that can't be read", error)
                preferences(context).edit().remove(key).apply()
                continue
            }
            // One Android refuses, past its limit on an app's alarms, mustn't
            // keep the rest from being set.
            try {
                arm(context, notification)
            } catch (error: IllegalStateException) {
                Log.w(TAG, "Android refused the alarm of $key", error)
            }
        }
    }

    private fun saved(context: Context, id: String): JSONObject? {
        val json = preferences(context).getString(KEY_PREFIX + id, null) ?: return null
        return try {
            JSONObject(json)
        } catch (error: JSONException) {
            Log.w(TAG, "The notification $id can't be read", error)
            null
        }
    }

    /**
     * Sets [notification]'s alarm for its next time, or, for one whose time
     * has come, posts it straight away.
     */
    private fun arm(context: Context, notification: JSONObject) {
        val id = notification.getString("id")
        val revision = notification.optString("revision").takeIf { it.isNotEmpty() }
        val time = nextTime(notification)
        if (time == null) {
            fire(context, id, revision)
            return
        }
        val alarms = context.getSystemService(AlarmManager::class.java) ?: return
        val intent = alarmIntent(context, id, PendingIntent.FLAG_UPDATE_CURRENT, revision) ?: return
        // Inexact, and allowed to wake the phone from Doze now and then: see
        // the object's comment.
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, time, intent)
    }

    /**
     * When [notification] next goes off, in milliseconds since 1970, or null
     * for one at a time that has come.
     */
    private fun nextTime(notification: JSONObject): Long? {
        val now = System.currentTimeMillis()
        if (!notification.has("hour")) {
            val at = notification.optLong("at", now)
            return if (at > now) at else null
        }
        // The next time the phone's clock shows hour:minute: today's, or
        // tomorrow's once today's has passed. Read in the phone's time zone
        // each time, so a trip abroad keeps it at 9:00 there.
        val next = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, notification.optInt("hour"))
            set(Calendar.MINUTE, notification.optInt("minute"))
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }
        if (next.timeInMillis <= now) next.add(Calendar.DAY_OF_YEAR, 1)
        return next.timeInMillis
    }

    /**
     * The broadcast the alarm of notification [id] sends. Its id is in the
     * intent's data, which makes each notification's intent its own (Android
     * tells pending intents apart by their data, not their extras) and lets
     * [cancel] find it again. Explicit, so only this app's receiver gets it.
     * Its [revision] is an extra, which `FLAG_UPDATE_CURRENT` replaces.
     */
    private fun alarmIntent(context: Context, id: String, flags: Int, revision: String?): PendingIntent? {
        val intent = Intent(context, NotificationAlarmReceiver::class.java)
            .setData(Uri.parse("angularlynx-notification://alarm/${Uri.encode(id)}"))
        revision?.let { intent.putExtra(EXTRA_REVISION, it) }
        return PendingIntent.getBroadcast(context, 0, intent, flags or PendingIntent.FLAG_IMMUTABLE)
    }

    /**
     * What tapping [notification] opens: MainActivity, by the name only the
     * app can use ([PrivateStart]), with what the runtime's `taps` emits. The
     * id is in the data, as for [alarmIntent], so each notification keeps its
     * own route.
     */
    private fun tapIntent(context: Context, notification: JSONObject): PendingIntent {
        val id = notification.getString("id")
        val intent = PrivateStart.intent(context)
            .setAction(TAP_ACTION)
            .setData(Uri.parse("angularlynx-notification://tap/${Uri.encode(id)}"))
            // Started from outside any of the app's activities.
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(EXTRA_ID, id)
        notification.optString("route").takeIf { it.isNotEmpty() }?.let { intent.putExtra(EXTRA_ROUTE, it) }
        notification.optString("data").takeIf { it.isNotEmpty() }?.let { intent.putExtra(EXTRA_DATA, it) }
        // angular-lynx:push-notifications
        if (notification.optBoolean("push")) intent.putExtra(EXTRA_PUSH, true)
        // /angular-lynx:push-notifications
        return PendingIntent.getActivity(
            context,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /**
     * Shows [notification] in the shade, on its channel. Android 13 and later
     * show nothing from an app without `POST_NOTIFICATIONS`, and every
     * version nothing from one whose notifications the person turned off, so
     * it isn't posted then. Lint can't follow that check into [canPost],
     * hence the suppression.
     */
    @SuppressLint("MissingPermission")
    private fun post(context: Context, notification: JSONObject) {
        val manager = NotificationManagerCompat.from(context)
        if (!canPost(context)) return
        val channels = createChannels(context)
        val channelId = notification.optString("channel").takeIf { it.isNotEmpty() }
        val channel = channels.firstOrNull { it.id == channelId } ?: channels.first()
        val body = notification.optString("body").takeIf { it.isNotEmpty() }
        val builder = NotificationCompat.Builder(context, channel.id)
            .setSmallIcon(R.drawable.ic_angular_lynx_notification)
            .setContentTitle(notification.optString("title"))
            .setContentIntent(tapIntent(context, notification))
            .setAutoCancel(true)
            // Android 7, which has no channels, takes the importance from
            // each notification instead.
            .setPriority(channel.priority)
        if (body != null) {
            builder.setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body))
        }
        try {
            manager.notify(notification.getString("id"), NOTIFICATION_ID, builder.build())
        } catch (error: SecurityException) {
            // The person took the permission back between the check and here.
            Log.w(TAG, "Android refused the notification", error)
        }
    }

    // angular-lynx:push-notifications
    /**
     * Shows a push that arrived while the app was running, as [post] shows
     * the app's own, with `push` set so its tap reaches
     * `LynxPushNotifications` (PushMessagingService).
     */
    fun show(context: Context, notification: JSONObject) = post(context, notification)
    // /angular-lynx:push-notifications

    /** Whether Android shows this app's notifications. */
    fun canPost(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    /**
     * Whether the person lets the app post: `granted`, `denied`, or
     * `undetermined` when they haven't said, by whether they [answered].
     */
    fun permission(context: Context, answered: SavedAnswer): String = when {
        canPost(context) -> "granted"
        // Before Android 13 only Settings turns them off.
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU -> "denied"
        // Android 13 and later turn them off when the person refuses, or in
        // Settings once they'd allowed them.
        answered.get() ||
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        -> "denied"
        else -> "undetermined"
    }

    /** One of angular.json's `notifications.channels`. */
    class Channel(val id: String, val name: String, val importance: String, val description: String?) {
        val androidImportance: Int
            get() = when (importance) {
                "min" -> NotificationManagerCompat.IMPORTANCE_MIN
                "low" -> NotificationManagerCompat.IMPORTANCE_LOW
                "high" -> NotificationManagerCompat.IMPORTANCE_HIGH
                else -> NotificationManagerCompat.IMPORTANCE_DEFAULT
            }

        val priority: Int
            get() = when (importance) {
                "min" -> NotificationCompat.PRIORITY_MIN
                "low" -> NotificationCompat.PRIORITY_LOW
                "high" -> NotificationCompat.PRIORITY_HIGH
                else -> NotificationCompat.PRIORITY_DEFAULT
            }
    }

    /**
     * angular.json's channels, from the resources the generator writes
     * (`res/values/notification_channels.xml`), first the one a notification
     * without a channel goes to.
     */
    fun channels(context: Context): List<Channel> {
        val resources = context.resources
        val ids = resources.getStringArray(R.array.angular_lynx_notification_channel_ids)
        val names = resources.getStringArray(R.array.angular_lynx_notification_channel_names)
        val levels = resources.getStringArray(R.array.angular_lynx_notification_channel_levels)
        val descriptions = resources.getStringArray(R.array.angular_lynx_notification_channel_descriptions)
        return ids.indices.map { index ->
            Channel(
                ids[index],
                names[index],
                levels[index],
                descriptions[index].takeIf { it.isNotEmpty() },
            )
        }
    }

    /**
     * Makes sure Android has each channel, before anything is posted to it.
     * Creating one again updates its name and description, and leaves what
     * the person chose for it, its importance included, as Android does.
     */
    fun createChannels(context: Context): List<Channel> {
        val channels = channels(context)
        val manager = NotificationManagerCompat.from(context)
        for (channel in channels) {
            manager.createNotificationChannel(
                NotificationChannelCompat.Builder(channel.id, channel.androidImportance)
                    .setName(channel.name)
                    .apply { channel.description?.let { setDescription(it) } }
                    .build(),
            )
        }
        return channels
    }

    /**
     * The id each notification is posted with, beside its tag, which is the
     * app's id for it: a notification is the tag and this together, so the
     * app's ids never meet as numbers would.
     */
    private const val NOTIFICATION_ID = 0x4E07
}

/**
 * Hears a notification's alarm, which [Notifications] set, and posts it.
 * Declared in the manifest and not exported: the alarms are the app's own
 * pending intents.
 */
class NotificationAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.data?.lastPathSegment ?: return
        Notifications.fire(context, id, intent.getStringExtra(Notifications.EXTRA_REVISION))
    }
}

/**
 * Sets the notifications' alarms again when something has cleared them, or
 * moved the times they're for: the phone restarting, the app being
 * updated, and the clock or the time zone changing. Exported, since the
 * system sends these broadcasts, and only the system can: each is
 * protected.
 */
class NotificationRestoreReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            -> Notifications.restore(context)
        }
    }
}
