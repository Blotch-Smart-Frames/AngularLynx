package dev.angularlynx.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * How large [ScaledJpeg] decodes an image and draws it, which decides how
 * much memory a photo takes. Decoding one needs a phone.
 */
class ScaledJpegTest {
    @Test
    fun decodesAPhotoNoLargerThanTheJpegNeeds() {
        val photo = PixelSize(4000, 3000)

        assertEquals(JpegSize(sample = 2, width = 1024, height = 768), jpegSize(photo, 1024))
        assertEquals(JpegSize(sample = 8, width = 400, height = 300), jpegSize(photo, 400))
        // Never decoded smaller than it's drawn, which would blur it.
        for (side in listOf(1, 100, 333, 999, 1000, 1001, 2000, 3999)) {
            assertTrue("$side", photo.width / jpegSize(photo, side).sample >= side)
        }
    }

    @Test
    fun neverEnlargesAnImage() {
        assertEquals(JpegSize(1, 640, 480), jpegSize(PixelSize(640, 480), 2048))
        assertEquals(JpegSize(1, 640, 480), jpegSize(PixelSize(640, 480), null))
    }

    @Test
    fun keepsAPixelEachWayOfAThinImage() {
        assertEquals(JpegSize(32, 100, 1), jpegSize(PixelSize(4000, 3), 100))
        assertEquals(JpegSize(32, 1, 100), jpegSize(PixelSize(3, 4000), 100))
    }

    @Test
    fun takesASizeThatMakesNoSense() {
        assertEquals(JpegSize(2048, 1, 1), jpegSize(PixelSize(4000, 3000), 0))
        assertEquals(JpegSize(2048, 1, 1), jpegSize(PixelSize(4000, 3000), -5))
    }
}
