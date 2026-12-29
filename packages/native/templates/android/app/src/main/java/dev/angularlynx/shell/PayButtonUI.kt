package dev.angularlynx.shell

import android.content.Context
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.FrameLayout
import com.google.android.gms.wallet.button.ButtonConstants.ButtonTheme
import com.google.android.gms.wallet.button.ButtonConstants.ButtonType
import com.google.android.gms.wallet.button.ButtonOptions
import com.google.android.gms.wallet.button.PayButton
import com.lynx.react.bridge.Dynamic
import com.lynx.react.bridge.ReadableType
import com.lynx.tasm.behavior.Behavior
import com.lynx.tasm.behavior.LynxContext
import com.lynx.tasm.behavior.LynxProp
import com.lynx.tasm.behavior.ui.LynxUI
import kotlin.math.roundToInt

/**
 * `<pay-button>`: Google Pay's own button (`PayButton`), which Google requires
 * apps to use: it draws the logo, the title in the phone's language, and the
 * person's own card when Google shows one. The app taps it to call
 * `LynxPay.pay()`: Lynx's `bindtap` reaches the element as on any other, since
 * LynxView sees each touch before the views in it.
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

    /** The button needs making again: a new element, or a changed option. */
    private var stale = true

    override fun createView(context: Context): FrameLayout = FrameLayout(context)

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

    override fun onPropsUpdated() {
        super.onPropsUpdated()
        if (!stale) return
        stale = false
        val options = ButtonOptions.newBuilder()
            .setButtonType(type)
            .setButtonTheme(theme)
            .setAllowedPaymentMethods(PayModule.read(view.context).cardMethods())
        // Google's own corners, a pill, unless the app gives some.
        cornerRadius?.let {
            options.setCornerRadius((it * view.resources.displayMetrics.density).roundToInt())
        }
        view.removeAllViews()
        view.addView(
            PayButton(view.context).apply { initialize(options.build()) },
            FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT),
        )
    }

    companion object {
        /** Registers the element under `pay-button`, which Lynx's core doesn't have. */
        fun behavior(): Behavior = object : Behavior("pay-button") {
            override fun createUI(context: LynxContext): LynxUI<*> = PayButtonUI(context)
        }
    }
}
