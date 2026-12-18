package dev.angularlynx.shell

import android.content.Context
import android.os.Build
import android.text.InputType
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import com.lynx.tasm.behavior.Behavior
import com.lynx.tasm.behavior.LynxContext
import com.lynx.tasm.behavior.LynxProp
import com.lynx.tasm.behavior.shadow.ShadowNode
import com.lynx.tasm.behavior.ui.LynxUI
import com.lynx.xelement.LynxUIInputShadowNodeAutoRegistry
import com.lynx.xelement.input.LynxUIInput

/**
 * The `input` element: XElement's, with what it hands the keyboard put right.
 *
 * - XElement gives `type="password"` and `type="email"` their variation
 *   without the text class (`TYPE_TEXT_VARIATION_PASSWORD` alone), which
 *   reads as no class at all: autofill services and password managers look
 *   for `TYPE_CLASS_TEXT | TYPE_TEXT_VARIATION_PASSWORD` to know a password
 *   field (lynx-family/lynx#11769). The class is added once XElement has set
 *   the type.
 * - `android-incognito` asks the keyboard not to learn what's typed
 *   (`IME_FLAG_NO_PERSONALIZED_LEARNING`), for a password shown as text or
 *   an address. XElement already turns suggestions off for any typed input;
 *   nothing turned learning off. iOS's `ios-auto-correct` and
 *   `ios-spell-check` are its counterparts there.
 * - `autocomplete`, with the web's tokens, tells autofill services and
 *   password managers what the field holds (`setAutofillHints`): a saved
 *   sign-in's username and password, a new password to generate, a code
 *   from a text message. XElement sets no hints, so a password manager had
 *   to guess from the input type, and couldn't tell a new password from
 *   the current one. iOS's `InputUI.swift` reads the same tokens.
 *
 * XElement's `type` setter is final, so the input type is corrected after
 * each update's props, in onPropsUpdated, rather than in place of it.
 */
class InputUI(context: LynxContext) : LynxUIInput(context) {
    private var incognito = false

    @LynxProp(name = "android-incognito", defaultBoolean = false)
    fun setIncognito(value: Boolean) {
        incognito = value
    }

    /**
     * Lynx passes null when the attribute is taken away, which leaves
     * autofill to Android again. Hints need Android 8 (API 26), where
     * autofill came in: earlier, there's nothing to tell.
     */
    @LynxProp(name = "autocomplete")
    fun setAutocomplete(value: String?) {
        val view = mView ?: return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val wanted = autofill(value)
        view.setAutofillHints(*wanted.hints.toTypedArray())
        view.importantForAutofill = wanted.importance
    }

    override fun onPropsUpdated() {
        super.onPropsUpdated()
        val view = mView ?: return
        val wanted = keyboardSettings(view.inputType, view.imeOptions, incognito)
        if (wanted.inputType == view.inputType && wanted.imeOptions == view.imeOptions) {
            return
        }
        if (wanted.inputType != view.inputType) {
            // TextView.setInputType() also sets a password's monospace
            // typeface and its own transformation, and moves the caret to
            // the start: XElement chose those already, so they're kept.
            val typeface = view.typeface
            val transformation = view.transformationMethod
            val selection = view.selectionStart to view.selectionEnd
            view.inputType = wanted.inputType
            view.typeface = typeface
            view.transformationMethod = transformation
            if (selection.first >= 0 && selection.second <= view.length()) {
                view.setSelection(selection.first, selection.second)
            }
        }
        view.imeOptions = wanted.imeOptions
        // A keyboard reads the settings when the field takes focus: one
        // already up is told they changed.
        if (view.isFocused) {
            val keyboard = view.context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
            keyboard?.restartInput(view)
        }
    }

    companion object {
        /**
         * Replaces XElement's `input` behavior: MainActivity adds it after
         * XElement's, and the last behavior added for a tag wins. The shadow
         * node, which measures the text, stays XElement's.
         */
        fun behavior(): Behavior = object : Behavior("input") {
            override fun createUI(context: LynxContext): LynxUI<*> = InputUI(context)
            override fun createShadowNode(): ShadowNode = LynxUIInputShadowNodeAutoRegistry()
        }
    }
}

/** What an input hands the keyboard: `EditorInfo`'s inputType and imeOptions. */
internal data class KeyboardSettings(val inputType: Int, val imeOptions: Int)

/**
 * The keyboard settings an input should have, from what XElement set: a text
 * variation given its class, and personalized learning off when [incognito].
 */
internal fun keyboardSettings(inputType: Int, imeOptions: Int, incognito: Boolean): KeyboardSettings {
    val classless = inputType and InputType.TYPE_MASK_CLASS == 0 &&
        inputType and InputType.TYPE_MASK_VARIATION != 0
    val type = if (classless) inputType or InputType.TYPE_CLASS_TEXT else inputType
    val options = if (incognito) {
        imeOptions or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
    } else {
        imeOptions and EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING.inv()
    }
    return KeyboardSettings(type, options)
}

/**
 * What a field tells Android's autofill: its hints, and whether autofill
 * should look at it (`View.IMPORTANT_FOR_AUTOFILL_*`).
 */
internal data class Autofill(val hints: List<String>, val importance: Int)

/**
 * The hints for each `autocomplete` token, as the web spells them. The new
 * password's and the code's are AndroidX autofill's `HintConstants`, written
 * out rather than adding the library for two strings. The runtime's
 * `LynxAutocomplete` lists the same tokens.
 */
private val AUTOFILL_HINTS = mapOf(
    "username" to View.AUTOFILL_HINT_USERNAME,
    "email" to View.AUTOFILL_HINT_EMAIL_ADDRESS,
    "current-password" to View.AUTOFILL_HINT_PASSWORD,
    "new-password" to "newPassword",
    "one-time-code" to "smsOTPCode",
)

/**
 * The field name in an `autocomplete` token list, as the web reads it: the
 * last token, whatever its case, before a trailing `webauthn`. The tokens
 * before it (a `section-*`, `shipping` or `billing`, `home` or `work`) have
 * no autofill hint, so they're skipped.
 */
internal fun fieldName(tokens: String): String? {
    val list = tokens.lowercase().split(WHITESPACE).filter(String::isNotEmpty)
    val named = if (list.lastOrNull() == "webauthn") list.dropLast(1) else list
    return named.lastOrNull()
}

/** The ASCII whitespace HTML splits token lists on; `\s` adds a vertical tab. */
private val WHITESPACE = Regex("[\\t\\n\\f\\r ]+")

/**
 * What an `autocomplete` token list asks of autofill. A known field name
 * gives its hint and asks autofill to look at the field; `off` asks it not
 * to. `on`, none, and a field name Android has no hint for leave it to
 * Android's own guess from the input type, as before the attribute (the
 * runtime warns about an unknown one in development).
 */
internal fun autofill(token: String?): Autofill {
    val name = token?.let(::fieldName)
    if (name == "off") return Autofill(emptyList(), View.IMPORTANT_FOR_AUTOFILL_NO)
    val hint = AUTOFILL_HINTS[name] ?: return Autofill(emptyList(), View.IMPORTANT_FOR_AUTOFILL_AUTO)
    return Autofill(listOf(hint), View.IMPORTANT_FOR_AUTOFILL_YES)
}
