package dev.angularlynx.shell

import android.content.Context
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.TaskCompletionSource
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.DataClient
import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataItem
import com.google.android.gms.wearable.Node
import com.google.android.gms.wearable.PutDataRequest
import com.google.android.gms.wearable.Wearable
import com.google.android.gms.wearable.WearableListenerService
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableArray
import com.lynx.tasm.behavior.LynxContext

/**
 * The app's one [WatchLink], over Google's Data Layer: what the watch sends
 * comes to the page, and to [WatchAppService] when it's a question.
 *
 * Only an app whose angular.json sets `watchApp` has this file, WatchLink.kt,
 * the service in its manifest, Google's library, and MainActivity's lines
 * between `// angular-lynx:watch-app` markers.
 *
 * Everything here belongs to the main thread.
 */
internal object WatchApp {
    /**
     * The global event that says something changed. It carries nothing: the
     * listener answers by asking what.
     */
    private const val EVENT = "angularLynxWatchApp"
    private const val TAG = "AngularLynxWatch"

    private val main = Handler(Looper.getMainLooper())
    private var link: WatchLink? = null

    fun link(context: Context): WatchLink =
        link ?: WatchLink(
            layer = GoogleDataLayer(context.applicationContext),
            thread = { main.post(it) },
            later = { delay, work -> main.postDelayed(work, delay) },
            now = System::currentTimeMillis,
            log = { Log.w(TAG, it) },
            isDebug = (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0,
            changed = { BackgroundPage.page?.lynxView?.sendGlobalEvent(EVENT, JavaOnlyArray()) },
            usePage = { BackgroundPage.use() != null },
            leavePage = BackgroundPage::leave,
        ).also { link = it }

    fun open(context: Context) = link(context).open()

    fun close(context: Context) = link(context).close()
}

/** Google's half of [WatchLink]: it only passes on, and decides nothing. */
private class GoogleDataLayer(context: Context) : DataLayer {
    private val data = Wearable.getDataClient(context)
    private val capabilities = Wearable.getCapabilityClient(context)
    private val nodes = Wearable.getNodeClient(context)
    private val messages = Wearable.getMessageClient(context)
    private var stopListening: (() -> Unit)? = null

    override fun check(): Task<*> = GoogleApiAvailability.getInstance().checkApiAvailability(data)

    override fun connected(): Task<List<Watch>> = nodes.connectedNodes.then { it.map(::watch) }

    override fun withApp(onlyReachable: Boolean): Task<List<Watch>> =
        capabilities.getCapability(
            WATCH_APP,
            if (onlyReachable) CapabilityClient.FILTER_REACHABLE else CapabilityClient.FILTER_ALL,
        ).then { it.nodes.map(::watch) }

    override fun items(prefix: String): Task<List<WatchItem>> =
        data.getDataItems(uri(ANY_NODE, prefix), DataClient.FILTER_PREFIX).then { found ->
            // The buffer's memory is Google Play services', until it's released.
            try {
                found.map(::item)
            } finally {
                found.release()
            }
        }

    // Urgent, or Android may hold it for up to half an hour.
    override fun put(path: String, data: ByteArray): Task<*> =
        this.data.putDataItem(PutDataRequest.create(path).setData(data).setUrgent())

    override fun delete(item: WatchItem): Task<*> = data.deleteDataItems(uri(item.node, item.path))

    override fun ask(watch: String, path: String, data: ByteArray): Task<ByteArray?> =
        messages.sendRequest(watch, path, data).then { it }

    override fun listen(prefix: String, put: (WatchItem) -> Unit, moved: () -> Unit) {
        stop()
        // Both are called on the main thread, as the clients were made with no
        // other.
        val onData = DataClient.OnDataChangedListener { events ->
            events.filter { it.type == DataEvent.TYPE_CHANGED }.map { item(it.dataItem) }.forEach(put)
        }
        val onWatch = CapabilityClient.OnCapabilityChangedListener { moved() }
        data.addListener(onData, uri(ANY_NODE, prefix), DataClient.FILTER_PREFIX)
        capabilities.addListener(onWatch, WATCH_APP)
        stopListening = {
            data.removeListener(onData)
            capabilities.removeListener(onWatch, WATCH_APP)
        }
    }

    override fun stop() {
        stopListening?.invoke()
        stopListening = null
    }

    private fun watch(node: Node) = Watch(node.id, node.isNearby)

    private fun item(item: DataItem) =
        WatchItem(item.uri.host.orEmpty(), item.uri.path.orEmpty(), item.data)

    private fun uri(node: String, path: String): Uri =
        Uri.Builder().scheme(PutDataRequest.WEAR_URI_SCHEME).authority(node).path(path).build()

    private fun <T, R> Task<T>.then(read: (T) -> R): Task<R> = continueWith(Runnable::run) { read(it.result) }

    private companion object {
        /** What the watch app says it is, in its res/values/wear.xml. */
        const val WATCH_APP = "angular_lynx_watch"
        const val ANY_NODE = "*"
    }
}

/**
 * What Google Play services calls with a question from the watch, for which it
 * starts the app when it has to. The library lets no other app call it.
 */
class WatchAppService : WearableListenerService() {
    // Called on a thread of the service's own.
    override fun onRequest(nodeId: String, path: String, data: ByteArray): Task<ByteArray>? {
        if (path != WatchLink.WATCH_REQUEST) return null
        val reply = TaskCompletionSource<ByteArray>()
        Handler(Looper.getMainLooper()).post { WatchApp.link(this).ask(data, reply) }
        return reply.task
    }
}

/**
 * The native module behind the runtime's `LynxWatchApp`, which calls it as
 * `NativeModules.AngularLynxWatchApp` (from the background thread, where
 * NativeModules lives).
 *
 * - `status` calls back with `{ status, state, unread, asked }`: the watch,
 *   its latest state as JSON, and whether messages and questions wait.
 * - `setState(json)`, `send(json)` and `request(json)` call back with `{}`, or
 *   `{ error, message }`. `request` answers `{ reply }`, the JSON of
 *   `{ json }` or `{ error }`.
 * - `messages(without)` calls back with `{ messages }`, the oldest first,
 *   without the ones whose ids it's given. Each waits until `read(id)`.
 * - `requests` calls back with `{ requests }`, each once, which
 *   `answer(id, json)` or `refuse(id)` ends.
 */
class WatchAppModule(context: LynxContext, param: Any?) : LynxContextModule(context, param) {
    private val appContext: Context = context.applicationContext
    private val main = Handler(Looper.getMainLooper())

    @LynxMethod
    fun status(callback: Callback) = onMain { link ->
        link.status { status ->
            callback.invoke(
                JavaOnlyMap().apply {
                    putString("status", status)
                    link.state?.let { putString("state", it) }
                    putBoolean("unread", link.hasUnread)
                    putBoolean("asked", link.hasQuestions)
                },
            )
        }
    }

    @LynxMethod
    fun setState(json: String, callback: Callback) = onMain { it.setState(json, answerTo(callback)) }

    @LynxMethod
    fun send(json: String, callback: Callback) = onMain { it.send(json, answerTo(callback)) }

    @LynxMethod
    fun request(json: String, callback: Callback) = onMain { it.request(json, answerTo(callback)) }

    @LynxMethod
    fun messages(without: ReadableArray, callback: Callback) = onMain { link ->
        val ids = (0 until without.size()).mapTo(mutableSetOf()) { without.getString(it) }
        val messages = JavaOnlyArray()
        for (message in link.messages(ids)) messages.pushMap(waiting(message.id, message.json))
        callback.invoke(JavaOnlyMap().apply { putArray("messages", messages) })
    }

    @LynxMethod
    fun read(id: String, callback: Callback) = onMain { link ->
        link.read(id) { isGone ->
            callback.invoke(JavaOnlyMap().apply { if (!isGone) putString("error", "failed") })
        }
    }

    @LynxMethod
    fun requests(callback: Callback) = onMain { link ->
        val requests = JavaOnlyArray()
        for (question in link.takeQuestions()) requests.pushMap(waiting(question.id, question.json))
        callback.invoke(JavaOnlyMap().apply { putArray("requests", requests) })
    }

    @LynxMethod
    fun answer(id: String, json: String, callback: Callback) = onMain {
        it.answer(id, json)
        callback.invoke(JavaOnlyMap())
    }

    @LynxMethod
    fun refuse(id: String, callback: Callback) = onMain {
        it.answer(id, null)
        callback.invoke(JavaOnlyMap())
    }

    // Lynx calls modules on its own thread.
    private fun onMain(work: (WatchLink) -> Unit) {
        main.post { work(WatchApp.link(appContext)) }
    }

    private fun answerTo(callback: Callback): (WatchLink.Outcome) -> Unit = { outcome ->
        callback.invoke(
            JavaOnlyMap().apply {
                outcome.error?.let { putString("error", it) }
                outcome.message?.let { putString("message", it) }
                outcome.reply?.let { putString("reply", it) }
            },
        )
    }

    private fun waiting(id: String, json: String) = JavaOnlyMap().apply {
        putString("id", id)
        putString("json", json)
    }

    companion object {
        const val NAME = "AngularLynxWatchApp"
    }
}
