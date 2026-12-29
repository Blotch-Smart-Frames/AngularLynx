package dev.angularlynx.shell

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.text.SpannableString
import android.text.Spanned
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.util.TypedValue
import android.view.Gravity
import android.widget.RemoteViews
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * One layout of a widget, and what to set on it. A widget is drawn in the
 * launcher's process from RemoteViews, which takes layouts from the app's
 * resources and a few calls on their views. What's drawn is worked out as
 * these first ([WidgetPlan]), which the shell's unit tests can read.
 */
internal data class WidgetPart(
    /** The layout, from R.layout. */
    val layout: Int,
    /** What goes in its `angular_lynx_widget_parts`. */
    val parts: List<WidgetPart> = emptyList(),
    /** Its padding, in pixels, across and down. */
    val padding: Pair<Int, Int>? = null,
    /** Where the parts are, for a column or a row. */
    val gravity: Int? = null,
    /** The color of its text, or that its image is drawn in. */
    val color: Int? = null,
    val text: WidgetBlock.Text? = null,
    /** An image's file. */
    val image: String? = null,
    /** The size the image is cropped to, in pixels, or null for one that fills its place. */
    val pixels: Pair<Int, Int>? = null,
    /** How much of a progress bar is full, out of 10,000. */
    val level: Int? = null,
    /** What a screen reader says for it. */
    val description: String? = null,
    /** Where a tap on it goes. */
    val route: String? = null,
)

/**
 * Works out the layouts for a version of a widget in one size, for light or
 * dark mode. The layouts come in one file for each way a block can fill its
 * parent, as a widget's code can't set that before Android 12.
 */
internal class WidgetPlan(
    private val size: String,
    private val night: Boolean,
    /** Pixels in a dp. */
    private val density: Float,
    /** A value from 0 to 1 as the phone's language writes a percentage. */
    private val percent: (Double) -> String,
) {
    /** The widget's own parts: its background, and its content over it. */
    fun parts(entry: WidgetEntry): List<WidgetPart> {
        val block = entry.block(size)
        val padding = px(entry.padding)
        // An image with a size of its own doesn't fill the widget.
        val content = if (block.fillWidth) part(block) else slot(block, isRow = false)
        return listOf(
            WidgetPart(R.layout.angular_lynx_widget_background, color = entry.background?.of(night)),
            WidgetPart(R.layout.angular_lynx_widget_padded, listOf(content), padding = padding to padding),
        )
    }

    /** The place of a block in a column or row, with the block in it. */
    private fun slot(block: WidgetBlock, isRow: Boolean): WidgetPart {
        val layout = if (isRow) {
            when {
                block.fillWidth && block.fillHeight -> R.layout.angular_lynx_widget_in_row_wide_tall
                block.fillWidth -> R.layout.angular_lynx_widget_in_row_wide
                block.fillHeight -> R.layout.angular_lynx_widget_in_row_tall
                else -> R.layout.angular_lynx_widget_in_row
            }
        } else {
            when {
                block.fillWidth && block.fillHeight -> R.layout.angular_lynx_widget_in_column_wide_tall
                block.fillWidth -> R.layout.angular_lynx_widget_in_column_wide
                block.fillHeight -> R.layout.angular_lynx_widget_in_column_tall
                else -> R.layout.angular_lynx_widget_in_column
            }
        }
        return WidgetPart(layout, listOf(part(block)))
    }

    private fun part(block: WidgetBlock): WidgetPart = when (block) {
        is WidgetBlock.Box -> box(block)
        is WidgetBlock.Text -> WidgetPart(
            when (block.align) {
                "center" -> R.layout.angular_lynx_widget_text_center
                "end" -> R.layout.angular_lynx_widget_text_end
                else -> R.layout.angular_lynx_widget_text_start
            },
            color = block.color?.of(night),
            text = block,
        )
        is WidgetBlock.Image -> WidgetPart(
            if (block.label == null) R.layout.angular_lynx_widget_decoration else R.layout.angular_lynx_widget_image,
            color = block.tint?.of(night),
            image = block.file,
            pixels = block.size?.let { (width, height) -> max(1, px(width)) to max(1, px(height)) },
            description = block.label,
        )
        is WidgetBlock.Progress -> WidgetPart(
            R.layout.angular_lynx_widget_progress,
            color = block.color?.of(night),
            level = (block.value * 10_000).roundToInt(),
            description = listOfNotNull(block.label, percent(block.value)).joinToString(", "),
        )
    }

    private fun box(box: WidgetBlock.Box): WidgetPart {
        val spacing = px(box.spacing)
        val space = WidgetPart(
            R.layout.angular_lynx_widget_space,
            padding = if (box.isRow) spacing to 0 else 0 to spacing,
        )
        val rest = WidgetPart(
            if (box.isRow) R.layout.angular_lynx_widget_row_rest else R.layout.angular_lynx_widget_column_rest,
        )
        val parts = box.children.flatMapIndexed { index, child ->
            val between = listOfNotNull(
                space.takeIf { index > 0 && spacing > 0 },
                rest.takeIf { index > 0 && box.justify == "between" },
            )
            between + slot(child, box.isRow)
        }
        val padding = px(box.padding)
        val (across, down) = if (box.isRow) box.justify to box.align else box.align to box.justify
        return WidgetPart(
            if (box.isRow) R.layout.angular_lynx_widget_row else R.layout.angular_lynx_widget_column,
            parts,
            padding = (padding to padding).takeIf { padding > 0 },
            gravity = when (across) {
                "center" -> Gravity.CENTER_HORIZONTAL
                "end" -> Gravity.END
                else -> Gravity.START
            } or when (down) {
                "center" -> Gravity.CENTER_VERTICAL
                "end" -> Gravity.BOTTOM
                else -> Gravity.TOP
            },
            // A small widget has one place to tap on iOS, and so here.
            route = box.route.takeIf { size != "small" },
        )
    }

    private fun px(dp: Double): Int = (dp * density).roundToInt()

    companion object {
        /** Whether a version looks different in dark mode, so both are drawn. */
        fun hasTheme(entry: WidgetEntry, size: String): Boolean =
            differs(entry.background) || hasTheme(entry.block(size))

        private fun hasTheme(block: WidgetBlock): Boolean = when (block) {
            is WidgetBlock.Box -> block.children.any(::hasTheme)
            is WidgetBlock.Text -> differs(block.color)
            is WidgetBlock.Image -> differs(block.tint)
            is WidgetBlock.Progress -> differs(block.color)
        }

        private fun differs(color: WidgetColor?) = color != null && color.light != color.dark
    }
}

/**
 * The most pixels an image of the app's may have, as on iOS. A small file may
 * ask for far more memory than the phone has.
 */
private const val MOST_PIXELS = 100_000_000

/** Whether an image has a size to decode: Android gives -1 for a file that isn't one. */
internal fun hasReadableSize(width: Int, height: Int): Boolean =
    width > 0 && height > 0 && width.toLong() * height <= MOST_PIXELS

/**
 * How much to scale an image of [width] by [height] pixels for a box of
 * [boxWidth] by [boxHeight]: enough to cover the box, and never larger than it
 * is. One much longer than the box, such as a panorama, is kept to twice the
 * box's pixels, so no image takes more memory than the widget has for it.
 */
internal fun scaleToCover(width: Int, height: Int, boxWidth: Int, boxHeight: Int): Double {
    val cover = max(boxWidth.toDouble() / width, boxHeight.toDouble() / height)
    val most = sqrt(2.0 * boxWidth * boxHeight / (width.toDouble() * height))
    return min(1.0, min(cover, most))
}

/** Makes a widget's RemoteViews. */
internal class WidgetDrawing(
    private val context: Context,
    private val info: WidgetInfo,
    private val bitmaps: WidgetBitmaps,
) {
    private val percents = java.text.NumberFormat.getPercentInstance()

    /** What the widget shows in [size]. */
    fun draw(entry: WidgetEntry, size: String): RemoteViews {
        val views: RemoteViews
        if (WidgetPlan.hasTheme(entry, size)) {
            views = RemoteViews(context.packageName, R.layout.angular_lynx_widget_themed)
            views.fill(R.id.angular_lynx_widget_light, plan(size, night = false).parts(entry))
            views.fill(R.id.angular_lynx_widget_dark, plan(size, night = true).parts(entry))
        } else {
            views = RemoteViews(context.packageName, R.layout.angular_lynx_widget)
            views.fill(android.R.id.background, plan(size, night = false).parts(entry))
        }
        views.setOnClickPendingIntent(android.R.id.background, Widgets.tap(context, entry.route))
        return views
    }

    /**
     * The app's icon and the widget's name: before the app fills it, when what
     * it was filled with can't be read, and while the phone is locked.
     */
    fun placeholder(): RemoteViews =
        RemoteViews(context.packageName, info.placeholder).apply {
            setOnClickPendingIntent(android.R.id.background, Widgets.tap(context, null))
        }

    private fun plan(size: String, night: Boolean) =
        WidgetPlan(size, night, context.resources.displayMetrics.density) { percents.format(it) }

    /** The launcher may draw this over the widget's last version, whose parts are still there. */
    private fun RemoteViews.fill(id: Int, parts: List<WidgetPart>) {
        removeAllViews(id)
        for (part in parts) addView(id, views(part))
    }

    private fun views(part: WidgetPart): RemoteViews {
        val views = RemoteViews(context.packageName, part.layout)
        val box = R.id.angular_lynx_widget_parts
        part.padding?.let { (across, down) -> views.setViewPadding(box, across, down, across, down) }
        part.gravity?.let { views.setInt(box, "setGravity", it) }
        part.text?.let { views.setText(it, part.color) }
        part.image?.let { file ->
            val bitmap = part.pixels?.let { (width, height) -> bitmaps.cropped(file, width, height) }
                ?: bitmaps.whole(file)
            views.setImageViewBitmap(R.id.angular_lynx_widget_image, bitmap)
        }
        part.level?.let { views.setInt(R.id.angular_lynx_widget_image, "setImageLevel", it) }
        if (part.text == null) {
            part.color?.let {
                views.setColor(R.id.angular_lynx_widget_image, it)
                if (part.level != null) views.setColor(R.id.angular_lynx_widget_track, it)
            }
        }
        part.description?.let {
            views.setContentDescription(if (part.image == null) box else R.id.angular_lynx_widget_image, it)
        }
        part.route?.let { views.setOnClickPendingIntent(box, Widgets.tap(context, it)) }
        for (inner in part.parts) views.addView(box, views(inner))
        return views
    }

    private fun RemoteViews.setText(block: WidgetBlock.Text, color: Int?) {
        val id = R.id.angular_lynx_widget_text
        // The weight is on the text itself: a view's can't be set.
        val span = when (block.fontWeight) {
            "bold" -> StyleSpan(Typeface.BOLD)
            "medium" -> TypefaceSpan("sans-serif-medium")
            else -> null
        }
        setTextViewText(
            id,
            if (span == null) {
                block.text
            } else {
                SpannableString(block.text).apply { setSpan(span, 0, length, Spanned.SPAN_INCLUSIVE_INCLUSIVE) }
            },
        )
        setTextViewTextSize(id, TypedValue.COMPLEX_UNIT_SP, block.fontSize.toFloat())
        block.maxLines?.let { setInt(id, "setMaxLines", it) }
        color?.let { setTextColor(id, it) }
    }

    /** Draws what's in the image in one color, which may let through what's behind it. */
    private fun RemoteViews.setColor(id: Int, color: Int) {
        setInt(id, "setColorFilter", color or 0xFF000000.toInt())
        setInt(id, "setImageAlpha", Color.alpha(color))
    }
}
