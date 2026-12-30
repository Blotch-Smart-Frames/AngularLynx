package dev.angularlynx.shell

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * The images of one update of a widget, from the files in [folder]. They go
 * to the launcher with the update, and Android refuses one whose images take
 * more memory than one and a half screens, so it's counted here, and [scale]
 * makes them all smaller. The same image at the same size is sent once.
 */
internal class WidgetBitmaps(
    private val folder: File,
    /** The screen's pixels in an inch. */
    private val density: Int,
    private val scale: Double = 1.0,
) {
    private val bitmaps = HashMap<Any, Bitmap>()

    /** The memory they take, in bytes. */
    val bytes: Long get() = bitmaps.values.sumOf { it.allocationByteCount.toLong() }

    /** The image as it was saved. */
    fun whole(file: String): Bitmap = bitmaps.getOrPut(file) {
        val image = decode(file)
        if (scale == 1.0) {
            image
        } else {
            draw(image, image.width, image.height)
        }
    }

    /**
     * The image cropped to [width] by [height] pixels around its middle. A
     * widget's code can't set an image view's size before Android 12, so the
     * image itself has it.
     */
    fun cropped(file: String, width: Int, height: Int): Bitmap =
        bitmaps.getOrPut(Triple(file, width, height)) { draw(decode(file), width, height) }

    private fun decode(file: String): Bitmap =
        BitmapFactory.decodeFile(File(folder, file).path) ?: throw WidgetContentException("an image's file")

    /** Draws the image over all of [width] by [height] pixels, at this update's scale. */
    private fun draw(image: Bitmap, width: Int, height: Int): Bitmap {
        val drawn = Bitmap.createBitmap(
            max(1, (width * scale).roundToInt()),
            max(1, (height * scale).roundToInt()),
            Bitmap.Config.ARGB_8888,
        )
        // So a view shows it as large as it would have been.
        drawn.density = max(1, (density * scale).roundToInt())
        val cover = max(drawn.width.toFloat() / image.width, drawn.height.toFloat() / image.height)
        val matrix = Matrix().apply {
            postScale(cover, cover)
            postTranslate((drawn.width - image.width * cover) / 2, (drawn.height - image.height * cover) / 2)
        }
        Canvas(drawn).drawBitmap(image, matrix, Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG))
        return drawn
    }

    companion object {
        /**
         * The app's image as it's saved for a box of [boxWidth] by [boxHeight]
         * pixels: upright, no larger than it needs to be, and without the
         * original's metadata, such as where it was taken. Null when it isn't an
         * image Android can read. It's decoded at the smallest power-of-two
         * reduction that still covers the box, so a photo is never held in
         * memory at full size.
         */
        fun save(bytes: ByteArray, boxWidth: Int, boxHeight: Int): WidgetStore.Image? =
            try {
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                val orientation = ScaledJpeg.orientation { bytes.inputStream() }
                // The box as the file is stored: on its side for a photo that is.
                val (across, down) = if (orientation in ScaledJpeg.ON_ITS_SIDE) boxHeight to boxWidth else boxWidth to boxHeight
                if (!hasReadableSize(bounds.outWidth, bounds.outHeight)) {
                    null
                } else {
                    val scale = scaleToCover(bounds.outWidth, bounds.outHeight, across, down)
                    encode(bytes, bounds.outWidth, scale, orientation)
                }
            } catch (_: OutOfMemoryError) {
                null
            }

        private fun encode(bytes: ByteArray, width: Int, scale: Double, orientation: Int): WidgetStore.Image? {
            var sampleSize = 1
            while (sampleSize * 2 * scale <= 1) sampleSize *= 2
            val decoded = BitmapFactory.decodeByteArray(
                bytes,
                0,
                bytes.size,
                BitmapFactory.Options().apply { inSampleSize = sampleSize },
            ) ?: return null
            // Its real width: a decoder may round the reduction.
            val rest = (width * scale / decoded.width).toFloat()
            val matrix = Matrix().apply {
                postScale(rest, rest)
                ScaledJpeg.orient(this, orientation)
            }
            val upright = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
            val isPng = upright.hasAlpha()
            val format = if (isPng) Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG
            val file = ByteArrayOutputStream().use { output ->
                upright.compress(format, JPEG_QUALITY, output)
                output.toByteArray()
            }
            return WidgetStore.Image(file, isPng)
        }

        private const val JPEG_QUALITY = 90
    }
}
