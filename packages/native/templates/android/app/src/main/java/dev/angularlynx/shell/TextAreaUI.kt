package dev.angularlynx.shell

import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.tasm.behavior.Behavior
import com.lynx.tasm.behavior.LynxContext
import com.lynx.tasm.behavior.LynxProp
import com.lynx.tasm.behavior.shadow.ShadowNode
import com.lynx.tasm.behavior.ui.LynxUI
import com.lynx.xelement.LynxUITextAreaShadowNodeAutoRegistry
import com.lynx.xelement.input.LynxUITextArea

/**
 * The `textarea` element: XElement's, with the web's `autocapitalize`, which
 * asks the keyboard for capitals as `<input>`'s does (InputUI, whose values
 * and flags it shares). XElement's input types carry no capitalization flag,
 * so a message or a note couldn't start with a capital. iOS's
 * `TextAreaUI.swift` reads the same values.
 *
 * Only the capitalization flag changes. An `email` textarea keeps the input
 * type XElement gives it, with no text class and so no capitals: InputUI adds
 * the class for autofill, but `TextView.setInputType()` makes a text field
 * without `TYPE_TEXT_FLAG_MULTI_LINE` a single line.
 */
class TextAreaUI(context: LynxContext) : LynxUITextArea(context) {
    private var capitalization = 0

    /**
     * Applied in onPropsUpdated, once XElement's `type` and `confirm-type`,
     * which both replace the input type, have set it. Lynx passes null when
     * the attribute is taken away, which takes the flag away again.
     */
    @LynxProp(name = "autocapitalize")
    fun setAutocapitalize(value: String?) {
        capitalization = capitalization(value)
    }

    override fun onPropsUpdated() {
        super.onPropsUpdated()
        val view = mView ?: return
        view.applyKeyboard(
            KeyboardSettings(textAreaInputType(view.inputType, props, capitalization), view.imeOptions),
        )
    }

    companion object {
        /**
         * Replaces XElement's `textarea` behavior, as InputUI's does
         * `input`'s. The shadow node, which measures the text, stays
         * XElement's.
         */
        fun behavior(): Behavior = object : Behavior("textarea") {
            override fun createUI(context: LynxContext): LynxUI<*> = TextAreaUI(context)
            override fun createShadowNode(): ShadowNode = LynxUITextAreaShadowNodeAutoRegistry()
        }
    }
}

/** The `type`s the web never capitalizes, or whose keyboard has no letters. */
private val UNCAPITALIZED_TYPES = setOf("email", "password", "number", "digit", "tel")

/**
 * [inputType] with [flag] as its capitalization flag, unless the `type` in
 * the element's [props] takes none. The input type can't answer that alone:
 * XElement's `confirm-type` replaces an `email` or a `number` one with plain
 * text, when Lynx sets it after `type` or it changes later by itself.
 */
internal fun textAreaInputType(inputType: Int, props: JavaOnlyMap, flag: Int): Int =
    capitalized(inputType, if (props.getString("type") in UNCAPITALIZED_TYPES) 0 else flag)
