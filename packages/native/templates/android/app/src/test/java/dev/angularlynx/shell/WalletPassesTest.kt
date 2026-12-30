package dev.angularlynx.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What WalletPassesModule tells the app once Google's sheet has closed. A
 * regression says a pass is in the wallet when it isn't, or puts what's on the
 * person's pass in an error.
 */
class WalletPassesTest {
    @Test
    fun aPassWasAddedOnlyWhenGoogleSaysSo() {
        assertEquals(mapOf("result" to "added"), walletPassAnswer(-1, null))
        assertEquals(mapOf("result" to "canceled"), walletPassAnswer(0, null))
    }

    @Test
    fun aRefusedPassHasGooglesReason() {
        assertEquals(
            mapOf(
                "error" to "failed",
                "message" to "Google Wallet didn't add the pass: Class not found (2)",
            ),
            walletPassAnswer(2, "Class not found"),
        )
    }

    // Its library sends Play services' own codes when it can't reach them.
    @Test
    fun aPhoneWithoutGoogleWalletIsNotAFailure() {
        for (code in listOf(1, 17)) {
            assertEquals("unavailable", walletPassAnswer(code, null)["error"])
        }
        for (code in listOf(3, 10, 13)) {
            val answer = walletPassAnswer(code, null)
            assertEquals("failed", answer["error"])
            assertTrue((answer["message"] as String).endsWith("no reason given ($code)"))
        }
    }

    // Google's text is its own, and an app may log the error.
    @Test
    fun anErrorNeverHoldsTheToken() {
        val token = "header.payload.signature"
        assertEquals("Can't read …", withoutToken("Can't read $token", token))
        assertEquals("Bad payload: …", withoutToken("Bad payload: cGF5bG9hZA", "aGVhZA.cGF5bG9hZA.c2ln"))
        assertEquals("Class not found", withoutToken("Class not found", token))
        // With no token, there's an empty part between every two letters.
        assertEquals("Class not found", withoutToken("Class not found", ""))
    }

    // As an ActivityNotFoundException does with the link it was to open.
    @Test
    fun anExceptionIsNamedAndNotQuoted() {
        val error = IllegalStateException("No Activity found to handle { dat=https://pay.google.com/gp/v/save/a.b.c }")
        assertEquals("Google Wallet couldn't open (IllegalStateException).", couldNotOpen(error))
    }

    @Test
    fun aSheetsAnswerIsHeardOnce() {
        val answers = SheetAnswers()
        val heard = mutableListOf<Pair<Int, String?>>()
        answers.wait(7) { result, message -> heard += result to message }
        assertTrue(answers.isWaiting)
        answers.hear(7, 2, "Class not found")
        answers.hear(7, -1, null)
        assertEquals(listOf<Pair<Int, String?>>(2 to "Class not found"), heard)
        assertFalse(answers.isWaiting)
    }

    // The page started again behind Google's sheet, and the new one opened
    // another: how the old sheet closed says nothing about the new one's pass.
    @Test
    fun anOldSheetsAnswerIsNotTheNewOnes() {
        val answers = SheetAnswers()
        val heard = mutableListOf<String>()
        val (old, new) = SheetAnswers.nextCode() to SheetAnswers.nextCode()
        answers.wait(old) { _, _ -> heard += "old" }
        answers.forget(old)
        answers.wait(new) { _, _ -> heard += "new" }
        // The old page's module can end after the new one's sheet has opened.
        answers.forget(old)
        answers.hear(old, -1, null)
        assertEquals(emptyList<String>(), heard)
        answers.hear(new, 0, null)
        assertEquals(listOf("new"), heard)
    }

    @Test
    fun everySheetsCodeIsItsOwnAndBelowAndroidXs() {
        val codes = List(SheetAnswers.CODES.count()) { SheetAnswers.nextCode() }
        assertEquals(codes.size, codes.toSet().size)
        assertTrue(codes.all { it in 1..65535 })
    }

    // Both answers come to MainActivity's onActivityResult(), so with the same
    // code a closed leaderboard would say how the sheet ended.
    @Test
    fun noSheetsCodeIsTheGameScreens() {
        assertFalse(GamesModule.REQUEST in SheetAnswers.CODES)
    }
}
