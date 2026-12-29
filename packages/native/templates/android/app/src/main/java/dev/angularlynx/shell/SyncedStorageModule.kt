package dev.angularlynx.shell

import android.os.Handler
import android.os.Looper
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.tasm.behavior.LynxContext
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The native module behind the runtime's `LynxSyncedStorage`, which calls it
 * as `NativeModules.AngularLynxSyncedStorage` (from the background thread,
 * where NativeModules lives), as it calls iOS's `SyncedStorageModule.swift`.
 * That one keeps the values in iCloud's key-value store. This one keeps them
 * on the phone ([SyncedValues]) and in the app's own folder in the person's
 * Google Drive ([DriveSync]), once they've allowed it on Google's screen
 * ([GoogleAccess]). MainActivity registers it with that screen, a
 * [GoogleConsent], as the param.
 *
 * - `read` takes `{ keys? }`, all of them without it, and answers `{ entries,
 *   count, bytes }`: each entry `{ key, synced }` with the text that's kept,
 *   and how many keys there are in all and how much they take.
 * - `write` takes `{ changes }`, each `{ key, synced?, entry? }`: the text
 *   that was read, and the one to keep, or none to drop the key. It answers
 *   `{ written }`, which is false, with nothing changed, when one of them
 *   isn't what was read any more.
 * - `sync` answers `{ synced }`, which is true, once Google Drive and the
 *   phone have the same. It never asks the person.
 * - `permission` answers `{ permission }` without asking: `granted`, `denied`,
 *   `undetermined`, or `unsupported` on a phone without Google Play services.
 *   `requestPermission` asks if the app has no access, and answers the same.
 * Each answers `{ error, message }` instead when it can't, with a code of
 * [GoogleFailure]'s or [SyncedValuesFailure]'s.
 *
 * The global event `angularLynxSyncedStorage` tells every page of each sync:
 * `{ keys }` with the ones another phone changed, and then `{ error }`, which
 * is empty when it went well. There's a sync soon after a write, and one for
 * each `sync`, which the runtime calls at launch and on each return to the
 * app.
 *
 * The generator leaves this file, SyncedValues.kt, DriveSync.kt and the
 * `synced-storage` lines in MainActivity out of an app whose angular.json
 * doesn't set `syncedStorage`.
 */
class SyncedStorageModule(context: LynxContext, param: Any?) : LynxContextModule(context, param) {
    private val main = Handler(Looper.getMainLooper())

    // A thread for each call that waits for Google or for the person.
    private val threads = Executors.newCachedThreadPool()

    private val values: SyncedValues
    private val access: GoogleAccess
    private val drive: DriveSync

    init {
        val appContext = context.applicationContext
        // Never in a backup, which Android could restore on another phone:
        // each has a file of its own in Google Drive, and its own answer.
        val dir = appContext.noBackupFilesDir
        values = SyncedValues.of(File(dir, "angular-lynx-synced-storage.json"))
        access = GoogleAccess(
            GOOGLE_DRIVE,
            // None in a page without an activity (BackgroundRefresh), which
            // can't ask, but can sync what the person has already allowed.
            PlayServicesAuthorization(GOOGLE_DRIVE, appContext, param as? GoogleConsent),
            File(dir, "angular-lynx-google-drive"),
        )
        drive = DriveSync(values, access)
        synchronized(pages) { pages += this }
    }

    override fun destroy() {
        synchronized(pages) { pages -= this }
        // Ends the calls that wait, each with its answer.
        threads.shutdownNow()
        super.destroy()
    }

    @LynxMethod
    fun read(options: ReadableMap, callback: Callback) {
        val wanted = options.getArray("keys", null)?.let { keys -> (0 until keys.size()).map { keys.getString(it) }.toSet() }
        answer(STORE, callback) {
            val reading = values.read(wanted)
            val entries = JavaOnlyArray()
            for ((key, entry) in reading.entries) {
                entries.pushMap(
                    JavaOnlyMap().apply {
                        putString("key", key)
                        putString("synced", entry)
                    },
                )
            }
            JavaOnlyMap().apply {
                putArray("entries", entries)
                putInt("count", reading.count)
                putInt("bytes", reading.bytes)
            }
        }
    }

    @LynxMethod
    fun write(options: ReadableMap, callback: Callback) {
        val changes = options.getArray("changes")
        val all = (0 until changes.size()).map { index ->
            val change = changes.getMap(index)
            SyncedValues.Change(change.getString("key"), was = change.text("synced"), entry = change.text("entry"))
        }
        answer(STORE, callback) {
            val written = values.write(all)
            if (written) syncSoon()
            JavaOnlyMap().apply { putBoolean("written", written) }
        }
    }

    @LynxMethod
    fun sync(callback: Callback) = answer(threads, callback) {
        syncAndTell()
        JavaOnlyMap().apply { putBoolean("synced", true) }
    }

    @LynxMethod
    fun permission(callback: Callback) = answer(threads, callback) { permitted(access.permission()) }

    @LynxMethod
    fun requestPermission(callback: Callback) = answer(threads, callback) {
        val permission = access.request()
        // What was saved until now has somewhere to go.
        if (permission == "granted") syncSoon()
        permitted(permission)
    }

    /**
     * Syncs a moment from now, once for all that's written until then. It
     * goes on after the page closes, for a value saved just before.
     */
    private fun syncSoon() {
        if (isDue.getAndSet(true)) return
        LATER.schedule(
            {
                isDue.set(false)
                try {
                    syncAndTell()
                } catch (_: Exception) {
                    // The pages have heard. The next sync tries again.
                }
            },
            SETTLING_MS,
            TimeUnit.MILLISECONDS,
        )
    }

    /** Syncs, and tells every page of the app what changed and how it went. */
    private fun syncAndTell() {
        try {
            drive.run { keys ->
                tell { putArray("keys", JavaOnlyArray().apply { keys.forEach { pushString(it) } }) }
            }
        } catch (failure: GoogleFailure) {
            tell { putString("error", failure.code) }
            throw failure
        } catch (failure: SyncedValuesFailure) {
            tell { putString("error", failure.code) }
            throw failure
        }
        tell { putString("error", "") }
    }

    private fun tell(news: JavaOnlyMap.() -> Unit) {
        for (page in synchronized(pages) { pages.toList() }) {
            // A map for each, since sending one hands it over.
            val payload = JavaOnlyArray().apply { pushMap(JavaOnlyMap().apply(news)) }
            main.post { page.hear(payload) }
        }
    }

    private fun hear(payload: JavaOnlyArray) {
        mLynxContext.sendGlobalEvent(EVENT, payload)
    }

    private fun ReadableMap.text(name: String): String? = if (hasKey(name)) getString(name) else null

    /** Answers [callback] once with what [work] makes, on [threads]. */
    private fun answer(threads: ExecutorService, callback: Callback, work: () -> JavaOnlyMap) {
        try {
            threads.execute {
                val answer = try {
                    work()
                } catch (failure: GoogleFailure) {
                    failed(failure.code, failure.message)
                } catch (failure: SyncedValuesFailure) {
                    failed(failure.code, failure.message)
                } catch (_: InterruptedException) {
                    failed(GoogleFailure.FAILED, PAGE_CLOSED)
                } catch (error: RuntimeException) {
                    // The class alone: nothing says what a library puts in
                    // its message, and a request has the access token in it.
                    failed(GoogleFailure.FAILED, "The synced storage failed: ${error.javaClass.simpleName}")
                }
                callback.invoke(answer)
            }
        } catch (_: RejectedExecutionException) {
            callback.invoke(failed(GoogleFailure.FAILED, PAGE_CLOSED))
        }
    }

    private fun permitted(permission: String) = JavaOnlyMap().apply { putString("permission", permission) }

    private fun failed(code: String, message: String) = JavaOnlyMap().apply {
        putString("error", code)
        putString("message", message)
    }

    companion object {
        /** The name the runtime calls it by, and MainActivity registers it with. */
        const val NAME = "AngularLynxSyncedStorage"
        private const val EVENT = "angularLynxSyncedStorage"
        private const val PAGE_CLOSED = "The page closed before Google answered."

        /** How long to wait for more writes before a sync. */
        private const val SETTLING_MS = 2_000L

        // Shared by every page, and never shut down with one: a value that's
        // on its way to the phone or to Google Drive still gets there.
        private val STORE = Executors.newSingleThreadExecutor()
        private val LATER = Executors.newSingleThreadScheduledExecutor()
        private val isDue = AtomicBoolean()

        private val pages = mutableSetOf<SyncedStorageModule>()
    }
}
