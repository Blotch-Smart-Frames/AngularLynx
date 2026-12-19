package dev.angularlynx.shell

import android.text.InputType
import com.lynx.react.bridge.JavaOnlyMap
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * What TextAreaUI makes of the input types XElement gives a `<textarea>`:
 * [capitalized], which adds `autocapitalize`'s flag and keeps the rest.
 */
class TextAreaUITest {
    private val multiLine = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
    private val noSuggestions = InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS

    private fun typed(inputType: Int, autocapitalize: String?) =
        capitalized(inputType, capitalization(autocapitalize))

    @Test
    fun replacesXElementsTextarea() {
        assertEquals("textarea", TextAreaUI.behavior().name)
    }

    @Test
    fun addsEachValuesFlagAndStaysMultiLine() {
        for ((value, flag) in mapOf(
            "sentences" to InputType.TYPE_TEXT_FLAG_CAP_SENTENCES,
            "on" to InputType.TYPE_TEXT_FLAG_CAP_SENTENCES,
            "words" to InputType.TYPE_TEXT_FLAG_CAP_WORDS,
            "characters" to InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS,
            "Words" to InputType.TYPE_TEXT_FLAG_CAP_WORDS,
        )) {
            assertEquals(value, multiLine or flag, typed(multiLine, value))
        }
    }

    @Test
    fun addsNoFlagForNoCapitalsOrAValueTheWebDoesNotKnow() {
        for (value in listOf("none", "off", null, "", "shout", " words")) {
            assertEquals("$value", multiLine, typed(multiLine, value))
        }
    }

    @Test
    fun replacesTheFlagItSetAndTakesItAway() {
        val words = typed(multiLine, "words")
        val characters = typed(words, "characters")
        assertEquals(multiLine or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS, characters)
        assertEquals(multiLine, typed(characters, null))
        assertEquals(multiLine, typed(characters, "none"))
    }

    @Test
    fun keepsTheOtherFlags() {
        // type="text": XElement turns suggestions off.
        val text = multiLine or noSuggestions
        assertEquals(text or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES, typed(text, "sentences"))
        assertEquals(text, typed(text or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES, null))
        // confirm-type: XElement takes the multi-line flag away, and it isn't
        // put back, so the return key still confirms.
        val confirm = InputType.TYPE_CLASS_TEXT
        assertEquals(confirm or InputType.TYPE_TEXT_FLAG_CAP_WORDS, typed(confirm, "words"))
    }

    @Test
    fun leavesATypeWithNoCapitalsAsXElementSetIt() {
        for (type in listOf(
            // email, which XElement gives no text class.
            InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS or noSuggestions,
            InputType.TYPE_CLASS_NUMBER or noSuggestions,
            // A signed number's flag is TYPE_TEXT_FLAG_CAP_CHARACTERS's bit.
            InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_SIGNED,
            InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL or noSuggestions,
            InputType.TYPE_CLASS_PHONE or noSuggestions,
        )) {
            for (value in listOf("sentences", "words", "characters", "none", null)) {
                assertEquals("$type $value", type, typed(type, value))
            }
        }
    }

    /**
     * The input type of a textarea after [updates], each a list of attributes
     * in the order Lynx sets them: merged into the element's props, given to
     * XElement's setters, then to [textAreaInputType], as Lynx does.
     */
    private fun updated(vararg updates: List<Pair<String, String?>>): Int {
        val props = JavaOnlyMap()
        var inputType = multiLine
        for (update in updates) {
            props.merge(JavaOnlyMap().apply { putAll(update) })
            for ((name, value) in update) {
                when (name) {
                    "type" -> inputType = xelementType(value)
                    "confirm-type" -> inputType = InputType.TYPE_CLASS_TEXT
                }
            }
            val flag = capitalization(props.getString("autocapitalize"))
            inputType = textAreaInputType(inputType, props, flag)
        }
        return inputType
    }

    /** What XElement's `type` sets on a textarea. */
    private fun xelementType(type: String?) = noSuggestions or when (type) {
        "email" -> InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
        "password" -> InputType.TYPE_TEXT_VARIATION_PASSWORD
        "number" -> InputType.TYPE_CLASS_NUMBER
        "digit" -> InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
        "tel" -> InputType.TYPE_CLASS_PHONE
        else -> multiLine
    }

    private val uncapitalizedTypes = listOf("email", "password", "number", "digit", "tel")
    private val words = "autocapitalize" to "words"
    private val send = "confirm-type" to "send"

    @Test
    fun addsNoCapitalsToAnUncapitalizedTypeSetBeforeConfirmType() {
        for (type in uncapitalizedTypes) {
            assertEquals(type, InputType.TYPE_CLASS_TEXT, updated(listOf(words, "type" to type, send)))
        }
    }

    @Test
    fun addsNoCapitalsToAnUncapitalizedTypeSetAfterConfirmType() {
        for (type in uncapitalizedTypes) {
            assertEquals(type, xelementType(type), updated(listOf(words, send, "type" to type)))
        }
    }

    @Test
    fun addsNoCapitalsWhenConfirmTypeChangesLaterByItself() {
        for (type in uncapitalizedTypes) {
            assertEquals(type, InputType.TYPE_CLASS_TEXT, updated(listOf(words, "type" to type), listOf(send)))
        }
    }

    @Test
    fun capitalizesATextTypeWithConfirmType() {
        val capitals = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS
        for (type in listOf("text", null)) {
            assertEquals("$type", capitals, updated(listOf(words, "type" to type, send)))
        }
        assertEquals(capitals, updated(listOf(words, send)))
        // `type="email"` taken away: a text field again.
        assertEquals(
            capitals,
            updated(listOf(words, "type" to "email", send), listOf("type" to null, send)),
        )
    }
}
