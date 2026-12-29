package dev.angularlynx.shell

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import androidx.exifinterface.media.ExifInterface
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * An image from another app, such as a photo, as the modules that read them
 * send it to Angular: a JPEG no larger than the app asked for, [width] by
 * [height] pixels.
 *
 * It's upright, whichever way the camera stored it (BitmapFactory ignores
 * that), and without the original's metadata, such as where it was taken.
 */
internal class ScaledJpeg private constructor(val bytes: ByteArray, val width: Int, val height: Int) {
    companion object {
        /**
         * The image [open] gives, whose longest side is [maxDimension] pixels
         * at most, or its own size without one, or null for one that can't be
         * decoded. [open] is called for each pass over the image, so its file
         * is never held in memory, and has to give it from the start each
         * time. What [open] throws goes on to the caller, as does an
         * OutOfMemoryError for an image asked for too large.
         */
        fun of(open: () -> InputStream?, maxDimension: Int?, quality: Double): ScaledJpeg? {
            val stored = storedSize(open) ?: return null
            val size = jpegSize(stored, maxDimension)
            val decoded = open()?.use {
                BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = size.sample })
            } ?: return null
            val matrix = Matrix().apply {
                postScale(size.width.toFloat() / decoded.width, size.height.toFloat() / decoded.height)
                orient(this, orientation(open))
            }
            val upright = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
            // A JPEG has no transparency, and would show it black.
            val opaque = if (upright.hasAlpha()) {
                Bitmap.createBitmap(upright.width, upright.height, Bitmap.Config.ARGB_8888).also {
                    Canvas(it).apply {
                        drawColor(Color.WHITE)
                        drawBitmap(upright, 0f, 0f, null)
                    }
                }
            } else {
                upright
            }
            val bytes = ByteArrayOutputStream().use { output ->
                opaque.compress(Bitmap.CompressFormat.JPEG, (quality * 100).roundToInt(), output)
                output.toByteArray()
            }
            return ScaledJpeg(bytes, opaque.width, opaque.height)
        }

        /** The upright size of the image [open] gives, or null for one that can't be decoded. */
        fun uprightSize(open: () -> InputStream?): PixelSize? {
            val stored = storedSize(open) ?: return null
            return if (orientation(open) in ON_ITS_SIDE) PixelSize(stored.height, stored.width) else stored
        }

        /** The size the image is stored in, read without decoding it. */
        private fun storedSize(open: () -> InputStream?): PixelSize? {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            open()?.use { BitmapFactory.decodeStream(it, null, bounds) }
            return if (bounds.outWidth > 0 && bounds.outHeight > 0) {
                PixelSize(bounds.outWidth, bounds.outHeight)
            } else {
                null
            }
        }

        /** The image's orientation tag, or that it's upright. */
        fun orientation(open: () -> InputStream?): Int =
            try {
                open()?.use {
                    ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
                }
            } catch (_: IOException) {
                null
            } ?: ExifInterface.ORIENTATION_NORMAL

        /** The orientations stored a quarter turn from upright. */
        val ON_ITS_SIDE = setOf(
            ExifInterface.ORIENTATION_TRANSPOSE,
            ExifInterface.ORIENTATION_ROTATE_90,
            ExifInterface.ORIENTATION_TRANSVERSE,
            ExifInterface.ORIENTATION_ROTATE_270,
        )

        /** Turns [matrix] the way the camera's [orientation] tag says the image is stored. */
        fun orient(matrix: Matrix, orientation: Int) {
            when (orientation) {
                ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
                ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
                ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
                ExifInterface.ORIENTATION_TRANSPOSE -> {
                    matrix.postRotate(90f)
                    matrix.postScale(-1f, 1f)
                }
                ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
                ExifInterface.ORIENTATION_TRANSVERSE -> {
                    matrix.postRotate(-90f)
                    matrix.postScale(-1f, 1f)
                }
                ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
            }
        }
    }
}

internal data class PixelSize(val width: Int, val height: Int)

/** How to make a JPEG of an image: decoded at 1/[sample], then drawn at [width] by [height]. */
internal data class JpegSize(val sample: Int, val width: Int, val height: Int)

/**
 * How to make a JPEG of an image [stored] at that size, no larger than
 * [maxDimension] on its longest side. It's decoded at the greatest
 * power-of-two reduction that still covers the JPEG, which is what
 * BitmapFactory can do as it reads. So an image is held in memory at less
 * than twice the JPEG's size each way, and in full when it isn't at least
 * twice [maxDimension] long: a 12-megapixel photo, 4032 pixels long, is at
 * 2048, and at half its size from 2016 down. A long, thin image keeps at
 * least a pixel each way: Android can't draw one without.
 */
internal fun jpegSize(stored: PixelSize, maxDimension: Int?): JpegSize {
    val longest = max(stored.width, stored.height)
    // Never larger than the image.
    val target = min(maxDimension ?: longest, longest).coerceAtLeast(1)
    var sample = 1
    while (longest / (sample * 2) >= target) sample *= 2
    val scale = target.toDouble() / longest
    return JpegSize(
        sample,
        max(1, (stored.width * scale).roundToInt()),
        max(1, (stored.height * scale).roundToInt()),
    )
}
