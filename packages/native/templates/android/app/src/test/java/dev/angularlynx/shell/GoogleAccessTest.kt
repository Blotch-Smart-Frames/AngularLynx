package dev.angularlynx.shell

import com.google.android.gms.common.Feature
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Status
import com.google.android.gms.common.api.UnsupportedApiCallException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * Whether the shell may read the person's Google Tasks, and when it asks
 * them. A regression shows Google's screen again and again to somebody who
 * refused, shows two at once, or says that somebody nobody has asked refused.
 */
class GoogleAccessTest {
    @get:Rule
    val folder = TemporaryFolder()

    /** Play services, and the person at Google's screen. */
    private class Google : GoogleAuthorization {
        var token: String? = null
        var failure: GoogleFailure? = null
        var asked = 0

        /** What happens once, after Google has made up its answer and before it gives it. */
        var meanwhile: (() -> Unit)? = null

        /** What the person does: the token they allow, or null. */
        var person: () -> String? = { null }

        override fun grant(): GoogleGrant {
            failure?.let { throw it }
            val grant = answer()
            meanwhile?.also { meanwhile = null }?.invoke()
            return grant
        }

        private fun answer(): GoogleGrant =
            token?.let { GoogleGrant.Allowed(it) } ?: GoogleGrant.NotAllowed {
                asked++
                person().also { token = it }
            }

        override fun forget(token: String) = Unit
    }

    private val google = Google()
    private val file by lazy { folder.root.resolve("access") }

    /** The access as an app that starts now has it. */
    private fun access() = GoogleAccess(GOOGLE_TASKS, google, file)

    private fun waitFor(thread: Thread, state: Thread.State) {
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (thread.state != state) {
            assertTrue("The thread is ${thread.state}, not $state", System.nanoTime() < end)
            Thread.sleep(1)
        }
    }

    private fun refusal(read: () -> Unit) = assertThrows(GoogleFailure::class.java) { read() }.code

    @Test
    fun nobodyHasRefusedBeforeTheyWereAsked() {
        assertEquals("undetermined", access().permission())
        assertEquals(0, google.asked)
    }

    @Test
    fun asksTheFirstTimeSomethingIsReadAndNotAgain() {
        google.person = { "token" }

        assertEquals("token", access().token())
        assertEquals("token", access().token())
        assertEquals("granted", access().permission())
        assertEquals(1, google.asked)
    }

    @Test
    fun readingNeverAsksSomebodyWhoRefusedAndTheAppsButtonDoes() {
        assertEquals("permission-denied", refusal { access().token() })
        assertEquals("permission-denied", refusal { access().token() })
        assertEquals("denied", access().permission())
        assertEquals(1, google.asked)

        assertEquals("denied", access().request())
        assertEquals(2, google.asked)
        google.person = { "token" }
        assertEquals("granted", access().request())
        assertEquals("granted", access().request())
        assertEquals(3, google.asked)
    }

    @Test
    fun workInTheBackgroundNeverAsksAndIsNoAnswer() {
        google.person = { "token" }
        assertEquals("permission-denied", refusal { access().tokenWithoutAsking() })
        assertEquals(0, google.asked)
        assertEquals("undetermined", access().permission())

        google.token = "token"
        assertEquals("token", access().tokenWithoutAsking())
        google.token = null
        assertEquals("permission-denied", refusal { access().tokenWithoutAsking() })
        assertEquals("denied", access().permission())
        assertEquals(0, google.asked)
    }

    @Test
    fun aPersonWhoTookTheAccessBackHasRefused() {
        google.token = "token"
        assertEquals("granted", access().permission())
        google.token = null

        assertEquals("permission-denied", refusal { access().token() })
        assertEquals("denied", access().permission())
        assertEquals(0, google.asked)
    }

    @Test
    fun theLastAnswerStandsWhileGoogleCannotBeAsked() {
        google.failure = GoogleFailure("network", "Offline")
        assertEquals("undetermined", access().permission())
        assertEquals("network", refusal { access().request() })
        assertEquals("network", refusal { access().token() })

        google.failure = null
        google.token = "token"
        access().permission()
        google.failure = GoogleFailure("network", "Offline")
        assertEquals("granted", access().permission())
    }

    @Test
    fun aPhoneWithoutPlayServicesHasNoReminders() {
        google.failure = GoogleFailure("unavailable", "No Play services")

        assertEquals("unsupported", access().permission())
        assertEquals("unsupported", access().request())
        assertEquals("unavailable", refusal { access().token() })
    }

    @Test
    fun aScreenThatDidNotOpenIsNotTheirAnswer() {
        google.person = { throw GoogleFailure("failed", "In the background") }

        assertEquals("failed", refusal { access().token() })
        assertEquals("failed", refusal { access().request() })
        assertEquals("undetermined", access().permission())
    }

    @Test
    fun callsAtOnceShareOneScreenAndItsAnswer() {
        val access = access()
        val opened = CountDownLatch(1)
        val answered = CountDownLatch(1)
        google.person = {
            opened.countDown()
            answered.await()
            "token"
        }
        val workers = mutableListOf<Thread>()
        val threads = Executors.newFixedThreadPool(3) { work -> Thread(work).also { workers += it } }
        try {
            val first = threads.submit<String> { access.token() }
            assertTrue(opened.await(5, TimeUnit.SECONDS))
            val second = threads.submit<String> { access.token() }
            val third = threads.submit<String> { access.request() }
            // Both wait for the person. A call that only starts once they've
            // answered shares nothing, and passes too.
            for (worker in workers.drop(1)) waitFor(worker, Thread.State.WAITING)
            // While Google asks them, they haven't refused.
            assertEquals("undetermined", access.permission())
            answered.countDown()

            assertEquals("token", first.get(5, TimeUnit.SECONDS))
            assertEquals("token", second.get(5, TimeUnit.SECONDS))
            assertEquals("granted", third.get(5, TimeUnit.SECONDS))
            assertEquals(1, google.asked)
        } finally {
            answered.countDown()
            threads.shutdownNow()
        }
    }

    @Test
    fun whatGoogleSaidBeforeTheyAnsweredDoesNotUndoTheirAnswer() {
        google.person = { "token" }
        for (call in listOf<(GoogleAccess) -> String>({ it.permission() }, { it.request() }, { it.token() })) {
            google.token = null
            file.delete()
            google.asked = 0
            val access = access()
            // Another call asks them, and they allow it, meanwhile.
            google.meanwhile = { access.request() }

            assertTrue(call(access) in listOf("granted", "token"))
            assertEquals("granted", access.permission())
            assertEquals(1, google.asked)
        }
    }

    @Test
    fun anAnswerThatComesAsACallActsOnWhatGoogleSaidIsNotUndone() {
        google.person = { "token" }
        for (call in listOf<(GoogleAccess) -> String>({ it.permission() }, { it.request() }, { it.token() })) {
            google.token = null
            file.delete()
            google.asked = 0
            // The call has Google's answer, that nobody has allowed it.
            val said = CountDownLatch(1)
            val goOn = CountDownLatch(1)
            google.meanwhile = {
                said.countDown()
                goOn.await()
            }
            val answer = FutureTask { call(access()) }
            val caller = Thread(answer).apply { start() }
            assertTrue(said.await(5, TimeUnit.SECONDS))

            // Before it can act on it, the person allows it on another page.
            synchronized(GoogleAccess) {
                goOn.countDown()
                waitFor(caller, Thread.State.BLOCKED)
                assertEquals("granted", access().request())
            }

            assertTrue(answer.get(5, TimeUnit.SECONDS) in listOf("granted", "token"))
            assertEquals("allowed", file.readText())
            assertEquals(1, google.asked)
        }
    }

    @Test
    fun keepsOnlyTheAnswerOnThePhone() {
        google.person = { "token" }
        access().token()

        assertEquals("allowed", file.readText())
        assertEquals(listOf("access"), folder.root.list()!!.toList())
    }

    @Test
    fun anAnswerAFullPhoneCannotKeepCountsUntilTheAppEnds() {
        // Writing to it fails, as on a full phone.
        val full = folder.root.resolve("missing/access")
        fun access() = GoogleAccess(GOOGLE_TASKS, google, full)

        assertEquals("denied", access().request())
        assertEquals("permission-denied", refusal { access().token() })
        assertEquals("denied", access().permission())
        assertEquals(1, google.asked)

        google.person = { "token" }
        assertEquals("granted", access().request())
        google.failure = GoogleFailure("network", "Offline")
        assertEquals("granted", access().permission())
        assertFalse(full.exists())
    }

    @Test
    fun aCallNeverFindsAnotherOnesAnswerHalfWritten() {
        google.token = "token"
        access().permission()
        val offline = Google().apply { failure = GoogleFailure("network", "Offline") }
        val isOver = AtomicBoolean()
        // Each writes the answer again.
        val writer = thread { while (!isOver.get()) access().permission() }
        try {
            repeat(5_000) { assertEquals("granted", GoogleAccess(GOOGLE_TASKS, offline, file).permission()) }
        } finally {
            isOver.set(true)
            writer.join()
        }
    }

    @Test
    fun aPhoneWhosePlayServicesIsTooOldHasNoReminders() {
        google.failure = playServicesFailure(UnsupportedApiCallException(Feature("authorize", 1)), GOOGLE_TASKS, "com.example.app")

        assertEquals("unsupported", access().permission())
        assertEquals("unavailable", refusal { access().token() })
    }

    @Test
    fun tellsPlayServicesErrorsApart() {
        fun code(status: Int) = playServicesFailure(ApiException(Status(status)), GOOGLE_TASKS, "com.example.app").code

        assertEquals("unavailable", code(CommonStatusCodes.API_NOT_CONNECTED))
        assertEquals("network", code(CommonStatusCodes.NETWORK_ERROR))
        assertEquals("network", code(CommonStatusCodes.TIMEOUT))
        assertEquals("failed", code(CommonStatusCodes.INTERNAL_ERROR))
        assertEquals("failed", playServicesFailure(IllegalStateException(), GOOGLE_TASKS, "com.example.app").code)
    }

    @Test
    fun saysWhatADeveloperHasToSetUpWhenGoogleDoesNotKnowTheApp() {
        val failure = playServicesFailure(ApiException(Status(CommonStatusCodes.DEVELOPER_ERROR)), GOOGLE_TASKS, "com.example.app")

        assertEquals("failed", failure.code)
        assertTrue(failure.message, "com.example.app" in failure.message && "SHA-1" in failure.message)
    }
}
