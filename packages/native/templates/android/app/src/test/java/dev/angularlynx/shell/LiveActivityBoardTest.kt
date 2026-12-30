package dev.angularlynx.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What [LiveActivityBoard] makes of the notifications that are there and the
 * ones that went, and how it paces the changes. The emulator can't hold back a
 * dismissal or skip eight hours, so a stand-in for Android's shade does.
 */
class LiveActivityBoardTest {
    private val shade = FakeShade()
    private var clock = 1_800_000_000_000L
    private var saved: String? = null
    private var changes = 0
    private val timers = mutableListOf<Pair<Long, () -> Unit>>()
    private var board = open()

    private fun open() = LiveActivityBoard(
        shade,
        saved,
        save = { saved = it },
        now = { clock },
        uptime = { clock },
        later = { wait, work -> timers += (clock + wait) to work },
        changed = { changes++ },
    )

    private fun pass(time: Long) {
        val end = clock + time
        while (true) {
            val next = timers.filter { it.first <= end }.minByOrNull { it.first } ?: break
            timers.remove(next)
            clock = maxOf(clock, next.first)
            next.second()
        }
        clock = end
    }

    private fun start(id: String, content: String = content("Pasta"), route: String? = null) =
        board.start(LiveActivity(id, "timer", route, clock, content))

    private fun content(title: String, more: String = "") = """{"title":"$title"$more}"""

    /** The app is closed and opened again. */
    private fun restart() {
        timers.clear()
        board = open()
    }

    @Test
    fun `shows one for eight hours at most`() {
        start("a")
        assertEquals(listOf("a Pasta 28800000"), shade.log)
        pass(60_000)
        assertTrue(board.update("a", content("Rice")))
        assertEquals("a Rice 28740000", shade.log.last())
    }

    @Test
    fun `changes one once a second, and ends on the newest`() {
        start("a")
        for (step in 1..5) assertTrue(board.update("a", content("Step $step")))
        assertEquals(1, shade.log.size)
        pass(1_000)
        assertEquals(listOf("a Pasta 28800000", "a Step 5 28799000"), shade.log)
        pass(10_000)
        assertEquals(2, shade.log.size)
    }

    @Test
    fun `paces each by itself`() {
        start("a")
        start("b")
        board.update("b", content("Rice"))
        pass(1_000)
        assertEquals(listOf("a Pasta 28800000", "b Pasta 28800000", "b Rice 28799000"), shade.log)
    }

    @Test
    fun `doesn't show a change that waited once the app has ended it`() {
        start("a")
        board.update("a", content("Rice"))
        board.end("a", null, 5_000)
        pass(5_000)
        assertEquals(listOf("a Pasta 28800000", "a ended Rice 5000"), shade.log)
    }

    @Test
    fun `ends one with what it shows, with something else, or at once`() {
        start("a")
        start("b")
        start("c")
        board.end("a", null, 10)
        board.end("b", content("Done"), 10)
        board.end("c", content("Done"), 0)
        board.end("d", null, 10)
        assertEquals(listOf("a ended Pasta 10", "b ended Done 10", "c removed"), shade.log.drop(3))
        assertEquals(emptyList<LiveActivity>(), board.running())
        assertEquals(emptyList<GoneActivity>(), board.takeGone())
        assertEquals(0, changes)
    }

    @Test
    fun `tells of a dismissal once, and brings nothing back`() {
        start("a", route = "/timers/a")
        pass(5_000)
        shade.dismiss("a")
        board.removed("a")
        board.removed("a")
        assertEquals(1, changes)
        assertFalse(board.update("a", content("Rice")))
        board.end("a", null, 10)
        assertEquals(listOf(GoneActivity("a", "timer", "/timers/a", "dismissed")), board.takeGone())
        assertEquals(emptyList<GoneActivity>(), board.takeGone())
        assertEquals(listOf("a Pasta 28800000", "a removed"), shade.log)
    }

    @Test
    fun `takes one off again that a change brought back as it was dismissed`() {
        start("a")
        pass(1_000)
        shade.dismiss("a")
        board.update("a", content("Rice"))
        assertEquals(setOf("a"), shade.shown())
        board.removed("a")
        assertEquals(emptySet<String>(), shade.shown())
    }

    @Test
    fun `waits for Android to say why one isn't there`() {
        start("a")
        pass(5_000)
        shade.dismiss("a")
        assertEquals(emptyList<LiveActivity>(), board.running())
        assertFalse(board.update("a", content("Rice")))
        board.end("b", null, 10)
        assertEquals(0, changes)
        board.removed("a")
        pass(5_000)
        assertEquals("dismissed", board.takeGone().single().reason)
        assertEquals(1, changes)
    }

    @Test
    fun `ends one the person has dismissed without showing it again`() {
        start("a")
        pass(5_000)
        shade.dismiss("a")
        board.end("a", content("Done"), 10)
        board.removed("a")
        assertEquals(listOf("a Pasta 28800000"), shade.log)
        assertEquals(emptyList<GoneActivity>(), board.takeGone())
    }

    @Test
    fun `knows the activities it started before it was closed`() {
        start("a", route = "/timers/a")
        start("b")
        restart()
        assertEquals(listOf("a", "b"), board.running().map { it.id })
        assertEquals("/timers/a", board.running().first().route)
        assertNull(board.running().last().route)
        // At once: nothing has been posted since.
        assertTrue(board.update("a", content("Rice")))
        assertEquals("a Rice 28800000", shade.log.last())
        board.end("b", null, 10)
        assertEquals("b ended Pasta 10", shade.log.last())
    }

    @Test
    fun `hears of a dismissal while it was closed`() {
        start("a")
        restart()
        shade.dismiss("a")
        board.removed("a")
        restart()
        assertEquals("dismissed", board.takeGone().single().reason)
        restart()
        assertEquals(emptyList<GoneActivity>(), board.takeGone())
    }

    @Test
    fun `counts one that went without a word as ended, as after a restart of the phone`() {
        start("a")
        shade.clear()
        pass(60_000)
        restart()
        assertEquals(emptyList<LiveActivity>(), board.running())
        pass(LiveActivityBoard.SETTLE_MS)
        assertEquals(1, changes)
        assertEquals("ended", board.takeGone().single().reason)
    }

    @Test
    fun `gives a new one time to appear`() {
        start("a")
        shade.clear()
        assertEquals(1, board.running().size)
        pass(1_000)
        shade.show(board.running().single(), 1)
        pass(5_000)
        assertEquals(1, board.running().size)
        assertEquals(0, changes)
    }

    @Test
    fun `ends one after eight hours, whoever notices`() {
        start("a")
        start("b")
        // Android's timer, which is a little early.
        pass(LiveActivityBoard.LONGEST_MS - 1_000)
        shade.dismiss("a")
        board.removed("a")
        pass(1_000)
        assertEquals(emptyList<LiveActivity>(), board.running())
        assertEquals(listOf("a" to "ended", "b" to "ended"), board.takeGone().map { it.id to it.reason })
        assertEquals("b removed", shade.log.last())
    }

    @Test
    fun `stops a countdown at zero`() {
        start("a", content("Pasta", ""","endsAt":${clock + 60_000}"""))
        pass(59_999)
        assertEquals(1, shade.log.size)
        pass(1)
        assertEquals("a Pasta 28740000", shade.log.last())
        pass(60_000)
        assertEquals(2, shade.log.size)
    }

    @Test
    fun `leaves a countdown that has changed`() {
        start("a", content("Pasta", ""","endsAt":${clock + 60_000}"""))
        pass(5_000)
        board.update("a", content("Rice"))
        pass(60_000)
        assertEquals(2, shade.log.size)
    }

    @Test
    fun `keeps the last fifty for an app that never asks`() {
        for (index in 1..60) {
            start("$index")
            shade.dismiss("$index")
            board.removed("$index")
        }
        assertEquals((11..60).map { "$it" }, board.takeGone().map { it.id })
    }

    @Test
    fun `starts afresh from something it can't read`() {
        for (text in listOf("", "[]", "{}", """{"activities":[{"id":"a"}],"gone":[]}""")) {
            saved = text
            restart()
            assertEquals(emptyList<LiveActivity>(), board.running())
            assertEquals(emptyList<GoneActivity>(), board.takeGone())
        }
    }

    @Test
    fun `reads what the runtime made`() {
        val all = """{"title":"Sam","text":"On the way","shortText":"12 min","progress":0.4,"endsAt":5,"values":{"a":1}}"""
        assertEquals(LiveActivityContent("Sam", "On the way", "12 min", 0.4, 5), LiveActivityContent.read(all))
        assertEquals(LiveActivityContent("Sam", null, null, null, null), LiveActivityContent.read("""{"title":"Sam"}"""))
    }

    private class FakeShade : ActivityShade {
        val log = mutableListOf<String>()
        private val ids = mutableSetOf<String>()

        fun dismiss(id: String) = ids.remove(id)

        fun clear() = ids.clear()

        override fun show(activity: LiveActivity, timeout: Long) {
            ids += activity.id
            log += "${activity.id} ${title(activity)} $timeout"
        }

        override fun showEnded(activity: LiveActivity, timeout: Long) {
            log += "${activity.id} ended ${title(activity)} $timeout"
        }

        override fun remove(id: String) {
            ids -= id
            log += "$id removed"
        }

        override fun shown(): Set<String> = ids.toSet()

        private fun title(activity: LiveActivity) = LiveActivityContent.read(activity.content).title
    }
}
