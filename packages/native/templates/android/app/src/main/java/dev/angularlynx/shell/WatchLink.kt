package dev.angularlynx.shell

import com.google.android.gms.common.api.ApiException
import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.TaskCompletionSource
import com.google.android.gms.wearable.WearableStatusCodes
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.util.UUID
import java.util.concurrent.Executor

/** A watch, or another device the Data Layer connects. */
internal data class Watch(val id: String, val isNearby: Boolean)

/** What the device [node] put in the Data Layer at [path]. */
internal class WatchItem(val node: String, val path: String, val data: ByteArray?)

/**
 * What [WatchLink] asks of the Wear OS Data Layer, apart from Google's own
 * classes, so WatchLinkTest can stand in for it on the JVM. [GoogleDataLayer]
 * is the real one.
 */
internal interface DataLayer {
    /** Fails on a phone without the Data Layer. */
    fun check(): Task<*>

    /** The devices that are connected, whatever is installed on them. */
    fun connected(): Task<List<Watch>>

    /** The watches that have the watch app. */
    fun withApp(onlyReachable: Boolean): Task<List<Watch>>

    /** What waits under [prefix], put there by any device. */
    fun items(prefix: String): Task<List<WatchItem>>

    /** Puts [data] at [path], for every device. Kept until it's deleted. */
    fun put(path: String, data: ByteArray): Task<*>

    /** Deletes the item from every device. */
    fun delete(item: WatchItem): Task<*>

    fun ask(watch: String, path: String, data: ByteArray): Task<ByteArray?>

    /** Hears what any device puts under [prefix], and a watch coming or going. */
    fun listen(prefix: String, put: (WatchItem) -> Unit, moved: () -> Unit)

    fun stop()
}

/**
 * The phone's end of the talk with the watch app, behind the runtime's
 * `LynxWatchApp`: what goes at which path, what waits and for how long.
 *
 * A message is an item of its own, which its receiver deletes once it's done
 * with it, as Google suggests. A delete reaches every device, so there's one
 * for each watch.
 *
 * Everything here belongs to one thread, the [thread] that's given: the main
 * one in the app.
 */
internal class WatchLink(
    private val layer: DataLayer,
    private val thread: Executor,
    /** Runs something after so many milliseconds, on [thread]. */
    private val later: (Long, () -> Unit) -> Unit,
    private val now: () -> Long,
    private val log: (String) -> Unit,
    private val isDebug: Boolean,
    /** Tells the page that something changed. */
    private val changed: () -> Unit,
    /** Has the page run also off the screen. False when there's none. */
    private val usePage: () -> Boolean,
    private val leavePage: () -> Unit,
) {
    /** How a call to the watch ended: nothing for one that went well. */
    class Outcome(val error: String? = null, val message: String? = null, val reply: String? = null)

    /** A message from the watch that the app hasn't read. */
    class Message(val id: String, val json: String, val item: WatchItem)

    /** A question from the watch, until it's answered. */
    class Question(val id: String, val json: String, val reply: TaskCompletionSource<ByteArray>) {
        var isTaken = false
    }

    private class Watches(val withApp: List<Watch>, val reachable: List<Watch>, val status: String)

    /** The state each watch set, the one that came last at the end. */
    private val states = LinkedHashMap<String, String>()

    /** The watches whose state came while an older list may be on its way. */
    private val heard = mutableSetOf<String>()

    private val unread = mutableListOf<Message>()
    private val questions = LinkedHashMap<String, Question>()
    private var lastQuestion = 0

    /** Whether the page has ever asked for the messages. */
    private var isRead = false
    private var isWarned = false

    val state: String? get() = states.values.lastOrNull()
    val hasUnread: Boolean get() = unread.isNotEmpty()
    val hasQuestions: Boolean get() = questions.values.any { !it.isTaken }

    /** The app came to the front: reads what came meanwhile, and listens. */
    fun open() {
        heard.clear()
        // Before the list is asked for, so nothing falls in between.
        layer.listen(
            FROM_WATCH,
            put = { item ->
                heard += item.node
                receive(item)
                changed()
                warnUnread()
            },
            moved = { changed() },
        )
        layer.items(FROM_WATCH).on(thread, failed = {}) { items ->
            for (item in items) {
                if (item.path != WATCH_STATE || item.node !in heard) receive(item)
            }
            changed()
            warnUnread()
        }
        watches { if (it.status != UNAVAILABLE) tidy(it.withApp) }
    }

    /** The app left the front. What comes now waits in Google Play services. */
    fun close() = layer.stop()

    fun status(done: (String) -> Unit) = watches { done(it.status) }

    fun setState(json: String, done: (Outcome) -> Unit) {
        layer.check().on(thread, failed = { done(Outcome(UNAVAILABLE)) }) {
            layer.put(PHONE_STATE, json.toByteArray())
                .on(thread, failed = { done(failure(it)) }) { done(Outcome()) }
        }
    }

    fun send(json: String, done: (Outcome) -> Unit) = watches { watches ->
        if (watches.withApp.isEmpty()) return@watches done(Outcome(watches.status))
        // It starts with the time, as the watch app's do, so either side can
        // put messages in order and tell how old one is.
        val id = "${now()}-${UUID.randomUUID()}"
        val data = json.toByteArray()
        val put = watches.withApp.map { layer.put("$PHONE_QUEUE${it.id}/$id", data) }
        all(put, failed = { done(failure(it)) }) {
            done(Outcome())
            tidy(watches.withApp)
        }
    }

    /** Asks one watch: a nearby one, if there is one. */
    fun request(json: String, done: (Outcome) -> Unit) = watches { watches ->
        val watch = watches.reachable.firstOrNull { it.isNearby }
            ?: watches.reachable.firstOrNull()
            ?: return@watches done(Outcome(watches.status))
        layer.ask(watch.id, PHONE_REQUEST, json.toByteArray())
            .on(thread, failed = { done(failure(it)) }) { answer ->
                done(Outcome(reply = text(answer, "answer", MOST_ANSWER_BYTES) ?: """{"error":"failed"}"""))
            }
    }

    /** The oldest messages, without the ones the page has set aside. */
    fun messages(without: Set<String>): List<Message> {
        isRead = true
        return unread.filter { it.id !in without }.take(20)
    }

    /** Deletes a message the app has read. */
    fun read(id: String, done: (Boolean) -> Unit) {
        val read = unread.filter { it.id == id }
        all(read.map { layer.delete(it.item) }, failed = { done(false) }) {
            unread.removeAll(read)
            done(true)
        }
    }

    /** Hands over the questions the page doesn't have yet. */
    fun takeQuestions(): List<Question> =
        questions.values.filter { !it.isTaken }.onEach { it.isTaken = true }

    /** The app's answer, as JSON, or null when it failed. */
    fun answer(id: String, json: String?) =
        end(id, if (json == null) """{"error":"failed"}""" else """{"json":$json}""")

    /** Answers a question from the watch through [reply]. */
    fun ask(data: ByteArray?, reply: TaskCompletionSource<ByteArray>) {
        val json = text(data, "request")
            ?: return reply.setResult("""{"error":"failed"}""".toByteArray())
        // Android started the app for it, or the person closed the app:
        // there's no page to answer. Starting Angular would take longer than
        // the watch waits.
        if (!usePage()) return reply.setResult("""{"error":"not-open"}""".toByteArray())
        val id = (++lastQuestion).toString()
        questions[id] = Question(id, json, reply)
        changed()
        later(ANSWER_LIMIT) { end(id, """{"error":"no-answer"}""") }
    }

    /**
     * Answers the watch. Only the first time for each question: an answer that
     * comes after its time was up finds it gone.
     */
    private fun end(id: String, answer: String) {
        val question = questions.remove(id) ?: return
        question.reply.setResult(answer.toByteArray())
        leavePage()
    }

    private fun watches(done: (Watches) -> Unit) {
        val none = { _: Exception? -> done(Watches(emptyList(), emptyList(), UNAVAILABLE)) }
        layer.check().on(thread, none) {
            layer.withApp(onlyReachable = true).on(thread, none) { reachable ->
                layer.withApp(onlyReachable = false).on(thread, none) { known ->
                    layer.connected().on(thread, none) { connected ->
                        val withApp = (reachable + known).distinctBy { it.id }
                        val status = when {
                            reachable.isNotEmpty() -> "reachable"
                            withApp.isNotEmpty() -> "out-of-reach"
                            connected.isNotEmpty() -> "no-app"
                            else -> "no-watch"
                        }
                        done(Watches(withApp, reachable, status))
                    }
                }
            }
        }
    }

    /** Takes in what a watch put in the Data Layer. */
    private fun receive(item: WatchItem) {
        if (item.path == WATCH_STATE) {
            val json = text(item.data, "state") ?: return
            // The same one again isn't newer than another watch's.
            if (states[item.node] == json) return
            states.remove(item.node)
            states[item.node] = json
            return
        }
        if (!item.path.startsWith(WATCH_QUEUE)) return
        if (unread.any { it.item.node == item.node && it.item.path == item.path }) return
        val id = item.path.removePrefix(WATCH_QUEUE)
        val json = text(item.data, "message")
        val isId = id.isNotEmpty() && '/' !in id && id.toByteArray().size <= MOST_ID_BYTES
        if (!isId) log("A message from the watch was dropped: its id isn't 1 to $MOST_ID_BYTES bytes without a slash")
        if (!isId || json == null) {
            // Nothing will ever read it.
            layer.delete(item)
            return
        }
        unread += Message(id, json, item)
        unread.sortWith(compareBy({ sentAt(it.item) }, { it.id }))
        if (unread.size > MOST_WAITING) {
            layer.delete(unread.removeAt(0).item)
            log("An unread message from the watch was dropped: $MOST_WAITING were waiting already")
        }
    }

    /**
     * Deletes the messages nobody will come for: the oldest of too many for
     * one watch, and the old ones for a watch that no longer has the app, or
     * isn't paired. Not those at once, since Google Play services may only be
     * slow to say what's there.
     */
    private fun tidy(withApp: List<Watch>) {
        layer.items(PHONE_QUEUE).on(thread, failed = {}) { items ->
            for ((watch, its) in items.groupBy { it.path.removePrefix(PHONE_QUEUE).substringBefore('/') }) {
                val isGone = withApp.none { it.id == watch }
                val waiting = its.sortedBy(::sentAt)
                val dropped = waiting.filterIndexed { index, item ->
                    index < waiting.size - MOST_WAITING || (isGone && now() - sentAt(item) > MOST_AGE)
                }
                dropped.forEach { layer.delete(it) }
                if (dropped.isNotEmpty()) log("${dropped.size} message(s) for a watch dropped: too many or too old")
            }
        }
    }

    /** Not Tasks.whenAll, which needs Android's main thread to be there. */
    private fun all(tasks: List<Task<*>>, failed: (Exception?) -> Unit, succeeded: () -> Unit) {
        val first = tasks.firstOrNull() ?: return succeeded()
        first.on(thread, failed) { all(tasks.drop(1), failed, succeeded) }
    }

    private fun warnUnread() {
        if (!isDebug || isRead || isWarned || unread.isEmpty()) return
        isWarned = true
        later(ANSWER_LIMIT) {
            if (!isRead) log("Messages from the watch wait, and the app hasn't called LynxWatchApp.onMessage()")
        }
    }

    /**
     * The text in what came from a watch, or null when it isn't any we take.
     * The runtime reads it, so whether it's JSON is seen there.
     */
    private fun text(data: ByteArray?, kind: String, most: Int = MOST_BYTES): String? {
        val text = try {
            data?.takeIf { it.size <= most }
                ?.let { Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(it)).toString() }
        } catch (_: CharacterCodingException) {
            null
        }
        // Never what it holds, which is the person's.
        if (text == null) log("The $kind from the watch was dropped: ${data?.size ?: "no"} bytes")
        return text
    }

    private fun failure(error: Exception?): Outcome =
        when ((error as? ApiException)?.statusCode) {
            WearableStatusCodes.TARGET_NODE_NOT_CONNECTED, WearableStatusCodes.INVALID_TARGET_NODE ->
                Outcome("out-of-reach")
            WearableStatusCodes.DATA_ITEM_TOO_LARGE -> Outcome("too-large")
            WearableStatusCodes.TIMEOUT -> Outcome("no-answer")
            else -> Outcome("failed", error?.message)
        }

    companion object {
        private const val FROM_WATCH = "/angular-lynx/watch/"
        const val WATCH_STATE = "/angular-lynx/watch/state"
        const val WATCH_QUEUE = "/angular-lynx/watch/queue/"
        const val WATCH_REQUEST = "/angular-lynx/watch/request"
        const val PHONE_STATE = "/angular-lynx/phone/state"
        const val PHONE_QUEUE = "/angular-lynx/phone/queue/"
        const val PHONE_REQUEST = "/angular-lynx/phone/request"

        private const val UNAVAILABLE = "unavailable"

        /** The most a value's JSON takes, which the runtime checks for the app's. */
        const val MOST_BYTES = 32 * 1024

        /** With what the answer to a question has around its JSON. */
        private const val MOST_ANSWER_BYTES = MOST_BYTES + 64
        private const val MOST_ID_BYTES = 100

        /**
         * How many messages wait at once, in each direction. The oldest goes
         * when there's one more, so messages nobody reads can't fill the
         * phone.
         */
        const val MOST_WAITING = 200

        /** How long one waits for a watch that's gone: 30 days, in milliseconds. */
        const val MOST_AGE = 30L * 24 * 60 * 60 * 1000

        /** How long the page has to answer the watch, in milliseconds, as on iOS. */
        const val ANSWER_LIMIT = 10_000L

        /** When an item was sent, which its id starts with. 0 for one that doesn't say. */
        private fun sentAt(item: WatchItem): Long =
            item.path.substringAfterLast('/').takeWhile { it in '0'..'9' }.toLongOrNull() ?: 0

        private fun <T> Task<T>.on(thread: Executor, failed: (Exception?) -> Unit, succeeded: (T) -> Unit) {
            addOnCompleteListener(thread) { if (it.isSuccessful) succeeded(it.result) else failed(it.exception) }
        }
    }
}
