package dev.angularlynx.shell

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import com.google.firebase.installations.FirebaseInstallations
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.lynx.jsbridge.LynxMethod
import com.lynx.jsbridge.LynxModule
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import org.json.JSONObject

/**
 * The native module behind the runtime's `LynxPushNotifications`, which
 * calls it as `NativeModules.AngularLynxPush` (from the background thread,
 * where NativeModules lives), over Firebase Cloud Messaging. iOS's shell
 * has one of the same name, over APNs.
 *
 * - `register` registers the app with FCM, turns on Firebase's refreshes of
 *   the registration, which the manifest leaves off until the app registers,
 *   and answers `{ token }`: the app's Firebase installation ID (FID), which
 *   FCM's HTTP v1 API sends to as `fid`. Firebase 25.1 deprecated the
 *   registration tokens `getToken()` made for it. The runtime asks for the
 *   notifications permission first, through `AngularLynxNotifications`.
 * - `unregister` unregisters the app, so FCM answers a send to its ID with
 *   404 until the app registers again, and answers `{}`.
 * - `take` answers `{ messages, token? }`: each push that arrived while the
 *   app was running since the last call, as `{ id, title?, body?, data? }`
 *   with its data as JSON, and the ID if Firebase has registered the app
 *   anew with another.
 *
 * `register` and `unregister` answer `{ error, message }` instead when they
 * can't: `failed`.
 *
 * A tap on a push goes with the notifications' own taps
 * ([NotificationsModule.leave]), so the router handles both alike: one that
 * [Notifications] posted while the app was running carries the tap
 * notification's own extras, and one Firebase posted while it wasn't
 * carries the push's data, which [tapped] reads. Both start the app by the
 * name only the app can use ([PrivateStart]).
 *
 * Only an app whose angular.json sets `pushNotifications` has this file,
 * Firebase's library and its google-services.json values: the generator
 * deletes them, and the lines between `// angular-lynx:push-notifications`
 * markers, from the others.
 */
class PushModule(context: Context, param: Any?) : LynxModule(context, param) {
    @LynxMethod
    fun register(callback: Callback) {
        val messaging = messaging() ?: return callback.invoke(failure(NOT_SET_UP))
        // From now on Firebase keeps the registration fresh by itself, and
        // checks it as the app starts, which the manifest leaves off so an
        // app registers nothing before it asks.
        messaging.isAutoInitEnabled = true
        synchronized(lock) { registered = true }
        messaging.register().addOnCompleteListener { result ->
            if (!result.isSuccessful) {
                return@addOnCompleteListener callback.invoke(
                    failure(result.exception?.message ?: "Firebase couldn't register the app."),
                )
            }
            // The ID FCM now delivers to, which the app's server sends to.
            FirebaseInstallations.getInstance().id.addOnCompleteListener { task ->
                val id = if (task.isSuccessful) task.result else null
                if (id.isNullOrEmpty()) {
                    callback.invoke(failure(task.exception?.message ?: "Firebase gave no installation ID."))
                } else {
                    remember(id, changed = false)
                    callback.invoke(JavaOnlyMap().apply { putString("token", id) })
                }
            }
        }
    }

    @LynxMethod
    fun unregister(callback: Callback) {
        val messaging = messaging() ?: return callback.invoke(failure(NOT_SET_UP))
        // Or Firebase registers the app again as it next starts.
        messaging.isAutoInitEnabled = false
        // Before Firebase unregisters, and together, so a registration it
        // hands the service from now on finds the app unregistered
        // ([remember]) rather than putting the ID back.
        val (kept, keptChanged) = synchronized(lock) {
            val before = token to tokenChanged
            registered = false
            token = null
            tokenChanged = false
            before
        }
        messaging.unregister().addOnCompleteListener { task ->
            if (task.isSuccessful) {
                callback.invoke(JavaOnlyMap())
            } else {
                // Still registered with FCM: its refreshes count again, and
                // an ID it refreshed that the runtime hadn't taken yet is
                // still the app's, so it's put back for the runtime.
                synchronized(lock) {
                    registered = true
                    token = kept
                    tokenChanged = keptChanged
                }
                messaging.isAutoInitEnabled = true
                if (keptChanged) tell()
                callback.invoke(failure(task.exception?.message ?: "Firebase couldn't unregister the app."))
            }
        }
    }

    @LynxMethod
    fun take(callback: Callback) {
        val answer = JavaOnlyMap()
        val messages = JavaOnlyArray()
        synchronized(lock) {
            for (message in waiting) messages.pushMap(JavaOnlyMap.from(message))
            waiting.clear()
            if (tokenChanged) token?.let { answer.putString("token", it) }
            tokenChanged = false
        }
        answer.putArray("messages", messages)
        callback.invoke(answer)
    }

    private fun failure(message: String) = JavaOnlyMap().apply {
        putString("error", "failed")
        putString("message", message)
    }

    companion object {
        /** The name the runtime calls it by, and MainActivity registers it with. */
        const val NAME = "AngularLynxPush"

        /**
         * The global event that says a push or a new token is waiting. It
         * carries nothing: the listener answers by taking them.
         */
        const val EVENT = "angularLynxPush"

        private const val NOT_SET_UP =
            "Firebase isn't set up: the app was built without google-services.json's values."

        /** The most pushes kept for a runtime that isn't taking them. */
        private const val KEPT = 50

        /** The extra Firebase puts in each push it hands the app. */
        private const val MESSAGE_ID = "google.message_id"

        /**
         * Firebase's messaging, or null when the app has no Firebase project:
         * Firebase starts itself from the values the generator writes from
         * google-services.json, and without them it doesn't.
         */
        private fun messaging(): FirebaseMessaging? =
            try {
                FirebaseMessaging.getInstance()
            } catch (error: IllegalStateException) {
                null
            }

        /**
         * Has the app show its pushes itself. By default Firebase lets Google
         * Play services show some of them for it, without the app taking part,
         * so a tap on one wouldn't start it by [PrivateStart]. Called each time
         * the app starts, since Android keeps an earlier choice, also through
         * an update of the app.
         */
        fun showsItsOwn() {
            messaging()?.setNotificationDelegationEnabled(false)
        }

        // The service hears pushes on a thread of its own, and Lynx calls
        // the module on another.
        private val lock = Any()
        private val waiting = ArrayDeque<Map<String, String>>()
        private var token: String? = null
        private var tokenChanged = false

        /**
         * Whether the app has called register() since it started, and not
         * unregister() since: the refreshes Firebase hands the service count
         * only then. An app registers again each time it starts.
         */
        private var registered = false

        private val main = Handler(Looper.getMainLooper())

        /**
         * Tells the runtime something is waiting: MainActivity sets it while
         * its LynxView is there. Called on the main thread.
         */
        @Volatile
        var arrived: (() -> Unit)? = null

        private fun tell() {
            main.post { arrived?.invoke() }
        }

        /**
         * Keeps the installation ID, and tells the runtime when Firebase
         * registered the app with a new one by itself ([changed]), so its
         * token signal follows it.
         */
        fun remember(newToken: String, changed: Boolean) {
            val tell = synchronized(lock) {
                // Checked under the lock unregister() clears the token with,
                // so a registration can't pass the check before unregister()
                // and keep its ID after.
                if (changed && !registered) return
                val different = token != newToken
                token = newToken
                if (changed && different) tokenChanged = true
                changed && different
            }
            if (tell) tell()
        }

        /** Keeps a push for the runtime's `messages`. */
        fun received(message: RemoteMessage) {
            val kept = buildMap {
                put("id", message.messageId ?: "${System.currentTimeMillis()}")
                message.notification?.title?.let { put("title", it) }
                message.notification?.body?.let { put("body", it) }
                if (message.data.isNotEmpty()) put("data", JSONObject(message.data as Map<*, *>).toString())
            }
            synchronized(lock) {
                waiting.addLast(kept)
                while (waiting.size > KEPT) waiting.removeFirst()
            }
            tell()
        }

        /**
         * Leaves the tap [intent] carries, from a push Firebase showed while
         * the app wasn't running, for the runtime to take with the
         * notifications' own. Firebase starts the app with the push's data
         * as the intent's extras, beside its own `google.` and `gcm.` ones.
         * Returns whether it carried one.
         */
        fun tapped(intent: Intent): Boolean {
            val extras = intent.extras ?: return false
            val id = extras.getString(MESSAGE_ID) ?: return false
            val data = JSONObject()
            for (key in extras.keySet()) {
                if (key.startsWith("google.") || key.startsWith("gcm.") || key in FIREBASE_EXTRAS) continue
                extras.getString(key)?.let { data.put(key, it) }
            }
            // Read once: Android hands the activity the same intent again
            // when it's recreated.
            intent.removeExtra(MESSAGE_ID)
            NotificationsModule.leave(
                buildMap {
                    put("id", id)
                    put("push", "true")
                    if (data.length() > 0) put("data", data.toString())
                },
            )
            return true
        }

        /** Firebase's own extras without a prefix. */
        private val FIREBASE_EXTRAS = setOf("from", "collapse_key")
    }
}

/** What a tap on a push Firebase shows opens. */
internal object PushTap {
    /**
     * The action such a tap starts the app with. Of MainActivity's names only
     * [PrivateStart]'s has an intent filter for it, which the generator writes.
     */
    private const val ACTION = "dev.angularlynx.shell.PUSH_TAP"

    /** The extra Firebase reads that action from (`click_action` in FCM's API). */
    private const val CLICK_ACTION = "gcm.n.click_action"

    /**
     * What a push can say its tap opens instead of the app: an activity, by an
     * action, or a link. Firebase reads each with either prefix.
     */
    private val TARGETS = listOf("gcm.n.", "gcm.notification.").flatMap { prefix ->
        listOf("click_action", "link", "link_android").map { prefix + it }
    }

    /**
     * Has the tap on the push [intent] brings start the app by [PrivateStart],
     * if Firebase shows it. Firebase has the tap start whichever activity of
     * the app takes the push's action, or without one, the activity the app's
     * icon starts.
     */
    fun openByPrivateStart(intent: Intent) {
        if (!hasTarget(intent::getStringExtra)) intent.putExtra(CLICK_ACTION, ACTION)
    }

    /** Whether the push whose extras [extra] reads says what its tap opens. */
    fun hasTarget(extra: (String) -> String?): Boolean =
        TARGETS.any { !extra(it).isNullOrEmpty() }
}

/**
 * Hears Firebase Cloud Messaging for [PushModule]. Firebase calls
 * [onMessageReceived] for a push while the app is running, and for a push
 * with data alone while it isn't: one with a notification while it isn't is
 * shown by Firebase itself, on angular.json's first channel, and comes to
 * the app only when it's tapped ([PushModule.tapped]). Declared in the
 * manifest, not exported: only Firebase's own receiver starts it.
 */
class PushMessagingService : FirebaseMessagingService() {
    // Every push comes through here before Firebase shows it or hands it to
    // onMessageReceived.
    override fun handleIntent(intent: Intent) {
        PushTap.openByPrivateStart(intent)
        super.handleIntent(intent)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        PushModule.received(message)
        val notification = message.notification ?: return
        // Shown as one of the app's notifications, as iOS shows a push while
        // the app is in front: on its channel when angular.json lists it,
        // and tapped like one, with the push's data.
        val channels = Notifications.channels(this)
        Notifications.show(
            this,
            JSONObject().apply {
                put("id", message.messageId ?: "push-${System.currentTimeMillis()}")
                put("title", notification.title ?: "")
                notification.body?.let { put("body", it) }
                notification.channelId?.takeIf { id -> channels.any { it.id == id } }?.let { put("channel", it) }
                if (message.data.isNotEmpty()) put("data", JSONObject(message.data as Map<*, *>).toString())
                put("push", true)
            },
        )
    }

    // Firebase registered the app: as it starts with the registration on,
    // when it refreshes it, and after PushModule's register(). Only a new ID
    // reaches the runtime, and only while the app is registered: Firebase
    // queues the call on its own worker, so one can come after
    // unregister(), when the runtime has let the ID go.
    override fun onRegistered(installationId: String) {
        PushModule.remember(installationId, changed = true)
    }
}
