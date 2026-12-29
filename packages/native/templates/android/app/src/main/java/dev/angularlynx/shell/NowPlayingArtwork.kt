package dev.angularlynx.shell

import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.media.MediaMetadata
import android.net.Uri
import android.provider.MediaStore
import android.util.Base64
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.TimeUnit
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * The artwork of what an app plays, which the app gives as an image or as the
 * address of one, or doesn't.
 */
internal object NowPlayingArtwork {
    /** From the song's own, through its album's, to the one made for a small space. */
    private val IMAGES = listOf(
        MediaMetadata.METADATA_KEY_ART,
        MediaMetadata.METADATA_KEY_ALBUM_ART,
        MediaMetadata.METADATA_KEY_DISPLAY_ICON,
    )
    private val ADDRESSES = listOf(
        MediaMetadata.METADATA_KEY_ART_URI,
        MediaMetadata.METADATA_KEY_ALBUM_ART_URI,
        MediaMetadata.METADATA_KEY_DISPLAY_ICON_URI,
    )

    /** How long a server may take to connect, and to go on sending. */
    private const val TIMEOUT_SECONDS = 10L

    /**
     * How long a whole download may take, its redirects and the image too. A
     * server that sends a byte now and then never reaches the timeouts above,
     * and the artwork asked for next waits for this one.
     */
    private const val DOWNLOAD_LIMIT_MS = 30_000L

    /**
     * The most to read of an image, far above any artwork's size: the address
     * comes from another app, and nothing says it ends.
     */
    private const val MAX_BYTES = 20 * 1024 * 1024

    /**
     * Without the app's cookies, which every `HttpURLConnection` in the app
     * sends (Cookies.kt). Another app gives the address, and with them one on
     * this app's own server would answer with the signed-in person's images.
     */
    private val http by lazy {
        OkHttpClient.Builder()
            .cookieJar(CookieJar.NO_COOKIES)
            .connectTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .readTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .build()
    }

    /** An image as the runtime reads it. */
    class Jpeg(val base64: String, val width: Int, val height: Int)

    /** A content provider, as far as [mayOpen] needs to know it. */
    class Provider(
        /** The package it's in. */
        val app: String,
        val isExported: Boolean,
        /** What an app needs to read the address, or null for nothing. */
        val readPermission: String?,
    )

    /** Whether the app gave any. An address may still lead nowhere. */
    fun isIn(metadata: MediaMetadata): Boolean =
        IMAGES.any(metadata::containsKey) || ADDRESSES.any(metadata::containsKey)

    /**
     * The artwork [player] gave as a JPEG with its longest side no longer than
     * [side], or null without any this app may read. It may wait for a server,
     * so not on a thread anything else waits for.
     */
    fun read(
        context: Context,
        player: String,
        metadata: MediaMetadata,
        side: Int,
        quality: Double,
    ): Jpeg? = try {
        val image = IMAGES.firstNotNullOfOrNull(metadata::getBitmap)
            ?: ADDRESSES.firstNotNullOfOrNull { key ->
                metadata.getString(key)?.let { load(context, player, Uri.parse(it)) }?.let { decode(it, side) }
            }
        image?.let { toJpeg(it, side, quality) }
    } catch (_: OutOfMemoryError) {
        null
    } catch (_: RuntimeException) {
        // An image Android can't copy or draw, such as one the app that plays
        // has already freed. The song is worth showing without it.
        null
    }

    /**
     * Whether to open an address on the phone, which [player], the app that
     * plays, gave. This app opens it as itself, so without this check another
     * app could have it show, or send on, an image only this app can reach.
     *
     * It opens what's in [player] itself, which is that app's to give, and what
     * every app can open. It never opens:
     *
     * - What's in [thisApp]. Its providers open for it even when they aren't
     *   exported, as the one that shares its files isn't.
     * - A provider that asks for a permission, such as the contacts, even if
     *   this app has it: the person let this app see them, and [player] may not
     *   be allowed to.
     * - MediaStore, which has no permission in its manifest and checks for
     *   itself. It lets this app read the photos it saved without one.
     * - Another app's provider that isn't exported. This app can read one only
     *   where it was let in, as with a photo the person picked or shared, and
     *   Android doesn't say who let it in.
     * - A `file:` address, which this app may open where [player] can't.
     *
     * [authority] is the decoded one, as Android looks it up. It may have a
     * user's id before an @, which Android drops, so one with an @ is another
     * user's, which this app can't read, or hides one of the above.
     */
    fun mayOpen(
        scheme: String?,
        authority: String?,
        player: String,
        thisApp: String,
        providerOf: (String) -> Provider?,
    ): Boolean {
        if (authority == null || '@' in authority) return false
        return when (scheme) {
            // An app's resources are open to every app. The authority is its
            // package.
            ContentResolver.SCHEME_ANDROID_RESOURCE -> authority != thisApp
            ContentResolver.SCHEME_CONTENT -> {
                // Android doesn't open one it won't tell this app about either.
                val provider = providerOf(authority) ?: return false
                val isOpenToAll = provider.isExported &&
                    provider.readPermission == null &&
                    authority != MediaStore.AUTHORITY
                provider.app != thisApp && (provider.app == player || isOpenToAll)
            }
            else -> false
        }
    }

    /** The provider Android opens [uri] with, with the permission it asks for at that path. */
    private fun providerOf(context: Context, authority: String, uri: Uri): Provider? =
        context.packageManager.resolveContentProvider(authority, 0)?.let { info ->
            Provider(
                app = info.packageName,
                isExported = info.exported,
                readPermission = info.readPermission
                    ?: info.pathPermissions?.firstOrNull { it.readPermission != null && it.match(uri.path) }
                        ?.readPermission,
            )
        }

    /** The bytes at an address [player] gave, or null when [mayOpen] says no. */
    private fun load(context: Context, player: String, uri: Uri): ByteArray? = try {
        when (uri.scheme?.lowercase()) {
            // The app's network security config decides about plain http.
            "https", "http" -> download(uri.toString())
            else -> {
                val mayOpen = mayOpen(uri.scheme, uri.authority, player, context.packageName) {
                    providerOf(context, it, uri)
                }
                if (mayOpen) context.contentResolver.openInputStream(uri)?.use(::readAll) else null
            }
        }
    } catch (_: IOException) {
        null
    } catch (_: RuntimeException) {
        // A provider that doesn't let this app read it throws a
        // SecurityException, and one with a bug anything else.
        null
    }

    /**
     * The bytes a server answers with, as it would to anyone. Throws an
     * IOException for one that takes longer than [limitMs].
     */
    fun download(address: String, limitMs: Long = DOWNLOAD_LIMIT_MS): ByteArray? {
        val call = http.newCall(Request.Builder().url(address).build())
        call.timeout().timeout(limitMs, TimeUnit.MILLISECONDS)
        return call.execute().use { response ->
            if (response.isSuccessful) response.body?.byteStream()?.let(::readAll) else null
        }
    }

    private fun readAll(stream: InputStream): ByteArray? {
        val bytes = ByteArrayOutputStream()
        val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
        while (true) {
            val count = stream.read(buffer)
            if (count < 0) return bytes.toByteArray()
            bytes.write(buffer, 0, count)
            if (bytes.size() > MAX_BYTES) return null
        }
    }

    /**
     * The image, at the smallest power-of-two reduction that still covers
     * [side], so a large one is never held in memory at its full size.
     */
    private fun decode(bytes: ByteArray, side: Int): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val longest = max(bounds.outWidth, bounds.outHeight)
        val options = BitmapFactory.Options().apply { inSampleSize = 1 }
        while (longest / (options.inSampleSize * 2) >= side) options.inSampleSize *= 2
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    }

    private fun toJpeg(image: Bitmap, side: Int, quality: Double): Jpeg {
        // Never larger than the image.
        val scale = (side.toFloat() / max(image.width, image.height)).coerceAtMost(1f)
        val width = (image.width * scale).roundToInt().coerceAtLeast(1)
        val height = (image.height * scale).roundToInt().coerceAtLeast(1)
        // A bitmap kept in the graphics chip's memory can't be drawn from here.
        val readable = if (image.config == Bitmap.Config.ARGB_8888) {
            image
        } else {
            image.copy(Bitmap.Config.ARGB_8888, false)
        }
        // On white: a JPEG has no transparency, and would show it black.
        val opaque = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        Canvas(opaque).apply {
            drawColor(Color.WHITE)
            drawBitmap(Bitmap.createScaledBitmap(readable, width, height, true), 0f, 0f, null)
        }
        val jpeg = ByteArrayOutputStream()
        opaque.compress(Bitmap.CompressFormat.JPEG, (quality * 100).roundToInt(), jpeg)
        return Jpeg(Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP), width, height)
    }
}
