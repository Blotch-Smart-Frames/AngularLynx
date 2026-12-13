package dev.angularlynx.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

/**
 * How PurchasesModule holds Play's one purchase sheet. A regression answers
 * a purchase with an update meant for something else (a purchase made outside
 * the app, which Play's listener also reports), lets a second purchase take
 * the sheet while the first is still connecting, or leaves the sheet held
 * after a purchase failed, so every later one answers `busy`.
 */
class PurchaseSheetTest {
    @Test
    fun aSecondPurchaseFindsTheSheetTakenWhileTheFirstConnects() {
        val sheet = PurchaseSheet<String>()

        assertNotNull(sheet.take("coins", "first"))
        assertNull(sheet.take("pro", "second"))
    }

    @Test
    fun anUpdateBeforeTheSheetLaunchedLeavesThePurchaseHoldingIt() {
        val sheet = PurchaseSheet<String>()
        val first = sheet.take("coins", "first")!!

        // A purchase made outside the app, reported while the first one
        // reads its product.
        assertNull(sheet.settle(sheet.launches))
        assertNull(sheet.take("pro", "second"))

        // The first one's own answer, once its sheet launched.
        sheet.launched(first)
        assertSame(first, sheet.settle(sheet.launches))
        assertEquals("first", first.caller)
    }

    @Test
    fun anUpdatePlaySentBeforeTheLaunchLeavesThePurchaseHoldingItThoughItsTurnComesAfter() {
        val sheet = PurchaseSheet<String>()
        val first = sheet.take("coins", "first")!!

        // Play calls the listener while the product lookup's answer is
        // already queued on the main thread, so the update's turn comes after
        // the launch that answer makes.
        val sent = sheet.launches
        sheet.launched(first)
        assertNull(sheet.settle(sent))
        assertNull(sheet.take("pro", "second"))

        // Play's answer to the sheet itself, sent after it launched.
        assertSame(first, sheet.settle(sheet.launches))
    }

    @Test
    fun anUpdateAboutAnotherProductLeavesThePurchaseHoldingIt() {
        val sheet = PurchaseSheet<String>()
        val pro = sheet.take("pro", "pro")!!
        sheet.launched(pro)

        // A pending purchase of coins goes through while pro's sheet is open.
        assertNull(sheet.settle(sheet.launches) { it == "coins" })
        assertNull(sheet.take("gems", "gems"))

        // Play's answer for pro.
        assertSame(pro, sheet.settle(sheet.launches) { it == "pro" })
    }

    @Test
    fun anUpdateAfterTheSheetLaunchedFreesIt() {
        val sheet = PurchaseSheet<String>()
        sheet.launched(sheet.take("coins", "first")!!)

        assertNotNull(sheet.settle(sheet.launches))
        // Answered once: a later update is one made outside the app.
        assertNull(sheet.settle(sheet.launches))
        assertNotNull(sheet.take("pro", "second"))
    }

    @Test
    fun aPurchaseThatFailsBeforePlayAnswersFreesTheSheet() {
        val sheet = PurchaseSheet<String>()
        val first = sheet.take("coins", "first")!!

        sheet.release(first)
        val second = sheet.take("pro", "second")
        assertNotNull(second)

        // A late release from the first leaves the second holding it.
        sheet.release(first)
        sheet.launched(first)
        assertNull(sheet.take("gems", "third"))
        assertNull(sheet.settle(sheet.launches))
    }

    @Test
    fun clearingFreesTheSheetWithoutAnsweringIt() {
        val sheet = PurchaseSheet<String>()
        sheet.launched(sheet.take("coins", "first")!!)

        sheet.clear()
        assertNull(sheet.settle(sheet.launches))
        assertNotNull(sheet.take("pro", "second"))
    }
}
