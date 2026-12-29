package dev.angularlynx.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * How [PermissionPrompt], the wait every module that asks for a permission
 * keeps, answers the calls waiting for its prompt. A regression asks twice,
 * never answers a call, or lets a module take a prompt nobody answered for a
 * refusal: the app then sends the person to Settings, though they refused
 * nothing. Those depend on timing the emulator can't set up: a second call
 * while the first call's prompt is open, another module's prompt open at the
 * same moment, the page closing between the call and the prompt. So these
 * tests run the module's thread and the main thread themselves, a step at a
 * time, and stand in for the activity's [PermissionHost].
 *
 * The modules are LynxModules, which the JVM can't make. They keep a refusal
 * only in the prompt's `answered`, so [refused] here goes as theirs do.
 */
class PermissionPromptTest {
    // What's posted to each thread, run when a test says so.
    private val moduleThread = ArrayDeque<() -> Unit>()
    private val mainThread = ArrayDeque<() -> Unit>()

    private val host = StandInHost()
    private var hostLent: PermissionHost? = host
    private var closed = false

    // What the person let the app use, as Android would answer a module that
    // checks the permission.
    private val granted = mutableSetOf<String>()

    // How often the person answered, and whether they refused, as a module
    // keeps it.
    private var answered = 0
    private var refused = false

    // What each call was answered, in order.
    private val answers = mutableListOf<String>()

    private val prompt = promptFor(CAMERA) { hostLent }

    @Test
    fun aCallWhileThePromptIsOpenWaitsForItsAnswer() {
        ask("first")
        runThreads()
        assertEquals(listOf(listOf(CAMERA)), host.shown)

        ask("second")
        runThreads()

        // One prompt, and nobody answered while it's open.
        assertEquals(1, host.shown.size)
        assertTrue(answers.isEmpty())

        answer(CAMERA to true)
        // The answer comes on the module's thread, where its state is: the
        // module keeps it there, and only then are the calls answered.
        // Nothing of it runs on the main thread.
        runMain()
        assertEquals(0, answered)
        assertTrue(answers.isEmpty())
        runThreads()

        assertEquals(listOf("first: answered", "second: answered"), answers)
        // The module hears of it once, however many calls waited.
        assertEquals(1, answered)
        assertFalse(refused)
    }

    @Test
    fun aRefusalIsAnAnswerTheModuleKeepsBeforeTheCallsHearOfIt() {
        prompt.ask { answers += "refused: $refused" }
        runThreads()
        answer(CAMERA to false)
        runThreads()

        // No error: the call checks the permission, and answers `denied`.
        assertEquals(listOf("refused: true"), answers)
    }

    @Test
    fun aCallBeforeThePromptHasShownJoinsIt() {
        // The second call comes while the first one's prompt is still
        // posted to the main thread.
        ask("first")
        ask("second")
        runThreads()

        assertEquals(1, host.shown.size)
        answer(CAMERA to false)
        runThreads()
        assertEquals(listOf("first: answered", "second: answered"), answers)
    }

    @Test
    fun anotherModulesPromptOpenAnswersEveryCallWaitingBusy() {
        // Two modules ask through MainActivity's host, which shows one
        // prompt at a time.
        val activity = PermissionRequests(prompt = { names -> host.shown += names.toList() }, rationale = { false })
        val camera = promptFor(CAMERA) { activity }
        val microphone = promptFor(MICROPHONE, busy = "busy") { activity }
        camera.ask { answers += "camera: ${told(it)}" }
        runThreads()

        microphone.ask { answers += "first: ${told(it)}" }
        microphone.ask { answers += "second: ${told(it)}" }
        // Found busy on the main thread, and answered on the module's.
        runMain()
        assertTrue(answers.isEmpty())
        runThreads()

        // Busy, never refused: the person was asked nothing.
        val busy = "Another permission prompt is open: try again once it's answered."
        assertEquals(listOf("first: busy, $busy", "second: busy, $busy"), answers)
        assertNothingAnswered()
        assertEquals(listOf(listOf(CAMERA)), host.shown)

        // A service whose error codes have no `busy` answers `failed`.
        promptFor(READ_STORAGE) { activity }.ask { answers += "storage: ${told(it)}" }
        runThreads()
        assertEquals("storage: failed, $busy", answers.last())

        // The camera's prompt still gets its answer, and the microphone's
        // shows once it has closed.
        activity.permissionsAnswered(mapOf(CAMERA to true))
        runThreads()
        assertEquals("camera: answered", answers.last())
        microphone.ask { answers += "third: ${told(it)}" }
        runThreads()
        assertEquals(listOf(listOf(CAMERA), listOf(MICROPHONE)), host.shown)
    }

    @Test
    fun aPageWithoutAScreenRefusesNothing() {
        // As in a background refresh, which has no activity.
        hostLent = null

        ask("first")
        ask("second")
        runThreads()

        val noScreen = "failed, ${PermissionPrompt.noScreen.message}"
        assertEquals(listOf("first: $noScreen", "second: $noScreen"), answers)
        assertNothingAnswered()

        // The app has a screen once the person opens it, and asks them then.
        hostLent = host
        ask("third")
        runThreads()
        assertEquals(listOf(listOf(CAMERA)), host.shown)
    }

    @Test
    fun aLauncherThatThrowsAnswersEveryCallWaitingClosed() {
        // The activity's launcher throws once the activity is going.
        host.launchFails = IllegalStateException("unregistered")

        ask("first")
        ask("second")
        // Found closed on the main thread, and answered on the module's.
        runMain()
        assertTrue(answers.isEmpty())
        runThreads()

        assertEquals(listOf("first: $PAGE_CLOSED", "second: $PAGE_CLOSED"), answers)
        assertNothingAnswered()

        // Nothing was left open: the next call asks.
        host.launchFails = null
        ask("third")
        runThreads()
        assertEquals(listOf(listOf(CAMERA)), host.shown)
    }

    @Test
    fun aPageClosedBeforeThePromptIsPostedAsksNothing() {
        ask("first")
        // Lynx lets the module go before the main thread runs the prompt.
        closed = true
        runThreads()

        assertTrue(host.shown.isEmpty())
        // The module's destroy() answers the calls waiting.
        assertTrue(answers.isEmpty())
        prompt.cancel()
        assertEquals(listOf("first: $PAGE_CLOSED"), answers)
        assertNothingAnswered()
    }

    @Test
    fun cancelAnswersEveryCallWaitingOnce() {
        ask("first")
        ask("second")
        runThreads()

        prompt.cancel()
        assertEquals(listOf("first: $PAGE_CLOSED", "second: $PAGE_CLOSED"), answers)

        // The prompt's answer, if it comes, reaches nobody a second time.
        answer(CAMERA to true)
        runThreads()
        assertEquals(2, answers.size)
    }

    @Test
    fun aCallAnsweredCanAskAgainStraightAway() {
        // A call that needs a second answer (Notifications' schedule after
        // requestPermission, say) asks as soon as it has the first.
        prompt.ask { error ->
            answers += "first: ${told(error)}"
            ask("again")
        }
        runThreads()

        answer(CAMERA to false)
        runThreads()

        // A new prompt for the call that asked again, rather than the
        // first prompt's answer, which it didn't wait for.
        assertEquals(listOf("first: answered"), answers)
        assertEquals(listOf(listOf(CAMERA), listOf(CAMERA)), host.shown)
        answer(CAMERA to true)
        runThreads()
        assertEquals("again: answered", answers.last())
    }

    @Test
    fun aPromptThatClosesWithoutAnAnswerRefusesNothing() {
        ask("first")
        ask("second")
        runThreads()

        // Android's answer for a request it canceled names no permission.
        answer()
        runThreads()

        val unanswered = "failed, The permission prompt closed before the person answered: try again."
        assertEquals(listOf("first: $unanswered", "second: $unanswered"), answers)
        assertNothingAnswered()

        // Asking again shows the prompt, and a refusal there is one.
        ask("third")
        runThreads()
        assertEquals(listOf(listOf(CAMERA), listOf(CAMERA)), host.shown)
        answer(CAMERA to false)
        runThreads()
        assertEquals("third: answered", answers.last())
        assertTrue(refused)
    }

    @Test
    fun canAskAgainTellsDeniedFromUndetermined() {
        val storage = promptFor(READ_STORAGE, WRITE_STORAGE) { hostLent }

        // Refused for good (or never asked): only Settings can change it.
        assertFalse(storage.canAskAgain())

        // Android shows the prompt again after a first refusal of either.
        host.askAgain = setOf(WRITE_STORAGE)
        assertTrue(storage.canAskAgain())

        // An app without a host can't ask at all.
        hostLent = null
        assertFalse(storage.canAskAgain())
    }

    private fun ask(caller: String) = prompt.ask { answers += "$caller: ${told(it)}" }

    private fun told(error: PermissionPrompt.Error?) = error?.let { "${it.code}, ${it.message}" } ?: "answered"

    /** A prompt for [names], whose module keeps a refusal as the shell's do. */
    private fun promptFor(vararg names: String, busy: String = "failed", host: () -> PermissionHost?) =
        PermissionPrompt(
            names = arrayOf(*names),
            host = host,
            post = { moduleThread += it },
            postMain = { mainThread += it },
            closed = { closed },
            busy = busy,
            answered = {
                answered++
                refused = !granted.containsAll(names.toList())
            },
        )

    /** Android's answer to the prompt that's open: each permission it names, granted or not. */
    private fun answer(vararg results: Pair<String, Boolean>) {
        results.forEach { (name, allowed) -> if (allowed) granted += name }
        host.answer(mapOf(*results))
    }

    /** The module kept nothing: the state is what it was before the prompt. */
    private fun assertNothingAnswered() {
        assertEquals(0, answered)
        assertFalse(refused)
    }

    /** Runs what's posted to the main thread, and nothing posted to the module's. */
    private fun runMain() {
        while (mainThread.isNotEmpty()) mainThread.removeFirst()()
    }

    /** Runs what's posted to the main thread and the module's, until neither has any. */
    private fun runThreads() {
        while (mainThread.isNotEmpty() || moduleThread.isNotEmpty()) {
            mainThread.removeFirstOrNull()?.invoke()
            moduleThread.removeFirstOrNull()?.invoke()
        }
    }

    /**
     * Stands in for MainActivity's host: shows a prompt and keeps it open
     * until the test answers it.
     */
    private class StandInHost : PermissionHost {
        val shown = mutableListOf<List<String>>()
        var launchFails: Throwable? = null
        var askAgain = setOf<String>()
        private var open: ((Map<String, Boolean>) -> Unit)? = null

        override fun requestPermissions(names: Array<String>, done: (Map<String, Boolean>) -> Unit): Boolean {
            launchFails?.let { throw it }
            if (open != null) return false
            shown += names.toList()
            open = done
            return true
        }

        override fun canAskAgain(name: String): Boolean = name in askAgain

        /** The person answers the prompt that's open, on the main thread. */
        fun answer(results: Map<String, Boolean>) {
            val done = open ?: return
            open = null
            done(results)
        }
    }

    private companion object {
        const val PAGE_CLOSED = "failed, The page closed before the person answered."
        const val CAMERA = "android.permission.CAMERA"
        const val MICROPHONE = "android.permission.RECORD_AUDIO"
        const val READ_STORAGE = "android.permission.READ_EXTERNAL_STORAGE"
        const val WRITE_STORAGE = "android.permission.WRITE_EXTERNAL_STORAGE"
    }
}
