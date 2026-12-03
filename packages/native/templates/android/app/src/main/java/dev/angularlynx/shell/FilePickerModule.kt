package dev.angularlynx.shell

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Log
import android.webkit.MimeTypeMap
import com.lynx.jsbridge.LynxMethod
import com.lynx.jsbridge.LynxModule
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.react.bridge.ReadableType
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.Executors

/**
 * The native module behind the runtime's `LynxFilePicker`, which calls it as
 * `NativeModules.AngularLynxFilePicker` (from the background thread, where
 * NativeModules lives).
 *
 * Lynx has no `<input type="file">` and no downloads. The activity opens the
 * system's document picker (`ACTION_OPEN_DOCUMENT`) and its save screen
 * (`ACTION_CREATE_DOCUMENT`) instead: Downloads, Drive and the other apps'
 * document providers. Neither needs a permission, since the app reads or
 * writes only the document the person chose.
 *
 * The bytes go back and forth as base64, since the module's callback and the
 * runtime's relay to the main thread carry only what JSON can.
 *
 * Android may end the activity while the picker or the save screen is in
 * front, when it needs the memory or with "Don't keep activities", and the
 * LynxView and the JavaScript that called `pick` or `save` end with it. The
 * activity keeps what was asked for in its saved state ([Request]). The
 * documents picked for a lost `pick` wait here ([keepLost]), as their URIs,
 * until the new runtime asks for them with `recover`, which only Android's
 * module has, as ImagePickerModule's does. A lost `save` needs nobody to
 * ask: its bytes wait in a file of the app's cache ([Request.saving]), and
 * are written where the person chose as soon as the result comes. What's
 * kept, and which `recover`s wait for it, belong to [worker], one thread
 * that sees each change in turn, so documents read there can't be
 * overtaken by a newer request or result.
 *
 * The generator leaves this file, and the lines in MainActivity that launch
 * the pickers and register it, out of an app whose angular.json doesn't set
 * `filePicker`.
 */
class FilePickerModule(context: Context, param: Any?) : LynxModule(context, param) {
    private val host = param as Host
    private val main = Handler(Looper.getMainLooper())

    // Set, under the module, once Lynx lets the module go with its LynxView,
    // so documents aren't handed to a runtime that has ended (Waiter.answer).
    @Volatile private var destroyed = false

    override fun destroy() {
        synchronized(this) { destroyed = true }
        // Its `recover`, if it's waiting, stops: the documents go to the next
        // runtime that asks instead.
        worker.execute { lostWaiting.removeAll { it.owner === this } }
        super.destroy()
    }

    interface Host {
        /**
         * Starts [intent] for its result, and calls [done] once with the
         * result code and data. Returns false, without starting it, while
         * another is open, or once the activity is finishing or destroyed.
         * The activity keeps [request] while it's open, for a result that
         * reaches it after it's recreated.
         */
        fun startDocumentActivity(intent: Intent, request: Request, done: (Int, Intent?) -> Unit): Boolean
    }

    /**
     * Opens the document picker and calls back once with `{ files: [{ base64,
     * name, type }] }`, `{ canceled: true }` when the person closes it, or
     * `{ error: "too-large" | "failed", message }`, as the iOS module does.
     */
    @LynxMethod
    fun pick(options: ReadableMap, callback: Callback) {
        val mimeTypes = mimeTypes(options)
        val multiple = options.hasKey("multiple") && options.getBoolean("multiple")
        // JavaScript numbers can arrive as either, so it's read as a double.
        val maxBytes = if (options.hasKey("maxBytes")) options.getDouble("maxBytes").toLong() else Long.MAX_VALUE
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            // Only documents the app can open as a stream of bytes.
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mimeTypes.singleOrNull() ?: "*/*"
            if (mimeTypes.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toTypedArray())
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
        }
        start(intent, Request(maxBytes = maxBytes), callback, null) { resultCode, data ->
            val uris = if (resultCode == Activity.RESULT_OK) picked(data) else emptyList()
            if (uris.isEmpty()) {
                callback.invoke(canceled())
            } else {
                // Reading a large document takes a moment: off the main thread.
                worker.execute { callback.invoke(read(mContext, uris, maxBytes)) }
            }
        }
    }

    /**
     * Calls back once with the documents picked for a `pick` whose runtime
     * ended with the activity Android recreated ([keepLost]): the same
     * answers as `pick`, or `{ canceled: true }` when there are none. When
     * the recreated activity is still waiting for that result, it calls back
     * once the result has come and been read.
     */
    @LynxMethod
    fun recover(callback: Callback) {
        takeLost(Waiter(this) { callback.invoke(it) })
    }

    /**
     * Lets the person choose where to save `{ base64, name, type }`, writes it
     * there, and calls back once with `{ saved: true }`, `{ saved: false }`
     * when they close the screen, or `{ error: "failed", message }`.
     */
    @LynxMethod
    fun save(file: ReadableMap, callback: Callback) {
        val base64 = file.optString("base64")
        val bytes = try {
            base64?.let { Base64.decode(it, Base64.DEFAULT) }
        } catch (_: IllegalArgumentException) {
            null
        }
        if (bytes == null) {
            callback.invoke(failed("The file to save had no bytes."))
            return
        }
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = file.optString("type") ?: "application/octet-stream"
            putExtra(Intent.EXTRA_TITLE, file.optString("name") ?: "file")
        }
        // The bytes live only in this runtime, which ends if Android recreates
        // the activity while the save screen is open, and are too large for
        // the saved state. So they're kept in a file too, for the activity
        // that gets the result then. The screen opens only once it's whole:
        // Android may end the process any time after that, and the worker
        // may still be reading an earlier pick when save is called. A copy
        // that can't be written doesn't stop the save, which needs it only
        // if the activity is recreated.
        val saving = savingFile(mContext)
        worker.execute {
            val kept = stash(saving, bytes)
            start(intent, Request(isSave = true, saving = saving.path.takeIf { kept }), callback, saving) { resultCode, data ->
                val uri = data?.data
                if (resultCode != Activity.RESULT_OK || uri == null) {
                    worker.execute { saving.delete() }
                    callback.invoke(JavaOnlyMap.from(mapOf("saved" to false)))
                } else {
                    worker.execute {
                        callback.invoke(write(mContext, uri, bytes))
                        saving.delete()
                    }
                }
            }
        }
    }

    /**
     * Starts [intent] from the activity, on the main thread: Lynx calls
     * modules, and a save starts from the worker, off it. [saving], a save's
     * copy of its bytes, goes when the screen doesn't open.
     */
    private fun start(intent: Intent, request: Request, callback: Callback, saving: File?, done: (Int, Intent?) -> Unit) {
        main.post {
            val opened = try {
                host.startDocumentActivity(intent, request, done)
            } catch (_: android.content.ActivityNotFoundException) {
                saving?.let { worker.execute { it.delete() } }
                callback.invoke(failed("This phone has no document picker."))
                return@post
            }
            // The person is choosing again, so what an older request kept goes.
            if (opened) {
                forgetLost()
            } else {
                saving?.let { worker.execute { it.delete() } }
                callback.invoke(failed("A picker is already open."))
            }
        }
    }

    /**
     * The MIME types for `LynxFilePicker`'s `types`, which are given as an
     * `<input type="file">`'s `accept`: MIME types, a family such as
     * image's (`image/` and a star: written out, it would open a comment
     * inside this one, since Kotlin nests them), or extensions such as
     * `.docx`, which Android's picker
     * doesn't take, so they're looked up. Any document when none is given or
     * known.
     */
    private fun mimeTypes(options: ReadableMap): List<String> {
        if (!options.hasKey("types") || options.getType("types") != ReadableType.Array) return emptyList()
        val types = options.getArray("types")
        return (0 until types.size()).mapNotNull { index ->
            val type = types.getString(index)
            if (type.startsWith(".")) {
                MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.substring(1).lowercase())
            } else {
                type
            }
        }.distinct()
    }

    private fun ReadableMap.optString(key: String): String? =
        if (hasKey(key) && getType(key) == ReadableType.String) getString(key) else null

    /**
     * What the app asked an open picker or save screen for: for a pick, the
     * most bytes to read ([maxBytes]); for a save ([isSave]), the path of the
     * file in the app's cache that holds the bytes to write ([saving]), or
     * null when that copy couldn't be written. MainActivity
     * keeps it in its saved state while the screen is open, so a result
     * that reaches the activity after Android recreated it is still read as
     * the app asked, or written.
     */
    class Request(
        val maxBytes: Long = Long.MAX_VALUE,
        /** Whether it's a `save`, whose result needs no `recover`. */
        val isSave: Boolean = false,
        val saving: String? = null,
    ) {
        /** Puts it in the activity's saved [state], for [restore]. */
        fun save(state: Bundle) {
            state.putBundle(
                STATE_KEY,
                Bundle().apply {
                    putLong(MAX_BYTES, maxBytes)
                    putBoolean(IS_SAVE, isSave)
                    saving?.let { putString(SAVING, it) }
                },
            )
        }

        companion object {
            private const val STATE_KEY = "angularLynxFilePicker"
            private const val MAX_BYTES = "maxBytes"
            private const val IS_SAVE = "isSave"
            private const val SAVING = "saving"

            /** The request [save] put in the activity's saved [state], if any. */
            fun restore(state: Bundle?): Request? {
                val saved = state?.getBundle(STATE_KEY) ?: return null
                return Request(
                    saved.getLong(MAX_BYTES, Long.MAX_VALUE),
                    saved.getBoolean(IS_SAVE),
                    saved.getString(SAVING),
                )
            }
        }
    }

    companion object {
        const val NAME = "AngularLynxFilePicker"
        private const val TAG = "AngularLynxFilePicker"

        /**
         * One thread for reading and writing, so two documents aren't held at
         * once, and the one that owns what's kept for `recover`.
         */
        private val worker = Executors.newSingleThreadExecutor()

        // What reached an activity Android recreated, for a pick an earlier
        // activity opened, kept for the new runtime's `recover`. A module,
        // like the LynxView, lasts only as long as its activity, so it's kept
        // here. All of these are read and changed only on [worker].

        /**
         * The recreated activity is waiting for its pick's result, so
         * `recover` waits for it too, rather than answer that there's none.
         */
        private var lostExpected = false
        private var lostKept: Picked? = null
        private val lostWaiting = ArrayDeque<Waiter>()

        /**
         * How long documents nobody has asked for can still be handed over.
         * The runtime that started with the recreated activity asks for them
         * as it starts, so a later `recover` is for something else, and
         * mustn't get old documents. It's measured to when a `recover`
         * asked, not to when the worker gets to it, so one that asked in
         * time gets them however long it waited behind documents being read.
         * Older ones are let go when a `recover` that asked later is
         * answered, when something replaces them, or when an activity
         * finishes or starts afresh.
         */
        private const val LOST_FOR_MS = 60_000L

        /** Where a `save` keeps its bytes while its screen is open. */
        private const val SAVING_FOLDER = "angular-lynx-file-save"

        /**
         * Called by an activity that restored a pick's [Request] from its
         * saved state, before its LynxView starts: Android hands it the
         * result when the picker closes, and `recover` waits for it until
         * then. What an older request left, which no runtime asked for, is
         * dropped: the person has picked again since.
         */
        fun expectLost() =
            worker.execute {
                lostExpected = true
                replaceLost(null)
            }

        /**
         * Drops what an older request left, which no runtime asked for, so a
         * later `recover` can't get the earlier documents. Called as `pick`
         * or `save` opens its screen, and by an activity that isn't the one
         * Android recreated for that request: one that starts afresh, or one
         * that's finishing, which nothing replaces.
         */
        fun forgetLost() = worker.execute { replaceLost(null) }

        /**
         * Takes the result an earlier activity's [request] gave: for a pick,
         * keeps the documents picked until the runtime asks for them with
         * `recover` (only their URIs: they're read then, so an app that never
         * asks doesn't read them, and the document picker lets the app read
         * them until the phone restarts); for a save, writes the bytes it
         * kept where the person chose, as `save` would have.
         */
        fun keepLost(context: Context, request: Request, resultCode: Int, data: Intent?) {
            val app = context.applicationContext
            if (request.isSave) {
                val saving = request.saving
                val uri = data?.data
                worker.execute {
                    val file = saving?.let { File(it) }
                    if (resultCode == Activity.RESULT_OK && uri != null) {
                        if (file == null) {
                            Log.w(TAG, "No copy of the file to save was kept, so a recreated activity can't write it")
                        } else {
                            writeSaved(app, file, uri)
                        }
                    }
                    file?.delete()
                }
                return
            }
            val uris = if (resultCode == Activity.RESULT_OK) picked(data) else emptyList()
            settleLost(if (uris.isEmpty()) null else Picked(app, uris, request.maxBytes))
        }

        /**
         * Called by a recreated activity that ends before the result of the
         * [request] it restored came, so `recover` stops waiting for it.
         * Until then it waits as `pick` would have: Android hands the result
         * to the activity that asked for it whenever the picker closes or
         * ends, a canceled one included, so nothing else says that none is
         * coming. When it's [finishing], nothing will hand it the result,
         * and a save's bytes are no use to anyone; otherwise the activity
         * Android recreates in its place restores the request, and expects
         * the result and keeps the bytes, itself.
         */
        fun lostLeft(request: Request, finishing: Boolean) {
            if (finishing) request.saving?.let { path -> worker.execute { File(path).delete() } }
            if (!request.isSave) settleLost(null)
        }

        /**
         * Deletes the bytes of saves that nothing will write, but [keep]'s:
         * one whose activity and process Android ended before the save
         * screen closed, and the person never went back to. They're listed
         * now, as the activity starts, so a save that opens later isn't one
         * of them, and deleted on the worker, after any save still being
         * written there.
         */
        fun deleteUnusedSaves(context: Context, keep: String?) {
            val listed = savingFolder(context.applicationContext).listFiles().orEmpty()
            worker.execute { listed.filter { it.path != keep }.forEach { it.delete() } }
        }

        /**
         * Keeps [found], or nothing when the picker closed without a
         * document, in place of anything kept before, and hands it to a
         * `recover` waiting for it. Called on the main thread, as the result
         * reaches the activity, so a later result can't overtake it.
         */
        private fun settleLost(found: Picked?) =
            worker.execute {
                lostExpected = false
                replaceLost(found)
                handOver()
            }

        /** Lets go of what was kept, for [found]. On the worker. */
        private fun replaceLost(found: Picked?) {
            lostKept = found
        }

        /** Answers [waiter] with what [settleLost] kept, or once it has come. */
        private fun takeLost(waiter: Waiter) =
            worker.execute {
                lostWaiting.addLast(waiter)
                handOver()
            }

        /**
         * Answers the waiting `recover`s once the result is in, on the
         * worker: the first that asked within [LOST_FOR_MS] of it and whose
         * runtime is still running gets the documents, read, and only then
         * the others `{ canceled: true }`, as `pick`'s is answered once. When
         * every runtime that asked in time has ended by the time they're
         * read, they're kept for the next `recover`; when none asked in time,
         * they're let go. A `recover` that asks while they're read, and a
         * newer request or result, wait on the worker until the read is done.
         */
        private fun handOver() {
            if (lostExpected) return
            lostWaiting.removeAll { it.owner.destroyed }
            val found = lostKept
            if (found != null && lostWaiting.isNotEmpty()) {
                val inTime = lostWaiting.filter { it.asked - found.at < LOST_FOR_MS }
                if (inTime.isEmpty()) {
                    replaceLost(null)
                } else {
                    val answer = found.read()
                    val taker = inTime.firstOrNull { it.answer(answer) }
                    if (taker != null) {
                        lostWaiting.remove(taker)
                        replaceLost(null)
                    }
                }
            }
            lostWaiting.forEach { it.answer(canceled()) }
            lostWaiting.clear()
        }

        /** Whose `recover` is waiting: its [owner], the module of its runtime. */
        private class Waiter(val owner: FilePickerModule, private val done: (JavaOnlyMap) -> Unit) {
            /** When the runtime asked, for [LOST_FOR_MS]. */
            val asked = SystemClock.elapsedRealtime()

            /**
             * Calls back with [answer] unless the runtime has ended, and
             * returns whether it did. Under the module, so its `destroy`
             * can't come between the check and the answer.
             */
            fun answer(answer: JavaOnlyMap): Boolean =
                synchronized(owner) {
                    if (owner.destroyed) return false
                    done(answer)
                    true
                }
        }

        /**
         * Documents picked for a lost `pick`, kept for `recover` as their
         * URIs, read with the app's grant to them only when they're asked for.
         */
        private class Picked(private val app: Context, private val uris: List<Uri>, private val maxBytes: Long) {
            /** When they were kept, for [LOST_FOR_MS]. */
            val at = SystemClock.elapsedRealtime()

            /** Reads them, as `pick` would have. On the worker. */
            fun read() = read(app, uris, maxBytes)
        }

        private fun savingFolder(context: Context) = File(context.cacheDir, SAVING_FOLDER)

        /** A new file for a save's bytes, named for when it opened. */
        private fun savingFile(context: Context) =
            File(savingFolder(context), "${System.currentTimeMillis()}-${System.nanoTime()}")

        /**
         * Writes a save's [bytes] to [file], through a file beside it that's
         * renamed once it's whole, so a process Android ends partway through
         * leaves no part to write where the person chose. Returns whether
         * [file] holds them.
         */
        private fun stash(file: File, bytes: ByteArray): Boolean {
            val part = File(file.path + ".part")
            try {
                file.parentFile?.mkdirs()
                part.writeBytes(bytes)
                if (part.renameTo(file)) return true
            } catch (error: IOException) {
                // The save still works while the activity lives; only a
                // recreated one has nothing to write.
                Log.w(TAG, "Couldn't keep the file to save for a recreated activity", error)
            }
            part.delete()
            return false
        }

        /**
         * Writes the bytes a lost `save` kept in [file] where the person
         * chose. Nobody is left to tell when it fails, so it's logged.
         */
        private fun writeSaved(context: Context, file: File, uri: Uri) {
            val bytes = try {
                file.readBytes()
            } catch (error: IOException) {
                Log.w(TAG, "The file to save was gone after Android recreated the activity", error)
                return
            }
            val result = write(context, uri, bytes)
            if (result.hasKey("error")) {
                Log.w(TAG, "Couldn't save the file after Android recreated the activity: ${result.getString("message")}")
            }
        }

        /** The documents picked: one in the data, or several in its ClipData. */
        private fun picked(data: Intent?): List<Uri> {
            val clip = data?.clipData
            if (clip != null) return (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
            return listOfNotNull(data?.data)
        }

        /**
         * The callback's answer for the picked documents: their bytes, names
         * and types, or too-large when they hold more than the runtime can
         * carry, checked from the sizes their providers give before anything
         * is read, and again as each is read.
         */
        private fun read(context: Context, uris: List<Uri>, maxBytes: Long): JavaOnlyMap {
            val resolver = context.contentResolver
            val documents = uris.map { uri -> Triple(uri, displayName(context, uri) ?: "file", size(context, uri)) }
            if (documents.sumOf { it.third ?: 0L } > maxBytes) return tooLarge()
            val files = JavaOnlyArray()
            var remaining = maxBytes
            for ((uri, name, _) in documents) {
                val bytes = try {
                    resolver.openInputStream(uri)?.use { readAtMost(it, remaining) }
                } catch (_: IOException) {
                    null
                } catch (_: SecurityException) {
                    null
                } ?: return failed("$name couldn't be read.")
                // A provider needn't say a document's size, so the check
                // above can pass one of any size: the read stops past what's
                // left of the limit instead of holding the whole document
                // first.
                if (bytes.size > remaining) return tooLarge()
                remaining -= bytes.size
                files.pushMap(
                    JavaOnlyMap.from(
                        mapOf(
                            "base64" to Base64.encodeToString(bytes, Base64.NO_WRAP),
                            "name" to name,
                            "type" to (resolver.getType(uri) ?: "application/octet-stream"),
                        ),
                    ),
                )
            }
            return JavaOnlyMap.from(mapOf("files" to files))
        }

        /**
         * The stream's bytes, up to [limit] and one more: a result longer
         * than [limit] says the document is over it, without reading the
         * rest.
         */
        private fun readAtMost(input: InputStream, limit: Long): ByteArray {
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(64 * 1024)
            while (output.size() <= limit) {
                // Written so a limit of Long.MAX_VALUE can't overflow.
                val left = limit - output.size()
                val wanted = if (left >= buffer.size) buffer.size else (left + 1).toInt()
                val read = input.read(buffer, 0, wanted)
                if (read < 0) break
                output.write(buffer, 0, read)
            }
            return output.toByteArray()
        }

        private fun tooLarge() =
            JavaOnlyMap.from(mapOf("error" to "too-large", "message" to "The files picked are too large."))

        private fun write(context: Context, uri: Uri, bytes: ByteArray): JavaOnlyMap =
            try {
                // "wt" truncates a document the person chose to replace. A
                // provider that can't open it gives no stream.
                val stream = context.contentResolver.openOutputStream(uri, "wt")
                if (stream == null) {
                    failed("The file couldn't be written.")
                } else {
                    stream.use { it.write(bytes) }
                    JavaOnlyMap.from(mapOf("saved" to true))
                }
            } catch (error: IOException) {
                failed(error.message ?: "The file couldn't be written.")
            } catch (error: SecurityException) {
                failed(error.message ?: "The file couldn't be written.")
            }

        /** The document's name, such as `receipt.pdf`. */
        private fun displayName(context: Context, uri: Uri): String? =
            column(context, uri, OpenableColumns.DISPLAY_NAME) { getString(it) }

        /** The document's size, or null when its provider doesn't say. */
        private fun size(context: Context, uri: Uri): Long? =
            column(context, uri, OpenableColumns.SIZE) { if (isNull(it)) null else getLong(it) }

        private fun <T> column(
            context: Context,
            uri: Uri,
            name: String,
            value: android.database.Cursor.(Int) -> T?,
        ): T? =
            try {
                context.contentResolver.query(uri, arrayOf(name), null, null, null)
                    ?.use { cursor -> if (cursor.moveToFirst()) cursor.value(0) else null }
            } catch (_: RuntimeException) {
                null
            }

        private fun failed(message: String) =
            JavaOnlyMap.from(mapOf("error" to "failed", "message" to message))

        private fun canceled() = JavaOnlyMap.from(mapOf("canceled" to true))
    }
}
