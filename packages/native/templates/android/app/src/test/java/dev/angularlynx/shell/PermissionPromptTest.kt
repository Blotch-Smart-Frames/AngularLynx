package dev.angularlynx.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * How [PermissionPrompt], the wait every module that asks for a permission
 * keeps, answers the calls waiting for its prompt. A regression asks twice,
 * answers `denied` for a prompt that was only `busy`, or never answers a
 * call. Those depend on timing the emulator can't set up: a second call
 * while the first call's prompt is open, another module's prompt open at the
 * same moment, the page closing between the call and the prompt. So these
 * tests run the module's thread and the main thread themselves, a step at a
 * time, and stand in for the activity's [PermissionHost].
 */
class PermissionPromptTest {
    // What's posted to each thread, run when a test says so.
    private val moduleThread = ArrayDeque<() -> Unit>()
    private val mainThread = ArrayDeque<() -> Unit>()

    private val host = StandInHost()
    private var hostLent: PermissionHost? = host
    private var closed = false

    // How each prompt ended, as the module's settle was told.
    private val ended = mutableListOf<String>()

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

        host.answer(mapOf(CAMERA to true))
        // The answer comes on the module's thread, where its state is: the
        // module settles it there (setting `refused`, say), and only then
        // are the calls answered. Nothing of it runs on the main thread.
        runMain()
        assertTrue(ended.isEmpty())
        assertTrue(answers.isEmpty())
        runThreads()

        assertEquals(listOf("first: answered {$CAMERA=true}", "second: answered {$CAMERA=true}"), answers)
        // The module turns the prompt's end into its answer once.
        assertEquals(listOf("answered {$CAMERA=true}"), ended)
    }

    @Test
    fun aCallBeforeThePromptHasShownJoinsIt() {
        // The second call comes while the first one's prompt is still
        // posted to the main thread.
        ask("first")
        ask("second")
        runThreads()

        assertEquals(1, host.shown.size)
        host.answer(mapOf(CAMERA to false))
        runThreads()
        assertEquals(listOf("first: answered {$CAMERA=false}", "second: answered {$CAMERA=false}"), answers)
    }

    @Test
    fun anotherModulesPromptOpenAnswersEveryCallWaitingBusy() {
        // Two modules ask through MainActivity's host, which shows one
        // prompt at a time.
        val activity = PermissionRequests(prompt = { names -> host.shown += names.toList() }, rationale = { false })
        val camera = promptFor(CAMERA) { activity }
        val microphone = promptFor(MICROPHONE) { activity }
        camera.ask { answers += "camera: $it" }
        runThreads()

        microphone.ask { answers += "first: $it" }
        microphone.ask { answers += "second: $it" }
        // Found busy on the main thread, and answered on the module's.
        runMain()
        assertTrue(ended.isEmpty())
        runThreads()

        // Busy, never refused: the person was asked nothing.
        assertEquals(listOf("first: busy", "second: busy"), answers)
        assertEquals(listOf("busy"), ended)
        assertEquals(listOf(listOf(CAMERA)), host.shown)

        // The camera's prompt still gets its answer, and the microphone's
        // shows once it has closed.
        activity.permissionsAnswered(mapOf(CAMERA to true))
        runThreads()
        assertEquals("camera: answered {$CAMERA=true}", answers.last())
        microphone.ask { answers += "third: $it" }
        runThreads()
        assertEquals(listOf(listOf(CAMERA), listOf(MICROPHONE)), host.shown)
    }

    @Test
    fun noHostCountsAsRefused() {
        hostLent = null

        ask("first")
        ask("second")
        runThreads()

        // The module checks the permission, which it hasn't, and answers
        // `denied`: nothing will ever show the prompt.
        assertEquals(listOf("first: no host", "second: no host"), answers)
        assertEquals(listOf("no host"), ended)
    }

    @Test
    fun aLauncherThatThrowsAnswersEveryCallWaitingClosed() {
        // The activity's launcher throws once the activity is going.
        host.launchFails = IllegalStateException("unregistered")

        ask("first")
        ask("second")
        // Found closed on the main thread, and answered on the module's.
        runMain()
        assertTrue(ended.isEmpty())
        runThreads()

        assertEquals(listOf("first: closed", "second: closed"), answers)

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
        prompt.cancel("page closed")
        assertEquals(listOf("first: page closed"), answers)
        assertTrue(ended.isEmpty())
    }

    @Test
    fun cancelAnswersEveryCallWaitingOnce() {
        ask("first")
        ask("second")
        runThreads()

        prompt.cancel("page closed")
        assertEquals(listOf("first: page closed", "second: page closed"), answers)

        // The prompt's answer, if it comes, reaches nobody a second time.
        host.answer(mapOf(CAMERA to true))
        runThreads()
        assertEquals(2, answers.size)
    }

    @Test
    fun aCallAnsweredCanAskAgainStraightAway() {
        // A call that needs a second answer (Notifications' schedule after
        // requestPermission, say) asks as soon as it has the first.
        prompt.ask { answer ->
            answers += "first: $answer"
            ask("again")
        }
        runThreads()

        host.answer(emptyMap())
        runThreads()

        // A new prompt for the call that asked again, rather than the
        // first prompt's answer, which it didn't wait for.
        assertEquals(listOf("first: answered {}"), answers)
        assertEquals(listOf(listOf(CAMERA), listOf(CAMERA)), host.shown)
        host.answer(mapOf(CAMERA to true))
        runThreads()
        assertEquals("again: answered {$CAMERA=true}", answers.last())
    }

    @Test
    fun anAnswerWithoutAChoiceStillReachesTheModule() {
        // Android closes the prompt without the person answering when the
        // activity goes mid-request, and NotificationsModule and
        // PhotoLibraryModule tell that from a refusal by its empty results.
        ask("first")
        runThreads()

        host.answer(emptyMap())
        runThreads()

        assertEquals(listOf("answered {}"), ended)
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

    private fun ask(caller: String) = prompt.ask { answers += "$caller: $it" }

    /** A prompt for [names] whose module answers with how it ended, as text. */
    private fun promptFor(vararg names: String, host: () -> PermissionHost?) = PermissionPrompt(
        names = arrayOf(*names),
        host = host,
        post = { moduleThread += it },
        postMain = { mainThread += it },
        closed = { closed },
    ) { end ->
        val answer = when (end) {
            is PermissionPrompt.Ended.Answered -> "answered ${end.results}"
            PermissionPrompt.Ended.NoHost -> "no host"
            PermissionPrompt.Ended.Busy -> "busy"
            PermissionPrompt.Ended.Closed -> "closed"
        }
        ended += answer
        answer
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
        const val CAMERA = "android.permission.CAMERA"
        const val MICROPHONE = "android.permission.RECORD_AUDIO"
        const val READ_STORAGE = "android.permission.READ_EXTERNAL_STORAGE"
        const val WRITE_STORAGE = "android.permission.WRITE_EXTERNAL_STORAGE"
    }
}
