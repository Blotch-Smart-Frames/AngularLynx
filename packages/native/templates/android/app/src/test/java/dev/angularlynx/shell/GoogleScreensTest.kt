package dev.angularlynx.shell

import java.util.concurrent.CancellationException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * How the screens of Google's services wait for each other. A regression
 * leaves a call of the app's without an answer for as long as the page is
 * open, or shows the person a screen nobody waits for.
 */
class GoogleScreensTest {
    private val opened = mutableListOf<String>()
    private var isGoing = false
    private val screens = GoogleScreens<String, String> { screen ->
        if (isGoing) throw IllegalStateException("The activity is going")
        opened += screen
    }

    private fun show(screen: String) = CompletableFuture<String>().also { screens.show(screen, it) }

    private fun CompletableFuture<String>.answer() = get(1, TimeUnit.SECONDS)

    @Test
    fun twoServicesThatAskAtOnceEachGetTheirAnswer() {
        val tasks = show("tasks")
        val drive = show("drive")
        assertEquals(listOf("tasks"), opened)

        screens.close("allowed")
        assertEquals("allowed", tasks.answer())
        assertFalse(drive.isDone)
        assertEquals(listOf("tasks", "drive"), opened)

        screens.close("refused")
        assertEquals("refused", drive.answer())
        assertFalse(screens.isOpen)
    }

    @Test
    fun oneIsOpenUntilTheLastHasClosed() {
        assertFalse(screens.isOpen)
        show("tasks")
        show("drive")
        screens.close("allowed")
        assertTrue(screens.isOpen)
        screens.close("allowed")
        assertFalse(screens.isOpen)

        show("tasks")
        assertEquals(listOf("tasks", "drive", "tasks"), opened)
    }

    @Test
    fun aCallWhosePageClosedWhileItWaitedShowsNoScreen() {
        show("tasks")
        val gone = show("gone")
        val drive = show("drive")
        gone.cancel(false)

        screens.close("allowed")
        assertEquals(listOf("tasks", "drive"), opened)
        screens.close("allowed")
        assertEquals("allowed", drive.answer())
        assertThrows(CancellationException::class.java) { gone.answer() }
    }

    @Test
    fun theOpenScreenStillClosesForTheNextWhenItsPageIsGone() {
        show("tasks").cancel(false)
        val drive = show("drive")
        assertEquals(listOf("tasks"), opened)

        screens.close("allowed")
        screens.close("refused")
        assertEquals("refused", drive.answer())
    }

    @Test
    fun everyCallIsAnsweredWhenTheActivityIsGoing() {
        val tasks = show("tasks")
        val drive = show("drive")
        isGoing = true
        screens.close("allowed")

        assertEquals("allowed", tasks.answer())
        assertThrows(ExecutionException::class.java) { drive.answer() }
        assertThrows(ExecutionException::class.java) { show("later").answer() }
        assertFalse(screens.isOpen)
    }

    @Test
    fun aScreenOfAnActivityAndroidMadeAgainBelongsToNobody() {
        screens.close("allowed")
        assertEquals("refused", show("tasks").also { screens.close("refused") }.answer())
    }
}
