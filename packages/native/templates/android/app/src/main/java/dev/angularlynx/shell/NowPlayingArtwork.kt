package dev.angularlynx.shell

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.media.MediaMetadata
import android.net.Uri
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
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
    private const val TIMEOUT_MS = 10_000

    /**
     * The most to read of an image, far above any artwork's size: the address
     * comes from another app, and nothing says it ends.
     */
    private const val MAX_BYTES = 20 * 1024 * 1024

    /** An image as the runtime reads it. */
    class Jpeg(val base64: String, val width: Int, val height: Int)

    /** Whether the app gave any. An address may still lead nowhere. */
    fun isIn(metadata: MediaMetadata): Boolean =
        IMAGES.any(metadata::containsKey) || ADDRESSES.any(metadata::containsKey)

    /**
     * The artwork as a JPEG with its longest side no longer than [side], or
     * null without any the app may read. It may wait for a server, so not on a
     * thread anything else waits for.
     */
    fun read(context: Context, metadata: MediaMetadata, side: Int, quality: Double): Jpeg? = try {
        val image = IMAGES.firstNotNullOfOrNull(metadata::getBitmap)
            ?: ADDRESSES.firstNotNullOfOrNull { key ->
                metadata.getString(key)?.let { load(context, Uri.parse(it)) }?.let { decode(it, side) }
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
     * The bytes at an address another app gave. A `file:` one isn't read:
     * this app would open it as itself, and it can open files the other may not.
     */
    private fun load(context: Context, uri: Uri): ByteArray? = try {
        when (uri.scheme?.lowercase()) {
            "content", "android.resource" -> context.contentResolver.openInputStream(uri)?.use(::readAll)
            // The app's network security config decides about plain http.
            "https", "http" -> {
                val connection = URL(uri.toString()).openConnection() as HttpURLConnection
                connection.connectTimeout = TIMEOUT_MS
                connection.readTimeout = TIMEOUT_MS
                try {
                    connection.inputStream.use(::readAll)
                } finally {
                    connection.disconnect()
                }
            }
            else -> null
        }
    } catch (_: IOException) {
        null
    } catch (_: RuntimeException) {
        // A provider that doesn't let this app read it throws a
        // SecurityException, and one with a bug anything else.
        null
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
