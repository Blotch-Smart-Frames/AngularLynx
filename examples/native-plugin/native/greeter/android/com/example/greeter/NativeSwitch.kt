package com.example.greeter

import android.content.Context
import android.widget.Switch
import androidx.core.content.ContextCompat
import com.lynx.tasm.behavior.LynxContext
import com.lynx.tasm.behavior.LynxProp
import com.lynx.tasm.behavior.ui.LynxUI
import com.lynx.tasm.event.LynxDetailEvent
import dev.angularlynx.shell.R

/**
 * `<native-switch>`: Android's own Switch, which the app's angular.json
 * registers under that tag. `checked` sets it, and a flip sends `change`
 * with `{ checked }`. It's on in the plugin's own color, from its
 * resources (res/color/), which are in the app's R.
 */
class NativeSwitch(context: LynxContext) : LynxUI<Switch>(context) {
    /** Whether the app is setting the switch, which mustn't come back to it as an event. */
    private var setting = false

    override fun createView(context: Context): Switch =
        Switch(context).apply {
            thumbTintList = ContextCompat.getColorStateList(context, R.color.greeter_switch_thumb)
            trackTintList = ContextCompat.getColorStateList(context, R.color.greeter_switch_track)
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
