package dev.angularlynx.shell

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which addresses ShareTargetModule reads a shared file from. */
class SharedAddressTest {
    private val apps = mapOf(
        "$THIS_APP.angularlynx.share" to THIS_APP,
        "media" to "com.android.providers.media.module",
        "com.android.providers.downloads.documents" to "com.android.providers.downloads",
        "$THIS_APP.shared" to "com.example.gallery",
    )

    private fun takes(scheme: String?, authority: String?) =
        SharedAddress.isAnotherApps(scheme, authority, THIS_APP, apps::get)

    @Test
    fun takesAnotherAppsContent() {
        assertTrue(takes("content", "media"))
        assertTrue(takes("content", "com.android.providers.downloads.documents"))
        // An app decides its own names, so one may start as this app's does.
        assertTrue(takes("content", "$THIS_APP.shared"))
    }

    @Test
    fun takesContentOfAnAppAndroidDoesNotName() {
        assertTrue(takes("content", "com.example.unknown"))
    }

    @Test
    fun takesAnotherAppsContentWithAUsersId() {
        assertTrue(takes("content", "0@media"))
        assertTrue(takes("content", "10@media"))
    }

    @Test
    fun leavesOutThisAppsOwnContent() {
        for (user in listOf("", "0@", "10@", "@", "10@0@")) {
            assertFalse(user, takes("content", "$user$THIS_APP.angularlynx.share"))
        }
    }

    @Test
    fun leavesOutWhatIsNotContent() {
        for (scheme in listOf("file", "FILE", "android.resource", "https", "CONTENT", null)) {
            assertFalse(scheme, takes(scheme, "media"))
        }
        assertFalse(takes("file", null))
        assertFalse(takes("content", null))
    }

    private companion object {
        const val THIS_APP = "com.example.app"
    }
}
