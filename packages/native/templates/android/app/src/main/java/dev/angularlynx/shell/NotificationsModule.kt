package dev.angularlynx.shell

import android.Manifest
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import com.lynx.jsbridge.LynxMethod
import com.lynx.jsbridge.LynxModule
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.react.bridge.ReadableType
import org.json.JSONObject

/**
 * The native module behind the runtime's `LynxNotifications`, which calls it
 * as `NativeModules.AngularLynxNotifications` (from the background thread,
 * where NativeModules lives). MainActivity registers it with its
 * [PermissionHost] as the param. iOS's shell has one of the same name.
 *
 * - `permission` answers `{ permission }` without asking: `granted`,
 *   `denied` (the person refused when this module asked, or turned the app's
 *   notifications off in Settings) or `undetermined`. Before Android 13 an
 *   app may post without asking, so it's `granted` unless they're off.
 * - `requestPermission` asks for `POST_NOTIFICATIONS` through MainActivity's
 *   prompt, on Android 13 and later and only while it's `undetermined`, and
 *   answers `{ permission }` once the person has chosen.
 * - `schedule` takes `{ id, title, body?, channel?, route?, data?, at }` or
 *   the same with `hour` and `minute` for one every day, asks first while
 *   it's `undetermined`, hands it to [Notifications], and answers
 *   `{ permission }`.
 * - `cancel` takes `{ id }` and answers `{}`.
 * - `setBadgeCount` answers `{ error: "unsupported" }`: Android's launchers
 *   draw their own dot from the notifications in the shade.
 * - `take` answers `{ taps }`: each notification the person tapped since the
 *   last call, as `{ id, route?, data? }`.
 *
 * Each answers `{ error, message }` instead when it can't:
 * `permission-denied`, `unsupported` or `failed`.
 *
 * A tap may start the app, so MainActivity can't hand it straight to the
 * Angular app: it leaves it here ([tapped]), and the runtime takes it when
 * it's ready, at startup and again each time it hears the
 * `angularLynxNotificationTap` global event, as shortcuts are taken.
 *
 * Only an app whose angular.json sets `permissions.notifications` declares
 * `POST_NOTIFICATIONS` and has this module: the generator deletes it, and
 * the lines between `MainActivity.kt`'s `// angular-lynx:notifications`
 * markers, from the others.
 */
class NotificationsModule(context: Context, param: Any?) : LynxModule(context, param) {
    private val appContext: Context = context.applicationContext

    // Every field below is read and written on this one thread, which the
    // methods (called from Lynx's JavaScript thread) and the prompt's answer
    // post to, so nothing needs a lock. The preferences and alarms are
    // written here too, off the UI.
    private val thread = HandlerThread(TAG).apply { start() }
    private val handler = Handler(thread.looper)

    // The activity's permission prompt runs on the UI thread.
    private val main = Handler(Looper.getMainLooper())

    private enum class Answer { ANSWERED, BUSY, CLOSED, CANCELED }

    // Who's waiting for the prompt this module has open, so a second call
    // joins it instead of opening another.
    private val askers = mutableListOf<(Answer) -> Unit>()

    // Set once Lynx lets the module go (a reload), so a prompt posted to the
    // UI thread before then isn't opened after: its answer would reach a
    // thread that has quit. Its askers are answered CLOSED by destroy().
    @Volatile private var closed = false

    init {
        // Before anything is posted, and so the person finds the channels in
        // Settings as soon as the app has run.
        handler.post { Notifications.createChannels(appContext) }
    }

    override fun destroy() {
        closed = true
        handler.post {
            answerAll(Answer.CLOSED)
            thread.quitSafely()
        }
        super.destroy()
    }

    @LynxMethod
    fun permission(callback: Callback) {
        handler.post { callback.invoke(permissionAnswer()) }
    }

    @LynxMethod
    fun requestPermission(callback: Callback) {
        handler.post {
            whenAnswered { answer -> callback.invoke(answerFor(answer) ?: permissionAnswer()) }
        }
    }

    @LynxMethod
    fun schedule(notification: ReadableMap, callback: Callback) {
        handler.post {
            val saved = try {
                toJson(notification)
            } catch (error: IllegalArgumentException) {
                callback.invoke(failure(FAILED, error.message ?: "The notification isn't one Android can post."))
                return@post
            }
            whenAnswered { answer ->
                answerFor(answer)?.let { return@whenAnswered callback.invoke(it) }
                if (permissionName() != GRANTED) {
                    return@whenAnswered callback.invoke(
                        failure(DENIED_CODE, "The person didn't allow the app to post notifications."),
                    )
                }
                try {
                    Notifications.schedule(appContext, saved)
                } catch (error: IllegalStateException) {
                    // Android's limit on an app's alarms: answered, rather
                    // than ending the app's process from this thread.
                    return@whenAnswered callback.invoke(failure(FAILED, ALARM_LIMIT))
                }
                callback.invoke(permissionAnswer())
            }
        }
    }

    @LynxMethod
    fun cancel(options: ReadableMap, callback: Callback) {
        handler.post {
            options.text("id")?.let { Notifications.cancel(appContext, it) }
            callback.invoke(JavaOnlyMap())
        }
    }

    @LynxMethod
    fun setBadgeCount(options: ReadableMap?, callback: Callback) {
        callback.invoke(
            failure(
                "unsupported",
                "Android has no badge count: its launchers draw a dot from the notifications in the shade.",
            ),
        )
    }

    @LynxMethod
    fun take(callback: Callback) {
        val taps = JavaOnlyArray()
        for (tap in takeTaps()) {
            taps.pushMap(JavaOnlyMap.from(tap))
        }
        callback.invoke(JavaOnlyMap.from(mapOf("taps" to taps)))
    }

    /**
     * The notification as [Notifications] saves it, checked: the runtime
     * checks it first, so a failure here is a bug.
     */
    private fun toJson(notification: ReadableMap): JSONObject {
        val id = notification.text("id")
        val title = notification.text("title")
        require(!id.isNullOrEmpty()) { "A notification needs an id." }
        require(!title.isNullOrEmpty()) { "A notification needs a title." }
        val channel = notification.text("channel")
        // A channel angular.json doesn't list would post nothing: Android
        // drops a notification for a channel it hasn't been told of.
        require(channel == null || Notifications.channels(appContext).any { it.id == channel }) {
            "There's no channel \"$channel\" in angular.json's notifications.channels."
        }
        return JSONObject().apply {
            put("id", id)
            put("title", title)
            notification.text("body")?.let { put("body", it) }
            channel?.let { put("channel", it) }
            notification.text("route")?.let { put("route", it) }
            notification.text("data")?.let { put("data", it) }
            val hour = notification.number("hour")
            if (hour != null) {
                put("hour", hour.toInt())
                put("minute", notification.number("minute")?.toInt() ?: 0)
            } else {
                put("at", notification.number("at")?.toLong() ?: System.currentTimeMillis())
            }
        }
    }

    private fun permissionName(): String = when {
        Notifications.canPost(appContext) -> GRANTED
        // Before Android 13 only Settings turns them off.
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU -> "denied"
        // Android 13 and later turn them off when the person refuses, or
        // in Settings once they'd allowed them.
        asked() || appContext.checkSelfPermission(POST_NOTIFICATIONS) == GRANTED_CODE -> "denied"
        else -> "undetermined"
    }

    private fun permissionAnswer() = JavaOnlyMap().apply { putString("permission", permissionName()) }

    /** Null to go on, or what to answer a prompt that couldn't be answered with. */
    private fun answerFor(answer: Answer): JavaOnlyMap? = when (answer) {
        Answer.ANSWERED -> null
        Answer.BUSY -> failure(FAILED, PROMPT_OPEN)
        Answer.CLOSED -> failure(FAILED, PAGE_CLOSED)
        Answer.CANCELED -> failure(FAILED, PROMPT_CANCELED)
    }

    /**
     * Android can't tell an app whether it asked for a permission it doesn't
     * hold, so the module keeps that itself, across launches: once the
     * person has answered, it's `denied` rather than asked again, as on iOS.
     */
    private fun asked(): Boolean = Notifications.preferences(appContext).getBoolean(Notifications.ASKED, false)

    /**
     * Calls [done] once the app has asked for the permission, if it had to:
     * at once while it isn't `undetermined`, [Answer.BUSY] while another
     * module's prompt is open, which says nothing about notifications,
     * [Answer.CANCELED] when Android closed the prompt without an answer, and
     * [Answer.CLOSED] once the page has closed.
     */
    private fun whenAnswered(done: (Answer) -> Unit) {
        if (permissionName() != "undetermined") return done(Answer.ANSWERED)
        askers += done
        if (askers.size > 1) return
        val host = mParam as? PermissionHost
        main.post {
            if (closed) return@post
            val asked = try {
                host?.requestPermissions(arrayOf(POST_NOTIFICATIONS)) { result ->
                    // An empty result is a prompt Android closed before the
                    // person answered: they refused nothing, so it isn't
                    // recorded as asked, and the next call asks again.
                    handler.post {
                        if (result.containsKey(POST_NOTIFICATIONS)) answered() else answerAll(Answer.CANCELED)
                    }
                } ?: false
            } catch (_: IllegalStateException) {
                // The activity's launcher throws once the activity is going.
                handler.post { answerAll(Answer.CLOSED) }
                return@post
            }
            if (asked) return@post
            // No host can't ask, which is as good as refused. Another
            // module's prompt being open is only for now: the person refused
            // nothing.
            handler.post { if (host == null) answered() else answerAll(Answer.BUSY) }
        }
    }

    private fun answered() {
        Notifications.preferences(appContext).edit().putBoolean(Notifications.ASKED, true).apply()
        answerAll(Answer.ANSWERED)
    }

    private fun answerAll(answer: Answer) {
        val waiting = askers.toList()
        askers.clear()
        waiting.forEach { it(answer) }
    }

    private fun failure(code: String, message: String) = JavaOnlyMap().apply {
        putString("error", code)
        putString("message", message)
    }

    private fun ReadableMap.text(name: String): String? =
        if (hasKey(name) && getType(name) == ReadableType.String) getString(name) else null

    private fun ReadableMap.number(name: String): Double? =
        if (hasKey(name) && getType(name) in NUMBERS) getDouble(name) else null

    companion object {
        /** The name the runtime calls it by, and MainActivity registers it with. */
        const val NAME = "AngularLynxNotifications"

        /**
         * The global event that says a tap is waiting. It carries nothing:
         * the listener answers by taking them.
         */
        const val EVENT = "angularLynxNotificationTap"

        private const val TAG = "AngularLynxNotifications"
        private const val GRANTED = "granted"
        private const val DENIED_CODE = "permission-denied"
        private const val FAILED = "failed"
        private const val PAGE_CLOSED = "The page closed before the person answered."
        private const val PROMPT_OPEN = "Another permission prompt is open: try again once it's answered."
        private const val ALARM_LIMIT =
            "Android refused the notification's alarm: an app can set only so many (500 from Android 12). Cancel some first."
        private const val PROMPT_CANCELED = "The permission prompt closed before the person answered: try again."
        private val NUMBERS = setOf(ReadableType.Int, ReadableType.Long, ReadableType.Number)

        // A constant from API 33, which the app's minSdk predates: Android 12
        // and earlier never ask for it.
        private const val POST_NOTIFICATIONS = Manifest.permission.POST_NOTIFICATIONS
        private const val GRANTED_CODE = android.content.pm.PackageManager.PERMISSION_GRANTED

        // MainActivity leaves taps on the main thread, and Lynx calls modules
        // off it.
        private val taps = mutableListOf<Map<String, String>>()

        /**
         * Leaves the tap [intent] carries, from a notification [Notifications]
         * posted, for the runtime to take. Returns whether it carried one.
         */
        fun tapped(intent: Intent): Boolean {
            if (intent.action != Notifications.TAP_ACTION) return false
            val id = intent.getStringExtra(Notifications.EXTRA_ID) ?: return false
            val tap = buildMap {
                put("id", id)
                intent.getStringExtra(Notifications.EXTRA_ROUTE)?.let { put("route", it) }
                intent.getStringExtra(Notifications.EXTRA_DATA)?.let { put("data", it) }
            }
            synchronized(taps) { taps.add(tap) }
            return true
        }

        private fun takeTaps(): List<Map<String, String>> =
            synchronized(taps) {
                val taken = taps.toList()
                taps.clear()
                taken
            }
    }
}
