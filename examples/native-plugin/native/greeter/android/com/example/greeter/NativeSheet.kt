package com.example.greeter

import com.google.android.material.bottomsheet.BottomSheetDialog
import com.lynx.tasm.behavior.LynxContext
import com.lynx.tasm.behavior.LynxProp
import com.lynx.tasm.event.LynxDetailEvent
import dev.angularlynx.shell.HostElementUI

/**
 * `<native-sheet>`: Material's own BottomSheetDialog, showing the element's Lynx children while
 * `open` is true. A swipe down, a tap outside or the back gesture closes it and sends `close`.
 *
 * It's a [HostElementUI], which moves the element's view into the dialog and keeps the children's
 * taps reaching Lynx there.
 */
class NativeSheet(context: LynxContext) : HostElementUI(context) {
    private var dialog: BottomSheetDialog? = null

    /**
     * The app's `open`, which can change before the dismissal has finished: true then opens the
     * sheet again once it has gone.
     */
    private var open = false

    /**
     * Whether the app is closing the sheet, which mustn't come back to it as an event. Until the
     * dismiss listener has run: Dialog posts it to a handler, after `dismiss()` returns.
     */
    private var closing = false

    @LynxProp(name = "open")
    fun setOpen(open: Boolean) {
        this.open = open
        val dialog = dialog
        if (open && dialog == null) {
            // Lynx sets props while it creates the element, before its view is on the page, where
            // Lynx would then take it back from the sheet: until then, View.post waits.
            if (mView.isAttachedToWindow) {
                show()
            } else {
                mView.post { if (this.open && this.dialog == null) show() }
            }
        } else if (!open && dialog != null && !closing) {
            closing = true
            dialog.dismiss()
        }
    }

    /**
     * The element is gone, but the Activity may not be: the sheet goes too, without a `close`, as
     * the app removed it, and without coming back.
     */
    override fun destroy() {
        open = false
        val sheet = dialog
        if (sheet != null && !closing) {
            closing = true
            sheet.dismiss()
        }
        super.destroy()
    }

    private fun show() {
        val sheet =
            BottomSheetDialog(
                mView.context,
                com.google.android.material.R.style.Theme_Material3_DayNight_BottomSheetDialog,
            )
        val content = android.widget.FrameLayout(sheet.context)
        showChildren(content)
        sheet.setContentView(content)
        sheet.setOnDismissListener {
            this.dialog = null
            returnChildren()
            if (closing) {
                closing = false
                if (open) show()
            } else {
                open = false
                // A map Lynx can add to: it puts the event's own keys in the detail.
                lynxContext.eventEmitter.sendCustomEvent(LynxDetailEvent(sign, "close", hashMapOf<String, Any>()))
            }
        }
        sheet.show()
        dialog = sheet
    }
}
