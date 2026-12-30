package dev.angularlynx.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** What's read of a share whose parts Android can't all unpack. */
class SharedExtrasTest {
    @Test
    fun givesWhatIsRead() {
        assertEquals("Pasta", SharedExtras.readable({ throw it }) { "Pasta" })
        assertNull(SharedExtras.readable({ throw it }) { null })
    }

    @Test
    fun leavesOutWhatCannotBeRead() {
        for (error in listOf(IllegalStateException(), NullPointerException(), ClassCastException(), RuntimeException())) {
            val leftOut = mutableListOf<RuntimeException>()
            assertNull(SharedExtras.readable<String>({ leftOut += it }) { throw error })
            assertEquals(listOf(error), leftOut)
        }
    }
}
