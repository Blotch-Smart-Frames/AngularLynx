package dev.angularlynx.shell

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest

/**
 * What the app gave its widgets, in a folder for each one: `content.json`, and
 * the images beside it. The folder is where Android's backup doesn't look.
 *
 * The app may end while it writes, so a file is written whole under another
 * name and then takes the place of the last one, the content after the images
 * it names.
 */
internal class WidgetStore(private val dir: File) {
    /** What the widget shows, or null when the app hasn't filled it or it can't be read. */
    fun read(id: String): WidgetContent? =
        try {
            WidgetContent.read(File(folder(id), CONTENT).readText())
        } catch (_: IOException) {
            null
        } catch (_: WidgetContentException) {
            null
        }

    /** Saves [view] with its [images], in the order it numbers them. Throws an IOException when it can't. */
    fun write(id: String, view: String, images: List<Image>) {
        val names = images.map { it.name }
        val text = WidgetContent.write(view, names)
        // Not saved when it couldn't be read again.
        WidgetContent.read(text)
        val folder = folder(id)
        if (!folder.isDirectory && !folder.mkdirs()) throw IOException("No folder for the widget")
        for (image in images) {
            val file = File(folder, image.name)
            // Its name is its bytes' own.
            if (!file.exists()) replace(file, image.bytes)
        }
        replace(File(folder, CONTENT), text.toByteArray())
        folder.listFiles()?.forEach { if (it.name != CONTENT && it.name !in names) it.delete() }
    }

    /** Deletes what the widget shows. */
    fun clear(id: String) {
        val folder = folder(id)
        if (folder.exists() && !folder.deleteRecursively()) throw IOException("The widget's folder is still there")
    }

    fun folder(id: String) = File(dir, id)

    private fun replace(file: File, bytes: ByteArray) {
        val next = File(file.path + ".new")
        FileOutputStream(next).use {
            it.write(bytes)
            it.fd.sync()
        }
        if (!next.renameTo(file)) throw IOException("The widget's file couldn't be replaced")
    }

    /** An image's file, named after what's in it, so the same one is saved once. */
    class Image(val bytes: ByteArray, isPng: Boolean) {
        val name: String =
            MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) } +
                if (isPng) ".png" else ".jpg"
    }

    private companion object {
        const val CONTENT = "content.json"
    }
}
