package dev.angularlynx.shell

import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Test

/** Which files of a share reach the app when an app can't give one of them. */
class SharedFilesTest {
    @Test
    fun givesEachFileInTheSharesOrder() {
        assertEquals(
            listOf("A", "B", "C"),
            SharedFiles.given(listOf("a", "b", "c"), { _, error -> throw error }) { it.uppercase() },
        )
    }

    @Test
    fun leavesOutAFileItsAppCannotGiveWhateverItThrows() {
        for (error in listOf(
            IOException(),
            SecurityException(),
            IllegalArgumentException(),
            IllegalStateException(),
            NullPointerException(),
            UnsupportedOperationException(),
        )) {
            val leftOut = mutableListOf<Pair<String, Exception>>()
            val given = SharedFiles.given(listOf("a", "b", "c"), { file, why -> leftOut += file to why }) {
                if (it == "b") throw error else it.uppercase()
            }
            assertEquals(listOf("A", "C"), given)
            assertEquals(listOf("b" to error), leftOut)
        }
    }

    @Test
    fun leavesOutAFileTheAppDoesNotTakeWithoutAReason() {
        assertEquals(
            listOf("A"),
            SharedFiles.given(listOf("a", "b"), { _, error -> throw error }) { if (it == "b") null else it.uppercase() },
        )
    }
}
