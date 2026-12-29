package dev.angularlynx.shell

import android.view.Gravity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Which layouts a widget is drawn from, and what's set on them. RemoteViews
 * itself does nothing in a JVM test, so what WidgetDrawing makes of the plan
 * is only compiled here.
 */
class WidgetPlanTest {
    private val green = WidgetColor(0xFF16A34A.toInt(), 0x8022C55E.toInt())

    private fun text(
        fillWidth: Boolean = false,
        fillHeight: Boolean = false,
        align: String = "start",
        color: WidgetColor? = null,
    ) = WidgetBlock.Text(fillWidth, fillHeight, "Steps", 14.0, "normal", align, null, color)

    private fun box(
        isRow: Boolean,
        vararg children: WidgetBlock,
        spacing: Double = 0.0,
        padding: Double = 0.0,
        align: String = "start",
        justify: String = "start",
        route: String? = null,
    ) = WidgetBlock.Box(true, true, isRow, spacing, padding, align, justify, route, children.toList())

    private fun entry(content: WidgetBlock, background: WidgetColor? = null) =
        WidgetEntry(0, background, 16.0, null, content, emptyMap())

    private fun plan(
        content: WidgetBlock,
        size: String = "medium",
        night: Boolean = false,
        background: WidgetColor? = null,
    ) = WidgetPlan(size, night, 2f) { "${(it * 100).toInt()} %" }.parts(entry(content, background))

    /** The widget's content, inside its background and its padding. */
    private fun content(content: WidgetBlock, size: String = "medium", night: Boolean = false) =
        plan(content, size, night)[1].parts.single()

    @Test
    fun drawsTheContentOverTheBackground() {
        val (background, content) = plan(text(true, true), background = green)
        assertEquals(R.layout.angular_lynx_widget_background, background.layout)
        assertEquals(green.light, background.color)
        assertEquals(32 to 32, content.padding)
        assertEquals(R.layout.angular_lynx_widget_text_start, content.parts.single().layout)
        // Without one, the layout's own color follows the phone's mode.
        assertNull(plan(text(true, true)).first().color)
    }

    @Test
    fun givesEachBlockThePlaceTheRuntimeWorkedOut() {
        val blocks = arrayOf(text(), text(true, false), text(false, true), text(true, true))
        assertEquals(
            listOf(
                R.layout.angular_lynx_widget_in_column,
                R.layout.angular_lynx_widget_in_column_wide,
                R.layout.angular_lynx_widget_in_column_tall,
                R.layout.angular_lynx_widget_in_column_wide_tall,
            ),
            content(box(false, *blocks)).parts.map { it.layout },
        )
        assertEquals(
            listOf(
                R.layout.angular_lynx_widget_in_row,
                R.layout.angular_lynx_widget_in_row_wide,
                R.layout.angular_lynx_widget_in_row_tall,
                R.layout.angular_lynx_widget_in_row_wide_tall,
            ),
            content(box(true, *blocks)).parts.map { it.layout },
        )
    }

    @Test
    fun putsTheSpaceBetweenTheChildren() {
        val column = content(box(false, text(), text(), spacing = 8.0, padding = 4.0))
        assertEquals(R.layout.angular_lynx_widget_column, column.layout)
        assertEquals(8 to 8, column.padding)
        assertEquals(3, column.parts.size)
        assertEquals(R.layout.angular_lynx_widget_space, column.parts[1].layout)
        assertEquals(0 to 16, column.parts[1].padding)

        val row = content(box(true, text(), text(), spacing = 8.0, justify = "between"))
        assertEquals(R.layout.angular_lynx_widget_row, row.layout)
        assertNull(row.padding)
        assertEquals(16 to 0, row.parts[1].padding)
        assertEquals(R.layout.angular_lynx_widget_row_rest, row.parts[2].layout)
        assertEquals(4, row.parts.size)

        assertEquals(
            listOf(R.layout.angular_lynx_widget_in_column, R.layout.angular_lynx_widget_column_rest),
            content(box(false, text(), text(), justify = "between")).parts.map { it.layout }.take(2),
        )
    }

    @Test
    fun alignsInThePhonesReadingDirection() {
        assertEquals(Gravity.START or Gravity.TOP, content(box(false)).gravity)
        assertEquals(
            Gravity.END or Gravity.CENTER_VERTICAL,
            content(box(false, align = "end", justify = "center")).gravity,
        )
        assertEquals(
            Gravity.CENTER_HORIZONTAL or Gravity.BOTTOM,
            content(box(true, align = "end", justify = "center")).gravity,
        )
        assertEquals(R.layout.angular_lynx_widget_text_center, content(text(true, true, "center")).layout)
        assertEquals(R.layout.angular_lynx_widget_text_end, content(text(true, true, "end")).layout)
    }

    @Test
    fun tellsAScreenReaderWhatTheAppSays() {
        val file = "a.png"
        val label = WidgetBlock.Image(true, true, file, null, null, "A map")
        assertEquals(R.layout.angular_lynx_widget_image, content(label).layout)
        assertEquals("A map", content(label).description)
        // One without a label is decoration.
        assertEquals(R.layout.angular_lynx_widget_decoration, content(label.copy(label = null)).layout)

        val progress = WidgetBlock.Progress(true, true, 0.62, null, "Steps")
        assertEquals("Steps, 62 %", content(progress).description)
        assertEquals("62 %", content(progress.copy(label = null)).description)
        assertEquals(6200, content(progress).level)
    }

    @Test
    fun cropsAnImageToItsSizeInPixels() {
        val image = WidgetBlock.Image(false, false, "a.png", 24.0 to 0.1, green, null)
        val slot = content(image)
        // It doesn't fill the widget it's all of.
        assertEquals(R.layout.angular_lynx_widget_in_column, slot.layout)
        assertEquals(48 to 1, slot.parts.single().pixels)
        assertEquals(green.light, slot.parts.single().color)
        assertNull(content(image.copy(fillWidth = true, fillHeight = true, size = null)).pixels)
    }

    @Test
    fun hasOneTapTargetInASmallWidget() {
        val row = box(true, route = "/walks")
        assertEquals("/walks", content(row).route)
        assertEquals("/walks", content(row, "large").route)
        assertNull(content(row, "small").route)
    }

    @Test
    fun drawsBothModesOnlyWhenTheyDiffer() {
        val same = WidgetColor(green.light, green.light)
        fun hasTheme(content: WidgetBlock, background: WidgetColor? = null) =
            WidgetPlan.hasTheme(entry(content, background), "medium")
        assertFalse(hasTheme(box(false, text(), text(color = same)), same))
        assertTrue(hasTheme(text(), green))
        assertTrue(hasTheme(box(false, box(true, text(color = green)))))
        assertTrue(hasTheme(WidgetBlock.Progress(true, true, 0.0, green, null)))
        assertTrue(hasTheme(WidgetBlock.Image(true, true, "a.png", null, green, null)))
        assertEquals(green.dark, content(text(true, true, color = green), night = true).color)
    }

    @Test
    fun readsNoImageWithoutASizeOrWithTooManyPixels() {
        assertTrue(hasReadableSize(10_000, 10_000))
        assertFalse(hasReadableSize(10_001, 10_000))
        // More than an Int holds.
        assertFalse(hasReadableSize(70_000, 70_000))
        assertFalse(hasReadableSize(-1, -1))
    }

    @Test
    fun scalesAnImageToCoverItsBoxAndNoLarger() {
        assertEquals(0.5, scaleToCover(200, 100, 50, 50), 0.0)
        // Never up.
        assertEquals(1.0, scaleToCover(10, 10, 50, 50), 0.0)
        // A panorama covers its box less sharply rather than filling the memory.
        val scale = scaleToCover(10_000, 1_000, 300, 300)
        assertTrue(scale < 0.3)
        assertEquals(2.0 * 300 * 300, 10_000 * scale * 1_000 * scale, 1.0)
    }
}
