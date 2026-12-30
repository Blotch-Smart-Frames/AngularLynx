package dev.angularlynx.shell

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.appwidget.AppWidgetProviderInfo
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.util.Log
import android.util.SizeF
import android.widget.RemoteViews
import com.lynx.jsbridge.LynxMethod
import com.lynx.jsbridge.LynxModule
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import kotlin.math.ceil
import kotlin.math.sqrt

/**
 * The native module behind the runtime's `LynxWidgets`, which calls it as
 * `NativeModules.AngularLynxWidgets`. iOS's shell has one of the same name.
 *
 * A widget is an app widget (AppWidgetProvider), which the launcher draws
 * from what the app sends it, without running the app's Angular code. The
 * module keeps what `show` was given (WidgetStore), so the widget can be drawn
 * when there's no Angular app to ask: once the person adds it, after a
 * restart, and when a version for later is due.
 *
 * - `show({ id, view, files }, callback)` saves the view, as the JSON the
 *   runtime made of it, with its images as `{ base64, width, height }`, and
 *   draws it in each place the person has the widget.
 * - `clear({ id? }, callback)` deletes what one widget shows, or all of them.
 * - `placed(callback)` answers `{ placed }`, with an `{ id, size }` for each
 *   widget on the Home Screen.
 *
 * Each calls back once, with `{ error, message? }` when it couldn't.
 *
 * Only an app whose angular.json lists `widgets` has the module, the receivers
 * and the layouts: the generator leaves them out of the others.
 */
class WidgetsModule(context: Context, param: Any?) : LynxModule(context, param) {
    private val app: Context = context.applicationContext

    @LynxMethod
    fun show(request: ReadableMap, callback: Callback) {
        val id = request.getString("id")
        val view = request.getString("view")
        val files = request.getArray("files")
        val images = (0 until files.size()).map { index ->
            val file = files.getMap(index)
            Triple(file.getString("base64"), file.getDouble("width"), file.getDouble("height"))
        }
        answer(callback) {
            val info = Widgets.named(id) ?: return@answer error("unknown-widget")
            val density = app.resources.displayMetrics.density
            val saved = images.mapIndexed { index, (base64, width, height) ->
                WidgetBitmaps.save(
                    Base64.decode(base64, Base64.DEFAULT),
                    ceil(width * density).toInt(),
                    ceil(height * density).toInt(),
                ) ?: return@answer error("invalid-image").apply { putInt("file", index) }
            }
            Widgets.store(app).write(info.id, view, saved)
            if (Widgets.draw(app, info)) JavaOnlyMap() else error("failed", "The phone couldn't draw the widget.")
        }
    }

    @LynxMethod
    fun clear(request: ReadableMap, callback: Callback) {
        val id = if (request.hasKey("id")) request.getString("id") else null
        answer(callback) {
            val infos = if (id == null) {
                AngularLynxWidgets.all
            } else {
                listOf(Widgets.named(id) ?: return@answer error("unknown-widget"))
            }
            for (info in infos) {
                Widgets.store(app).clear(info.id)
                Widgets.draw(app, info)
            }
            JavaOnlyMap()
        }
    }

    @LynxMethod
    fun placed(callback: Callback) {
        answer(callback) {
            val placed = JavaOnlyArray()
            for ((id, size) in Widgets.placed(app)) {
                placed.pushMap(JavaOnlyMap.from(mapOf("id" to id, "size" to size)))
            }
            JavaOnlyMap.from(mapOf("placed" to placed))
        }
    }

    /** Off the thread Lynx calls modules on, and after what the receivers are drawing. */
    private fun answer(callback: Callback, work: () -> JavaOnlyMap) {
        Widgets.run {
            callback.invoke(
                try {
                    work()
                } catch (_: IOException) {
                    error("failed", "The widget couldn't be saved. The phone may be out of space.")
                } catch (failure: Exception) {
                    Widgets.log(failure)
                    error("failed")
                },
            )
        }
    }

    private fun error(code: String, message: String? = null) =
        JavaOnlyMap.from(listOfNotNull("error" to code, message?.let { "message" to it }).toMap())

    companion object {
        const val NAME = "AngularLynxWidgets"
    }
}

/** Draws the app's widgets where the person has them, from what WidgetStore keeps. */
internal object Widgets {
    /** The route a tap carries. */
    private const val EXTRA_ROUTE = "angularLynxWidgetRoute"

    /**
     * How long Android may wait with a version for later. A shorter window
     * counts as an exact alarm, which needs a permission.
     */
    private const val WINDOW_MS = 10 * 60_000L

    /** Android sends no more sizes than a RemoteViews takes. */
    private const val MOST_SIZES = 16

    /** One thread for the files, the images and the order of the updates. */
    private val worker = Executors.newSingleThreadExecutor()

    fun run(work: () -> Unit) = worker.execute(work)

    fun named(id: String): WidgetInfo? = AngularLynxWidgets.all.find { it.id == id }

    fun store(context: Context) = WidgetStore(File(context.noBackupFilesDir, "angular-lynx-widgets"))

    /** Only the kind of error: its message may have what the widget shows. */
    fun log(error: Throwable) {
        Log.e("AngularLynx", "A widget couldn't be drawn: ${error.javaClass.simpleName}")
    }

    /**
     * Draws the version of the widget that's due, wherever the person has it,
     * and has Android call again when the next one is. Returns whether it could:
     * if not, the widget shows the app's icon and its name.
     */
    fun draw(context: Context, info: WidgetInfo): Boolean {
        // Null on a device without widgets, such as a TV.
        val manager = context.getSystemService(AppWidgetManager::class.java) ?: return true
        val ids = manager.getAppWidgetIds(ComponentName(context, info.provider))
        val now = System.currentTimeMillis()
        val content = if (ids.isEmpty()) null else store(context).read(info.id)
        schedule(context, info, content?.nextAfter(now))
        val entry = content?.entryAt(now)
        var isDrawn = true
        for (id in ids) {
            val options = manager.getAppWidgetOptions(id)
            try {
                manager.updateAppWidget(id, views(context, info, entry, options))
            } catch (error: Exception) {
                // An image's file that isn't there, or an update Android refuses.
                log(error)
                isDrawn = false
                manager.updateAppWidget(id, drawing(context, info).placeholder())
            }
        }
        return isDrawn
    }

    /** Each widget on the Home Screen, with its size in portrait. */
    fun placed(context: Context): List<Pair<String, String>> {
        val manager = context.getSystemService(AppWidgetManager::class.java) ?: return emptyList()
        return AngularLynxWidgets.all.flatMap { info ->
            manager.getAppWidgetIds(ComponentName(context, info.provider)).map { id ->
                info.id to portrait(info, manager.getAppWidgetOptions(id))
            }
        }
    }

    /** What a tap opens: the app where it was, or at [route]. */
    fun tap(context: Context, route: String?): PendingIntent =
        PendingIntent.getActivity(
            context,
            0,
            intent(context, route),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    /**
     * A route is an extra of an intent of the app's own ([PrivateStart]), not a
     * link, so LynxLinking doesn't hear of an address the app never declared.
     */
    private fun intent(context: Context, route: String?): Intent {
        val parts = WidgetTapParts.of(route)
        val intent = if (parts.isPrivate) PrivateStart.intent(context) else Intent(context, MainActivity::class.java)
        parts.action?.let { intent.setAction(it) }
        parts.category?.let { intent.addCategory(it) }
        parts.data?.let { (scheme, rest) -> intent.setData(Uri.fromParts(scheme, rest, null)) }
        route?.let { intent.putExtra(EXTRA_ROUTE, it) }
        return intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    /**
     * The route of the widget whose tap [intent] is, or null when it's a tap on
     * something else. MainActivity asks only about an intent that
     * [PrivateStart] sent.
     */
    fun route(intent: Intent): String? =
        intent.getStringExtra(EXTRA_ROUTE)?.takeIf(WidgetContent::isRoute)

    private fun views(context: Context, info: WidgetInfo, entry: WidgetEntry?, options: Bundle): RemoteViews {
        val isLocked = options.getInt(AppWidgetManager.OPTION_APPWIDGET_HOST_CATEGORY) ==
            AppWidgetProviderInfo.WIDGET_CATEGORY_KEYGUARD
        if (entry == null || (isLocked && !info.showWhenLocked)) return drawing(context, info).placeholder()

        val metrics = context.resources.displayMetrics
        val most = 6L * metrics.widthPixels * metrics.heightPixels
        val bitmaps = WidgetBitmaps(store(context).folder(info.id), metrics.densityDpi)
        val views = sized(info, options, entry, WidgetDrawing(context, info, bitmaps))
        if (bitmaps.bytes <= most) return views
        // Under the limit rather than at it, as the sizes are rounded.
        val scale = sqrt(most * 0.9 / bitmaps.bytes)
        val smaller = WidgetBitmaps(store(context).folder(info.id), metrics.densityDpi, scale)
        return sized(info, options, entry, WidgetDrawing(context, info, smaller))
    }

    /**
     * The widget in each size the launcher may show it at, such as in portrait
     * and in landscape, which it picks from.
     */
    private fun sized(info: WidgetInfo, options: Bundle, entry: WidgetEntry, drawing: WidgetDrawing): RemoteViews {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            @Suppress("DEPRECATION")
            val spaces = options.getParcelableArrayList<SizeF>(AppWidgetManager.OPTION_APPWIDGET_SIZES)
                .orEmpty()
                .distinct()
                .take(MOST_SIZES)
                .associateWith { info.sizeFor(it.width, it.height) }
            if (spaces.isNotEmpty()) {
                return spaces.values.distinct().singleOrNull()?.let { drawing.draw(entry, it) }
                    ?: RemoteViews(spaces.mapValues { (_, size) -> drawing.draw(entry, size) })
            }
        }
        val portrait = portrait(info, options)
        val landscape = info.sizeFor(
            options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH).toFloat(),
            options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT).toFloat(),
        )
        if (portrait == landscape) return drawing.draw(entry, portrait)
        return RemoteViews(drawing.draw(entry, landscape), drawing.draw(entry, portrait))
    }

    private fun portrait(info: WidgetInfo, options: Bundle): String = info.sizeFor(
        options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH).toFloat(),
        options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT).toFloat(),
    )

    private fun drawing(context: Context, info: WidgetInfo) =
        WidgetDrawing(context, info, WidgetBitmaps(store(context).folder(info.id), 0))

    /** Android forgets the alarm as the phone restarts, and then has the widgets drawn again. */
    private fun schedule(context: Context, info: WidgetInfo, at: Long?) {
        val alarms = context.getSystemService(AlarmManager::class.java)
        val intent = PendingIntent.getBroadcast(
            context,
            0,
            Intent(context, info.provider).setAction(WidgetProvider.ACTION_NEXT),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        if (at == null) {
            alarms.cancel(intent)
        } else {
            // Without waking the phone: nobody sees the widget while it's asleep.
            alarms.setWindow(AlarmManager.RTC, at, WINDOW_MS, intent)
        }
    }
}

/**
 * What Android tells the intents of two taps apart by (`Intent.filterEquals`).
 * It also reads their type, package and identifier, which a tap's never have,
 * but not their extras. Two that are the same here share a PendingIntent, and
 * so the route that was drawn last.
 */
internal data class WidgetTapParts(
    /** The component: MainActivity by its private name, or by its own. */
    val isPrivate: Boolean,
    val action: String? = null,
    val category: String? = null,
    /** The address, by its scheme and the rest. Nothing reads it: it's there to be different. */
    val data: Pair<String, String>? = null,
) {
    companion object {
        fun of(route: String?): WidgetTapParts =
            if (route == null) {
                // As the launcher starts the app, which brings the open one to the front.
                WidgetTapParts(isPrivate = false, action = Intent.ACTION_MAIN, category = Intent.CATEGORY_LAUNCHER)
            } else {
                WidgetTapParts(isPrivate = true, data = "angularlynx-widget" to route)
            }
    }
}

/**
 * What Android tells about one of the widgets: that the person added it,
 * stretched it or took it away, or that the phone restarted. Each widget has
 * a class of its own, which is how Android tells them apart; the generator
 * writes them (AngularLynxWidgets.kt).
 */
internal abstract class WidgetProvider(private val id: String) : AppWidgetProvider() {
    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        // The next version is due.
        if (intent.action == ACTION_NEXT) draw(context)
    }

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = draw(context)

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) =
        draw(context)

    // The last one is gone: nothing is due any more.
    override fun onDisabled(context: Context) = draw(context)

    private fun draw(context: Context) {
        val info = Widgets.named(id) ?: return
        // The images take longer to read than a receiver has on the main thread.
        val pending: PendingResult? = goAsync()
        Widgets.run {
            try {
                Widgets.draw(context.applicationContext, info)
            } catch (error: Exception) {
                Widgets.log(error)
            } finally {
                pending?.finish()
            }
        }
    }

    companion object {
        const val ACTION_NEXT = "dev.angularlynx.shell.NEXT_WIDGET_VERSION"
    }
}
