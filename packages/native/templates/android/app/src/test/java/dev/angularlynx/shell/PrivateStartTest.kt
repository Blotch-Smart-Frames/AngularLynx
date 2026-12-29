package dev.angularlynx.shell

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What MainActivity takes for a tap on something of the app's own. */
class PrivateStartTest {
    @Test
    fun takesOnlyTheNameThatIsNotExported() {
        assertTrue(PrivateStart.isName("dev.angularlynx.shell.PrivateStart"))
        assertFalse(PrivateStart.isName(MainActivity::class.java.name))
        assertFalse(PrivateStart.isName(null))
    }
}
