package dev.angularlynx.shell

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.Button
import android.widget.FrameLayout
import com.google.wallet.button.R as WalletR
import com.lynx.react.bridge.Dynamic
import com.lynx.react.bridge.ReadableType
import com.lynx.tasm.behavior.Behavior
import com.lynx.tasm.behavior.LynxContext
import com.lynx.tasm.behavior.ui.LynxUI
import com.lynx.tasm.event.LynxTouchEvent
import java.util.Locale
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * `<add-to-wallet-button>`: Google's "Add to Google Wallet" button. Google
 * requires apps to use its own, and supplies it as pictures rather than as a
 * view, so [AddToWalletButton] draws them. The app hears `bindtap` to call
 * `LynxWalletPasses.add()`, once for each press:
 * - A touch is Lynx's, as on any element: LynxView sees it before the views in
 *   it, and [AddToWalletButton] never clicks for one.
 * - TalkBack, Switch Access and a keyboard press the button itself, with a
 *   click and no touch. Lynx answers those only for its own views, so
 *   [sendTap] does here.
 *
 * `button-style` picks between Apple's two looks. Google has one, so nothing
 * reads it here.
 *
 * MainActivity registers it only in an app whose angular.json sets
 * `walletPasses`, with [WalletPassesModule], whose `button` method tells the
 * runtime it's here.
 */
class AddToWalletButtonUI(context: LynxContext) : LynxUI<FrameLayout>(context) {
    // A frame around the button, as Lynx gives an element's own view the
    // background and corners its CSS asks for, and Google's may not change.
    override fun createView(context: Context): FrameLayout = FrameLayout(context).apply {
        addView(
            AddToWalletButton(context).apply { setOnClickListener { sendTap() } },
            FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT),
        )
    }

    /**
     * What a screen reader says for the button. Set on the button alone: a
     * labeled frame would be a second stop that says the same.
     */
    override fun setAccessibilityLabel(value: Dynamic?) {
        val label = if (value?.type == ReadableType.String) value.asString() else null
        view.getChildAt(0).contentDescription = label?.ifEmpty { null } ?: AddToWalletButton.LABEL
    }

    /**
     * Sends the element the `tap` a touch in its middle would, as Lynx's own
     * views do for TalkBack.
     */
    private fun sendTap() {
        val inWindow = IntArray(2).also(view::getLocationInWindow)
        val middle = LynxTouchEvent.Point(view.width / 2f, view.height / 2f)
        val onPage = LynxTouchEvent.Point(inWindow[0] + middle.x, inWindow[1] + middle.y)
        lynxContext.eventEmitter.sendTouchEvent(
            LynxTouchEvent(sign, LynxTouchEvent.EVENT_TAP, onPage, onPage, middle),
        )
    }

    companion object {
        /** Registers the element under `add-to-wallet-button`, which Lynx's core doesn't have. */
        fun behavior(): Behavior = object : Behavior("add-to-wallet-button") {
            override fun createUI(context: LynxContext): LynxUI<*> = AddToWalletButtonUI(context)
        }
    }
}

/**
 * Google's button, as its own Compose one (`WalletButton` in
 * compose-wallet-button) draws it: a black pill with a gray line, and Google's
 * picture of the logo and the words in its middle. The pictures come from that
 * library; none of them is in AngularLynx.
 *
 * It has two: the words on one line, and, for a button too narrow for that,
 * on two. Neither is ever enlarged, as Google's brand guidelines ask.
 */
internal class AddToWalletButton(context: Context) : View(context) {
    private val density = resources.displayMetrics.density
    private val wide: Drawable
    private val narrow: Drawable

    init {
        val pictures = inPictureLanguage(context)
        wide = pictures.getDrawable(WalletR.drawable.add_to_googlewallet_button_content)!!
        narrow = pictures.getDrawable(WalletR.drawable.badge_add_to_googlewallet_button_content)!!
        background = pill(Color.BLACK).apply {
            setStroke(density.roundToInt().coerceAtLeast(1), OUTLINE)
        }
        // Lightens it while it's pressed or a keyboard has it, inside its ends.
        foreground = RippleDrawable(ColorStateList.valueOf(PRESSED), null, pill(Color.WHITE))
        isClickable = true
        isFocusable = true
        // The words are drawn, so there's no text for a screen reader to find.
        contentDescription = LABEL
    }

    /** A radius past half its height, which Android draws as round ends. */
    private fun pill(color: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = Float.MAX_VALUE
    }

    /** Has a screen reader say that it's a button. */
    override fun getAccessibilityClassName(): CharSequence = Button::class.java.name

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val roomAcross = width - 2 * SIDE_PADDING * density
        val roomDown = height.toFloat()
        fun scaleOf(picture: Drawable) =
            pictureScale(roomAcross, roomDown, picture.intrinsicWidth, picture.intrinsicHeight)
        val picture = if (scaleOf(wide) == 1f) wide else narrow
        val scale = scaleOf(picture)
        val across = (picture.intrinsicWidth * scale).roundToInt()
        val down = (picture.intrinsicHeight * scale).roundToInt()
        val left = (width - across) / 2
        val top = (height - down) / 2
        picture.setBounds(left, top, left + across, top + down)
        picture.draw(canvas)
    }

    /**
     * Shows the press, and never clicks: Lynx has already sent the element a
     * `tap` for the touch, and a click would send a second.
     */
    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        val down = event.actionMasked == MotionEvent.ACTION_DOWN ||
            event.actionMasked == MotionEvent.ACTION_MOVE
        if (down) drawableHotspotChanged(event.x, event.y)
        isPressed = down && event.x >= 0 && event.x < width && event.y >= 0 && event.y < height
        return true
    }

    companion object {
        /**
         * What Google calls the button, for a screen reader. An app says it in
         * the person's language with `accessibility-label`: Google's library
         * has the words of its pictures only in the pictures.
         */
        const val LABEL = "Add to Google Wallet"

        /** The line around Google's button, and the light a press puts over it. */
        private const val OUTLINE = 0xFF747675.toInt()
        private const val PRESSED = 0x33FFFFFF

        /** Kept clear at each end, where the corners are round, in dp. */
        private const val SIDE_PADDING = 16

        /**
         * [context] in the language compose-wallet-button 0.1.0-beta01 has the
         * phone's language's pictures under. It files some under a country's
         * code rather than the language's, so Android would find none and show
         * the English ones. Google's repository has most of these fixed, but
         * no release does: check them when the version changes. Once none is
         * left, build.gradle.kts can let Google Play split languages again.
         *
         * Indonesian and Hebrew stay in English: they're filed under `id` and
         * `he`, and Android asks for `in` and `iw`.
         */
        private fun inPictureLanguage(context: Context): Context {
            val language = context.resources.configuration.locales[0].language
            val filedUnder = PICTURE_LANGUAGES[language] ?: return context
            return context.createConfigurationContext(
                Configuration().apply { setLocale(Locale.forLanguageTag(filedUnder)) },
            )
        }

        private val PICTURE_LANGUAGES = mapOf(
            "be" to "by",
            "cs" to "cz",
            "da" to "dk",
            "el" to "gr",
            "fi" to "fl",
            "fil" to "fp",
            "ja" to "jp",
            "nb" to "no",
            "sv" to "se",
        )
    }
}

/**
 * How much to draw a picture of [across] by [down] at to fit the room there
 * is: 1 when it fits, and never more.
 */
internal fun pictureScale(roomAcross: Float, roomDown: Float, across: Int, down: Int): Float =
    min(1f, min(roomAcross / across, roomDown / down)).coerceAtLeast(0f)
