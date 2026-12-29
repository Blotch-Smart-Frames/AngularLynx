package dev.angularlynx.shell

import java.io.File
import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * What a widget shows outlives the app that gave it, whose process Android
 * may end at any time. A regression leaves a widget with half a file, or
 * keeps a person's photos after the app took them away.
 */
class WidgetStoreTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val store by lazy { WidgetStore(File(temporary.root, "widgets")) }

    private fun view(images: Int = 0) = """{"entries":[{"at":0,"padding":0,"sizes":{},"content":
        {"type":"column","fillWidth":true,"fillHeight":true,"spacing":0,"padding":0,"align":"start","justify":"start","children":[
        ${(0 until images).joinToString(",") { """{"type":"image","fillWidth":false,"fillHeight":false,"image":$it,"width":1,"height":1}""" }}]}}]}"""

    private fun image(vararg bytes: Byte, isPng: Boolean = true) = WidgetStore.Image(bytes, isPng)

    private fun files(id: String) = store.folder(id).list().orEmpty().sorted()

    @Test
    fun keepsTheViewWithItsImages() {
        val png = image(1)
        val jpeg = image(2, isPng = false)
        store.write("walk", view(2), listOf(png, jpeg))
        assertEquals(listOf(png.name, jpeg.name), store.read("walk")?.images)
        assertEquals(listOf<Byte>(1), File(store.folder("walk"), png.name).readBytes().toList())
        assertTrue(jpeg.name.endsWith(".jpg"))
        assertEquals(3, files("walk").size)
    }

    @Test
    fun deletesTheImagesTheLastViewHad() {
        val stays = image(1)
        store.write("walk", view(2), listOf(stays, image(2)))
        store.write("walk", view(1), listOf(stays))
        assertEquals(listOf(stays.name, "content.json").sorted(), files("walk"))
        assertNotNull(store.read("walk"))
    }

    @Test
    fun keepsWhatItHadWhenAViewIsNotOne() {
        store.write("walk", view(), emptyList())
        assertThrows(WidgetContentException::class.java) { store.write("walk", """{"entries":[]}""", emptyList()) }
        // An image the view names and nobody sent.
        assertThrows(WidgetContentException::class.java) { store.write("walk", view(1), emptyList()) }
        assertEquals(1, store.read("walk")?.entries?.size)
    }

    /** Written beside the last one, so an app that ends halfway loses nothing. */
    @Test
    fun keepsWhatItHadWhenTheWriteFails() {
        store.write("walk", view(), emptyList())
        // A file can't be written where a folder is.
        assertTrue(File(store.folder("walk"), "content.json.new/folder").mkdirs())
        assertThrows(IOException::class.java) { store.write("walk", view(1), listOf(image(1))) }
        assertEquals(emptyList<String>(), store.read("walk")?.images)
    }

    @Test
    fun readsNothingFromHalfAFile() {
        assertNull(store.read("walk"))
        store.write("walk", view(), emptyList())
        val file = File(store.folder("walk"), "content.json")
        file.writeText(file.readText().take(40))
        assertNull(store.read("walk"))
    }

    @Test
    fun startsAgainAfterAWriteThatNeverFinished() {
        store.folder("walk").mkdirs()
        File(store.folder("walk"), "content.json.new").writeText("half")
        store.write("walk", view(), emptyList())
        assertEquals(listOf("content.json"), files("walk"))
    }

    @Test
    fun clearsOneWidgetAndLeavesTheOthers() {
        store.write("walk", view(1), listOf(image(1)))
        store.write("weather", view(), emptyList())
        store.clear("walk")
        // One that was never filled.
        store.clear("run")
        assertFalse(store.folder("walk").exists())
        assertNotNull(store.read("weather"))
    }

    @Test
    fun saysWhenItCannotWrite() {
        temporary.root.resolve("widgets").writeText("a file where the folder goes")
        assertThrows(IOException::class.java) { store.write("walk", view(), emptyList()) }
    }
}
