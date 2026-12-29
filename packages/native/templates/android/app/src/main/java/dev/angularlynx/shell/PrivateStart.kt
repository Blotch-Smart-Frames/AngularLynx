package dev.angularlynx.shell

import android.content.Context
import android.content.Intent

/**
 * A second name for MainActivity that only the app itself can start it by: the
 * manifest's `<activity-alias>`, which isn't exported. A tap on something of
 * the app's own, such as a shortcut or a notification, starts the app by it,
 * and that's how MainActivity knows the tap.
 *
 * It's the same activity, so its `singleTask` holds: the intent brings the open
 * one to the front and arrives in onNewIntent, or starts the app.
 */
internal object PrivateStart {
    private const val NAME = "dev.angularlynx.shell.PrivateStart"

    /**
     * An intent that starts MainActivity by this name. The launcher or the
     * system can hold it in a PendingIntent, which runs as the app that made it.
     */
    fun intent(context: Context): Intent = Intent().setClassName(context, NAME)

    /**
     * Whether [intent], which MainActivity started with or got in onNewIntent,
     * came by this name. Android itself fills in the component of an intent it
     * starts an activity with, from the activity it found.
     */
    fun sent(intent: Intent): Boolean = isName(intent.component?.className)

    /** [sent], for the name alone, which the JVM's tests can give. */
    fun isName(component: String?): Boolean = component == NAME
}
