package dev.angularlynx.shell

import android.text.InputType
import android.view.View
import android.view.inputmethod.EditorInfo
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * What [keyboardSettings] makes of the input types XElement sets (read from
 * the keyboard with `dumpsys input_method` on an emulator).
 */
class InputUITest {
    private val noSuggestions = InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
    private val next = EditorInfo.IME_FLAG_NAVIGATE_NEXT

    @Test
    fun givesPasswordAndEmailTheTextClass() {
        val password = keyboardSettings(InputType.TYPE_TEXT_VARIATION_PASSWORD or noSuggestions, next, false)
        assertEquals(
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD or noSuggestions,
            password.inputType,
        )
        val email = keyboardSettings(InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS, next, false)
        assertEquals(InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS, email.inputType)
        assertEquals(next, email.imeOptions)
    }

    @Test
    fun leavesTypesWithAClassAlone() {
        for (type in listOf(
            InputType.TYPE_CLASS_TEXT or noSuggestions,
            InputType.TYPE_CLASS_NUMBER,
            InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL,
            InputType.TYPE_CLASS_PHONE,
            InputType.TYPE_NULL,
        )) {
            assertEquals(type, keyboardSettings(type, next, false).inputType)
        }
    }

    @Test
    fun turnsLearningOffWhenIncognitoAndBackOnWhenNot() {
        val text = InputType.TYPE_CLASS_TEXT or noSuggestions
        val on = keyboardSettings(text, next, true)
        assertEquals(next or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING, on.imeOptions)
        assertEquals(text, on.inputType)
        assertEquals(next, keyboardSettings(text, on.imeOptions, false).imeOptions)
    }

    @Test
    fun hintsEachAutocompleteTokenForAutofill() {
        val expected = mapOf(
            "username" to View.AUTOFILL_HINT_USERNAME,
            "email" to View.AUTOFILL_HINT_EMAIL_ADDRESS,
            "current-password" to View.AUTOFILL_HINT_PASSWORD,
            "new-password" to "newPassword",
            "one-time-code" to "smsOTPCode",
        )
        for ((token, hint) in expected) {
            assertEquals(Autofill(listOf(hint), View.IMPORTANT_FOR_AUTOFILL_YES), autofill(token))
        }
    }

    @Test
    fun readsTokensAsTheWebDoesWhateverTheirCase() {
        assertEquals(autofill("current-password"), autofill(" Current-Password "))
    }

    @Test
    fun readsTheFieldNameInATokenListAsTheWebDoes() {
        assertEquals(autofill("username"), autofill("username webauthn"))
        assertEquals(autofill("current-password"), autofill("section-login current-password"))
        assertEquals(autofill("email"), autofill("work email"))
        assertEquals(autofill("email"), autofill(" Shipping\tEMAIL "))
        assertEquals(autofill("one-time-code"), autofill("section-a one-time-code webauthn"))
    }

    @Test
    fun splitsATokenListOnlyOnTheAsciiWhitespaceHtmlSplitsOn() {
        assertEquals(autofill("email"), autofill("section-a\u000Cwork\r\nemail\twebauthn"))
        val auto = Autofill(emptyList(), View.IMPORTANT_FOR_AUTOFILL_AUTO)
        for (token in listOf("username\u00A0webauthn", "username\uFEFFwebauthn", "username\u000Bwebauthn")) {
            assertEquals(auto, autofill(token))
        }
    }

    @Test
    fun keepsAutofillAwayForOff() {
        assertEquals(Autofill(emptyList(), View.IMPORTANT_FOR_AUTOFILL_NO), autofill("off"))
    }

    @Test
    fun leavesItToAndroidForOnNoneOrATokenItDoesNotKnow() {
        val auto = Autofill(emptyList(), View.IMPORTANT_FOR_AUTOFILL_AUTO)
        for (token in listOf("on", null, "", "street-address", "webauthn", "given-name webauthn", "  ")) {
            assertEquals(auto, autofill(token))
        }
    }
}
