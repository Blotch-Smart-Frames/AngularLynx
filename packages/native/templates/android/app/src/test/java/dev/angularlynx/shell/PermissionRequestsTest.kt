package dev.angularlynx.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * How [PermissionRequests], MainActivity's [PermissionHost], hands out
 * Android's permission prompt and Health Connect's screen one at a time.
 * A regression shows a prompt twice, where Android itself limits how often
 * it asks, or leaves a call that's never answered. The emulator can't hold
 * one request open while another comes in, or answer one after the activity
 * is recreated, so these tests stand in for the activity's launchers and
 * answer each request, or leave it open, themselves.
 */
class PermissionRequestsTest {
    private val prompts = mutableListOf<List<String>>()
    private val healthPrompts = mutableListOf<Set<String>>()
    private var refusedOnce = setOf<String>()
    private var launchFails: Throwable? = null
    private val requests = PermissionRequests(
        prompt = { names ->
            launchFails?.let { throw it }
            prompts += names.toList()
        },
        rationale = { name -> name in refusedOnce },
        healthPrompt = { names ->
            launchFails?.let { throw it }
            healthPrompts += names
        },
    )
    private val answers = mutableListOf<Map<String, Boolean>>()
    private val healthAnswers = mutableListOf<Set<String>>()

    @Test
    fun aRequestShowsThePromptAndTakesItsAnswerOnce() {
        assertTrue(ask(CAMERA))
        assertEquals(listOf(listOf(CAMERA)), prompts)
        assertEquals(emptyList<Map<String, Boolean>>(), answers)

        requests.permissionsAnswered(mapOf(CAMERA to true))
        requests.permissionsAnswered(mapOf(CAMERA to false))

        assertEquals(listOf(mapOf(CAMERA to true)), answers)
    }

    @Test
    fun aSecondRequestWhileOneIsOpenIsRefusedWithoutAPrompt() {
        assertTrue(ask(CAMERA))
        val second = mutableListOf<Map<String, Boolean>>()

        assertFalse(requests.requestPermissions(arrayOf(MICROPHONE)) { second += it })

        assertEquals(1, prompts.size)
        // The answer goes to the request that showed the prompt, not to
        // the one that was refused.
        requests.permissionsAnswered(mapOf(CAMERA to true))
        assertEquals(listOf(mapOf(CAMERA to true)), answers)
        assertEquals(emptyList<Map<String, Boolean>>(), second)
    }

    @Test
    fun aRequestAfterTheAnswerShowsThePromptAgain() {
        ask(CAMERA)
        requests.permissionsAnswered(mapOf(CAMERA to false))

        assertTrue(ask(MICROPHONE))
        requests.permissionsAnswered(mapOf(MICROPHONE to true))

        assertEquals(listOf(listOf(CAMERA), listOf(MICROPHONE)), prompts)
        assertEquals(listOf(mapOf(CAMERA to false), mapOf(MICROPHONE to true)), answers)
    }

    @Test
    fun itSaysWhetherARequestOfEitherKindIsOpen() {
        assertFalse(requests.isAsking())
        ask(CAMERA)
        assertTrue(requests.isAsking())
        requests.permissionsAnswered(mapOf(CAMERA to true))
        assertFalse(requests.isAsking())

        askHealth()
        assertTrue(requests.isAsking())
        requests.healthPermissionsAnswered(emptySet())
        assertFalse(requests.isAsking())
    }

    @Test
    fun theRequestIsClosedBeforeItsAnswerIsHandedOn() {
        // Whoever asked can ask for another permission as soon as it hears
        // the answer.
        var again: Boolean? = null
        requests.requestPermissions(arrayOf(LOCATION)) {
            again = requests.requestPermissions(arrayOf(BACKGROUND_LOCATION)) { answers += it }
        }

        requests.permissionsAnswered(mapOf(LOCATION to true))

        assertEquals(true, again)
        assertEquals(listOf(listOf(LOCATION), listOf(BACKGROUND_LOCATION)), prompts)
    }

    @Test
    fun anAnswerWithNoRequestOpenIsDropped() {
        // Android recreated the activity while an earlier one's prompt was
        // open, and its answer comes to the new activity's launcher: the
        // call that asked ended with the old page.
        requests.permissionsAnswered(mapOf(CAMERA to true))
        requests.healthPermissionsAnswered(setOf(READ_STEPS))

        assertTrue(ask(MICROPHONE))
        assertTrue(answers.isEmpty())
        requests.permissionsAnswered(mapOf(MICROPHONE to true))
        assertEquals(listOf(mapOf(MICROPHONE to true)), answers)
    }

    @Test
    fun aLaunchThatThrowsLeavesNothingOpen() {
        // The activity's launcher throws once the activity is going, which
        // the module that asked catches.
        launchFails = IllegalStateException("unregistered")
        try {
            ask(CAMERA)
            fail("The launcher's error should reach the module that asked")
        } catch (_: IllegalStateException) {
        }
        try {
            askHealth()
            fail("The launcher's error should reach the module that asked")
        } catch (_: IllegalStateException) {
        }

        launchFails = null
        assertTrue(ask(MICROPHONE))
        requests.permissionsAnswered(mapOf(MICROPHONE to true))
        assertTrue(askHealth())
    }

    @Test
    fun healthConnectsScreenTakesItsAnswerOnce() {
        assertTrue(askHealth())
        assertEquals(listOf(setOf(READ_STEPS)), healthPrompts)

        requests.healthPermissionsAnswered(setOf(READ_STEPS))
        requests.healthPermissionsAnswered(emptySet())

        assertEquals(listOf(setOf(READ_STEPS)), healthAnswers)
        assertTrue(askHealth())
        assertEquals(2, healthPrompts.size)
    }

    @Test
    fun healthConnectsScreenWaitsForAndroidsPrompt() {
        ask(CAMERA)

        assertFalse(askHealth())
        assertTrue(healthPrompts.isEmpty())

        // Android's prompt's answer doesn't close a screen that never
        // opened, nor answer the refused request.
        requests.permissionsAnswered(mapOf(CAMERA to true))
        assertTrue(healthAnswers.isEmpty())
        assertTrue(askHealth())
    }

    @Test
    fun androidsPromptWaitsForHealthConnectsScreen() {
        askHealth()

        assertFalse(ask(CAMERA))
        assertTrue(prompts.isEmpty())

        requests.healthPermissionsAnswered(emptySet())
        assertTrue(answers.isEmpty())
        assertTrue(ask(CAMERA))
    }

    @Test
    fun anAppWithoutHealthConnectRefusesItsScreenAndStillAsksAndroid() {
        val withoutHealth = PermissionRequests(
            prompt = { names -> prompts += names.toList() },
            rationale = { false },
        )

        assertFalse(withoutHealth.requestHealthPermissions(setOf(READ_STEPS)) { healthAnswers += it })
        assertTrue(withoutHealth.requestPermissions(arrayOf(CAMERA)) { answers += it })
        assertEquals(listOf(listOf(CAMERA)), prompts)
    }

    @Test
    fun canAskAgainIsWhetherAndroidWouldShowThePromptAgain() {
        // Android shows the prompt again after a first refusal, and not
        // once the person has ticked "Don't ask again" (nor before a first
        // request).
        refusedOnce = setOf(CAMERA)

        assertTrue(requests.canAskAgain(CAMERA))
        assertFalse(requests.canAskAgain(MICROPHONE))
    }

    private fun ask(name: String): Boolean = requests.requestPermissions(arrayOf(name)) { answers += it }

    private fun askHealth(): Boolean = requests.requestHealthPermissions(setOf(READ_STEPS)) { healthAnswers += it }

    private companion object {
        const val CAMERA = "android.permission.CAMERA"
        const val MICROPHONE = "android.permission.RECORD_AUDIO"
        const val LOCATION = "android.permission.ACCESS_FINE_LOCATION"
        const val BACKGROUND_LOCATION = "android.permission.ACCESS_BACKGROUND_LOCATION"
        const val READ_STEPS = "android.permission.health.READ_STEPS"
    }
}
