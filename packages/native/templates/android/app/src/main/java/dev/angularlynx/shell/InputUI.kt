package dev.angularlynx.shell

import android.content.Context
import android.os.Build
import android.text.InputType
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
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
 * - `autocapitalize`, with the web's values, asks the keyboard for capitals
 *   (`TYPE_TEXT_FLAG_CAP_SENTENCES`, `_WORDS`, `_CHARACTERS`). XElement's
 *   input types carry none, so a name field couldn't start with a capital.
 *   iOS's `InputUI.swift` reads the same values, and so does `<textarea>`
 *   (TextAreaUI).
 *
 * XElement's `type` setter is final, so the input type is corrected after
 * each update's props, in onPropsUpdated, rather than in place of it.
 */
class InputUI(context: LynxContext) : LynxUIInput(context) {
    private var incognito = false
    private var capitalization = 0

    @LynxProp(name = "android-incognito", defaultBoolean = false)
    fun setIncognito(value: Boolean) {
        incognito = value
    }

    /**
     * Applied in onPropsUpdated with the rest of the input type, once
     * XElement's `type` has set it. Lynx passes null when the attribute is
     * taken away, which takes the flag away again.
     */
    @LynxProp(name = "autocapitalize")
    fun setAutocapitalize(value: String?) {
        capitalization = capitalization(value)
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
        view.applyKeyboard(keyboardSettings(view.inputType, view.imeOptions, incognito, capitalization))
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

/** What a field hands the keyboard: `EditorInfo`'s inputType and imeOptions. */
internal data class KeyboardSettings(val inputType: Int, val imeOptions: Int)

/**
 * Gives the field the [wanted] settings, and tells a keyboard that's already
 * up. TextAreaUI's fields change theirs here too.
 */
internal fun EditText.applyKeyboard(wanted: KeyboardSettings) {
    if (wanted == KeyboardSettings(inputType, imeOptions)) return
    if (wanted.inputType != inputType) {
        // TextView.setInputType() also sets a password's monospace
        // typeface and its own transformation, and moves the caret to
        // the start: XElement chose those already, so they're kept.
        val font = typeface
        val transformation = transformationMethod
        val selection = selectionStart to selectionEnd
        inputType = wanted.inputType
        typeface = font
        transformationMethod = transformation
        if (selection.first >= 0 && selection.second <= length()) {
            setSelection(selection.first, selection.second)
        }
    }
    imeOptions = wanted.imeOptions
    // A keyboard reads the settings when the field takes focus: one
    // already up is told they changed.
    if (isFocused) {
        val keyboard = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        keyboard?.restartInput(this)
    }
}

/**
 * The keyboard settings an input should have, from what XElement set: a text
 * variation given its class, a text field's [capitalization] flag (from
 * `autocapitalize`), and personalized learning off when [incognito].
 */
internal fun keyboardSettings(
    inputType: Int,
    imeOptions: Int,
    incognito: Boolean,
    capitalization: Int = 0,
): KeyboardSettings {
    val classless = inputType and InputType.TYPE_MASK_CLASS == 0 &&
        inputType and InputType.TYPE_MASK_VARIATION != 0
    val classed = if (classless) inputType or InputType.TYPE_CLASS_TEXT else inputType
    val type = capitalized(classed, capitalization)
    val options = if (incognito) {
        imeOptions or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
    } else {
        imeOptions and EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING.inv()
    }
    return KeyboardSettings(type, options)
}

/** Every `TYPE_TEXT_FLAG_CAP_*` flag, to take the one a field had away. */
private const val CAP_FLAGS = InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS or
    InputType.TYPE_TEXT_FLAG_CAP_WORDS or
    InputType.TYPE_TEXT_FLAG_CAP_SENTENCES

/**
 * The text variations the web never capitalizes, whatever `autocapitalize`
 * says: an address or a password is taken as typed.
 */
private val AS_TYPED = setOf(
    InputType.TYPE_TEXT_VARIATION_PASSWORD,
    InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
    InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD,
    InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS,
    InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS,
    InputType.TYPE_TEXT_VARIATION_URI,
)

/**
 * The `TYPE_TEXT_FLAG_CAP_*` flag for an `autocapitalize` value, matched as
 * the web matches its keywords (whatever their case, untrimmed), or 0 for
 * none. `none` and `off` ask for no capitals, which is what Android's
 * keyboards give a field without a flag; so does no value, an empty one or
 * one the web doesn't know (the runtime warns about that in development).
 */
internal fun capitalization(value: String?): Int = when (value?.lowercase()) {
    "sentences", "on" -> InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
    "words" -> InputType.TYPE_TEXT_FLAG_CAP_WORDS
    "characters" -> InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS
    else -> 0
}

/**
 * [inputType] with [flag] as its only capitalization flag, when it's a text
 * field the web would capitalize. Any other class is kept as it is: a
 * number's flags share bits with the text flags (`TYPE_NUMBER_FLAG_SIGNED`
 * is `TYPE_TEXT_FLAG_CAP_CHARACTERS`'s), and a phone number has no letters.
 * Every other flag stays, such as a textarea's `TYPE_TEXT_FLAG_MULTI_LINE`.
 */
internal fun capitalized(inputType: Int, flag: Int): Int {
    if (inputType and InputType.TYPE_MASK_CLASS != InputType.TYPE_CLASS_TEXT) return inputType
    val uncapitalized = inputType and CAP_FLAGS.inv()
    if (inputType and InputType.TYPE_MASK_VARIATION in AS_TYPED) return uncapitalized
    return uncapitalized or flag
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
