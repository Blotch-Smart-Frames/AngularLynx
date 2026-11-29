package dev.angularlynx.shell

import android.annotation.SuppressLint
import android.content.Context
import android.view.MotionEvent
import android.view.ViewGroup
import android.widget.FrameLayout
import com.lynx.tasm.behavior.LynxContext
import com.lynx.tasm.behavior.TouchEventDispatcher
import com.lynx.tasm.behavior.ui.LynxBaseUI
import com.lynx.tasm.behavior.ui.LynxUI
import com.lynx.tasm.behavior.ui.UIGroup
import com.lynx.tasm.behavior.ui.UIShadowProxy
import com.lynx.tasm.behavior.ui.view.UIView

/**
 * A native element that shows its Lynx children in a view outside the LynxView, such as a
 * BottomSheetDialog's, a popup's or another window's, and keeps them interactive there.
 *
 * Touches reach Lynx through the LynxView's `dispatchTouchEvent`, which hit-tests the elements
 * from the page's root, so a child whose view is moved out of the LynxView still draws but never
 * gets a tap, a touch or a gesture. [showChildren] moves the element's own view, with every view
 * Lynx put in it, into a frame that dispatches the touches in it from the element, with a
 * [TouchEventDispatcher] of its own, as Lynx's `<overlay>` does for its dialog. Touches in the
 * container then reach the element's children as they would in the LynxView: their `bindtap`,
 * `bindtouchmove` and the rest. The frame also lays the children out, which the LynxView's
 * layout pass no longer reaches.
 *
 * A plugin's element subclasses it rather than Lynx's `UIView`, lays itself out with CSS like any
 * element (the width and height it has there are the ones it keeps in the container), and calls
 * [showChildren] when its container appears and [returnChildren] once it has gone.
 */
open class HostElementUI(context: LynxContext) : UIView(context) {
    private var frame: HostedFrame? = null

    /** Whether the element's view is in a container of the element's, rather than the LynxView. */
    val isShowingChildrenElsewhere: Boolean
        get() = frame != null

    /**
     * Moves the element's view, with its children, to the top left of [container], and dispatches
     * their touches from there. Returns the frame it put in [container], for a container that
     * needs layout params of its own.
     */
    fun showChildren(container: ViewGroup): ViewGroup {
        val hosted = frame ?: HostedFrame(mView.context, this).also { frame = it }
        (mView.parent as? ViewGroup)?.removeView(mView)
        (hosted.parent as? ViewGroup)?.removeView(hosted)
        hosted.addView(mView, FrameLayout.LayoutParams(width, height))
        container.addView(hosted)
        return hosted
    }

    /** Puts the element's view back in the LynxView, where Lynx put it. */
    fun returnChildren() {
        val hosted = frame ?: return
        frame = null
        hosted.removeView(mView)
        (hosted.parent as? ViewGroup)?.removeView(hosted)
        val parent = parent as? LynxBaseUI
        // A flattened parent (a plain <view> Lynx draws without a view of its own) has no view
        // to hold the element's: Lynx put it in the draw parent's, its nearest ancestor with a
        // view (LynxUIOwner.insertIntoDrawList), so it goes back there.
        val drawParent = if (parent?.isFlatten == true) parent.drawParent else parent
        when (drawParent) {
            // With a box-shadow, Lynx wraps the element in a proxy that draws the shadow and holds
            // the element's view alone, and whose insertView() hands the view to the element.
            is UIShadowProxy -> drawParent.view.addView(mView, 0)
            // Not the parent's insertView(), which counts the siblings shown elsewhere too.
            is UIGroup<*> -> addAmongAttached(drawParent.view)
        }
        requestLayout()
    }

    /**
     * Puts the element's view among [container]'s: just after the nearest sibling before it in
     * Lynx's drawing order whose view is there, or else first. Lynx's own `UIGroup.insertView()`
     * counts every sibling before it that has a view, including one whose view is shown elsewhere,
     * so with two siblings shown elsewhere the index it gives can be past the views [container]
     * holds, which Android rejects.
     *
     * The sibling's view can be in a view inside [container] rather than in it: a `<scroll-view>`'s
     * `addView()` hands its children to a layout of its own. The element's view then goes into that
     * same layout, beside the sibling's.
     */
    private fun addAmongAttached(container: ViewGroup) {
        var ui = previousDrawUI
        while (ui != null) {
            val sibling = (ui as? LynxUI<*>)?.view
            val holder = sibling?.parent as? ViewGroup
            if (holder != null && holder.isIn(container)) {
                holder.addView(mView, holder.indexOfChild(sibling) + 1)
                return
            }
            ui = ui.previousDrawUI
        }
        container.addView(mView, 0)
    }

    /**
     * Whether this is [container] or a view inside it, and not, say, the frame of a sibling that's
     * shown elsewhere too.
     */
    private fun ViewGroup.isIn(container: ViewGroup): Boolean {
        var view: ViewGroup? = this
        while (view != null) {
            if (view === container) return true
            view = view.parent as? ViewGroup
        }
        return false
    }

    override fun handleLayout() {
        if (!isShowingChildrenElsewhere) {
            super.handleLayout()
            return
        }
        // Lynx lays the view out at the element's place on the page, which means nothing in the
        // frame: it keeps its size, at the frame's top left.
        mView.layout(0, 0, width, height)
    }

    /**
     * The element's frame outside the LynxView: it measures and lays out the element's children
     * and dispatches the touches in it to Lynx, as a LynxView does for the page.
     */
    @SuppressLint("ViewConstructor")
    private class HostedFrame(context: Context, private val host: HostElementUI) :
        FrameLayout(context) {
        private val dispatcher = HostedTouchEventDispatcher(host.lynxContext)

        /** Whether an element took this touch's moves for itself (`consume-slide-event`). */
        private var slideConsumed = false

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            host.measureChildren()
            (host.view.layoutParams as? LayoutParams)?.let {
                it.width = host.width
                it.height = host.height
            }
            super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        }

        override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
            host.view.layout(0, 0, host.width, host.height)
            host.layoutChildren()
        }

        override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
            if (dispatcher.onInterceptTouchEvent(ev)) {
                parent?.requestDisallowInterceptTouchEvent(true)
                return true
            }
            return super.onInterceptTouchEvent(ev)
        }

        // As LynxView's: Lynx first, then the views inside (a native control, an input) unless an
        // element took the slide. The element's view is at the frame's top left, so the event's
        // coordinates are the element's own, which Lynx hit-tests from.
        override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
            val action = ev.actionMasked
            if (action == MotionEvent.ACTION_DOWN) {
                slideConsumed = false
                dispatcher.beginTouch()
            }
            try {
                val consumed = dispatcher.onTouchEvent(ev, host)
                if (!consumed) {
                    val handled = super.dispatchTouchEvent(ev)
                    // A DOWN nothing takes makes this frame no touch target, and the touch's UP
                    // or CANCEL go elsewhere: the dispatcher leaves the context now instead.
                    if (!handled && action == MotionEvent.ACTION_DOWN) dispatcher.endTouch()
                    return handled
                }
                if (dispatcher.blockNativeEvent(ev)) {
                    parent?.requestDisallowInterceptTouchEvent(true)
                }
                if (!slideConsumed) slideConsumed = dispatcher.consumeSlideEvent(ev)
                if (!slideConsumed) super.dispatchTouchEvent(ev)
                // Claimed either way, so the rest of the touch comes here too.
                return true
            } finally {
                // In a finally, so a throw on the way can't leave this dispatcher in the context.
                if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                    dispatcher.endTouch()
                }
            }
        }

        // A window that goes, such as a sheet dismissed with a finger still down, may never send
        // the frame its UP or CANCEL.
        override fun onDetachedFromWindow() {
            dispatcher.endTouch()
            super.onDetachedFromWindow()
        }
    }

    /**
     * The frame's [TouchEventDispatcher], which also hears what Lynx's elements tell the
     * LynxContext about the touch in the frame.
     *
     * A `<scroll-view>`, a `<list>` or a swiper that starts scrolling calls
     * `LynxContext.onGestureRecognized`, and an element that moves under the finger calls
     * `onPropsChanged`: that's what stops the touch's tap. The context passes them to the one
     * dispatcher it holds, the LynxView's, so a dispatcher of the frame's own never heard them,
     * and a short drag that scrolled a list in a sheet also tapped the row under the finger.
     *
     * While a touch in the frame lasts, from [beginTouch] to [endTouch], this dispatcher is the
     * context's, and it passes each of those calls on to the dispatcher it took the place of. Each
     * dispatcher is told then, whichever owns the element's touch: a frame's, the LynxView's under
     * it, or another frame's when two hosts have a touch at once. A dispatcher that has no touch
     * under the element is unaffected, since each starts its touch afresh, and Lynx checks the
     * gesture's element against the touched element's ancestors.
     */
    private class HostedTouchEventDispatcher(private val context: LynxContext) :
        TouchEventDispatcher(context.lynxUIOwner) {
        /** The dispatcher the context held when this one took its place, until [endTouch]. */
        private var below: TouchEventDispatcher? = null

        /** Whether this dispatcher is the context's, or under another frame's that is. */
        private var inContext = false

        /** Makes this dispatcher the context's, with the one it held under it. */
        fun beginTouch() {
            if (inContext) return
            inContext = true
            below = context.touchEventDispatcher
            context.touchEventDispatcher = this
        }

        /**
         * Takes this dispatcher out of the context's, leaving the rest as they are. The touches of
         * two frames can end in either order, and Lynx may have given the context the LynxView's
         * dispatcher again meanwhile (`LynxUIRenderer` does when the page's config changes), so it
         * takes itself out of the chain wherever it is, rather than putting back what it found.
         */
        fun endTouch() {
            if (!inContext) return
            inContext = false
            val next = below
            below = null
            var above = context.touchEventDispatcher
            if (above === this) {
                context.touchEventDispatcher = next
                return
            }
            while (above is HostedTouchEventDispatcher) {
                if (above.below === this) {
                    above.below = next
                    return
                }
                above = above.below
            }
        }

        override fun onGestureRecognized() {
            super.onGestureRecognized()
            below?.onGestureRecognized()
        }

        override fun onGestureRecognized(ui: LynxBaseUI) {
            super.onGestureRecognized(ui)
            below?.onGestureRecognized(ui)
        }

        override fun onGestureRecognized(sign: Int) {
            super.onGestureRecognized(sign)
            below?.onGestureRecognized(sign)
        }

        override fun onPropsChanged(ui: LynxBaseUI) {
            super.onPropsChanged(ui)
            below?.onPropsChanged(ui)
        }

        override fun isTouchMoving(): Boolean =
            super.isTouchMoving() || below?.isTouchMoving() == true

        // LynxContext.reset(), when the page is loaded again, is meant for the LynxView's.
        override fun reset() {
            super.reset()
            below?.reset()
        }
    }
}
