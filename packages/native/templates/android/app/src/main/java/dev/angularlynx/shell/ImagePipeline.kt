package dev.angularlynx.shell

import android.content.Context
import android.graphics.BitmapFactory
import android.system.Os
import android.system.OsConstants
import com.facebook.imageformat.DefaultImageFormats
import com.facebook.imagepipeline.bitmaps.SimpleBitmapReleaser
import com.facebook.imagepipeline.common.ImageDecodeOptions
import com.facebook.imagepipeline.core.ImagePipelineConfig
import com.facebook.imagepipeline.core.MemoryChunkType
import com.facebook.imagepipeline.decoder.DecodeException
import com.facebook.imagepipeline.decoder.ImageDecoder
import com.facebook.imagepipeline.decoder.ImageDecoderConfig
import com.facebook.imagepipeline.image.CloseableImage
import com.facebook.imagepipeline.image.CloseableStaticBitmap
import com.facebook.imagepipeline.image.EncodedImage
import com.facebook.imagepipeline.image.ImmutableQualityInfo
import com.facebook.imagepipeline.image.QualityInfo
import com.facebook.imagepipeline.memory.PoolConfig
import com.facebook.imagepipeline.memory.PoolFactory

/**
 * The configuration Fresco, which draws `<image>` for Lynx's image service,
 * starts with.
 *
 * Lynx's image service is compiled against Fresco 2.3, and Fresco 3 isn't
 * binary compatible with it: `CloseableImage` and `CloseableBitmap` became
 * interfaces, so the service's first decoded bitmap fails verification.
 * Fresco's native libraries before 3.4 don't load with 16 KB memory pages.
 * Their arm64 builds have a 64 KB `p_align`, which Google Play's check reads,
 * but each puts its RELRO and its writable data in one segment, with the
 * RELRO ending on a 4 or 8 KB boundary; Android 17's linker refuses them
 * (`program alignment (8192) cannot be smaller than system page size`),
 * and the `UnsatisfiedLinkError` ends the app on a Fresco thread.
 *
 * So on a phone with pages larger than 4 KB, Fresco keeps encoded images in
 * Java memory instead of `libimagepipeline.so`'s, transcodes without
 * `libnative-imagetranscoder.so`, and decodes GIF and animated WebP, which
 * need `libgifimage.so` and `libstatic-webp.so`, as their first frame with
 * Android's decoder. Everything else decodes as it does with 4 KB pages.
 * Lynx's own `blur-radius` still copies the bitmap with
 * `libimagepipeline.so`, so it fails on those phones. A phone with 4 KB pages
 * gets Fresco's defaults. Drop this once Lynx's image service is built
 * against a Fresco with 16 KB-safe libraries (3.4 or later).
 */
internal fun imagePipelineConfig(context: Context): ImagePipelineConfig {
    val builder = ImagePipelineConfig.newBuilder(context)
        .setPoolFactory(PoolFactory(PoolConfig.newBuilder().build()))
    if (Os.sysconf(OsConstants._SC_PAGESIZE) > 4096) {
        builder.setMemoryChunkType(MemoryChunkType.BUFFER_MEMORY)
        builder.experiment().setNativeCodeDisabled(true)
        builder.setImageDecoderConfig(
            ImageDecoderConfig.newBuilder()
                .overrideDecoder(DefaultImageFormats.GIF, FirstFrameDecoder)
                .overrideDecoder(DefaultImageFormats.WEBP_ANIMATED, FirstFrameDecoder)
                .build(),
        )
    }
    return builder.build()
}

/**
 * Decodes an animated image's first frame with Android's BitmapFactory, which
 * reads GIF and animated WebP without Fresco's native libraries.
 */
private object FirstFrameDecoder : ImageDecoder {
    override fun decode(
        encodedImage: EncodedImage,
        length: Int,
        qualityInfo: QualityInfo,
        options: ImageDecodeOptions,
    ): CloseableImage {
        val bitmap = encodedImage.inputStream?.use { BitmapFactory.decodeStream(it) }
            ?: throw DecodeException("Android couldn't decode the image's first frame", encodedImage)
        return CloseableStaticBitmap(
            bitmap,
            SimpleBitmapReleaser.getInstance(),
            ImmutableQualityInfo.FULL_QUALITY,
            0,
        )
    }
}
