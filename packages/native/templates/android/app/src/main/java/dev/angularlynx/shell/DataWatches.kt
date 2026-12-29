package dev.angularlynx.shell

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
 *
 * [observe] starts to watch the data. It takes what to call after each change,
 * on that thread, and answers with how to stop, or null when there's nothing
 * to hear: the permission was taken back meanwhile, or the phone has no such
 * data.
 */
internal class DataWatches(
    private val module: String,
    private val context: LynxContext,
    private val handler: Handler,
    private val observe: (changed: () -> Unit) -> (() -> Unit)?,
) {
    /** Watches the data a content provider keeps under [uri]. */
    constructor(module: String, uri: Uri, context: LynxContext, handler: Handler) :
        this(module, context, handler, { changed -> observeProvider(uri, context, handler, changed) })

    private val ids = mutableSetOf<Int>()
    private var stopObserving: (() -> Unit)? = null

    // Whether the runtime is about to be told. A provider reports several
    // changes for one edit, and dozens while the phone syncs.
    private var telling = false

    private val tell = Runnable {
        telling = false
        for (id in ids) tellDataChanged(context, module, id)
    }

    private fun changed() {
        if (telling) return
        telling = true
        handler.postDelayed(tell, SETTLING_MS)
    }

    fun add(id: Int) {
        ids += id
        if (stopObserving == null) stopObserving = observe(::changed)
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
        stopObserving?.invoke()
        stopObserving = null
    }

    private companion object {
        /** How long to wait for more changes before telling the runtime. */
        const val SETTLING_MS = 300L

        fun observeProvider(
            uri: Uri,
            context: LynxContext,
            handler: Handler,
            changed: () -> Unit,
        ): (() -> Unit)? {
            val resolver = context.applicationContext.contentResolver
            val observer = object : ContentObserver(handler) {
                override fun onChange(selfChange: Boolean) = changed()
            }
            return try {
                resolver.registerContentObserver(uri, true, observer)
                val stop = { resolver.unregisterContentObserver(observer) }
                stop
            } catch (_: SecurityException) {
                null
            }
        }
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
