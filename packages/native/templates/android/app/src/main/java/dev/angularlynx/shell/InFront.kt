package dev.angularlynx.shell

import android.app.ActivityManager

/**
 * Whether the person can see the app, also under a dialog. A service that plays
 * or records on in the background doesn't count.
 */
internal fun isInFront(): Boolean {
    val state = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(state)
    return state.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND ||
        state.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
}
