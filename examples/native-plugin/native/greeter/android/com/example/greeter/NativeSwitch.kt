package com.example.greeter

import android.content.Context
import android.widget.Switch
import com.lynx.tasm.behavior.LynxContext
import com.lynx.tasm.behavior.LynxProp
import com.lynx.tasm.behavior.ui.LynxUI
import com.lynx.tasm.event.LynxDetailEvent

/**
 * `<native-switch>`: Android's own Switch, which the plugin's manifest
 * registers under that tag. `checked` sets it, and a flip sends `change`
 * with `{ checked }`.
 */
class NativeSwitch(context: LynxContext) : LynxUI<Switch>(context) {
    /** Whether the app is setting the switch, which mustn't come back to it as an event. */
    private var setting = false

    override fun createView(context: Context): Switch =
        Switch(context).apply {
            setOnCheckedChangeListener { _, checked ->
                if (!setting) {
                    // A map Lynx can add to: it puts the event's own keys in
                    // the detail, which an immutable mapOf() throws on.
                    lynxContext.eventEmitter.sendCustomEvent(
                        LynxDetailEvent(sign, "change", hashMapOf<String, Any>("checked" to checked)),
                    )
                }
            }
        }

    @LynxProp(name = "checked")
    fun setChecked(checked: Boolean) {
        setting = true
        mView.isChecked = checked
        setting = false
    }
}
