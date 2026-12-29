package dev.angularlynx.shell

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which pushes PushMessagingService has Firebase open the app for by [PrivateStart]. */
class PushTapTest {
    private fun hasTarget(vararg push: Pair<String, String>) =
        PushTap.hasTarget(mapOf(*push)::get)

    @Test
    fun aPushOpensTheApp() {
        assertFalse(hasTarget("gcm.n.e" to "1", "gcm.n.title" to "Ana", "route" to "/chats/7"))
        assertFalse(hasTarget("gcm.n.click_action" to ""))
    }

    /** The server chose, by either of the prefixes Firebase reads: it's left as it is. */
    @Test
    fun aPushWithATargetOfItsOwnKeepsIt() {
        for (prefix in listOf("gcm.n.", "gcm.notification.")) {
            for (key in listOf("click_action", "link", "link_android")) {
                assertTrue(prefix + key, hasTarget("$prefix$key" to "x"))
            }
        }
    }
}
