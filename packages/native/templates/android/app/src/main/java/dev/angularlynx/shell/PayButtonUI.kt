package dev.angularlynx.shell

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.util.Log
import android.view.ContextThemeWrapper
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.FrameLayout
import com.google.android.gms.wallet.R as WalletR
import com.google.android.gms.wallet.button.ButtonConstants.ButtonTheme
import com.google.android.gms.wallet.button.ButtonConstants.ButtonType
import com.google.android.gms.wallet.button.ButtonOptions
import com.google.android.gms.wallet.button.PayButton
import com.lynx.react.bridge.Dynamic
import com.lynx.react.bridge.ReadableType
import com.lynx.tasm.behavior.Behavior
import com.lynx.tasm.behavior.LynxContext
import com.lynx.tasm.behavior.LynxProp
import com.lynx.tasm.behavior.ui.LynxBaseUI
import com.lynx.tasm.behavior.ui.LynxUI
import com.lynx.tasm.event.LynxTouchEvent
import kotlin.math.roundToInt

// The names Google's library gives its logo.
// cspell:words gpay paybutton

/**
 * `<pay-button>`: Google Pay's own button (`PayButton`), which Google requires
 * apps to use: it draws the logo, the title in the phone's language, and the
 * person's own card when Google shows one. The app hears `bindtap` to call
 * `LynxPay.pay()`, once for each press:
 * - A touch is Lynx's, as on any element: LynxView sees it before the views in
 *   it, and [PayButtonFrame] keeps it from Google's button.
 * - TalkBack, Switch Access and a keyboard press Google's button itself, with a
 *   click and no touch. Lynx answers those only for its own views, so
 *   [sendTap] does here.
 *
 * - `type`: `plain` (the logo alone), or `buy`, `book`, `checkout`, `donate`,
 *   `order` or `subscribe`, for the words beside it.
 * - `button-style`: `black` or `white`.
 * - `corner-radius`: in dp.
 *
 * Google's button reads its options once, so a change to one makes a new
 * button, at the end of the update ([onPropsUpdated]).
 *
 * MainActivity registers it only in an app whose angular.json sets `pay`, with
 * [PayModule], whose `button` method tells the runtime it's here.
 */
class PayButtonUI(context: LynxContext) : LynxUI<FrameLayout>(context) {
    private var type = ButtonType.PLAIN
    private var theme = ButtonTheme.DARK
    private var cornerRadius: Float? = null
    private var label: String? = null

    /** The button needs making again: a new element, or a changed option. */
    private var stale = true

    override fun createView(context: Context): FrameLayout = PayButtonFrame(context)

    @LynxProp(name = "type")
    fun setType(value: String?) {
        val type = when (value) {
            "buy" -> ButtonType.BUY
            "book" -> ButtonType.BOOK
            "checkout" -> ButtonType.CHECKOUT
            "donate" -> ButtonType.DONATE
            "order" -> ButtonType.ORDER
            "subscribe" -> ButtonType.SUBSCRIBE
            else -> ButtonType.PLAIN
        }
        if (type != this.type) {
            this.type = type
            stale = true
        }
    }

    @LynxProp(name = "button-style")
    fun setButtonStyle(value: String?) {
        val theme = if (value == "white") ButtonTheme.LIGHT else ButtonTheme.DARK
        if (theme != this.theme) {
            this.theme = theme
            stale = true
        }
    }

    /** A number, or its text, as a plain `corner-radius="8"` gives it. */
    @LynxProp(name = "corner-radius")
    fun setCornerRadius(value: Dynamic?) {
        val radius = when (value?.type) {
            ReadableType.Int, ReadableType.Long, ReadableType.Number -> value.asDouble().toFloat()
            ReadableType.String -> value.asString()?.toFloatOrNull()
            else -> null
        }?.takeIf { it >= 0 }
        if (radius != cornerRadius) {
            cornerRadius = radius
            stale = true
        }
    }

    /**
     * What a screen reader says in place of the button's own words. It goes on
     * the button alone: Lynx would label the frame, which makes it a stop of
     * its own, where a keyboard's press does nothing.
     */
    override fun setAccessibilityLabel(value: Dynamic?) {
        val label = value?.takeIf { it.type == ReadableType.String }?.asString()?.ifEmpty { null }
        if (label != this.label) {
            this.label = label
            stale = true
        }
    }

    override fun onPropsUpdated() {
        super.onPropsUpdated()
        if (!stale) return
        stale = false
        val options = ButtonOptions.newBuilder()
            .setButtonType(type)
            .setButtonTheme(theme)
            .setAllowedPaymentMethods(PayModule.read(view.context).cardMethods())
        // Google's own corners, a pill, unless the app gives some.
        val density = view.resources.displayMetrics.density
        val corners = cornerRadius?.let { (it * density).roundToInt() }
        corners?.let(options::setCornerRadius)
        val button = googleButton(view.context, options.build())
            ?: logoButton(view.context, theme, corners)
        button.setOnClickListener { sendTap() }
        // PayButton draws its button in a view inside itself.
        val pressed = (button as? PayButton)?.getChildAt(0) ?: button
        // A keyboard stops at any clickable view, but only from Android 8.
        pressed.isFocusable = true
        label?.let { pressed.contentDescription = it }
        view.removeAllViews()
        view.addView(button, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    }

    /**
     * Sends the element the `tap` a touch in its middle would, as Lynx's own
     * views do for TalkBack.
     */
    private fun sendTap() {
        if (!takesTouches()) return
        val inWindow = IntArray(2).also(view::getLocationInWindow)
        val middle = LynxTouchEvent.Point(view.width / 2f, view.height / 2f)
        val onPage = LynxTouchEvent.Point(inWindow[0] + middle.x, inWindow[1] + middle.y)
        lynxContext.eventEmitter.sendTouchEvent(
            LynxTouchEvent(sign, LynxTouchEvent.EVENT_TAP, onPage, onPage, middle),
        )
    }

    /**
     * Whether Lynx would give the element a touch: neither it nor an element
     * around it has `user-interaction-enabled` off. Only Lynx knows of that
     * attribute, so TalkBack and a keyboard press Google's button all the same.
     *
     * What's shown apart from the page gets its touches without asking the
     * elements around it, and `<overlay>` always says that it takes none.
     */
    private fun takesTouches(): Boolean =
        generateSequence<LynxBaseUI>(this) { it.parentBaseUI }
            .takeWhile { !it.isOverlay && (it as? HostElementUI)?.isShowingChildrenElsewhere != true }
            .all { it.isUserInteractionEnabled }

    companion object {
        /** Registers the element under `pay-button`, which Lynx's core doesn't have. */
        fun behavior(): Behavior = object : Behavior("pay-button") {
            override fun createUI(context: LynxContext): LynxUI<*> = PayButtonUI(context)
        }
    }
}

/**
 * Holds Google's button, and takes the touches on it, so the button's own click
 * only ever comes from a press without one. It would follow a touch too, which
 * Lynx has already sent as a `tap`: the app would hear one press twice, and
 * start two payments.
 *
 * Google's button shows a press as it takes the touch, so this shows it there.
 */
internal class PayButtonFrame(context: Context) : FrameLayout(context) {
    override fun onInterceptTouchEvent(event: MotionEvent) = true

    // Nothing is clicked here: a press without a touch goes to Google's button.
    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        // PayButton draws its button in a view inside itself.
        (getChildAt(0) as? ViewGroup)?.getChildAt(0)?.isPressed =
            isPressing(event.actionMasked, event.x, event.y, width, height)
        return true
    }
}

/**
 * Google's button, or null where Google draws none.
 *
 * Its library draws the logo alone where Google Play services is missing or
 * too old for the button. A newer one draws the button itself, in a module
 * some phones don't have, or can't load just then. The library throws there,
 * or adds nothing, and the person would have no button to pay with.
 */
internal fun googleButton(context: Context, options: ButtonOptions): PayButton? = try {
    PayButton(context).apply { initialize(options) }.takeIf { it.childCount > 0 }
} catch (error: RuntimeException) {
    Log.w(PayModule.NAME, "Google Play services can't draw its button, so this is the logo", error)
    null
}

/**
 * The logo alone, from the same layout and colors the library has for an old
 * Google Play services. It's part of the app, so there's always one to draw.
 */
internal fun logoButton(context: Context, theme: Int, corners: Int?): View {
    val colors = ContextThemeWrapper(
        context,
        if (theme == ButtonTheme.LIGHT) {
            WalletR.style.PayButtonGenericLightTheme
        } else {
            WalletR.style.PayButtonGenericDarkTheme
        },
    )
    return View.inflate(colors, WalletR.layout.paybutton_generic, null).apply {
        contentDescription = context.getString(WalletR.string.gpay_logo_description)
        corners?.let { (background.mutate() as? GradientDrawable)?.cornerRadius = it.toFloat() }
    }
}

/** Whether a touch presses a button of this size: a finger is down, and still on it. */
internal fun isPressing(action: Int, x: Float, y: Float, width: Int, height: Int): Boolean =
    (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_MOVE) &&
        x >= 0 && x < width && y >= 0 && y < height
