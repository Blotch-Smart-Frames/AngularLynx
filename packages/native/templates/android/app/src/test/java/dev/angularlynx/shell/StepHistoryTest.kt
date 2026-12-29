package dev.angularlynx.shell

import com.lynx.react.bridge.JavaOnlyMap
import java.io.File
import java.util.concurrent.Executor
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * How [StepHistory] shares Health Connect's permission screen between
 * `LynxMotion.stepsBetween()` calls. Health Connect stops showing it after
 * two refusals, so a call that showed it a second time could leave the
 * person unable to allow step history after a single "no". The emulator
 * can't hold one call's permission check open while another call's screen
 * is answered, so these tests do it with a stand-in for Health Connect and
 * MainActivity.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class StepHistoryTest {
    private val health = FakeHealth()
    private val host = FakeHost(health)
    private val results = mutableListOf<JavaOnlyMap>()
    private lateinit var history: StepHistory

    @get:Rule
    val folder = TemporaryFolder()

    /** Since when the app has had a permission, which LynxHealth's reads go by. */
    private lateinit var since: AllowedSince
    private var now = 0L

    @Before
    fun makeSince() {
        since = AllowedSince(File(folder.root, "allowed")) { now }
    }

    @After
    fun close() = history.close()

    @Test
    fun overlappingReadsShareOneRequestAndItsRefusal() = test {
        read()
        read()
        advanceUntilIdle()
        assertEquals(1, host.requests.size)

        host.answer(granted = false)
        advanceUntilIdle()

        assertEquals(listOf(DENIED, DENIED), errors())
        assertEquals(1, host.requests.size)
    }

    @Test
    fun overlappingReadsShareAGrant() = test {
        health.steps = 1234
        read()
        read()
        advanceUntilIdle()

        host.answer(granted = true)
        advanceUntilIdle()

        assertEquals(1, host.requests.size)
        assertEquals(listOf(1234.0, 1234.0), results.map { it.getDouble("steps") })
    }

    @Test
    fun aReadWhoseCheckIsHeldTakesTheAnswerOfARequestOpenedMeanwhile() = test {
        // The first read's check is held until after the second read's
        // request has opened and been refused.
        val held = health.holdNextCheck()
        read()
        read()
        advanceUntilIdle()
        host.answer(granted = false)
        advanceUntilIdle()
        assertEquals(listOf(DENIED), errors())

        held.complete(Unit)
        advanceUntilIdle()

        assertEquals(listOf(DENIED, DENIED), errors())
        assertEquals(1, host.requests.size)
    }

    @Test
    fun aReadMadeWhileTheRequestIsOpenTakesItsAnswerAfterItCloses() = test {
        read()
        advanceUntilIdle()
        assertEquals(1, host.requests.size)
        // Made while the request is open, but checked only once the person
        // has refused: it takes that refusal rather than asking again.
        val held = health.holdNextCheck()
        read()
        advanceUntilIdle()
        host.answer(granted = false)
        advanceUntilIdle()

        held.complete(Unit)
        advanceUntilIdle()

        assertEquals(listOf(DENIED, DENIED), errors())
        assertEquals(1, host.requests.size)
    }

    @Test
    fun aReadMadeWhileTheRequestIsOpenTakesItsAnswerWhenItStartsAfterItCloses() = test {
        read()
        advanceUntilIdle()
        // The person refuses, and the second read comes in before the
        // request's coroutine has taken the answer, so the request is still
        // open. That read's coroutine starts after the request closes: what
        // it takes is decided as the call comes in, not as it starts.
        host.answer(granted = false)
        read()
        advanceUntilIdle()

        assertEquals(listOf(DENIED, DENIED), errors())
        assertEquals(1, host.requests.size)
    }

    @Test
    fun aReadMadeAfterARequestClosesAsksAgain() = test {
        read()
        advanceUntilIdle()
        host.answer(granted = false)
        advanceUntilIdle()

        read()
        advanceUntilIdle()

        assertEquals(2, host.requests.size)
        host.answer(granted = true)
        advanceUntilIdle()
        assertEquals(listOf(DENIED, null), errors())
    }

    @Test
    fun aReadWithThePermissionAsksNothing() = test {
        health.granted += StepHistory.READ_STEPS
        health.steps = 42
        read()
        advanceUntilIdle()

        assertEquals(0, host.requests.size)
        assertEquals(42.0, results.single().getDouble("steps"), 0.0)
    }

    @Test
    fun aRangeThatEndsWhereItStartsHoldsNoSteps() = test {
        health.granted += StepHistory.READ_STEPS
        health.steps = 42
        read(start = 1000.0, end = 1000.0)
        advanceUntilIdle()

        assertEquals(0.0, results.single().getDouble("steps"), 0.0)
        assertEquals(0, health.stepReads)
    }

    @Test
    fun anotherOpenPromptAnswersBusy() = test {
        host.busy = true
        read()
        read()
        advanceUntilIdle()

        assertEquals(listOf("busy", "busy"), errors())
    }

    @Test
    fun withoutAScreenTheReadFailsRatherThanRefused() = test(host = null) {
        // As in a background refresh: nobody was asked.
        read()
        advanceUntilIdle()

        assertEquals(listOf("failed"), errors())
        assertEquals(PermissionPrompt.noScreen.message, results.single().getString("message"))
        assertEquals(0, host.requests.size)
    }

    @Test
    fun withoutHealthConnectTheReadIsUnavailable() = test {
        health.unavailable = "No Health Connect"
        read()
        advanceUntilIdle()

        assertEquals(listOf("unavailable"), errors())
        assertEquals("No Health Connect", results.single().getString("message"))
        assertEquals(0, host.requests.size)
    }

    @Test
    fun aPermissionTakenBackBeforeTheReadIsRefused() = test {
        health.granted += StepHistory.READ_STEPS
        health.revoked = true
        read()
        advanceUntilIdle()

        assertEquals(listOf(DENIED), errors())
    }

    @Test
    fun aReadRefusedInTheBackgroundDoesNotSayThePersonRefused() = test {
        health.granted += StepHistory.READ_STEPS
        health.inBackground = true
        read()
        advanceUntilIdle()

        assertEquals(listOf("failed"), errors())
        assertEquals(0, host.requests.size)

        // Back in front, the same permission reads the steps.
        health.inBackground = false
        health.steps = 42
        read()
        advanceUntilIdle()
        assertEquals(42.0, results.last().getDouble("steps"), 0.0)
    }

    @Test
    fun theFirstPermissionIsNotedAsThePersonAllowsIt() = test {
        now = 1_000
        read()
        advanceUntilIdle()
        now = 2_000
        host.answer(granted = true)
        advanceUntilIdle()

        // LynxHealth first looks days later.
        now = 900_000_000
        assertEquals(2_000L, since.note(health.granted))
    }

    @Test
    fun refusingTheStepsKeepsSinceWhenTheAppHasHadAnother() = test {
        health.granted += "android.permission.health.READ_SLEEP"
        now = 1_000
        read()
        advanceUntilIdle()
        now = 2_000
        host.answer(granted = false)
        advanceUntilIdle()

        assertEquals(listOf(DENIED), errors())
        assertEquals(1_000L, since.note(health.granted))
    }

    private var readHost: PermissionHost? = host

    /**
     * Runs [body] with a [StepHistory] whose coroutines run on the test's
     * scheduler, so a test decides when each step happens, and whose UI
     * thread is the test's own.
     */
    private fun test(host: PermissionHost? = this.host, body: suspend TestScope.() -> Unit) = runTest {
        readHost = host
        history = StepHistory(health, since, Executor { it.run() }, StandardTestDispatcher(testScheduler))
        body()
    }

    private fun read(start: Double = 0.0, end: Double = 86_400_000.0) =
        history.read(start, end, readHost) { results += it }

    /** Each read's error code, or null for one that read the steps. */
    private fun errors() = results.map { if (it.hasKey("error")) it.getString("error") else null }

    private class FakeHealth : StepHistory.Health {
        var unavailable: String? = null
        val granted = mutableSetOf<String>()
        var steps = 0L
        var stepReads = 0

        /** The person takes the permission back between the check and the read. */
        var revoked = false

        /** Health Connect refuses the read, with the permission still granted. */
        var inBackground = false
        private val holds = ArrayDeque<CompletableDeferred<Unit>>()

        /** Holds the next permission check until the returned deferred completes. */
        fun holdNextCheck() = CompletableDeferred<Unit>().also { holds.addLast(it) }

        override fun unavailable() = unavailable

        override suspend fun granted(): Set<String> {
            holds.removeFirstOrNull()?.await()
            return granted.toSet()
        }

        override suspend fun steps(start: Long, end: Long): Long {
            stepReads++
            if (revoked) {
                granted -= StepHistory.READ_STEPS
                throw SecurityException("READ_STEPS was revoked")
            }
            if (inBackground) throw SecurityException("The app is in the background")
            return steps
        }
    }

    /** MainActivity's launcher: one request at a time, answered by the test. */
    private class FakeHost(private val health: FakeHealth) : PermissionHost {
        val requests = mutableListOf<(Set<String>) -> Unit>()
        private var open: ((Set<String>) -> Unit)? = null
        var busy = false

        override fun requestPermissions(names: Array<String>, done: (Map<String, Boolean>) -> Unit) =
            throw UnsupportedOperationException("StepHistory asks only for Health Connect's permissions")

        override fun requestHealthPermissions(names: Set<String>, done: (Set<String>) -> Unit): Boolean {
            if (busy || open != null) return false
            requests += done
            open = done
            return true
        }

        /**
         * The person answers the open request. Android 14 and later report only
         * what was asked for, and not what else the app has.
         */
        fun answer(granted: Boolean) {
            val done = checkNotNull(open) { "No request is open" }
            open = null
            if (granted) health.granted += StepHistory.READ_STEPS
            done(if (granted) setOf(StepHistory.READ_STEPS) else emptySet())
        }
    }

    private companion object {
        const val DENIED = "permission-denied"
    }
}
