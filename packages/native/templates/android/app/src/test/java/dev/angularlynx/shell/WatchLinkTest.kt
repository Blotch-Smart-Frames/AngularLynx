package dev.angularlynx.shell

import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.Status
import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.TaskCompletionSource
import com.google.android.gms.tasks.Tasks
import com.google.android.gms.wearable.WearableStatusCodes
import java.util.concurrent.Executor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What waits, what's deleted and what the watch hears, with a stand-in for the
 * Wear OS Data Layer ([FakeLayer]). It can't show that anything reaches a
 * watch: that takes a phone and a watch.
 */
class WatchLinkTest {
    private val layer = FakeLayer()
    private val delayed = mutableListOf<Pair<Long, () -> Unit>>()
    private val logs = mutableListOf<String>()
    private var changes = 0
    private var hasPage = true
    private var uses = 0
    private var time = 1_000_000_000_000L

    private val link = WatchLink(
        layer = layer,
        thread = Executor { it.run() },
        later = { delay, work -> delayed += delay to work },
        now = { time },
        log = { logs += it },
        isDebug = true,
        changed = { changes++ },
        usePage = { hasPage.also { if (it) uses++ } },
        leavePage = { uses-- },
    )

    private fun status(): String? {
        var status: String? = null
        link.status { status = it }
        return status
    }

    private fun send(json: String) = outcome { link.send(json, it) }

    private fun request(json: String) = outcome { link.request(json, it) }

    private fun outcome(call: ((WatchLink.Outcome) -> Unit) -> Unit): WatchLink.Outcome {
        val outcomes = mutableListOf<WatchLink.Outcome>()
        call { outcomes += it }
        return outcomes.single()
    }

    private fun ask(json: String): Task<ByteArray> =
        TaskCompletionSource<ByteArray>().also { link.ask(json.toByteArray(), it) }.task

    private val Task<ByteArray>.text get() = result.decodeToString()

    private fun ids(vararg without: String) = link.messages(setOf(*without)).map { it.id }

    /** Has the layer hold a message from the watch. */
    private fun waiting(id: String, json: String = "1", node: String = "w1") =
        layer.hold(node, WatchLink.WATCH_QUEUE + id, json.toByteArray())

    // The status

    @Test
    fun saysWhetherTheWatchAppCanBeReached() {
        assertEquals("no-watch", status())
        layer.connected = listOf(NEAR)
        assertEquals("no-app", status())
        // Known, but not connected.
        layer.connected = emptyList()
        layer.withApp = listOf(NEAR)
        assertEquals("out-of-reach", status())
        layer.reachable = listOf(NEAR)
        assertEquals("reachable", status())
        layer.failure = ApiException(Status(WearableStatusCodes.API_NOT_CONNECTED))
        assertEquals("unavailable", status())
    }

    // What the app sends

    @Test
    fun keepsOneStateForEveryWatchAlsoWithoutOne() {
        assertNull(outcome { link.setState("1", it) }.error)
        assertNull(outcome { link.setState("2", it) }.error)
        assertEquals(listOf(WatchLink.PHONE_STATE to "2"), layer.put())
    }

    @Test
    fun sendsAMessageOfItsOwnToEachWatchWithTheApp() {
        layer.withApp = listOf(FAR)
        layer.reachable = listOf(NEAR)
        assertNull(send("\"a\"").error)
        val sent = layer.put()
        assertEquals(listOf("\"a\"", "\"a\""), sent.map { it.second })
        val (first, second) = sent.map { it.first.removePrefix(WatchLink.PHONE_QUEUE).split('/') }
        assertEquals(setOf("w1", "w2"), setOf(first[0], second[0]))
        // The same message, so the same id, which says when it was sent.
        assertEquals(first[1], second[1])
        assertTrue(first[1].startsWith("$time-"))
        // One watch being done with its own leaves the other's.
        layer.delete(layer.items.first())
        assertEquals(1, layer.items.size)
    }

    @Test
    fun refusesAMessageNoWatchWouldGet() {
        assertEquals("no-watch", send("1").error)
        layer.connected = listOf(NEAR)
        assertEquals("no-app", send("1").error)
        assertEquals("no-app", request("1").error)
        layer.withApp = listOf(NEAR)
        assertEquals("out-of-reach", request("1").error)
        layer.failure = Exception("Gone.")
        assertEquals("unavailable", send("1").error)
        assertEquals("unavailable", outcome { link.setState("1", it) }.error)
        assertEquals(emptyList<WatchItem>(), layer.items)
    }

    @Test
    fun asksANearbyWatchFirstAndPassesItsAnswerOn() {
        layer.reachable = listOf(FAR, NEAR)
        layer.answer = Tasks.forResult("""{"json":7}""".toByteArray())
        assertEquals("""{"json":7}""", request("1").reply)
        layer.reachable = listOf(FAR)
        layer.answer = Tasks.forResult(null)
        assertEquals("""{"error":"failed"}""", request("1").reply)
        assertEquals(listOf("w1", "w2"), layer.asked)
    }

    @Test
    fun saysWhyAWatchDidNotAnswer() {
        layer.reachable = listOf(NEAR)
        for ((code, error) in mapOf(
            WearableStatusCodes.TARGET_NODE_NOT_CONNECTED to "out-of-reach",
            WearableStatusCodes.DATA_ITEM_TOO_LARGE to "too-large",
            WearableStatusCodes.TIMEOUT to "no-answer",
            WearableStatusCodes.INTERNAL_ERROR to "failed",
        )) {
            layer.answer = Tasks.forException(ApiException(Status(code)))
            assertEquals(error, request("1").error)
        }
    }

    // What waits for a watch

    @Test
    fun dropsWhatWaitsForAWatchThatIsGoneOnceItIsOld() {
        layer.withApp = listOf(NEAR)
        val old = time - WatchLink.MOST_AGE - 1
        fun queued(node: String, id: String) =
            layer.hold("phone", "${WatchLink.PHONE_QUEUE}$node/$id", ByteArray(0))
        queued("w1", "$old-a")
        queued("gone", "$old-b")
        queued("gone", "${time - 1}-c")
        link.open()
        // The watch that still has the app gets even the old one, and Google
        // Play services may only be slow to say that the other is there.
        assertEquals(listOf("w1/$old-a", "gone/${time - 1}-c"), layer.queue())
    }

    @Test
    fun keepsWhatWaitsWhenItCannotAskWhichWatchesThereAre() {
        layer.hold("phone", "${WatchLink.PHONE_QUEUE}w1/1-a", ByteArray(0))
        layer.watchesFailure = Exception("Updating.")
        link.open()
        assertEquals(listOf("w1/1-a"), layer.queue())
    }

    @Test
    fun dropsTheOldestOfTooManyForOneWatch() {
        layer.withApp = listOf(NEAR)
        repeat(WatchLink.MOST_WAITING + 1) {
            time++
            assertNull(send("$it").error)
        }
        val left = layer.put().map { it.second }
        assertEquals(WatchLink.MOST_WAITING, left.size)
        assertEquals("1", left.first())
    }

    // What the watch sends

    @Test
    fun handsOverWhatCameWhileTheAppWasClosedInTheOrderItWasSent() {
        waiting("3-c")
        waiting("1-a")
        waiting("2-b")
        layer.hold("w1", WatchLink.WATCH_STATE, "5".toByteArray())
        assertFalse(link.hasUnread)
        link.open()
        assertTrue(link.hasUnread)
        assertTrue(changes > 0)
        assertEquals("5", link.state)
        assertEquals(listOf("1-a", "2-b", "3-c"), ids())
        assertEquals(listOf("1-a", "3-c"), ids("2-b"))
        // Still there until the app has read it.
        assertEquals(4, layer.items.size)
        val read = mutableListOf<Boolean>()
        link.read("1-a") { read += it }
        assertEquals(listOf(true), read)
        assertEquals(listOf("2-b", "3-c"), ids())
        assertEquals(3, layer.items.size)
    }

    @Test
    fun keepsAMessageThatCouldNotBeDeleted() {
        waiting("1-a")
        link.open()
        layer.failure = Exception("Gone.")
        val read = mutableListOf<Boolean>()
        link.read("1-a") { read += it }
        assertEquals(listOf(false), read)
        assertEquals(listOf("1-a"), ids())
    }

    @Test
    fun hearsWhatComesWhileItIsOpenAndNothingOnceItIsClosed() {
        link.open()
        layer.arrive(waiting("1-a"))
        // Twice, as Google Play services may say it.
        layer.arrive(layer.items.single())
        assertEquals(listOf("1-a"), ids())
        link.close()
        layer.arrive(waiting("2-b"))
        assertEquals(listOf("1-a"), ids())
        // It waited there.
        link.open()
        assertEquals(listOf("1-a", "2-b"), ids())
    }

    @Test
    fun takesTheStateThatCameLastFromAnyWatch() {
        link.open()
        fun state(node: String, json: String) =
            layer.arrive(layer.hold(node, WatchLink.WATCH_STATE, json.toByteArray()))
        state("w1", "1")
        state("w2", "2")
        assertEquals("2", link.state)
        state("w1", "3")
        assertEquals("3", link.state)
        // Reading them all again changes nothing, in whatever order they come.
        layer.items.reverse()
        link.open()
        assertEquals("3", link.state)
    }

    @Test
    fun prefersAStateItHeardToAnOlderList() {
        layer.hold("w1", WatchLink.WATCH_STATE, "\"old\"".toByteArray())
        val list = layer.holdNextList()
        link.open()
        layer.arrive(WatchItem("w1", WatchLink.WATCH_STATE, "\"new\"".toByteArray()))
        list()
        assertEquals("\"new\"", link.state)
    }

    @Test
    fun dropsTheOldestOfTooManyUnread() {
        link.open()
        for (i in 1..WatchLink.MOST_WAITING + 1) layer.arrive(waiting("$i-m"))
        assertEquals(WatchLink.MOST_WAITING, layer.items.size)
        assertEquals("2-m", ids().first())
        assertTrue(logs.any { "was dropped" in it })
    }

    @Test
    fun deletesWhatItCannotTakeAndLogsOnlyHowBigItWas() {
        val secret = "secret".repeat(6_000)
        waiting("1-big", secret)
        waiting("a/b", "\"secret\"")
        waiting("i".repeat(101), "\"secret\"")
        layer.hold("w1", "${WatchLink.WATCH_QUEUE}2-text", byteArrayOf(0xC3.toByte(), 0x28))
        layer.hold("w1", "${WatchLink.WATCH_QUEUE}3-none", null)
        layer.hold("w1", WatchLink.WATCH_STATE, secret.toByteArray())
        val other = layer.hold("w1", "/angular-lynx/watch/later", ByteArray(0))
        link.open()
        assertEquals(emptyList<String>(), ids())
        assertNull(link.state)
        assertEquals(listOf(WatchLink.WATCH_STATE, other.path), layer.items.map { it.path })
        assertTrue(logs.any { "36000 bytes" in it })
        assertFalse(logs.any { "secret" in it })
    }

    @Test
    fun saysInADebugBuildThatNothingReadsThem() {
        waiting("1-a")
        link.open()
        layer.arrive(waiting("2-b"))
        val (delay, warn) = delayed.single()
        assertEquals(WatchLink.ANSWER_LIMIT, delay)
        warn()
        assertTrue(logs.single().contains("onMessage"))
    }

    // What the watch asks

    @Test
    fun answersEachQuestionOnce() {
        val first = ask("1")
        val second = ask("2")
        assertEquals(2, uses)
        assertTrue(link.hasQuestions)
        val taken = link.takeQuestions()
        assertEquals(listOf("1", "2"), taken.map { it.json })
        assertFalse(link.hasQuestions)
        assertEquals(0, link.takeQuestions().size)
        link.answer(taken[1].id, "\"two\"")
        assertEquals("""{"json":"two"}""", second.text)
        assertFalse(first.isComplete)
        // Its time is up, and then the app answers after all.
        delayed.forEach { it.second() }
        assertEquals("""{"error":"no-answer"}""", first.text)
        link.answer(taken[0].id, "\"late\"")
        assertEquals("""{"error":"no-answer"}""", first.text)
        assertEquals(0, uses)
    }

    @Test
    fun saysWhyThereIsNoAnswer() {
        val failed = ask("1")
        link.answer(link.takeQuestions().single().id, null)
        assertEquals("""{"error":"failed"}""", failed.text)
        assertEquals("""{"error":"failed"}""", ask("x".repeat(40_000)).text)
        hasPage = false
        assertEquals("""{"error":"not-open"}""", ask("1").text)
        assertEquals(0, uses)
        assertFalse(link.hasQuestions)
    }

    private companion object {
        val NEAR = Watch("w1", isNearby = true)
        val FAR = Watch("w2", isNearby = false)
    }

    /** The Data Layer of a phone, with what every device put in it. */
    private class FakeLayer : DataLayer {
        var connected = emptyList<Watch>()
        var withApp = emptyList<Watch>()
        var reachable = emptyList<Watch>()
        var answer: Task<ByteArray?> = Tasks.forResult(null)
        val asked = mutableListOf<String>()
        val items = mutableListOf<WatchItem>()

        /** What every call fails with. */
        var failure: Exception? = null

        /** What asking for the watches with the app fails with. */
        var watchesFailure: Exception? = null
        private var held: (() -> Unit)? = null
        private var isHolding = false
        private var listener: Pair<String, (WatchItem) -> Unit>? = null

        private fun <T> give(value: T): Task<T> =
            failure?.let { Tasks.forException(it) } ?: Tasks.forResult(value)

        fun hold(node: String, path: String, data: ByteArray?): WatchItem {
            items.removeAll { it.node == node && it.path == path }
            return WatchItem(node, path, data).also { items += it }
        }

        /** Tells whoever listens, as when it comes while the app is open. */
        fun arrive(item: WatchItem) {
            listener?.let { (prefix, put) -> if (item.path.startsWith(prefix)) put(item) }
        }

        /** Has the next list wait, as it was, until the function is called. */
        fun holdNextList(): () -> Unit {
            isHolding = true
            return { held!!() }
        }

        fun put(): List<Pair<String, String>> = items.map { it.path to it.data!!.decodeToString() }

        fun queue(): List<String> = items.map { it.path.removePrefix(WatchLink.PHONE_QUEUE) }

        override fun check(): Task<*> = give(Unit)

        override fun connected() = give(connected)

        override fun withApp(onlyReachable: Boolean): Task<List<Watch>> =
            watchesFailure?.let { Tasks.forException(it) }
                ?: give(if (onlyReachable) reachable else withApp)

        override fun items(prefix: String): Task<List<WatchItem>> {
            val found = items.filter { it.path.startsWith(prefix) }
            if (!isHolding) return give(found)
            isHolding = false
            val source = TaskCompletionSource<List<WatchItem>>()
            held = { source.setResult(found) }
            return source.task
        }

        override fun put(path: String, data: ByteArray): Task<*> =
            give(Unit).also { if (failure == null) hold("phone", path, data) }

        override fun delete(item: WatchItem): Task<*> =
            give(Unit).also {
                if (failure == null) items.removeAll { it.node == item.node && it.path == item.path }
            }

        override fun ask(watch: String, path: String, data: ByteArray): Task<ByteArray?> {
            assertEquals(WatchLink.PHONE_REQUEST, path)
            asked += watch
            return answer
        }

        override fun listen(prefix: String, put: (WatchItem) -> Unit, moved: () -> Unit) {
            listener = prefix to put
        }

        override fun stop() {
            listener = null
        }
    }
}
