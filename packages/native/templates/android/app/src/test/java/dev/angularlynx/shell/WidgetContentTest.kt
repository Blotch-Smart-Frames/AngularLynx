package dev.angularlynx.shell

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The widget's saved file is read again each time it's drawn, maybe after an
 * update that changed the format. A regression here draws something the app
 * never gave, or fails in the launcher, which shows "Can't load widget".
 */
class WidgetContentTest {
    private val image = "a".repeat(64) + ".png"

    /** A view as the runtime's readViews() makes it, with every kind of block. */
    private val view = """
        {"entries":[
          {"at":0,"padding":16,"route":"/walks/today","background":{"light":"#FFFFFFFF","dark":"#00000080"},
           "sizes":{"small":{"type":"text","fillWidth":true,"fillHeight":true,"text":"Small","fontSize":14,"fontWeight":"normal","align":"start"}},
           "content":{"type":"column","fillWidth":true,"fillHeight":true,"spacing":8,"padding":4,"align":"start","justify":"between","children":[
             {"type":"text","fillWidth":true,"fillHeight":false,"text":"Steps","fontSize":22.5,"fontWeight":"bold","align":"end","maxLines":2,"color":{"light":"#16A34AFF","dark":"#16A34AFF"}},
             {"type":"image","fillWidth":false,"fillHeight":false,"image":0,"width":24,"height":20,"label":"A map"},
             {"type":"image","fillWidth":true,"fillHeight":true,"image":0},
             {"type":"progress","fillWidth":true,"fillHeight":false,"value":0.62,"label":"Steps"},
             {"type":"row","fillWidth":true,"fillHeight":false,"spacing":0,"padding":0,"align":"center","justify":"start","route":"/walks","children":[]}]}},
          {"at":600000,"padding":0,"sizes":{},
           "content":{"type":"text","fillWidth":true,"fillHeight":true,"text":"Later","fontSize":14,"fontWeight":"normal","align":"start"}},
          {"at":1200000,"padding":0,"sizes":{},
           "content":{"type":"text","fillWidth":true,"fillHeight":true,"text":"Last","fontSize":14,"fontWeight":"normal","align":"start"}}
        ]}
    """.trimIndent()

    private fun read(images: List<String> = listOf(image), change: (String) -> String = { it }) =
        WidgetContent.read(change(WidgetContent.write(view, images)))

    @Test
    fun readsWhatItWrote() {
        val content = read()
        assertEquals(listOf(image), content.images)
        val entry = content.entries.first()
        assertEquals("/walks/today", entry.route)
        assertEquals(WidgetColor(0xFFFFFFFF.toInt(), 0x80000000.toInt()), entry.background)
        assertEquals("Small", (entry.block("small") as WidgetBlock.Text).text)
        val box = entry.block("large") as WidgetBlock.Box
        assertFalse(box.isRow)
        assertEquals("between", box.justify)
        val (text, icon, photo, progress, row) = box.children
        text as WidgetBlock.Text
        assertEquals(22.5, text.fontSize, 0.0)
        assertEquals(2, text.maxLines)
        assertEquals(0xFF16A34A.toInt(), text.color?.light)
        icon as WidgetBlock.Image
        assertEquals(24.0 to 20.0, icon.size)
        assertEquals("A map", icon.label)
        photo as WidgetBlock.Image
        assertNull(photo.size)
        assertNull(photo.label)
        assertEquals(0.62, (progress as WidgetBlock.Progress).value, 0.0)
        row as WidgetBlock.Box
        assertTrue(row.isRow)
        assertEquals("/walks", row.route)
    }

    @Test
    fun picksTheVersionThatIsDue() {
        val content = read()
        fun textAt(now: Long) = (content.entryAt(now).block("medium") as? WidgetBlock.Text)?.text
        assertNull(textAt(599_999))
        assertEquals("Later", textAt(600_000))
        assertEquals("Last", textAt(9_999_999))
        // A clock set far back still shows something.
        assertNull(textAt(-1))
        assertEquals(600_000L, content.nextAfter(-1))
        assertEquals(600_000L, content.nextAfter(0))
        assertEquals(1_200_000L, content.nextAfter(600_000))
        assertNull(content.nextAfter(1_200_000))
    }

    /** Each a change to a good file that a reader must notice, not draw. */
    @Test
    fun refusesWhatItDoesNotKnow() {
        val changes = mapOf<String, (String) -> String>(
            "nothing" to { "" },
            "half a file" to { it.take(it.length / 2) },
            "a list" to { "[]" },
            "another version" to { it.replace("\"version\":1", "\"version\":2") },
            "a file elsewhere" to { it.replace(image, "../../databases/a.png") },
            "an unknown block" to { it.replace("\"progress\"", "\"chart\"") },
            "an unknown size" to { it.replace("\"small\"", "\"huge\"") },
            "a missing image" to { it.replace("\"image\":0", "\"image\":1") },
            "a value over 1" to { it.replace("0.62", "62") },
            "a color's name" to { it.replace("#FFFFFFFF", "white") },
            "a font size of none" to { it.replace("22.5", "0") },
            "an unknown weight" to { it.replace("\"bold\"", "\"black\"") },
            "an address for a route" to { it.replace("\"\\/walks\"", "\"https://example.com\"") },
            "long text" to { it.replace("Steps", "a".repeat(501)) },
            "text for a number" to { it.replace("\"spacing\":8", "\"spacing\":\"wide\"") },
            "a missing field" to { it.replace("\"justify\"", "\"justified\"") },
        )
        for ((what, change) in changes) {
            // org.json writes a slash escaped, on Android and here.
            val text = WidgetContent.write(view, listOf(image)).replace("\"/walks\"", "\"\\/walks\"")
            assertFalse("$what changes the file", change(text) == text)
            assertThrows(what, WidgetContentException::class.java) { WidgetContent.read(change(text)) }
        }
    }

    @Test
    fun refusesMoreThanAWidgetTakes() {
        fun text(count: Int) = List(count) {
            """{"type":"text","fillWidth":true,"fillHeight":false,"text":"a","fontSize":14,"fontWeight":"normal","align":"start"}"""
        }.joinToString(",")
        fun picture(count: Int) = List(count) {
            """{"type":"image","fillWidth":false,"fillHeight":false,"image":0,"width":1,"height":1}"""
        }.joinToString(",")
        fun column(children: String) =
            """{"type":"column","fillWidth":true,"fillHeight":true,"spacing":0,"padding":0,"align":"start","justify":"start","children":[$children]}"""
        fun entry(content: String) = """{"at":0,"padding":0,"sizes":{},"content":$content}"""
        fun read(entries: String) =
            WidgetContent.read(WidgetContent.write("""{"entries":[$entries]}""", listOf(image)))

        read(entry(column(text(49))))
        assertThrows(WidgetContentException::class.java) { read(entry(column(text(50)))) }
        read(entry(column(picture(8))))
        assertThrows(WidgetContentException::class.java) { read(entry(column(picture(9)))) }
        read(entry(column(column(column(text(1))))))
        assertThrows(WidgetContentException::class.java) { read(entry(column(column(column(column(text(1))))))) }
        read(List(25) { entry(text(1)) }.joinToString(","))
        assertThrows(WidgetContentException::class.java) { read(List(26) { entry(text(1)) }.joinToString(",")) }
        assertThrows(WidgetContentException::class.java) { read("") }
    }

    /** What a widget shows is the person's, and an exception's message goes in the log. */
    @Test
    fun saysNothingOfTheContentInItsErrors() {
        val secret = "Dentist"
        val error = assertThrows(WidgetContentException::class.java) { WidgetContent.read("{\"version\":$secret}") }
        assertFalse(error.message.orEmpty().contains(secret))
        assertNull(error.cause)
    }

    @Test
    fun takesOnlyPathsInTheAppForRoutes() {
        for (route in listOf("/", "/walks/today?tab=map#end", "/caf\u00e9")) assertTrue(route, WidgetContent.isRoute(route))
        for (route in listOf("", "walks", "//example.com", "/\\example.com", "https://example.com", "/a\nb", "/" + "a".repeat(500))) {
            assertFalse(route, WidgetContent.isRoute(route))
        }
    }

    /**
     * A regression has every tap on a widget, such as on one of the meetings in
     * its list, open the same page. The parts are the ones Intent.filterEquals
     * reads, which doesn't run here.
     */
    @Test
    fun givesEachRouteAnIntentOfItsOwn() {
        val routes = listOf(null, "/", "/walks", "/walks/1", "/walks?day=1", "/walks#day=1", "/Walks", "/a b", "/a%20b")
        assertEquals(routes.size, routes.map(WidgetTapParts::of).toSet().size)
        assertEquals(WidgetTapParts.of("/walks"), WidgetTapParts.of("/walks"))
        assertEquals(WidgetTapParts.of(null), WidgetTapParts.of(null))
        // Only a tap that has a route needs to be known as the app's own.
        assertTrue(WidgetTapParts.of("/walks").isPrivate)
        assertFalse(WidgetTapParts.of(null).isPrivate)
    }

    @Test
    fun writesOnlyJson() {
        assertThrows(WidgetContentException::class.java) { WidgetContent.write("{", emptyList()) }
        assertEquals(1, JSONObject(WidgetContent.write("{}", emptyList())).getInt("version"))
    }

    @Test
    fun drawsTheLargestSizeThatFits() {
        fun info(vararg sizes: String) = WidgetInfo("walk", sizes.toList(), false, WidgetProvider::class.java, 0)
        val all = info("medium", "small", "large")
        // What launchers give two, four and four by four cells.
        assertEquals("small", all.sizeFor(130f, 220f))
        assertEquals("medium", all.sizeFor(276f, 220f))
        assertEquals("large", all.sizeFor(276f, 456f))
        // Narrow, however tall it is.
        assertEquals("small", all.sizeFor(130f, 456f))
        // Not measured yet: the one it's added at.
        assertEquals("medium", all.sizeFor(0f, 0f))
        assertEquals("medium", info("small", "medium").sizeFor(276f, 456f))
        assertEquals("small", info("small", "large").sizeFor(276f, 220f))
        assertEquals("medium", info("medium", "large").sizeFor(130f, 220f))
    }
}
