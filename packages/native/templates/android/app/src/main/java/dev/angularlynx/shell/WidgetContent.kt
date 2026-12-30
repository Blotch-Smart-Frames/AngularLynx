package dev.angularlynx.shell

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** Saved content that isn't what this version of the app writes. */
internal class WidgetContentException(message: String) : Exception(message)

/** A color for light mode and one for dark mode, as Android's color integers. */
internal data class WidgetColor(val light: Int, val dark: Int) {
    fun of(night: Boolean): Int = if (night) dark else light
}

/** What a widget is made of. Its layout is worked out in the runtime (widget-view.ts). */
internal sealed class WidgetBlock {
    /** Whether it's as large as its parent allows, or only as its content. */
    abstract val fillWidth: Boolean
    abstract val fillHeight: Boolean

    /** A column or a row. */
    data class Box(
        override val fillWidth: Boolean,
        override val fillHeight: Boolean,
        val isRow: Boolean,
        val spacing: Double,
        val padding: Double,
        val align: String,
        val justify: String,
        val route: String?,
        val children: List<WidgetBlock>,
    ) : WidgetBlock()

    data class Text(
        override val fillWidth: Boolean,
        override val fillHeight: Boolean,
        val text: String,
        val fontSize: Double,
        val fontWeight: String,
        val align: String,
        val maxLines: Int?,
        val color: WidgetColor?,
    ) : WidgetBlock()

    data class Image(
        override val fillWidth: Boolean,
        override val fillHeight: Boolean,
        /** The file's name beside the content. */
        val file: String,
        /** Its size in dp, or null for one that fills its parent. */
        val size: Pair<Double, Double>?,
        val tint: WidgetColor?,
        val label: String?,
    ) : WidgetBlock()

    data class Progress(
        override val fillWidth: Boolean,
        override val fillHeight: Boolean,
        val value: Double,
        val color: WidgetColor?,
        val label: String?,
    ) : WidgetBlock()
}

/** One version of what a widget shows, from `at` on. */
internal data class WidgetEntry(
    val at: Long,
    val background: WidgetColor?,
    val padding: Double,
    val route: String?,
    val content: WidgetBlock,
    val sizes: Map<String, WidgetBlock>,
) {
    fun block(size: String): WidgetBlock = sizes[size] ?: content
}

/**
 * What the app last gave a widget (`LynxWidgets.show`), as it's saved.
 *
 * The runtime has checked it already, with errors that name the mistake. It's
 * checked again here each time it's read, because the file may be from
 * another version of the app, and drawing what isn't expected would fail in
 * the launcher. Everything is checked before anything is drawn.
 */
internal class WidgetContent private constructor(val images: List<String>, val entries: List<WidgetEntry>) {
    /** The version due at [now], in milliseconds since 1970. */
    fun entryAt(now: Long): WidgetEntry = entries.last { it.at <= now || it === entries.first() }

    /** When the version after that is due, or null when it was the last. */
    fun nextAfter(now: Long): Long? = entries.drop(1).firstOrNull { it.at > now }?.at

    companion object {
        /** The format [write] writes. A file with another isn't read. */
        private const val VERSION = 1

        private const val MOST_BLOCKS = 50
        private const val MOST_DEPTH = 4
        private const val MOST_IMAGES = 8
        private const val MOST_CHARACTERS = 500
        private const val MOST_ENTRIES = 25

        private val IMAGE_FILE = Regex("[0-9a-f]{64}\\.(png|jpg)")
        private val COLOR = Regex("#[0-9A-F]{8}")
        // One slash first: two would start another site's address.
        private val ROUTE = Regex("/(?![/\\\\])[^\\p{Cc}]*")
        private val SIZES = setOf("small", "medium", "large")
        private val PLACES = setOf("start", "center", "end")

        /** A path in the app, and nothing that names another place. */
        fun isRoute(route: String): Boolean = route.length <= MOST_CHARACTERS && ROUTE.matches(route)

        /** The file's text, for a view the runtime sent and its images' files. */
        fun write(view: String, images: List<String>): String =
            try {
                JSONObject()
                    .put("version", VERSION)
                    .put("images", JSONArray(images))
                    .put("view", JSONObject(view))
                    .toString()
            } catch (error: JSONException) {
                throw unreadable(error)
            }

        /** Throws a [WidgetContentException] for anything [write] doesn't write. */
        fun read(text: String): WidgetContent =
            try {
                val file = JSONObject(text)
                check(file.getInt("version") == VERSION, "another version")
                val images = file.getJSONArray("images").map { getString(it) }
                check(images.all(IMAGE_FILE::matches), "an image's name")
                val entries = file.getJSONObject("view").getJSONArray("entries")
                check(entries.length() in 1..MOST_ENTRIES, "the number of versions")
                WidgetContent(images, entries.map { entry(getJSONObject(it), images) })
            } catch (error: JSONException) {
                throw unreadable(error)
            }

        // Without the message, which quotes the file: what a widget shows
        // stays out of the log.
        private fun unreadable(error: JSONException) = WidgetContentException(error.javaClass.simpleName)

        private fun check(condition: Boolean, what: String) {
            if (!condition) throw WidgetContentException(what)
        }

        private fun entry(json: JSONObject, images: List<String>): WidgetEntry {
            val sizes = json.getJSONObject("sizes")
            return WidgetEntry(
                at = json.getLong("at"),
                background = json.color("background"),
                padding = json.number("padding", 0.0, 100.0),
                route = json.route(),
                content = Reader(images).block(json.getJSONObject("content"), 1),
                sizes = sizes.keys().asSequence().associateWith { size ->
                    check(size in SIZES, "a size")
                    Reader(images).block(sizes.getJSONObject(size), 1)
                },
            )
        }

        /** Reads the blocks of one size, and counts them. */
        private class Reader(private val files: List<String>) {
            private var blocks = 0
            private var images = 0

            fun block(json: JSONObject, depth: Int): WidgetBlock {
                check(depth <= MOST_DEPTH, "blocks too deep")
                check(++blocks <= MOST_BLOCKS, "too many blocks")
                val fillWidth = json.getBoolean("fillWidth")
                val fillHeight = json.getBoolean("fillHeight")
                return when (val type = json.getString("type")) {
                    "column", "row" -> WidgetBlock.Box(
                        fillWidth,
                        fillHeight,
                        isRow = type == "row",
                        spacing = json.number("spacing", 0.0, 100.0),
                        padding = json.number("padding", 0.0, 100.0),
                        align = json.oneOf("align", PLACES),
                        justify = json.oneOf("justify", PLACES + "between"),
                        route = json.route(),
                        children = json.getJSONArray("children").map { block(getJSONObject(it), depth + 1) },
                    )
                    "text" -> WidgetBlock.Text(
                        fillWidth,
                        fillHeight,
                        text = json.words("text"),
                        fontSize = json.number("fontSize", 1.0, 200.0),
                        fontWeight = json.oneOf("fontWeight", setOf("normal", "medium", "bold")),
                        align = json.oneOf("align", PLACES),
                        maxLines = if (json.has("maxLines")) json.number("maxLines", 1.0, 100.0).toInt() else null,
                        color = json.color("color"),
                    )
                    "image" -> {
                        check(++images <= MOST_IMAGES, "too many images")
                        val hasSize = json.has("width")
                        check(hasSize || (fillWidth && fillHeight), "an image without a size")
                        WidgetBlock.Image(
                            fillWidth,
                            fillHeight,
                            file = files.getOrNull(json.getInt("image")) ?: throw WidgetContentException("an image"),
                            size = if (hasSize) {
                                json.number("width", 1.0, 500.0) to json.number("height", 1.0, 500.0)
                            } else {
                                null
                            },
                            tint = json.color("tint"),
                            label = if (json.has("label")) json.words("label") else null,
                        )
                    }
                    "progress" -> WidgetBlock.Progress(
                        fillWidth,
                        fillHeight,
                        value = json.number("value", 0.0, 1.0),
                        color = json.color("color"),
                        label = if (json.has("label")) json.words("label") else null,
                    )
                    else -> throw WidgetContentException("a block's type")
                }
            }
        }

        private fun <T> JSONArray.map(read: JSONArray.(Int) -> T): List<T> = (0 until length()).map { read(it) }

        private fun JSONObject.number(name: String, least: Double, most: Double): Double =
            getDouble(name).also { check(it in least..most, name) }

        private fun JSONObject.words(name: String): String =
            getString(name).also { check(it.length <= MOST_CHARACTERS, name) }

        private fun JSONObject.oneOf(name: String, values: Set<String>): String =
            getString(name).also { check(it in values, name) }

        private fun JSONObject.route(): String? =
            if (has("route")) getString("route").also { check(isRoute(it), "a route") } else null

        private fun JSONObject.color(name: String): WidgetColor? {
            if (!has(name)) return null
            val pair = getJSONObject(name)
            return WidgetColor(argb(pair.getString("light")), argb(pair.getString("dark")))
        }

        /** `#RRGGBBAA` as Android's ARGB. */
        private fun argb(hex: String): Int {
            check(COLOR.matches(hex), "a color")
            val rgba = hex.substring(1).toLong(16)
            return ((rgba shr 8) or ((rgba and 0xff) shl 24)).toInt()
        }
    }
}

/** One of angular.json's `widgets`, as the generator writes them (AngularLynxWidgets.kt). */
internal class WidgetInfo(
    val id: String,
    /** The sizes it has, the first of which Android adds it at. */
    val sizes: List<String>,
    val showWhenLocked: Boolean,
    /** What Android tells about the widget, by which it knows it. */
    val provider: Class<out WidgetProvider>,
    /** The layout with the app's icon and the widget's name. */
    val placeholder: Int,
) {
    /**
     * The size to draw in a space of [width] by [height] dp, which the person
     * can stretch to anything. A size the widget doesn't have gives way to the
     * largest one it has that fits.
     */
    fun sizeFor(width: Float, height: Float): String {
        // Not measured yet.
        if (width <= 0 || height <= 0) return sizes.first()
        val fits = when {
            width < WIDE -> 1
            height < TALL -> 2
            else -> 3
        }
        val order = listOf("small", "medium", "large")
        return order.take(fits).lastOrNull { it in sizes } ?: order.first { it in sizes }
    }

    private companion object {
        /**
         * Between what the launchers give two and three cells across, and
         * three and four down, in dp.
         */
        const val WIDE = 200
        const val TALL = 280
    }
}
