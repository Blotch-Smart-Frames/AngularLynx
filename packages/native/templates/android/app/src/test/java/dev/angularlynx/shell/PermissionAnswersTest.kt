package dev.angularlynx.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What the modules that ask through [PermissionPrompt] but have no `busy`
 * error code (LynxPhotoLibrary, LynxWifi and LynxImagePicker's takePhoto)
 * answer for a prompt the person never saw. A regression answers
 * `permission-denied` or `denied`, which sends the person to Settings, or
 * the app stops offering the feature, though they refused nothing; or it
 * answers a page that closed as a prompt that's busy, which the app would
 * retry for nothing.
 *
 * The modules are LynxModules, which the JVM can't make, so each module's
 * mapping of how the prompt ended is a plain function these tests call: once
 * for each way a prompt ends, and through a [PermissionPrompt] whose host
 * is busy or throws, as MainActivity's does.
 */
class PermissionAnswersTest {
    @Test
    fun photoLibraryChecksThePermissionOnlyOnceAndroidHasAnswered() {
        // The save checks the storage permission itself, and answers
        // `permission-denied` only when it's still missing.
        assertNull(storagePromptError(PermissionPrompt.Ended.Answered(mapOf(WRITE_STORAGE to false))))
        // A prompt closed without a choice refused nothing, but the save
        // checks the permission, as the other modules do.
        assertNull(storagePromptError(PermissionPrompt.Ended.Answered(emptyMap())))
        // Without a host the app can't ask, which is as good as refused.
        assertNull(storagePromptError(PermissionPrompt.Ended.NoHost))
    }

    @Test
    fun photoLibraryAnswersAPromptNobodySawFailedRatherThanDenied() {
        val busy = storagePromptError(PermissionPrompt.Ended.Busy)
        val closed = storagePromptError(PermissionPrompt.Ended.Closed)

        assertEquals("failed", busy?.code)
        assertEquals("failed", closed?.code)
        // The message says which, for the app's log.
        assertNotEquals(busy?.message, closed?.message)
    }

    @Test
    fun wifiChecksThePermissionOnlyOnceAndroidHasAnswered() {
        assertNull(locationPromptError(PermissionPrompt.Ended.Answered(mapOf(FINE_LOCATION to false))))
        // Without a host the app can't ask, which is as good as refused.
        assertEquals("denied", locationPromptError(PermissionPrompt.Ended.NoHost)?.code)
    }

    @Test
    fun wifiAnswersAClosedPageAsClosedRatherThanBusy() {
        val busy = locationPromptError(PermissionPrompt.Ended.Busy)
        val closed = locationPromptError(PermissionPrompt.Ended.Closed)

        assertEquals("failed", busy?.code)
        assertEquals("failed", closed?.code)
        // The same message destroy() answers a read waiting with, not
        // "another permission prompt is open", which an app would retry.
        assertEquals("The page closed before the person answered the location prompt.", closed?.message)
        assertNotEquals(busy?.message, closed?.message)
    }

    @Test
    fun takePhotoChecksThePermissionOnlyOnceAndroidHasAnswered() {
        assertNull(cameraPromptError(PermissionPrompt.Ended.Answered(mapOf(CAMERA to false))))
        assertNull(cameraPromptError(PermissionPrompt.Ended.NoHost))
    }

    @Test
    fun takePhotoAnswersAPromptNobodySawFailedRatherThanDenied() {
        val busy = cameraPromptError(PermissionPrompt.Ended.Busy)
        val closed = cameraPromptError(PermissionPrompt.Ended.Closed)

        assertEquals("failed", busy?.code)
        assertEquals("failed", closed?.code)
        assertNotEquals(busy?.message, closed?.message)
    }

    @Test
    fun aLauncherThatThrowsReachesEachModuleAsAClosedPage() {
        // The activity's launcher throws once the activity is going. Before
        // takePhoto asked through PermissionPrompt, the exception ended the
        // app; Wi-Fi answered it as busy, and the photo library as refused.
        val host = StandInHost(launchFails = IllegalStateException("unregistered"))

        val answers = listOf(
            answerFrom(host, WRITE_STORAGE, ::storagePromptError),
            answerFrom(host, FINE_LOCATION, ::locationPromptError),
            answerFrom(host, CAMERA, ::cameraPromptError),
        )

        // `failed`, saying the page closed: nothing to retry.
        assertEquals(listOf("failed", "failed", "failed"), answers.map { it?.code })
        answers.forEach { assertTrue(it?.message.orEmpty().startsWith("The page closed")) }
    }

    @Test
    fun anotherModulesPromptOpenReachesEachModuleAsBusy() {
        // MainActivity's host shows one prompt at a time: another module's
        // is open.
        val activity = PermissionRequests(prompt = {}, rationale = { false })
        activity.requestPermissions(arrayOf(MICROPHONE)) {}

        assertEquals(
            listOf("failed", "failed", "failed"),
            listOf(
                answerFrom(activity, WRITE_STORAGE, ::storagePromptError)?.code,
                answerFrom(activity, FINE_LOCATION, ::locationPromptError)?.code,
                answerFrom(activity, CAMERA, ::cameraPromptError)?.code,
            ),
        )
    }

    /**
     * What a call to a module whose prompt for [name] asks through [host]
     * is answered, with the module's [settle]. All on one thread, as the
     * photo library's, Wi-Fi's and the camera's prompts are.
     */
    private fun answerFrom(
        host: PermissionHost,
        name: String,
        settle: (PermissionPrompt.Ended) -> PermissionPrompt.Error?,
    ): PermissionPrompt.Error? {
        val prompt = PermissionPrompt(
            names = arrayOf(name),
            host = { host },
            post = { it() },
            postMain = { it() },
            settle = settle,
        )
        val answers = mutableListOf<PermissionPrompt.Error?>()
        prompt.ask { answers += it }
        // Busy and closed answer at once, with nothing left open.
        assertEquals(1, answers.size)
        return answers.single()
    }

    /** Stands in for an activity whose launcher throws as it goes. */
    private class StandInHost(private val launchFails: Throwable) : PermissionHost {
        override fun requestPermissions(names: Array<String>, done: (Map<String, Boolean>) -> Unit): Boolean =
            throw launchFails
    }

    private companion object {
        const val CAMERA = "android.permission.CAMERA"
        const val FINE_LOCATION = "android.permission.ACCESS_FINE_LOCATION"
        const val MICROPHONE = "android.permission.RECORD_AUDIO"
        const val WRITE_STORAGE = "android.permission.WRITE_EXTERNAL_STORAGE"
    }
}
