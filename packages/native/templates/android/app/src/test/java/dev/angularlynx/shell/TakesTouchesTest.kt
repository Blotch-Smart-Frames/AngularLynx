package dev.angularlynx.shell

import com.lynx.tasm.behavior.LynxContext
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * When a press without a touch counts, for `<pay-button>` and
 * `<add-to-wallet-button>`. A regression lets TalkBack and a keyboard pay with a
 * button the app has turned off, or open the wallet with one.
 */
class TakesTouchesTest {
    @Test
    fun aButtonThatIsOffTakesNoPress() {
        assertEquals(true, element(on = true).takesTouches())
        assertEquals(false, element(on = false).takesTouches())
    }

    @Test
    fun anElementAroundItTurnsItOff() {
        for ((near, far) in listOf(true to false, false to true)) {
            val button = element(on = true, inside = element(near, inside = element(far)))
            assertEquals("near $near, far $far", false, button.takesTouches())
        }
        assertEquals(true, element(on = true, inside = element(on = true)).takesTouches())
    }

    /** `<overlay>` says it takes no touches, and its page has no say either. */
    @Test
    fun whatIsShownApartFromThePageDoesNotAskIt() {
        val page = element(on = false)
        val overlay = element(on = false, inside = page).apply { overlay = true }
        val sheet = element(on = false, inside = page).apply { showChildrenElsewhere() }
        for (apart in listOf(overlay, sheet)) {
            assertEquals(true, element(on = true, inside = apart).takesTouches())
            assertEquals(false, element(on = false, inside = apart).takesTouches())
        }
    }

    private fun element(on: Boolean, inside: Element? = null) = (withoutConstructor(Element::class.java) as Element).apply {
        this.on = on
        setParent(inside)
    }

    private class Element(context: LynxContext) : HostElementUI(context) {
        var on = false
        var overlay = false

        override fun isUserInteractionEnabled() = on

        override fun isOverlay() = overlay

        fun showChildrenElsewhere() {
            val frame = HostElementUI::class.java.getDeclaredField("frame").apply { isAccessible = true }
            frame.set(this, withoutConstructor(frame.type))
        }
    }

    private companion object {
        /** An element's constructor, like a view's, needs a phone's screen, and these tests have none. */
        fun withoutConstructor(type: Class<*>): Any {
            val unsafe = Class.forName("sun.misc.Unsafe")
            val instance = unsafe.getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
            return unsafe.getMethod("allocateInstance", Class::class.java).invoke(instance, type)
        }
    }
}
