package dev.angularlynx.shell

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import androidx.core.content.ContextCompat
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.tasm.behavior.LynxContext

/**
 * The native module behind the runtime's `LynxPhotoAlbums`, which calls it as
 * `NativeModules.AngularLynxPhotoAlbums` (from the background thread, where
 * NativeModules lives). MainActivity registers it with its [PermissionHost]
 * as the param. It reads the phone's photos through MediaStore ([PhotoStore]).
 *
 * - `permission` answers `{ permission }`, without asking: `granted`,
 *   `limited` (from Android 14, where the person can choose which photos the
 *   app may read), `denied` (they refused when this module asked) or
 *   `undetermined`. Android can't tell an app whether a permission it doesn't
 *   hold was ever asked for, so until this module has asked, it's
 *   `undetermined`.
 * - `requestPermission` asks through MainActivity's prompt if the person
 *   hasn't answered, and answers `{ permission }`.
 * - `changeSelection` shows the prompt again to a person who chose some of
 *   the photos, whose choices are then to choose others or allow them all,
 *   and answers `{ permission }`. Any other permission it answers at once.
 * - `albums` asks if it needs to, and answers `{ permission, albums }`, each
 *   `{ id, title, kind, count }`.
 * - `photos` takes `{ limit, skip, album? }`, asks if it needs to, and
 *   answers `{ permission, photos }`, newest first, each `{ id, taken?,
 *   width, height, favorite, screenshot }` with `taken` in milliseconds since
 *   1970.
 * - `load` takes `{ id, maxDimension, quality }`, and answers
 *   `{ permission, base64, width, height }`, a JPEG.
 * - `watch` takes an id and options, and sends the runtime [DataWatches]'
 *   event after each change until `unwatch` takes the id. The runtime calls
 *   it only once the person has allowed access.
 * Each answers `{ error, message }` instead when it can't:
 * `permission-denied`, `not-found` or `failed`.
 *
 * Only an app whose angular.json sets `permissions.photos` with
 * `"android": true` declares the permissions and has this module: the
 * generator deletes it, and the lines between `MainActivity.kt`'s
 * `// angular-lynx:photo-albums` markers, from the others. Saving to the
 * library is [PhotoLibraryModule]'s, which needs none of them.
 */
class PhotoAlbumsModule(context: LynxContext, param: Any?) : LynxContextModule(context, param) {
    private val appContext: Context = context.applicationContext
    private val store = PhotoStore(appContext.contentResolver)

    // Every field below is read and written on this one thread, which the
    // methods (called from Lynx's JavaScript thread) and the prompt's answer
    // post to, so nothing needs a lock. The reads run here too, off the UI,
    // and one at a time, so two photos are never decoded at once.
    private val thread = HandlerThread(NAME).apply { start() }
    private val handler = Handler(thread.looper)

    // The activity's permission prompt runs on the UI thread.
    private val main = Handler(Looper.getMainLooper())

    // Who hears about changes to the photos.
    private val watches by lazy {
        DataWatches(NAME, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, mLynxContext, handler)
    }

    // Whether the person refused when this module asked.
    private var refused = false

    // Set once Lynx lets the module go (a reload), so a prompt posted to the
    // UI thread before then isn't opened after (PermissionPrompt); the calls
    // waiting are answered then.
    @Volatile private var closed = false

    // Android's prompt, which a second call joins while it's open instead of
    // opening another. Each call waiting gets null once the person has
    // answered, or the error to answer with.
    private val prompt = PermissionPrompt<PermissionPrompt.Error?>(
        names = photoPermissions(Build.VERSION.SDK_INT),
        host = { mParam as? PermissionHost },
        post = { handler.post(it) },
        postMain = { main.post(it) },
        closed = { closed },
    ) { ended ->
        photosPromptError(ended).also { if (it == null) refused = access() == PhotoAccess.NONE }
    }

    override fun destroy() {
        closed = true
        handler.post {
            prompt.cancel(photosPromptError(PermissionPrompt.Ended.Closed))
            watches.clear()
            thread.quitSafely()
        }
        super.destroy()
    }

    @LynxMethod
    fun permission(callback: Callback) {
        handler.post { callback.invoke(permissionAnswer()) }
    }

    @LynxMethod
    fun requestPermission(callback: Callback) {
        handler.post { whenAnswered { error -> callback.invoke(error?.let(::failure) ?: permissionAnswer()) } }
    }

    @LynxMethod
    fun changeSelection(callback: Callback) {
        handler.post {
            if (access() != PhotoAccess.CHOSEN) {
                callback.invoke(permissionAnswer())
            } else {
                prompt.ask { error -> callback.invoke(error?.let(::failure) ?: permissionAnswer()) }
            }
        }
    }

    @LynxMethod
    fun watch(id: Double, options: ReadableMap?) {
        handler.post { watches.add(id.toInt()) }
    }

    @LynxMethod
    fun unwatch(id: Double) {
        handler.post { watches.remove(id.toInt()) }
    }

    @LynxMethod
    fun albums(callback: Callback) = read(callback) {
        putArray(
            "albums",
            JavaOnlyArray().apply {
                for (album in store.albums()) {
                    pushMap(
                        JavaOnlyMap().apply {
                            putString("id", album.id)
                            putString("title", album.title)
                            putString("kind", album.kind)
                            putInt("count", album.count)
                        },
                    )
                }
            },
        )
    }

    @LynxMethod
    fun photos(options: ReadableMap, callback: Callback) {
        val album = if (options.hasKey("album")) options.getString("album") else null
        val limit = options.getDouble("limit").toInt()
        val skip = options.getDouble("skip").toInt()
        read(callback) {
            putArray(
                "photos",
                JavaOnlyArray().apply {
                    for (photo in store.photos(album, limit, skip)) {
                        pushMap(
                            JavaOnlyMap().apply {
                                putString("id", photo.id)
                                photo.taken?.let { putDouble("taken", it.toDouble()) }
                                putInt("width", photo.size.width)
                                putInt("height", photo.size.height)
                                putBoolean("favorite", photo.favorite)
                                putBoolean("screenshot", photo.screenshot)
                            },
                        )
                    }
                },
            )
        }
    }

    @LynxMethod
    fun load(options: ReadableMap, callback: Callback) {
        val id = options.getString("id").orEmpty()
        val maxDimension = options.getDouble("maxDimension").toInt()
        val quality = options.getDouble("quality")
        read(callback) {
            val jpeg = store.jpeg(id, maxDimension, quality) ?: throw UnreadablePhoto()
            putString("base64", Base64.encodeToString(jpeg.bytes, Base64.NO_WRAP))
            putInt("width", jpeg.width)
            putInt("height", jpeg.height)
        }
    }

    /**
     * Answers [callback] with the permission and what [fill] reads, once the
     * person has let the app read some photos, asking first if they haven't
     * answered, or with why it can't.
     */
    private fun read(callback: Callback, fill: JavaOnlyMap.() -> Unit) {
        handler.post {
            whenAnswered { error ->
                callback.invoke(
                    when {
                        error != null -> failure(error)
                        // From the permission, never from whether there are
                        // photos: Android gives an app the ones it saved
                        // itself without any, so a refusal would look like
                        // a small library.
                        access() == PhotoAccess.NONE -> refusal()
                        else -> try {
                            permissionAnswer().apply(fill)
                        } catch (_: PhotoStore.NotFound) {
                            failure("not-found", "The photo isn't in the library anymore.")
                        } catch (_: SecurityException) {
                            // Taken back while it read, or a photo the
                            // person stopped sharing with the app.
                            if (access() == PhotoAccess.NONE) {
                                refusal()
                            } else {
                                failure("not-found", "The app may not read the photo anymore.")
                            }
                        } catch (_: UnreadablePhoto) {
                            failure(FAILED, "Android can't decode the photo.")
                        } catch (_: OutOfMemoryError) {
                            failure(FAILED, "The photo is too large to load at that size: ask for a smaller maxDimension.")
                        } catch (_: Exception) {
                            // What was thrown can name the photo's file, so
                            // its message goes no further.
                            failure(FAILED, "Android couldn't read the photos.")
                        }
                    },
                )
            }
        }
    }

    /** A photo in a format this Android can't decode, or a broken file. */
    private class UnreadablePhoto : Exception()

    /**
     * Calls [done] on this module's thread once the app may read some photos
     * or the person has refused, asking them first when it doesn't know, or
     * with the error to answer with.
     */
    private fun whenAnswered(done: (PermissionPrompt.Error?) -> Unit) {
        // Once the person has refused, the answer stands, as iOS's does:
        // Android would show the prompt once more. Allowing it in Settings
        // meanwhile passes the first check.
        if (access() != PhotoAccess.NONE || refused) return done(null)
        prompt.ask(done)
    }

    private fun access(): PhotoAccess = photoAccess(Build.VERSION.SDK_INT) {
        ContextCompat.checkSelfPermission(appContext, it) == PackageManager.PERMISSION_GRANTED
    }

    private fun permissionAnswer() = JavaOnlyMap().apply {
        putString(
            "permission",
            when (access()) {
                PhotoAccess.ALL -> "granted"
                PhotoAccess.CHOSEN -> "limited"
                PhotoAccess.NONE -> if (refused) "denied" else "undetermined"
            },
        )
    }

    private fun refusal() = failure("permission-denied", "The person didn't allow the app to read their photos.")

    private fun failure(error: PermissionPrompt.Error) = failure(error.code, error.message)

    private fun failure(code: String, message: String) = JavaOnlyMap().apply {
        putString("error", code)
        putString("message", message)
    }

    companion object {
        /** The name the runtime calls it by, and MainActivity registers it with. */
        const val NAME = "AngularLynxPhotoAlbums"
        private const val FAILED = "failed"
    }
}

/**
 * What the calls waiting for the photos prompt are answered once it has
 * ended: null once the person has answered, when each call checks the
 * permission itself, or without a host, which can't ask and is as good as
 * refused. Another module's prompt being open, the activity going, or Android
 * closing the prompt before the person answered (an empty answer) refused
 * nothing. So none of them answers `permission-denied`, which sends the
 * person to Settings, or keeps the next call from asking: they're `failed`,
 * since PhotoAlbumsErrorCode has no `busy`.
 */
internal fun photosPromptError(ended: PermissionPrompt.Ended): PermissionPrompt.Error? = when (ended) {
    is PermissionPrompt.Ended.Answered ->
        if (ended.results.isEmpty()) {
            PermissionPrompt.Error("failed", "Android closed the permission prompt before the person answered.")
        } else {
            null
        }
    PermissionPrompt.Ended.NoHost -> null
    PermissionPrompt.Ended.Busy -> PermissionPrompt.Error("failed", "Another permission prompt is already open.")
    PermissionPrompt.Ended.Closed -> PermissionPrompt.Error("failed", "The page closed before the person answered.")
}
