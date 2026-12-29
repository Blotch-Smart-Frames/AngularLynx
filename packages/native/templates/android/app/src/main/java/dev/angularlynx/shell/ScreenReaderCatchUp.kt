package dev.angularlynx.shell

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityManager.TouchExplorationStateChangeListener
import androidx.core.view.ViewCompat
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.tasm.LynxView
import com.lynx.tasm.behavior.LynxUIOwner
import com.lynx.tasm.behavior.StylesDiffMap
import com.lynx.tasm.behavior.ui.LynxBaseUI
import com.lynx.tasm.behavior.ui.LynxUI
import com.lynx.tasm.behavior.ui.UIShadowProxy
import com.lynx.tasm.behavior.ui.accessibility.CustomAccessibilityDelegateCompat
import com.lynx.tasm.behavior.ui.text.UIText
import com.lynx.tasm.behavior.ui.view.UIView

/**
 * Makes a page that was built before TalkBack started one TalkBack can use.
 *
 * Lynx's Android readies an element for a screen reader when it builds it,
 * and never goes back over what's there. While touch exploration is on, it
 * gives every element a view and each view the accessibility delegate that
 * says what it is and answers TalkBack's click. While it's off, it draws most
 * elements into the view around them ("flattens" them), which leaves
 * TalkBack nothing to stop on, and gives no view a delegate. So on the page
 * open as TalkBack started, text and controls were missing or didn't answer,
 * until the app built another (issue #1740; lynx-family/lynx#11938 asks Lynx
 * for the same).
 *
 * This does that work once touch exploration turns on, with the calls Lynx
 * makes itself, for the elements it built before. Which ones, and why not
 * all, is [elementsToReady].
 *
 * It goes a few milliseconds at a time, so a long page doesn't freeze: each
 * step takes the next elements by their sign, since the app goes on changing
 * the page in between. Everything runs on the UI thread, where Lynx changes
 * its elements. While TalkBack is off there's only the listener.
 */
internal class ScreenReaderCatchUp(private val page: Page, private val system: System) {
    /** The page, as this needs it. */
    interface Page {
        /** Whether Lynx builds elements for a screen reader now. */
        val ready: Boolean

        /** The page's root element. */
        fun root(): PageElement

        /** Gives the element with this sign what Lynx would, had it been built now. */
        fun ready(sign: Int)

        /** Applies what names other elements, once they all have a view. */
        fun finish()
    }

    /** Android, as this needs it. */
    interface System {
        /** Has Android say when touch exploration turns on or off, until the answer is run. */
        fun listen(changed: (Boolean) -> Unit): () -> Unit

        fun schedule(step: Runnable, delayMillis: Long)

        fun cancel(step: Runnable)

        fun nanoTime(): Long

        fun log(message: String, error: Throwable? = null)
    }

    private val step = Runnable { takeStep() }

    // The signs still to do and those that have had their turn, and how the
    // work has gone, for the log.
    private val left = ArrayDeque<Int>()
    private val tried = mutableSetOf<Int>()
    private var done = 0
    private var steps = 0
    private var nanos = 0L

    private val stopListening = system.listen { on ->
        stop()
        // Lynx hears of the change from a listener of its own, and Android
        // calls the two in no set order. Posted, this comes after both.
        if (on) system.schedule(step, 0)
    }

    /**
     * A page is about to load, in the last one's place: the last one's
     * elements are gone, and Lynx builds this one's for the screen reader.
     */
    fun pageStarted() = stop()

    /** The activity is going: nothing should hold on to its page. */
    fun close() {
        stop()
        stopListening()
    }

    private fun stop() {
        system.cancel(step)
        left.clear()
        tried.clear()
        done = 0
        steps = 0
        nanos = 0L
    }

    private fun takeStep() {
        try {
            // TalkBack may have gone again, or the app may have turned Lynx's
            // accessibility support off (enableA11y).
            if (page.ready) readySome() else stop()
        } catch (error: RuntimeException) {
            system.log("Stopped readying the page for the screen reader", error)
            stop()
        }
    }

    private fun readySome() {
        val start = system.nanoTime()
        if (left.isEmpty()) {
            // Until a look finds nothing: Lynx may have been building an
            // element without a view as touch exploration turned on.
            val work = elementsToReady(page.root(), tried)
            if (work.signs.isEmpty()) {
                if (done > 0) finish()
                return if (work.waiting) system.schedule(step, WAIT_MILLIS) else stop()
            }
            left += work.signs
        }
        do {
            val sign = left.removeFirst()
            // One turn each: an element that isn't ready after it would
            // otherwise get another on every frame.
            tried += sign
            try {
                page.ready(sign)
                done++
            } catch (error: RuntimeException) {
                // One element TalkBack can't use is better than a crash, or
                // than all of those after it.
                system.log("The screen reader can't use element $sign", error)
            }
        } while (left.isNotEmpty() && system.nanoTime() - start < STEP_NANOS)
        steps++
        nanos += system.nanoTime() - start
        system.schedule(step, FRAME_MILLIS)
    }

    private fun finish() {
        page.finish()
        system.log("Readied $done elements for the screen reader in $steps steps, ${nanos / NANOS_PER_MILLISECOND} ms")
        done = 0
        steps = 0
        nanos = 0L
    }

    companion object {
        private const val TAG = "AngularLynxShell"
        private const val NANOS_PER_MILLISECOND = 1_000_000L

        // A step's share of a frame, which leaves the frame time to draw.
        const val STEP_NANOS = 5 * NANOS_PER_MILLISECOND
        const val FRAME_MILLIS = 16L

        // How soon to look again at an element that has to wait.
        const val WAIT_MILLIS = 1_000L

        /** Watches over the page in [view], until [close]. */
        fun of(context: Context, view: LynxView) =
            ScreenReaderCatchUp(LynxPage(view), AndroidSystem(context))
    }

    private class AndroidSystem(context: Context) : System {
        private val manager = context.getSystemService(AccessibilityManager::class.java)
        private val main = Handler(Looper.getMainLooper())

        override fun listen(changed: (Boolean) -> Unit): () -> Unit {
            val listener = TouchExplorationStateChangeListener(changed)
            manager.addTouchExplorationStateChangeListener(listener)
            return { manager.removeTouchExplorationStateChangeListener(listener) }
        }

        override fun schedule(step: Runnable, delayMillis: Long) {
            main.postDelayed(step, delayMillis)
        }

        override fun cancel(step: Runnable) = main.removeCallbacks(step)

        override fun nanoTime() = java.lang.System.nanoTime()

        override fun log(message: String, error: Throwable?) {
            if (error == null) Log.i(TAG, message) else Log.w(TAG, message, error)
        }
    }
}

/** An element of the page, as [elementsToReady] needs it. */
internal interface PageElement {
    /** Lynx's number for it. */
    val sign: Int
    val tag: String

    /** Whether it's drawn into the view around it and has none of its own. */
    val flattened: Boolean

    /** Whether it has a view that lacks the delegate Lynx would give it. */
    val lacksDelegate: Boolean

    /** Whether the app set one of Lynx's `accessibility-*` attributes on it. */
    val named: Boolean

    /** Whether it's a field being typed in or an open overlay. */
    val inUse: Boolean
    val children: List<PageElement>
}

/**
 * The [signs] to ready, an element before the ones in it, and whether others
 * are [waiting] for something in them that's in use.
 */
internal class ElementsToReady(val signs: List<Int>, val waiting: Boolean)

/**
 * Which of the page's elements to ready for a screen reader, except for those
 * [tried] already.
 *
 * Lynx would ready every one. Giving an element a view takes the views inside
 * it off the screen and puts them back, though, so some stay as they are:
 *
 * - A `<view>` with no accessibility attributes, around an element Android
 *   draws itself (a field, a list, a video): the move would close the
 *   keyboard or drop the video's surface. Any other gets a view, though a
 *   screen reader doesn't stop on it, since Android reads the elements of a
 *   view together: without theirs, two cards side by side are read a line of
 *   each in turn.
 * - An `<image>` with none: it isn't a stop, and it would load again.
 *
 * One with accessibility attributes gets its view whatever is inside it, but
 * not while that's in use: a move takes the focus from a field being typed
 * in, and an overlay that's open closes and opens again when the element it's
 * in is replaced.
 */
internal fun elementsToReady(root: PageElement, tried: Set<Int>): ElementsToReady {
    val signs = mutableListOf<Int?>()
    var waiting = false

    fun visit(element: PageElement): Contents {
        val place = signs.size
        signs += null
        var native = element.tag !in MOVABLE_TAGS
        var inUse = element.inUse
        for (child in element.children) {
            val contents = visit(child)
            native = native || contents.native
            inUse = inUse || contents.inUse
        }
        val needed = when {
            element.sign in tried -> false
            !element.flattened -> element.lacksDelegate
            element.tag == "text" || element.named -> true
            element.tag == "image" -> false
            else -> !native
        }
        if (needed && element.flattened && inUse) {
            waiting = true
        } else if (needed) {
            signs[place] = element.sign
        }
        // What's in an overlay is in a window of its own, which stays where
        // it is when the overlay's place on the page moves.
        return if (element.tag == "overlay") Contents(false, element.inUse) else Contents(native, inUse)
    }

    visit(root)
    return ElementsToReady(signs.filterNotNull(), waiting)
}

/** What's inside an element, itself included. */
private class Contents(val native: Boolean, val inUse: Boolean)

/**
 * The elements that look the same after their view is taken off the screen
 * and put back. Android's own controls aren't here, nor is an element a
 * plugin brought.
 */
private val MOVABLE_TAGS = setOf("view", "component", "text", "image", "svg", "blur-view", "overlay")

/** The page in a LynxView. */
private class LynxPage(private val view: LynxView) : ScreenReaderCatchUp.Page {
    private val accessibility get() = view.lynxContext?.lynxAccessibilityWrapper
    private val owner: LynxUIOwner get() = view.lynxContext.lynxUIOwner

    override val ready get() = accessibility?.shouldCreateNoFlattenUI() == true

    override fun root(): PageElement = LynxElement(owner.rootUI)

    override fun ready(sign: Int) {
        // Null when the app has taken it out since.
        val ui = owner.findLynxUIBySign(sign) ?: return
        if (ui.isFlatten) {
            // What Lynx does when a style ends an element's flattening. The
            // new view is built for the screen reader, as any is now.
            owner.updateFlatten(sign, false)
        } else if (lacksDelegate(ui)) {
            addDelegate(ui as LynxUI<*>)
        }
    }

    /** Gives a view the delegate Lynx gives one it builds now. */
    private fun addDelegate(ui: LynxUI<*>) {
        ViewCompat.setAccessibilityDelegate(ui.view, CustomAccessibilityDelegateCompat(ui))
        // Lynx sets some of these aside while there's no screen reader, and
        // the delegate has just put Android's importance back to its default.
        val attributes = JavaOnlyMap()
        for ((name, value) in ui.props) {
            if (name.startsWith(ATTRIBUTE_PREFIX)) attributes[name] = value
        }
        ui.updatePropertiesInterval(StylesDiffMap(attributes))
        // The delegate orders what's around an element with a shadow by the
        // stand-in that draws it, which Lynx has Android count for that.
        (owner.getNode(ui.sign) as? UIShadowProxy)?.view?.importantForAccessibility =
            View.IMPORTANT_FOR_ACCESSIBILITY_YES
    }

    override fun finish() {
        accessibility?.onLayoutFinish()
    }
}

/** An element Lynx built. */
private class LynxElement(element: LynxBaseUI) : PageElement {
    // One with a shadow is behind a stand-in, which draws the shadow.
    private val ui = if (element is UIShadowProxy) element.child else element

    override val sign get() = ui.sign
    override val tag: String get() = ui.tagName ?: ""
    override val flattened get() = ui.isFlatten
    override val lacksDelegate get() = lacksDelegate(ui)
    override val named get() = ui.props.keys.any { it.startsWith(ATTRIBUTE_PREFIX) }
    override val inUse
        get() = if (tag == "overlay") {
            ui.props["visible"].toString() == "true"
        } else {
            // Only a field: moving anything else that has the focus, such as
            // a button reached with a keyboard, closes nothing.
            (ui as? LynxUI<*>)?.view?.findFocus()?.onCheckIsTextEditor() == true
        }
    override val children get() = ui.children.map(::LynxElement)
}

/** Whether Lynx would have given [ui]'s view a delegate and hasn't. */
private fun lacksDelegate(ui: LynxBaseUI): Boolean {
    if (!takesDelegate(ui)) return false
    val view = (ui as LynxUI<*>).view ?: return false
    return ViewCompat.getAccessibilityDelegate(view) !is CustomAccessibilityDelegateCompat
}

/**
 * Whether Lynx gives the element's view its delegate, which it does for
 * `<view>`, `<text>` and what's built on them. An element that draws one of
 * Android's own views, such as a field, `<map-view>` or `<pay-button>`, gets
 * none: that view says what it is and answers a screen reader's press itself.
 */
internal fun takesDelegate(ui: LynxBaseUI): Boolean = ui is UIView || ui is UIText

private const val ATTRIBUTE_PREFIX = "accessibility-"
