package dev.angularlynx.shell

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.util.Log
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.react.bridge.ReadableType
import com.lynx.tasm.behavior.LynxContext
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * The native module behind the runtime's `LynxLiveActivities`, which calls it
 * as `NativeModules.AngularLynxLiveActivities`. iOS's shell has one of the same
 * name.
 *
 * - `status(callback)` answers `{ state, prominent }`.
 * - `start({ kind, route?, content }, callback)` answers `{ id }`. `content` is
 *   the JSON the runtime made ([LiveActivityContent]).
 * - `update({ id, content }, callback)` answers `{ shown }`.
 * - `end({ id, content?, remove }, callback)`, with `later`, `now` or a time in
 *   milliseconds.
 * - `running(callback)` answers `{ activities }`, with an `{ id, kind, route? }`
 *   for each that's still shown.
 * - `takeGone(callback)` answers the same with a `reason`, for each that went
 *   without the app, once. The `angularLynxLiveActivities` global event says
 *   there's one.
 *
 * Each calls back once, with `{ error, message? }` when it couldn't.
 *
 * MainActivity registers it with its [PermissionHost], which it asks nothing
 * with: `LynxNotifications` does the asking. Only an app whose angular.json
 * lists `liveActivities` has the module.
 */
class LiveActivitiesModule(context: Context, param: Any?) : LynxContextModule(context as LynxContext, param) {
    private val app: Context = context.applicationContext
    private val tell = { mLynxContext.sendGlobalEvent(EVENT, JavaOnlyArray()) }

    // What the person said to the prompt, which LynxNotifications keeps.
    private val answered = SavedAnswer(
        Notifications.preferences(app),
        key = Notifications.ANSWERED,
        earlierKey = Notifications.EARLIER_ASKED,
        canAskAgain = {
            (mParam as? PermissionHost)?.canAskAgain(Manifest.permission.POST_NOTIFICATIONS) == true
        },
    )

    init {
        LiveActivities.pages += tell
    }

    override fun destroy() {
        LiveActivities.pages -= tell
        super.destroy()
    }

    @LynxMethod
    fun status(callback: Callback) = answer(callback) {
        val isOn = AngularLynxLiveActivities.channels.keys.any(shade::isOn)
        val state = when (Notifications.permission(app, answered)) {
            "granted" -> if (isOn) "on" else "off"
            "undetermined" -> "ask"
            else -> "off"
        }
        JavaOnlyMap().apply {
            putString("state", state)
            putBoolean("prominent", state == "on" && shade.isPromoted())
        }
    }

    @LynxMethod
    fun start(request: ReadableMap, callback: Callback) {
        val kind = request.getString("kind")
        val route = request.text("route")
        val content = request.getString("content")
        // Before the work waits for its turn, which the app may spend leaving.
        val isInFront = isInFront()
        answer(callback) {
            when {
                kind !in AngularLynxLiveActivities.channels -> error("unknown-kind")
                !Notifications.canPost(app) || !shade.isOn(kind) -> error("off")
                !isInFront -> error("background")
                shade.isFull() -> error("too-many")
                else -> {
                    val id = UUID.randomUUID().toString()
                    board.start(LiveActivity(id, kind, route, System.currentTimeMillis(), content))
                    JavaOnlyMap().apply { putString("id", id) }
                }
            }
        }
    }

    @LynxMethod
    fun update(request: ReadableMap, callback: Callback) {
        val id = request.getString("id")
        val content = request.getString("content")
        answer(callback) { JavaOnlyMap().apply { putBoolean("shown", board.update(id, content)) } }
    }

    @LynxMethod
    fun end(request: ReadableMap, callback: Callback) {
        val id = request.getString("id")
        val content = request.text("content")
        val remove = if (request.getType("remove") == ReadableType.String) request.getString("remove") else null
        val stay = when (remove) {
            null -> (request.getDouble("remove").toLong() - System.currentTimeMillis())
                .coerceAtMost(LiveActivityBoard.LONGEST_ENDED_MS)
            "now" -> 0
            else -> LiveActivityBoard.LONGEST_ENDED_MS
        }
        answer(callback) {
            board.end(id, content, stay)
            JavaOnlyMap()
        }
    }

    @LynxMethod
    fun running(callback: Callback) = answer(callback) {
        list(board.running().map { item(it.id, it.kind, it.route) })
    }

    @LynxMethod
    fun takeGone(callback: Callback) = answer(callback) {
        list(board.takeGone().map { item(it.id, it.kind, it.route).apply { putString("reason", it.reason) } })
    }

    private fun list(activities: List<JavaOnlyMap>) = JavaOnlyMap().apply {
        putArray("activities", JavaOnlyArray().apply { activities.forEach { pushMap(it) } })
    }

    private fun item(id: String, kind: String, route: String?) = JavaOnlyMap().apply {
        putString("id", id)
        putString("kind", kind)
        route?.let { putString("route", it) }
    }

    /** Off the thread Lynx calls modules on, and in the order it called. */
    private fun answer(callback: Callback, work: LiveActivities.() -> JavaOnlyMap) =
        LiveActivities.run(app) {
            callback.invoke(
                try {
                    work()
                } catch (failure: Exception) {
                    LiveActivities.log(failure)
                    error("failed")
                },
            )
        }

    private fun error(code: String) = JavaOnlyMap().apply { putString("error", code) }

    private fun ReadableMap.text(name: String): String? = if (hasKey(name)) getString(name) else null

    companion object {
        const val NAME = "AngularLynxLiveActivities"

        /** It carries nothing: the listener answers by asking what went. */
        const val EVENT = "angularLynxLiveActivities"
    }
}

/**
 * The app's activities, whichever page started them, and also when Android
 * runs the app for a dismissal alone.
 */
internal object LiveActivities {
    /** What tells each page that an activity went. */
    val pages = CopyOnWriteArraySet<() -> Unit>()

    /** The one thread for all of it, so the calls keep their order. */
    private val worker = Executors.newSingleThreadScheduledExecutor()

    lateinit var shade: LiveActivityNotifications
        private set
    lateinit var board: LiveActivityBoard
        private set

    fun run(context: Context, work: LiveActivities.() -> Unit) = worker.execute {
        if (!::board.isInitialized) open(context.applicationContext)
        work()
    }

    /** Only the kind of error: its message may have what the activity shows. */
    fun log(error: Throwable) {
        Log.e("AngularLynx", "A live activity failed: ${error.javaClass.simpleName}")
    }

    private fun open(context: Context) {
        shade = LiveActivityNotifications(context)
        // Where Android's backup doesn't look: another phone shows none of these.
        val file = File(context.noBackupFilesDir, "angular-lynx-live-activities.json")
        board = LiveActivityBoard(
            shade,
            saved = try {
                file.readText()
            } catch (_: IOException) {
                null
            },
            save = { save(file, it) },
            now = System::currentTimeMillis,
            uptime = SystemClock::elapsedRealtime,
            later = { wait, work -> worker.schedule({ attempt(work) }, wait, TimeUnit.MILLISECONDS) },
            changed = { pages.forEach { it() } },
        )
    }

    /** An executor keeps an error to itself. */
    private fun attempt(work: () -> Unit) =
        try {
            work()
        } catch (error: Exception) {
            log(error)
        }

    /**
     * The app may end while it writes, so the file is written whole under
     * another name first. Without room for it, the activities still work until
     * the app is closed.
     */
    private fun save(file: File, text: String) {
        val next = File(file.path + ".new")
        try {
            FileOutputStream(next).use {
                it.write(text.toByteArray())
                it.fd.sync()
            }
            if (!next.renameTo(file)) throw IOException("The file couldn't be replaced")
        } catch (error: IOException) {
            log(error)
        }
    }
}

/**
 * Hears that an activity's notification went without the app taking it away.
 * Not exported: Android sends it the app's own PendingIntent.
 */
class LiveActivityReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.data?.schemeSpecificPart ?: return
        // Android may end the app once this returns.
        val pending = goAsync()
        LiveActivities.run(context) {
            try {
                board.removed(id)
            } finally {
                pending.finish()
            }
        }
    }
}
