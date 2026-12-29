package dev.angularlynx.shell

import android.view.MotionEvent
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * When `<pay-button>` looks pressed, which its frame says as it keeps the touch
 * from Google's button. A regression leaves the button looking pressed once the
 * finger has gone.
 */
class PayButtonUITest {
    private fun pressing(action: Int, x: Float = 50f, y: Float = 20f) =
        isPressing(action, x, y, width = 100, height = 40)

    @Test
    fun aFingerOnTheButtonPressesItUntilItLifts() {
        assertEquals(true, pressing(MotionEvent.ACTION_DOWN))
        assertEquals(true, pressing(MotionEvent.ACTION_MOVE))
        assertEquals(false, pressing(MotionEvent.ACTION_UP))
        // A list around it started to scroll.
        assertEquals(false, pressing(MotionEvent.ACTION_CANCEL))
    }

    @Test
    fun aFingerThatSlidesOffLetsGo() {
        for ((x, y) in listOf(-1f to 20f, 100f to 20f, 50f to -1f, 50f to 40f)) {
            assertEquals("at $x, $y", false, pressing(MotionEvent.ACTION_MOVE, x, y))
        }
        assertEquals(true, pressing(MotionEvent.ACTION_MOVE, 0f, 0f))
    }
}
