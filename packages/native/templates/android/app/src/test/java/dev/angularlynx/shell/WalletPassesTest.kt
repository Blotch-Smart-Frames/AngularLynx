package dev.angularlynx.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What WalletPassesModule tells the app once Google's sheet has closed, and
 * how AddToWalletButton fits its picture. A regression says a pass is in the
 * wallet when it isn't, or draws Google's button against its brand rules.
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

    @Test
    fun theButtonsPictureShrinksToFitAndNeverGrows() {
        assertEquals(1f, pictureScale(400f, 200f, 241, 28))
        assertEquals(1f, pictureScale(241f, 28f, 241, 28))
        assertEquals(0.5f, pictureScale(120.5f, 48f, 241, 28))
        assertEquals(0.5f, pictureScale(400f, 14f, 241, 28))
    }

    // As it's drawn before it has a size.
    @Test
    fun aButtonSmallerThanItsPaddingDrawsNothing() {
        assertEquals(0f, pictureScale(-32f, 0f, 241, 28))
    }
}
