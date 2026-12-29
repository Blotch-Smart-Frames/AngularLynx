package dev.angularlynx.shell

import android.content.Context
import android.content.ContextWrapper
import android.content.res.Configuration
import android.view.MotionEvent
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.focused
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.requestFocus
import androidx.compose.ui.semantics.role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.findViewTreeLifecycleOwner
import androidx.lifecycle.setViewTreeLifecycleOwner
import androidx.savedstate.findViewTreeSavedStateRegistryOwner
import androidx.savedstate.setViewTreeSavedStateRegistryOwner
import com.google.wallet.button.ButtonType
import com.google.wallet.button.WalletButton
import com.lynx.react.bridge.Dynamic
import com.lynx.react.bridge.ReadableType
import com.lynx.tasm.behavior.Behavior
import com.lynx.tasm.behavior.LynxContext
import com.lynx.tasm.behavior.ui.LynxBaseUI
import com.lynx.tasm.behavior.ui.LynxUI
import com.lynx.tasm.event.LynxTouchEvent
import java.util.Locale

/**
 * `<add-to-wallet-button>`: Google's "Add to Google Wallet" button. Google
 * requires apps to use its own, unchanged, so this is `WalletButton` from
 * its compose-wallet-button library, in a [WalletButtonFrame]. The app hears
 * `bindtap` to call `LynxWalletPasses.add()`, once for each press:
 * - A touch is Lynx's, as on any element: LynxView sees it before the views in
 *   it, and [WalletButtonFrame] keeps Google's button from clicking for one.
 * - TalkBack, Switch Access and a keyboard press Google's button itself, with
 *   a click and no touch. Lynx answers those only for its own views, so
 *   [sendTap] does here.
 *
 * MainActivity registers it only in an app whose angular.json sets
 * `walletPasses`, with [WalletPassesModule], whose `button` method tells the
 * runtime it's here.
 */
class AddToWalletButtonUI(context: LynxContext) : LynxUI<WalletButtonFrame>(context) {
    override fun createView(context: Context) = WalletButtonFrame(context, ::sendTap)

    /**
     * What a screen reader says for the button. Set on the button alone: a
     * labeled frame would be a second stop that says the same.
     */
    override fun setAccessibilityLabel(value: Dynamic?) {
        val label = if (value?.type == ReadableType.String) value.asString() else null
        view.label = label?.ifEmpty { null } ?: WalletButtonFrame.LABEL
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
        /** Registers the element under `add-to-wallet-button`, which Lynx's core doesn't have. */
        fun behavior(): Behavior = object : Behavior("add-to-wallet-button") {
            override fun createUI(context: LynxContext): LynxUI<*> = AddToWalletButtonUI(context)
        }
    }
}

/**
 * Google's button in the middle of a view of any size, which calls [onPress]
 * for a press that isn't a touch.
 *
 * Google's button is always the size Google gave it, as its brand guidelines
 * ask, so it's neither stretched nor squeezed by the size the app's CSS gives
 * the element. A frame that's too small has it stick out.
 */
class WalletButtonFrame(context: Context, private val onPress: () -> Unit) : FrameLayout(context) {
    /** What a screen reader says: Google's button has its words only as a picture. */
    var label by mutableStateOf(LABEL)

    init {
        clipChildren = false
        val button = ComposeView(inPictureLanguage(context))
        button.setContent { GoogleButton() }
        addView(button, LayoutParams(MATCH_PARENT, MATCH_PARENT))
    }

    @Composable
    private fun GoogleButton() = BoxWithConstraints(Modifier.fillMaxSize(), Alignment.Center) {
        // The words on one line, or, where the element or Google's own button
        // is too narrow for them, on two. Google cuts off what doesn't fit:
        // in many languages the one line doesn't.
        val oneLine = with(LocalDensity.current) {
            painterResource(ButtonType.Add.resourceId).intrinsicSize.width.toDp()
        }
        val fits = maxWidth >= ButtonType.Add.width &&
            oneLine + ROUND_ENDS <= ButtonType.Add.width
        val focus = remember { FocusRequester() }
        var hasFocus by remember { mutableStateOf(false) }
        Box(
            Modifier
                .wrapContentSize(unbounded = true)
                .focusRequester(focus)
                .onFocusChanged { hasFocus = it.hasFocus }
                // Google's says neither what it is nor what it's called. What
                // it does say goes with it, so this also says whether a
                // keyboard is on it, for a screen reader to follow.
                .clearAndSetSemantics {
                    contentDescription = label
                    role = Role.Button
                    focused = hasFocus
                    requestFocus { focus.requestFocus() }
                    onClick {
                        onPress()
                        true
                    }
                },
        ) {
            WalletButton(onClick = onPress, type = if (fits) ButtonType.Add else ButtonType.AddCondensed)
        }
    }

    /**
     * Compose runs with the lifecycle of the screen it's on, which it looks
     * for in the views above. An activity's window has it. The dialog Lynx's
     * `<overlay>` shows doesn't, and the app would end.
     */
    override fun onAttachedToWindow() {
        val screen = generateSequence(context) { (it as? ContextWrapper)?.baseContext }
            .filterIsInstance<ComponentActivity>()
            .firstOrNull()
        if (screen != null) {
            if (findViewTreeLifecycleOwner() == null) rootView.setViewTreeLifecycleOwner(screen)
            if (findViewTreeSavedStateRegistryOwner() == null) {
                rootView.setViewTreeSavedStateRegistryOwner(screen)
            }
        }
        super.onAttachedToWindow()
    }

    /** Compose can't measure a view that isn't on a screen yet, and ends the app if asked to. */
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        if (isAttachedToWindow) {
            super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        } else {
            setMeasuredDimension(
                MeasureSpec.getSize(widthMeasureSpec),
                MeasureSpec.getSize(heightMeasureSpec),
            )
        }
    }

    /**
     * Shows Google's button the touch, so it lights up, but never the finger
     * leaving, which is what it clicks for: Lynx has already sent the element
     * a `tap` for the touch, and a click would send a second.
     */
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked != MotionEvent.ACTION_UP) return super.dispatchTouchEvent(event)
        val canceled = MotionEvent.obtain(event).apply { action = MotionEvent.ACTION_CANCEL }
        return try {
            super.dispatchTouchEvent(canceled)
        } finally {
            canceled.recycle()
        }
    }

    companion object {
        /**
         * What Google calls the button. An app says it in the person's
         * language with `accessibility-label`: Google's library has the words
         * of its pictures only in the pictures.
         */
        const val LABEL = "Add to Google Wallet"

        /** Kept clear of the words, where the button's ends are round. */
        private val ROUND_ENDS = 32.dp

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
