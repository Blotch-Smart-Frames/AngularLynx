package dev.angularlynx.shell

import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.database.sqlite.SQLiteException
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import com.lynx.jsbridge.LynxMethod
import com.lynx.jsbridge.LynxModule
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors

/**
 * The native module behind the runtime's `LynxPhotoLibrary`, which calls it
 * as `NativeModules.AngularLynxPhotoLibrary` (from the background thread,
 * where NativeModules lives).
 *
 * Only an app with `permissions.savePhotos` in angular.json has this file
 * and the lines in MainActivity that register it: the generator deletes them
 * from the others (@blotch/angular-lynx-native's android/project.ts).
 *
 * A photo goes into MediaStore's images, in `Pictures/<app name>`, and a
 * video into its videos, in `Movies/<app name>`, where the gallery and
 * Google Photos find them. From Android 10 an app may add its own media
 * there without any permission. Android 7 to 9 need WRITE_EXTERNAL_STORAGE,
 * and READ_EXTERNAL_STORAGE with it (Android 8 and 9 mount shared storage
 * writable only for an app holding both, so with WRITE alone a save is
 * refused once the app restarts), runtime permissions the manifest declares
 * only up to Android 9: the first save there asks for them through
 * MainActivity's prompt (PermissionHost, the module's param), then writes
 * the file into the public folder and adds it to MediaStore, as those
 * versions' MediaStore has no RELATIVE_PATH or IS_PENDING. Each method calls back once with `{ permission }`,
 * `{ id, permission }` or `{ error, message, permission }`, where `error` is
 * one of the runtime's PhotoLibraryErrorCode values.
 */
class PhotoLibraryModule(context: Context, param: Any?) : LynxModule(context, param) {
    private val appContext = context.applicationContext
    private val resolver = appContext.contentResolver
    private val appName =
        context.applicationInfo.loadLabel(context.packageManager).toString()

    /**
     * MainActivity's permission prompt, for Android 7 to 9. Null for a module
     * registered without it, as a project ejected before the prompt was lent
     * to this module registers it: that app can't ask, so a save there
     * answers `permission-denied`.
     */
    private val permissions = param as? PermissionHost

    // The activity's prompt is shown, and answered, on the main thread, so
    // the saves waiting on it are kept there too.
    private val main = Handler(Looper.getMainLooper())

    /**
     * The storage prompt, which the saves waiting for the person's answer
     * share: the first opens it, and those that come while it's open wait
     * for the same answer, since the activity shows one prompt at a time.
     * It's all on the main thread, so it runs its work at once. Each save
     * gets [storagePromptError]'s answer: null once Android has answered (or
     * without a host, which can't ask), when the save checks the permission
     * itself, and otherwise the error for a prompt the person never saw.
     */
    private val storagePrompt = PermissionPrompt<PermissionPrompt.Error?>(
        names = STORAGE,
        host = { permissions },
        post = { it() },
        postMain = { it() },
    ) { ended ->
        // An empty answer is a prompt closed without a choice (the activity
        // going away mid-request), which refused nothing: counting it as
        // asked would read as denied for good.
        if (ended is PermissionPrompt.Ended.Answered && ended.results.isNotEmpty()) {
            preferences.edit().putBoolean(ASKED, true).apply()
        }
        storagePromptError(ended)
    }

    // Whether the app has asked for the storage permission before. Android
    // can't tell an app that, and a permission never asked for looks just
    // like one refused for good, so it's kept across launches to tell
    // `undetermined` from `denied`.
    private val preferences = appContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

    /** `{ permission }`: whether the app may add to the library. */
    @LynxMethod
    fun permission(callback: Callback) {
        callback.invoke(JavaOnlyMap.from(mapOf("permission" to permissionName())))
    }

    /**
     * Adds [request]'s file (`{ base64, name, type }`) to the library, and
     * calls back with its `content://` URI.
     */
    @LynxMethod
    fun save(request: ReadableMap, callback: Callback) {
        if (needsStorage() && !storageGranted()) {
            main.post {
                storagePrompt.ask { notAsked ->
                    when {
                        notAsked != null -> callback.invoke(failure(notAsked.code, notAsked.message))
                        storageGranted() -> write(request, callback)
                        else -> refused(callback)
                    }
                }
            }
            return
        }
        write(request, callback)
    }

    private fun refused(callback: Callback) {
        callback.invoke(
            failure(
                "permission-denied",
                if (permissions == null) {
                    "This app can't ask for the storage permission Android ${Build.VERSION.RELEASE} needs to save photos."
                } else {
                    "The app isn't allowed to add to the photo library."
                },
            ),
        )
    }

    private fun write(request: ReadableMap, callback: Callback) {
        // Decoding and writing a video takes a moment: off the JavaScript
        // thread, one at a time.
        worker.execute {
            callback.invoke(
                try {
                    JavaOnlyMap.from(
                        mapOf("id" to insert(request).toString(), "permission" to permissionName()),
                    )
                } catch (error: UnsupportedType) {
                    failure("unsupported-type", error.message ?: "Only images and videos can be saved.")
                } catch (error: IllegalArgumentException) {
                    failure("failed", "The file's bytes couldn't be read.")
                } catch (error: IOException) {
                    failure("failed", "The file couldn't be saved to the photo library: ${error.message}")
                } catch (error: SecurityException) {
                    failure("permission-denied", "The app isn't allowed to add to the photo library.")
                } catch (error: SQLiteException) {
                    // MediaStore's database couldn't take the entry, such as
                    // SQLiteFullException on a full phone. The provider
                    // rethrows it in the app, unchecked.
                    failure("failed", "The file couldn't be saved to the photo library: ${error.message}")
                } catch (error: RuntimeException) {
                    // Anything else MediaStore throws: without an answer the
                    // runtime's save() would never settle, and an exception
                    // left on this thread would end the app.
                    failure("failed", "The file couldn't be saved to the photo library: ${error.message}")
                },
            )
        }
    }

    private fun insert(request: ReadableMap): Uri {
        val media = decode(request)
        // Spelled out rather than needsStorage(), so lint sees the check.
        return if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) insertFile(media) else insertPending(media)
    }

    /** What [request] asks to save: its bytes, name and type, checked. */
    private fun decode(request: ReadableMap): Media {
        val base64 = if (request.hasKey("base64")) request.getString("base64") else null
        val bytes = Base64.decode(base64 ?: throw IllegalArgumentException(), Base64.DEFAULT)
        val type = if (request.hasKey("type")) request.getString("type") ?: "" else ""
        val isVideo = type.startsWith("video/")
        if (!isVideo && !type.startsWith("image/")) {
            throw UnsupportedType("$type isn't an image or a video.")
        }
        val name = (if (request.hasKey("name")) request.getString("name") else null)
            ?.replace('/', '_')
            ?.takeIf { it.isNotBlank() }
            ?: if (isVideo) "Video.mp4" else "Photo.jpg"
        return Media(bytes, name, type, isVideo)
    }

    /**
     * Android 10 and later: a MediaStore entry in the app's folder, hidden
     * until its bytes are all written.
     */
    @RequiresApi(Build.VERSION_CODES.Q)
    private fun insertPending(media: Media): Uri {
        val (bytes, name, type, isVideo) = media
        val collection =
            if (isVideo) {
                MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            } else {
                MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            }
        val folder = if (isVideo) Environment.DIRECTORY_MOVIES else Environment.DIRECTORY_PICTURES
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, type)
            put(MediaStore.MediaColumns.RELATIVE_PATH, "$folder/${folderName()}")
            // Hidden from the gallery until it's all written, so nobody sees
            // half a photo, and taken out again if writing fails.
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = try {
            resolver.insert(collection, values)
        } catch (error: IllegalArgumentException) {
            // MediaStore refuses a type its collection doesn't hold, such as
            // an image type it doesn't know.
            throw UnsupportedType("The photo library doesn't take $type files.")
        } ?: throw IOException("MediaStore didn't make an entry for it.")
        try {
            resolver.openOutputStream(uri)?.use { it.write(bytes) }
                ?: throw IOException("The new entry couldn't be opened.")
            resolver.update(
                uri,
                ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) },
                null,
                null,
            )
        } catch (error: Exception) {
            // A failed cleanup mustn't hide why the write failed.
            try {
                resolver.delete(uri, null, null)
            } catch (cleanup: RuntimeException) {
                error.addSuppressed(cleanup)
            }
            throw error
        }
        return uri
    }

    /**
     * Android 7 to 9: the file written into the public Pictures or Movies
     * folder, in the app's own folder, then added to MediaStore by its path,
     * which those versions' MediaStore takes in place of RELATIVE_PATH.
     * Inserting gives the `content://` URI at once, where a media scan would
     * answer later.
     */
    @Suppress("DEPRECATION")
    private fun insertFile(media: Media): Uri {
        val (bytes, name, type, isVideo) = media
        if (Environment.getExternalStorageState() != Environment.MEDIA_MOUNTED) {
            throw IOException("The phone's shared storage isn't available.")
        }
        val folder = File(
            Environment.getExternalStoragePublicDirectory(
                if (isVideo) Environment.DIRECTORY_MOVIES else Environment.DIRECTORY_PICTURES,
            ),
            folderName(),
        )
        if (!folder.isDirectory && !folder.mkdirs()) {
            throw IOException("The folder ${folder.path} couldn't be made.")
        }
        val file = unusedFile(folder, name)
        try {
            file.writeBytes(bytes)
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DATA, file.absolutePath)
                put(MediaStore.MediaColumns.DISPLAY_NAME, file.name)
                put(MediaStore.MediaColumns.MIME_TYPE, type)
                put(MediaStore.MediaColumns.SIZE, bytes.size.toLong())
                val now = System.currentTimeMillis()
                put(MediaStore.MediaColumns.DATE_ADDED, now / 1000)
                put(MediaStore.MediaColumns.DATE_MODIFIED, now / 1000)
                if (!isVideo) put(MediaStore.Images.ImageColumns.DATE_TAKEN, now)
            }
            val collection =
                if (isVideo) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
            return try {
                resolver.insert(collection, values)
            } catch (error: IllegalArgumentException) {
                throw UnsupportedType("The photo library doesn't take $type files.")
            } ?: throw IOException("MediaStore didn't make an entry for it.")
        } catch (error: Exception) {
            // Nothing half-saved stays behind in the folder.
            file.delete()
            throw error
        }
    }

    /**
     * [name] in [folder], or `name (2).jpg` and on while that's taken: a file
     * written over would change a photo already in the gallery. Android 10's
     * MediaStore picks a free name itself.
     */
    private fun unusedFile(folder: File, name: String): File {
        val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
        val stem = name.substring(0, dot)
        val extension = name.substring(dot)
        var file = File(folder, name)
        var count = 2
        while (file.exists()) file = File(folder, "$stem ($count)$extension").also { count++ }
        return file
    }

    /** The app's name as a folder, without what a path can't hold. */
    private fun folderName(): String =
        appName.replace(Regex("[\\\\/:*?\"<>|]"), "_").trim().ifEmpty { "Pictures" }

    /** Whether this Android version needs the storage permissions to add media. */
    private fun needsStorage() = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q

    private fun storageGranted() = STORAGE.all {
        ContextCompat.checkSelfPermission(appContext, it) == PackageManager.PERMISSION_GRANTED
    }

    /**
     * `granted` from Android 10, or with the storage permission. Without it,
     * `undetermined` while asking would still show Android's prompt (never
     * asked, or refused without "Don't ask again"), and `denied` once only
     * Settings can give it.
     */
    private fun permissionName(): String = when {
        !needsStorage() || storageGranted() -> "granted"
        preferences.getBoolean(ASKED, false) && !storagePrompt.canAskAgain() -> "denied"
        else -> "undetermined"
    }

    private fun failure(code: String, message: String) =
        JavaOnlyMap.from(mapOf("error" to code, "message" to message, "permission" to permissionName()))

    private class UnsupportedType(message: String) : Exception(message)

    /** A file to save, as [decode] read it from the request. */
    private data class Media(val bytes: ByteArray, val name: String, val type: String, val isVideo: Boolean)

    companion object {
        const val NAME = "AngularLynxPhotoLibrary"

        // Capped at Android 9 in the manifest (permissions.ts).
        @Suppress("DEPRECATION")
        private val STORAGE = arrayOf(
            Manifest.permission.READ_EXTERNAL_STORAGE,
            Manifest.permission.WRITE_EXTERNAL_STORAGE,
        )
        private const val PREFERENCES = "dev.angularlynx.shell.PhotoLibrary"
        private const val ASKED = "askedForStorage"

        // One thread, so saves happen in the order the app made them.
        private val worker = Executors.newSingleThreadExecutor()
    }
}

/**
 * What the saves waiting for the storage prompt are answered once it has
 * ended: null when they check the permission themselves, after Android's
 * answer (an empty one included, as the other modules do), or without a
 * host, which can't ask and is as good as refused. Another module's prompt
 * being open, or the activity going, refused nothing, so neither answers
 * `permission-denied`, which sends the person to Settings: they're `failed`,
 * as LynxCalendar's are, since PhotoLibraryErrorCode has no `busy`.
 */
internal fun storagePromptError(ended: PermissionPrompt.Ended): PermissionPrompt.Error? = when (ended) {
    is PermissionPrompt.Ended.Answered, PermissionPrompt.Ended.NoHost -> null
    PermissionPrompt.Ended.Busy -> PermissionPrompt.Error("failed", "Another permission prompt is already open.")
    PermissionPrompt.Ended.Closed -> PermissionPrompt.Error("failed", "The page closed before the person answered.")
}
