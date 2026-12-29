package dev.angularlynx.shell

import com.lynx.tasm.behavior.ui.LynxBaseUI
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Which elements [ScreenReaderCatchUp] readies when TalkBack starts with a
 * page open, and when it does it. The phone test has a screen reader read a
 * page; these are for what it can't set up: TalkBack going off or the page
 * going in the middle of the work, an element that throws, and the time each
 * step takes. They stand in for Lynx's page and for Android, and run what's
 * scheduled themselves.
 */
class ScreenReaderCatchUpTest {
    private val page = StandInPage()
    private val android = StandInSystem()
    private val catchUp = ScreenReaderCatchUp(page, android)

    // Which elements.

    @Test
    fun readiesEveryTextAndPlainView() {
        page.root = root(view(2, text(3), view(4, text(5))))

        startTalkBack()

        // The one around the others first, so each view is moved into place
        // once for each view around it.
        assertEquals(listOf(2, 3, 4, 5), page.readied)
    }

    @Test
    fun leavesAPlainViewAroundAnAndroidControlAsItIs() {
        page.root = root(
            view(2, view(3, native(4, "input")), text(5)),
            view(6, native(7, "scroll-view", view(8, text(9)))),
            view(10, native(11, "app-map")),
        )

        startTalkBack()

        // Not 2, 3, 6 and 10, whose move would take the control with it.
        assertEquals(listOf(5, 8, 9), page.readied)
    }

    @Test
    fun movesWhatLooksTheSameAfterwards() {
        page.root = root(view(2, native(3, "svg"), native(4, "blur-view"), overlay(5, native(6, "input"))))

        startTalkBack()

        // The overlay's field is in the overlay's own window, which doesn't
        // move with it.
        assertEquals(listOf(2), page.readied)
    }

    @Test
    fun readiesANamedElementWhateverIsInIt() {
        page.root = root(view(2, native(3, "video"), named = true))

        startTalkBack()

        assertEquals(listOf(2), page.readied)
    }

    @Test
    fun readiesAnImageOnlyWithAName() {
        page.root = root(
            Element(2, "image", flattened = true),
            Element(3, "image", flattened = true, named = true),
        )

        startTalkBack()

        assertEquals(listOf(3), page.readied)
    }

    @Test
    fun givesAViewItsMissingDelegate() {
        page.root = root(
            Element(2, "view", lacksDelegate = true, children = listOf(native(3, "input"))),
            Element(4, "view"),
        )

        startTalkBack()

        // The first keeps its view, so what's in it doesn't move.
        assertEquals(listOf(2), page.readied)
    }

    @Test
    fun leavesANativeElementWithANameAsItIs() {
        page.root = root(native(2, "pay-button", named = true), view(3, native(4, "map-view", named = true)))

        startTalkBack()

        // Each has put its name on the view inside it, which TalkBack reads.
        assertEquals(emptyList<Int>(), page.readied)
    }

    /**
     * Google's button inside `<pay-button>` or `<add-to-wallet-button>` answers
     * TalkBack's press, and the element sends the app its tap. With a delegate
     * the element could be a second button around that one, which sends the tap
     * too.
     */
    @Test
    fun givesNoDelegateToAnElementThatAnswersAPressItself() {
        for (type in listOf(PayButtonUI::class.java, AddToWalletButtonUI::class.java, MapUI::class.java)) {
            assertFalse(type.simpleName, takesDelegate(withoutConstructor(type) as LynxBaseUI))
        }
        // A plugin's element is a `<view>` to Lynx, with Lynx's delegate.
        assertTrue(takesDelegate(withoutConstructor(HostElementUI::class.java) as LynxBaseUI))
    }

    @Test
    fun waitsForAFieldToLoseTheFocus() {
        val field = native(3, "input").apply { inUse = true }
        page.root = root(view(2, field, named = true), text(4))

        startTalkBack()
        assertEquals(listOf(4), page.readied)
        assertEquals(1, page.finished)

        // Looked at again every second, and no more often.
        assertEquals(ScreenReaderCatchUp.WAIT_MILLIS, android.delay)
        android.runNext()
        assertEquals(listOf(4), page.readied)
        assertEquals(ScreenReaderCatchUp.WAIT_MILLIS, android.delay)

        field.inUse = false
        android.runAll()
        assertEquals(listOf(4, 2), page.readied)
        assertEquals(2, page.finished)
        assertTrue(android.scheduled.isEmpty())
    }

    @Test
    fun waitsForAnOverlayToClose() {
        val sheet = overlay(3, text(4)).apply { inUse = true }
        page.root = root(view(2, sheet, text(5)))

        startTalkBack()
        // What's in the open overlay is on the screen, and is readied.
        assertEquals(listOf(4, 5), page.readied)

        sheet.inUse = false
        android.runAll()
        assertEquals(listOf(4, 5, 2), page.readied)
    }

    // When.

    @Test
    fun doesNothingWhileTalkBackIsOff() {
        page.root = root(text(2))

        assertTrue(android.scheduled.isEmpty())
        assertEquals(0, page.looks)
        assertEquals(1, android.listeners.size)
    }

    @Test
    fun waitsForLynxToHearOfTalkBackToo() {
        page.root = root(text(2))

        // Android calls this listener first, and Lynx's after it.
        android.say(true)
        assertEquals(0, page.looks)
        page.ready = true
        android.runAll()

        assertEquals(listOf(2), page.readied)
    }

    @Test
    fun leavesThePageAloneWhenLynxBuildsNothingForAScreenReader() {
        // An app that turned enableA11y off.
        page.root = root(text(2))

        android.say(true)
        android.runAll()

        assertEquals(0, page.looks)
        assertTrue(page.readied.isEmpty())
    }

    @Test
    fun splitsALongPageAcrossFrames() {
        page.root = root(*Array(10) { text(it + 2) })
        page.nanosEach = ScreenReaderCatchUp.STEP_NANOS / 2

        page.ready = true
        android.say(true)
        android.runNext()
        assertEquals(listOf(2, 3), page.readied)
        assertEquals(ScreenReaderCatchUp.FRAME_MILLIS, android.delay)
        assertEquals(0, page.finished)

        android.runAll()
        assertEquals((2..11).toList(), page.readied)
        // Once, after the last.
        assertEquals(1, page.finished)
        assertEquals(listOf("Readied 10 elements for the screen reader in 5 steps, 25 ms"), android.logged)
    }

    @Test
    fun looksAgainForWhatLynxWasStillBuilding() {
        page.root = root(text(2))
        page.onReady = { if (it == 2) page.root.children += text(3) }

        startTalkBack()

        assertEquals(listOf(2, 3), page.readied)
        assertEquals(1, page.finished)
    }

    @Test
    fun goesOnAfterAnElementThatThrows() {
        page.root = root(text(2), text(3), text(4))
        page.onReady = { if (it == 3) throw IllegalStateException("no view") }

        startTalkBack()

        assertEquals(listOf(2, 4), page.readied)
        // Said once, and not tried again.
        assertEquals(
            listOf(
                "The screen reader can't use element 3: no view",
                "Readied 2 elements for the screen reader in 1 steps, 0 ms",
            ),
            android.logged,
        )
        assertTrue(android.scheduled.isEmpty())
    }

    @Test
    fun givesEachElementOneTurn() {
        // Lynx left it as it was, without a word.
        page.root = root(text(2))
        page.keepsAsItIs = 2

        startTalkBack()

        assertEquals(listOf(2), page.readied)
        assertTrue(android.scheduled.isEmpty())
    }

    @Test
    fun aPageItCannotReadDoesNotCrashTheApp() {
        page.onLook = { throw NullPointerException("no root") }

        startTalkBack()

        assertEquals(listOf("Stopped readying the page for the screen reader: no root"), android.logged)
        assertTrue(android.scheduled.isEmpty())
        // Nor does it end the listening.
        page.onLook = {}
        page.root = root(text(2))
        startTalkBack()
        assertEquals(listOf(2), page.readied)
    }

    @Test
    fun stopsWhenTalkBackGoesOffAndStartsOverWhenItComesBack() {
        page.root = root(text(2), text(3), text(4))
        page.nanosEach = ScreenReaderCatchUp.STEP_NANOS
        page.ready = true
        android.say(true)
        android.runNext()
        assertEquals(listOf(2), page.readied)

        page.ready = false
        android.say(false)
        assertTrue(android.scheduled.isEmpty())
        // Built meanwhile, without a view.
        page.root.children += text(5)

        startTalkBack()
        assertEquals(listOf(2, 3, 4, 5), page.readied)
    }

    @Test
    fun stopsWhenLynxStopsBuildingForAScreenReader() {
        page.root = root(text(2), text(3))
        page.nanosEach = ScreenReaderCatchUp.STEP_NANOS
        page.ready = true
        android.say(true)
        android.runNext()

        // Lynx has heard TalkBack went off, and this hasn't yet.
        page.ready = false
        android.runAll()

        assertEquals(listOf(2), page.readied)
        assertTrue(android.scheduled.isEmpty())
    }

    @Test
    fun aReloadStopsTheWorkAndKeepsListening() {
        page.root = root(text(2), text(3))
        page.nanosEach = ScreenReaderCatchUp.STEP_NANOS
        page.ready = true
        android.say(true)
        android.runNext()

        catchUp.pageStarted()
        assertTrue(android.scheduled.isEmpty())
        assertEquals(1, android.listeners.size)

        // The new page gives out the same signs.
        page.root = root(text(3), text(4))
        android.say(true)
        android.runAll()
        assertEquals(listOf(2, 3, 4), page.readied)
    }

    @Test
    fun closingStopsTheWorkAndTheListening() {
        page.root = root(text(2), text(3))
        page.nanosEach = ScreenReaderCatchUp.STEP_NANOS
        page.ready = true
        android.say(true)
        android.runNext()

        catchUp.close()

        assertTrue(android.scheduled.isEmpty())
        assertTrue(android.listeners.isEmpty())
        assertEquals(listOf(2), page.readied)
        assertFalse(android.logged.any { it.startsWith("Readied") })
    }

    private fun startTalkBack() {
        page.ready = true
        android.say(true)
        // Not past an element that has to wait, which is looked at for as
        // long as it does.
        while (android.scheduled.isNotEmpty() && android.delay < ScreenReaderCatchUp.WAIT_MILLIS) android.runNext()
    }

    private fun root(vararg children: Element) = Element(1, "page", children = children.toList())

    private fun view(sign: Int, vararg children: Element, named: Boolean = false) =
        Element(sign, "view", flattened = true, named = named, children = children.toList())

    private fun text(sign: Int) = Element(sign, "text", flattened = true)

    private fun native(sign: Int, tag: String, vararg children: Element, named: Boolean = false) =
        Element(sign, tag, named = named, children = children.toList())

    private fun overlay(sign: Int, vararg children: Element) = native(sign, "overlay", *children)

    private class Element(
        override val sign: Int,
        override val tag: String,
        override var flattened: Boolean = false,
        override var lacksDelegate: Boolean = false,
        override val named: Boolean = false,
        override var children: List<Element> = emptyList(),
    ) : PageElement {
        override var inUse = false

        fun find(sign: Int): Element? =
            if (this.sign == sign) this else children.firstNotNullOfOrNull { it.find(sign) }
    }

    private inner class StandInPage : ScreenReaderCatchUp.Page {
        var root = Element(1, "page")
        val readied = mutableListOf<Int>()
        var looks = 0
        var finished = 0
        var nanosEach = 0L
        var onReady: (Int) -> Unit = {}
        var onLook: () -> Unit = {}
        var keepsAsItIs = 0
        override var ready = false

        override fun root(): PageElement {
            looks++
            onLook()
            return root
        }

        override fun ready(sign: Int) {
            onReady(sign)
            android.now += nanosEach
            readied += sign
            if (sign != keepsAsItIs) root.find(sign)?.apply {
                flattened = false
                lacksDelegate = false
            }
        }

        override fun finish() {
            finished++
        }
    }

    private class StandInSystem : ScreenReaderCatchUp.System {
        val listeners = mutableListOf<(Boolean) -> Unit>()
        val scheduled = ArrayDeque<Pair<Runnable, Long>>()
        val logged = mutableListOf<String>()
        var now = 0L
        private var ran = 0
        val delay get() = scheduled.first().second

        fun say(on: Boolean) = listeners.toList().forEach { it(on) }

        fun runNext() {
            check(++ran < 100) { "The work never ends" }
            scheduled.removeFirst().first.run()
        }

        fun runAll() {
            while (scheduled.isNotEmpty()) runNext()
        }

        override fun listen(changed: (Boolean) -> Unit): () -> Unit {
            listeners += changed
            return { listeners -= changed }
        }

        override fun schedule(step: Runnable, delayMillis: Long) {
            scheduled += step to delayMillis
        }

        override fun cancel(step: Runnable) {
            scheduled.removeAll { it.first === step }
        }

        override fun nanoTime() = now

        override fun log(message: String, error: Throwable?) {
            logged += if (error == null) message else "$message: ${error.message}"
        }
    }
}
