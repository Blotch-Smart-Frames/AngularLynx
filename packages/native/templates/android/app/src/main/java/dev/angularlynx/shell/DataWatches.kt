package dev.angularlynx.shell

import android.content.ContentResolver
import android.database.ContentObserver
import android.net.Uri
import android.os.Handler
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.tasm.behavior.LynxContext

/**
 * Tells the runtime that the data a module reads has changed in the app that
 * keeps it: the native half of a service's `changes`, such as
 * `LynxCalendar`'s. A module with one has `watch`, which takes an id and
 * options, and `unwatch`, which takes the id.
 *
 * Everything here belongs to [handler]'s thread, the module's own.
 */
internal class DataWatches(
    private val module: String,
    private val uri: Uri,
    private val context: LynxContext,
    private val handler: Handler,
) {
    private val resolver: ContentResolver = context.applicationContext.contentResolver
    private val ids = mutableSetOf<Int>()
    private var observing = false

    // Whether the runtime is about to be told. A provider reports several
    // changes for one edit, and dozens while the phone syncs.
    private var telling = false

    private val tell = Runnable {
        telling = false
        for (id in ids) tellDataChanged(context, module, id)
    }

    private val observer = object : ContentObserver(handler) {
        override fun onChange(selfChange: Boolean) {
            if (telling) return
            telling = true
            handler.postDelayed(tell, SETTLING_MS)
        }
    }

    fun add(id: Int) {
        ids += id
        if (observing) return
        observing = try {
            resolver.registerContentObserver(uri, true, observer)
            true
        } catch (_: SecurityException) {
            // The permission was taken back meanwhile, or the phone has no
            // such provider: there's nothing to hear.
            false
        }
    }

    fun remove(id: Int) {
        ids -= id
        if (ids.isEmpty()) stop()
    }

    /** The LynxView is going: nothing should go on watching for it. */
    fun clear() {
        ids.clear()
        stop()
    }

    private fun stop() {
        handler.removeCallbacks(tell)
        telling = false
        if (observing) resolver.unregisterContentObserver(observer)
        observing = false
    }

    private companion object {
        /** How long to wait for more changes before telling the runtime. */
        const val SETTLING_MS = 300L
    }
}

/** Tells the runtime that what the watch [id] of [module] watches has changed. */
internal fun tellDataChanged(context: LynxContext, module: String, id: Int) {
    context.sendGlobalEvent(
        // The runtime's name for it, whichever module it's from.
        "angularLynxDataChange",
        JavaOnlyArray().apply {
            pushMap(
                JavaOnlyMap().apply {
                    putString("module", module)
                    putInt("id", id)
                },
            )
        },
    )
}
