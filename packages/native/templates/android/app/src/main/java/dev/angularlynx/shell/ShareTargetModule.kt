package dev.angularlynx.shell

import android.app.Activity
import android.app.ComponentCaller
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Parcelable
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Log
import android.webkit.MimeTypeMap
import com.lynx.jsbridge.LynxMethod
import com.lynx.jsbridge.LynxModule
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.util.concurrent.Executor
import java.util.concurrent.Executors

/**
 * The native module behind the runtime's `LynxShareTarget`, which calls it as
 * `NativeModules.AngularLynxShareTarget` (from the background thread, where
 * NativeModules lives). iOS's shell has one of the same name.
 *
 * angular.json's `shareTarget` puts `ACTION_SEND` and `ACTION_SEND_MULTIPLE`
 * intent filters for its MIME types on MainActivity, so the app is in other
 * apps' share sheets. A share may start the app, so the activity can't hand
 * it straight to the Angular app: it leaves it here ([receive]), and the
 * runtime takes it when it's ready, at startup and each time it hears the
 * `angularLynxShare` global event. A share waits for as long as that takes,
 * so the one that started the app isn't lost, and none is handled twice.
 *
 * The shared files are read as soon as the share arrives: the app may read
 * another app's `content://` URI only while the activity it was granted to
 * is alive. Only an address of another app's is read ([SharedAddress]), and
 * from Android 15 only one the app that shares can read itself. `take` calls
 * back with `{ shares }`: each `{ title?, text?, url?, files: [{ base64, name,
 * type }] }` read since the last call, oldest first.
 *
 * The generator leaves this file, and the lines in MainActivity that hand it
 * the intents and register it, out of an app whose angular.json has no
 * `shareTarget`.
 */
class ShareTargetModule(context: Context, param: Any?) : LynxModule(context, param) {
    @LynxMethod
    fun take(callback: Callback) {
        val taken = JavaOnlyArray()
        for (share in shares.take()) {
            taken.pushMap(share)
        }
        callback.invoke(JavaOnlyMap.from(mapOf("shares" to taken)))
    }

    companion object {
        const val NAME = "AngularLynxShareTarget"

        // The global event that says a share is waiting. It carries nothing:
        // the listener answers by taking them.
        const val EVENT = "angularLynxShare"

        private const val TAG = "AngularLynxShareTarget"

        /**
         * The most bytes of files one share hands the app, all its files
         * together: 20 MiB, as LynxFilePicker's FILE_PICKER_MAX_BYTES. They
         * travel to JavaScript as base64, held several times over on the
         * way, so a file that would take a share past it is left out.
         */
        private const val MAX_BYTES = 20L * 1024 * 1024

        /** An absolute link, which a share of a page carries as its text. */
        private val LINK = Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://\\S+$")

        private val main = Handler(Looper.getMainLooper())

        private val shares = SharesRead<JavaOnlyMap>(Executors.newCachedThreadPool())

        /**
         * Tells the runtime a share is waiting: set by the activity that's
         * current, and called on the main thread once a share's files are
         * read. A share is read on another thread, and Android may replace
         * the activity that received it meanwhile, as on a rotation, so
         * the event goes through the activity current then, rather than
         * the one that started the read. Without one, the runtime takes
         * the share as it next starts.
         */
        @Volatile
        var arrived: (() -> Unit)? = null

        /**
         * Leaves the share `intent` carries for the runtime to take, and
         * calls [arrived] once it's waiting. Returns whether the intent was
         * a share. [isStart] tells the share that started [activity] from one
         * it's handed in onNewIntent, the only place to call this from then.
         */
        fun receive(activity: Activity, intent: Intent, isStart: Boolean): Boolean {
            if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE) {
                return false
            }
            val accepted = activity.resources.getStringArray(R.array.angular_lynx_share_mime_types).toList()
            val subject = extra { intent.getStringExtra(Intent.EXTRA_SUBJECT) }
                ?: extra { intent.getStringExtra(Intent.EXTRA_TITLE) }
            val text = extra { intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() }
            val streams = extra { streams(intent) }.orEmpty()
            val senderReads = senderReads(activity, isStart)
            // Reading a large photo takes a moment: off the main thread. The
            // grant to read the URIs lasts as long as the activity, which
            // this outlives only if the person leaves at once.
            shares.read(arrived = { main.post { arrived?.invoke() } }) {
                val share = mutableMapOf<String, Any>()
                if (subject != null) share["title"] = subject
                // Android shares a link as text (Chrome sends its page's URL
                // as text/plain): a text that is one link is the share's url,
                // for an app that takes links.
                val trimmed = text?.trim()
                if (trimmed != null && LINK.matches(trimmed) && accepts(accepted, "text/uri-list")) {
                    share["url"] = trimmed
                } else if (!text.isNullOrEmpty() && accepts(accepted, "text/plain")) {
                    share["text"] = text
                }
                val files = JavaOnlyArray()
                var remaining = MAX_BYTES
                val given = SharedFiles.given(
                    streams,
                    leftOut = { uri, error -> Log.w(TAG, "Left out $uri: its app can't give it", error) },
                ) { uri ->
                    readFile(activity, uri, senderReads, accepted, remaining)?.also { remaining -= it.size }
                }
                for (file in given) {
                    files.pushMap(
                        JavaOnlyMap.from(mapOf("base64" to file.base64, "name" to file.name, "type" to file.type)),
                    )
                }
                // Nothing the app takes, such as text for an app that takes
                // only photos: there's nothing to hand over.
                if (files.size == 0 && !share.containsKey("text") && !share.containsKey("url")) {
                    return@read null
                }
                share["files"] = files
                JavaOnlyMap.from(share)
            }
            return true
        }

        /** A shared file as [take] hands it over, and its [size] in bytes. */
        private class SharedFile(val base64: String, val name: String, val type: String, val size: Int)

        /**
         * The file at [uri], or null for one the app doesn't take: not
         * another app's, one the app that shared it doesn't read itself
         * ([senderReads]), of a type that isn't in [accepted], or larger than
         * [limit]. Every call here to the provider at [uri] may throw anything.
         */
        private fun readFile(
            context: Context,
            uri: Uri,
            senderReads: (Uri) -> Boolean,
            accepted: List<String>,
            limit: Long,
        ): SharedFile? {
            if (!isAnotherApps(context, uri)) {
                Log.w(TAG, "Left out $uri: only a content: address of another app's is taken")
                return null
            }
            if (!senderReads(uri)) {
                Log.w(TAG, "Left out $uri: the app that shared it can't read it")
                return null
            }
            val resolver = context.applicationContext.contentResolver
            val type = resolver.getType(uri) ?: typeFromName(uri) ?: "application/octet-stream"
            if (!accepts(accepted, type)) return null
            val bytes = resolver.openInputStream(uri)?.use { readAtMost(it, limit) } ?: return null
            if (bytes.size > limit) {
                Log.w(TAG, "Left out $uri: the share is over ${MAX_BYTES / 1024 / 1024} MiB")
                return null
            }
            return SharedFile(
                base64 = Base64.encodeToString(bytes, Base64.NO_WRAP),
                name = displayName(context, uri) ?: uri.lastPathSegment ?: "file",
                type = type,
                size = bytes.size,
            )
        }

        /**
         * Tells whether the app that shared can read an address itself, which
         * Android 15 and later know. Before that nothing says, and every
         * address passes.
         *
         * Android looks that up as the share comes in, so the answer may be
         * asked for later, on another thread. Asking throws for an address
         * this app can't read either, and no address passes when Android
         * doesn't say which app it was.
         */
        private fun senderReads(activity: Activity, isStart: Boolean): (Uri) -> Boolean {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) return { true }
            val sender: ComponentCaller? = try {
                if (isStart) activity.initialCaller else activity.currentCaller
            } catch (error: IllegalStateException) {
                null
            }
            return { uri ->
                sender?.checkContentUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) ==
                    PackageManager.PERMISSION_GRANTED
            }
        }

        private fun <Value> extra(read: () -> Value?): Value? =
            SharedExtras.readable({ Log.w(TAG, "Left out a part of the share that can't be unpacked", it) }, read)

        /**
         * The addresses of the files a share carries: one for ACTION_SEND, a
         * list for ACTION_SEND_MULTIPLE. Whatever else is in their place is
         * left out.
         */
        @Suppress("DEPRECATION")
        private fun streams(intent: Intent): List<Uri> {
            val streams: List<Parcelable?>? = if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    intent.getParcelableArrayListExtra<Parcelable>(Intent.EXTRA_STREAM)
                }
            } else {
                val stream = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    intent.getParcelableExtra<Parcelable>(Intent.EXTRA_STREAM)
                }
                listOf(stream)
            }
            return streams.orEmpty().filterIsInstance<Uri>()
        }

        private fun isAnotherApps(context: Context, uri: Uri): Boolean =
            SharedAddress.isAnotherApps(uri.scheme, uri.authority, context.packageName) { authority ->
                context.packageManager.resolveContentProvider(authority, 0)?.packageName
            }

        /**
         * Whether angular.json's `shareTarget.mimeTypes` takes [type]: the
         * type itself, a wildcard for its subtype, or the wildcard for
         * every type. The intent filters already chose, but a share's own
         * type is often broader than each of its files', such as the
         * wildcard for a photo and a PDF together.
         */
        private fun accepts(accepted: List<String>, type: String): Boolean {
            val mime = type.lowercase()
            val major = mime.substringBefore('/')
            return accepted.any { it == "*/*" || it == mime || it == "$major/*" }
        }

        private fun typeFromName(uri: Uri): String? =
            uri.lastPathSegment?.substringAfterLast('.', "")?.takeIf { it.isNotEmpty() }?.let {
                MimeTypeMap.getSingleton().getMimeTypeFromExtension(it.lowercase())
            }

        /**
         * The file's name, such as `photo.jpg`, as its provider gives it, or
         * null when it can't: the file is worth having without it.
         */
        private fun displayName(context: Context, uri: Uri): String? =
            try {
                context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                    if (it.moveToFirst() && !it.isNull(0)) it.getString(0) else null
                }
            } catch (_: Exception) {
                null
            }

        /**
         * The stream's bytes, up to [limit] and one more: a result longer
         * than [limit] says the file is over it, without reading the rest.
         */
        private fun readAtMost(input: InputStream, limit: Long): ByteArray {
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(64 * 1024)
            while (output.size() <= limit) {
                val left = limit - output.size()
                val wanted = if (left >= buffer.size) buffer.size else (left + 1).toInt()
                val read = input.read(buffer, 0, wanted)
                if (read < 0) break
                output.write(buffer, 0, read)
            }
            return output.toByteArray()
        }
    }
}

/** Which of the addresses in a share are read. */
internal object SharedAddress {
    /**
     * Whether an address is one another app shares a file by: a `content:` one,
     * of a provider that isn't in [thisApp].
     *
     * [appOf] names the app a provider is in, or gives null for one Android
     * doesn't tell this app about, which is always another app's.
     *
     * [authority] is the decoded one, as Android looks it up. It may have a
     * user's id before an @, as in a share from a work profile or from some
     * phones' file apps. Android drops that to find the provider, and so does
     * this.
     */
    fun isAnotherApps(
        scheme: String?,
        authority: String?,
        thisApp: String,
        appOf: (String) -> String?,
    ): Boolean =
        scheme == ContentResolver.SCHEME_CONTENT &&
            authority != null &&
            appOf(authority.substringAfterLast('@')) != thisApp
}

/** The parts of a share's intent that Android can unpack. */
internal object SharedExtras {
    /**
     * What [read] finds, or null when it throws, which [leftOut] then hears.
     * Android unpacks what another app put in an intent only as it's read, and
     * throws for what it can't.
     */
    fun <Value> readable(leftOut: (RuntimeException) -> Unit, read: () -> Value?): Value? =
        try {
            read()
        } catch (error: RuntimeException) {
            leftOut(error)
            null
        }
}

/**
 * Reads shares, and keeps them until they're taken. [threads] gives each a
 * thread of its own: a share's files come from another app, which may take
 * long to answer or never do, and that holds up no other share.
 */
internal class SharesRead<Share : Any>(private val threads: Executor) {
    // By when they came in. Shares are read on their own threads, and taken on
    // Lynx's.
    private val waiting = sortedMapOf<Long, Share>()
    private var count = 0L

    /**
     * Reads a share with [read], and calls [arrived] once it's waiting. One
     * [read] gives null for is left out.
     */
    fun read(arrived: () -> Unit, read: () -> Share?) {
        val number = synchronized(waiting) { count++ }
        threads.execute {
            val share = read() ?: return@execute
            synchronized(waiting) { waiting[number] = share }
            arrived()
        }
    }

    /** The shares read since the last call, in the order they came in. */
    fun take(): List<Share> =
        synchronized(waiting) {
            val taken = waiting.values.toList()
            waiting.clear()
            taken
        }
}

/** The files of a share that their apps can give. */
internal object SharedFiles {
    /**
     * What [read] makes of each of [addresses], in their order, without those
     * it gives null for. [read] calls another app, which may throw anything:
     * that file is left out, [leftOut] hears why, and the rest are still read.
     */
    fun <Address, File : Any> given(
        addresses: List<Address>,
        leftOut: (Address, Exception) -> Unit,
        read: (Address) -> File?,
    ): List<File> = addresses.mapNotNull { address ->
        try {
            read(address)
        } catch (error: Exception) {
            leftOut(address, error)
            null
        }
    }
}
