package dev.angularlynx.shell

import android.Manifest
import android.app.Activity
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.provider.CalendarContract
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.react.bridge.ReadableType
import com.lynx.tasm.behavior.LynxContext
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone

// The calendar provider's column names.
// cspell:words DTSTART DTEND

/**
 * The native module behind the runtime's `LynxCalendar`, which calls it as
 * `NativeModules.AngularLynxCalendar` (from the background thread, where
 * NativeModules lives). MainActivity registers it with its [Host] as the
 * param, which opens the calendar app.
 *
 * `addEvent` sends `ACTION_INSERT` on `CalendarContract.Events`, filled in
 * with the app's event, so the person's calendar app opens its own editor
 * and saves the event itself: the app needs no calendar permission. It calls
 * back once, when the person comes back, with `{ result: "saved" }` if the
 * calendar app answered `RESULT_OK` and `{ result: "unknown" }` otherwise.
 * Calendar apps aren't asked to answer, and Google Calendar answers
 * `RESULT_CANCELED` whether or not the event was saved, so anything but
 * `RESULT_OK` says nothing. With no calendar app on the phone it calls back
 * `{ error: "unavailable" }`.
 *
 * With angular.json's `permissions.calendar` or
 * `permissions.calendarWriteOnly`, it reaches the person's calendars through
 * the calendar provider (`CalendarContract`) too, once they allow it, asking
 * through MainActivity's [PermissionHost], which the [Host] param also is:
 * - `permission` answers `{ permission }` without asking: `full` or
 *   `writeOnly` (what the app may do once the person allows the calendar),
 *   `denied` (the person refused when this module asked) or `undetermined`.
 *   Android can't tell an app whether a permission it doesn't hold was ever
 *   asked for, so until this module has asked, it's `undetermined`.
 * - `requestPermission` takes `{ access }`, asks if the app doesn't have the
 *   calendar, and answers `{ permission }`.
 * - `calendars` asks if it needs to, and answers `{ permission, calendars }`,
 *   each visible one as `{ id, title, account?, color? }`.
 * - `events` takes `{ start, end, calendars? }`, with the times in
 *   milliseconds and the ids of the calendars to read (every visible one
 *   without it), asks if it needs to, and answers `{ permission, events }`,
 *   each occurrence of their events as `{ id, title, start, end, allDay,
 *   location?, notes?, calendarId }`.
 * - `saveEvent` takes an event as `addEvent` does, asks if it needs to,
 *   saves it in the first visible calendar the person can write to, a
 *   primary one first, and answers
 *   `{ permission, id }`.
 * Each answers `{ error, message }` instead when it can't:
 * `permission-denied`, `unavailable` or `failed`.
 *
 * Android has one prompt for the whole calendar, and the provider lets only
 * an app that reads it find a calendar to save into, so both permissions
 * declare `READ_CALENDAR` and `WRITE_CALENDAR`, and ask for both. Write-only
 * access is what the app does with them: an app with only
 * `calendarWriteOnly` has no `calendars` or `events` method, and reports
 * `writeOnly`.
 *
 * That code is between `// angular-lynx:calendar-access` markers, and the
 * part that reads events between `calendar-full` ones, which the generator
 * takes out of an app without the permission. Without them, the runtime
 * finds no method and answers `unavailable` or `unsupported` itself.
 *
 * The generator leaves this file and the lines in MainActivity that register
 * it out of an app whose angular.json doesn't set `calendar`.
 */
class CalendarModule(context: LynxContext, param: Any?) : LynxContextModule(context, param) {
    /** Opens the calendar app's editor from the activity. */
    interface Host {
        /**
         * Starts [intent] for a result and calls [done] once, on the main
         * thread, with the activity's result code. Returns false, without
         * starting it, while an editor is already open. Throws
         * `ActivityNotFoundException` when no app takes the intent. Must be
         * called on the main thread.
         */
        fun openCalendarEditor(intent: Intent, done: (Int) -> Unit): Boolean
    }

    // None in a page without an activity (BackgroundRefresh), which can't
    // open the editor.
    private val host = param as? Host
    private val main = Handler(Looper.getMainLooper())

    // angular-lynx:calendar-access
    private val appContext: Context = context.applicationContext

    // Every field below is read and written on this one thread, which the
    // methods (called from Lynx's JavaScript thread) and the prompt's answer
    // post to, so nothing needs a lock. The provider's reads and writes run
    // here too, off the UI.
    private val thread = HandlerThread(TAG).apply { start() }
    private val handler = Handler(thread.looper)

    // Whether the app reads events (angular.json's permissions.calendar), or
    // only saves them: the generator takes the line that sets it out of an
    // app with only calendarWriteOnly.
    private var readsEvents = false

    // Whether the person refused when this module asked.
    private var refused = false

    // Set once Lynx lets the module go (a reload), so a prompt posted to the
    // UI thread before then isn't opened after (PermissionPrompt); the calls
    // waiting are answered then.
    @Volatile private var closed = false

    // The prompt for the calendar, which a second call joins while it's
    // open instead of opening another. Each call waiting gets null once the
    // person has answered, or the error to answer with.
    private val prompt = PermissionPrompt<JavaOnlyMap?>(
        names = CALENDAR_PERMISSIONS,
        host = { host as? PermissionHost },
        post = { handler.post(it) },
        postMain = { main.post(it) },
        closed = { closed },
    ) { ended ->
        when (ended) {
            // No host can't ask, which is as good as refused.
            is PermissionPrompt.Ended.Answered, PermissionPrompt.Ended.NoHost -> {
                refused = !granted()
                null
            }
            PermissionPrompt.Ended.Busy -> error(FAILED, "Another permission prompt is already open.")
            PermissionPrompt.Ended.Closed -> error(FAILED, "The page closed before the person answered.")
        }
    }

    init {
        // angular-lynx:calendar-full
        readsEvents = true
        // /angular-lynx:calendar-full
    }

    override fun destroy() {
        closed = true
        handler.post {
            prompt.cancel(error(FAILED, "The page closed before the person answered."))
            // angular-lynx:calendar-full
            watches.clear()
            // /angular-lynx:calendar-full
            thread.quitSafely()
        }
        super.destroy()
    }

    @LynxMethod
    fun permission(callback: Callback) {
        handler.post { callback.invoke(permissionAnswer()) }
    }

    /** Asks for the calendar if the app doesn't have it, whatever `{ access }`. */
    @LynxMethod
    fun requestPermission(options: ReadableMap?, callback: Callback) {
        // On Android both accesses ask for the same permissions; an app that
        // only saves events can't ask for more (see the class's comment).
        val access = options?.text("access") ?: "full"
        handler.post {
            if (access == "full" && !readsEvents) {
                callback.invoke(error("unavailable", "Full calendar access needs angular.json's permissions.calendar."))
                return@post
            }
            whenAnswered { problem -> callback.invoke(problem ?: permissionAnswer()) }
        }
    }

    /**
     * Saves [event] in the first visible calendar the person can write to,
     * a primary one first.
     */
    @LynxMethod
    fun saveEvent(event: ReadableMap, callback: Callback) {
        val title = event.text("title")
        val start = event.time("start")
        val end = event.time("end")
        if (title == null || start == null || end == null) {
            callback.invoke(error(FAILED, "The event needs a title, a start and an end."))
            return
        }
        val allDay = event.flag("allDay")
        val location = event.text("location")
        val notes = event.text("notes")
        handler.post {
            whenAnswered { problem ->
                if (problem != null) return@whenAnswered callback.invoke(problem)
                if (!granted()) return@whenAnswered callback.invoke(refusal())
                callback.invoke(
                    try {
                        val calendar = writableCalendar()
                        if (calendar == null) {
                            error(FAILED, "There's no calendar to save the event in.")
                        } else {
                            val values = ContentValues().apply {
                                put(CalendarContract.Events.CALENDAR_ID, calendar)
                                put(CalendarContract.Events.TITLE, title)
                                // The provider keeps an all-day event's days as
                                // UTC midnights, the end the midnight after the
                                // last day, in UTC, as the editor's are.
                                put(CalendarContract.Events.DTSTART, if (allDay) utcMidnightOfDay(start) else start)
                                put(CalendarContract.Events.DTEND, if (allDay) utcMidnightOfDay(end, 1) else end)
                                put(CalendarContract.Events.ALL_DAY, if (allDay) 1 else 0)
                                put(
                                    CalendarContract.Events.EVENT_TIMEZONE,
                                    if (allDay) "UTC" else TimeZone.getDefault().id,
                                )
                                location?.let { put(CalendarContract.Events.EVENT_LOCATION, it) }
                                notes?.let { put(CalendarContract.Events.DESCRIPTION, it) }
                            }
                            val saved = appContext.contentResolver.insert(CalendarContract.Events.CONTENT_URI, values)
                            if (saved == null) {
                                error(FAILED, "The calendar didn't save the event.")
                            } else {
                                permissionAnswer().apply { putString("id", ContentUris.parseId(saved).toString()) }
                            }
                        }
                    } catch (failure: RuntimeException) {
                        // A SecurityException for a permission taken back
                        // meanwhile, or the provider going away.
                        error(FAILED, failure.message ?: "The calendar didn't save the event.")
                    },
                )
            }
        }
    }

    /**
     * The first calendar the calendar app shows that the person can add
     * events to: a primary one first, then the one with the lowest id. The
     * provider has no default calendar to read.
     */
    private fun writableCalendar(): Long? =
        appContext.contentResolver.query(
            CalendarContract.Calendars.CONTENT_URI,
            arrayOf(CalendarContract.Calendars._ID),
            "${CalendarContract.Calendars.VISIBLE} = 1 AND " +
                "${CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL} >= ${CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR}",
            null,
            "${CalendarContract.Calendars.IS_PRIMARY} DESC, ${CalendarContract.Calendars._ID} ASC",
        )?.use { cursor -> if (cursor.moveToFirst()) cursor.getLong(0) else null }

    private fun granted(): Boolean = CALENDAR_PERMISSIONS.all {
        appContext.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED
    }

    private fun permissionAnswer() = JavaOnlyMap().apply {
        putString(
            "permission",
            when {
                granted() -> if (readsEvents) "full" else "writeOnly"
                refused -> "denied"
                else -> "undetermined"
            },
        )
    }

    private fun refusal() = error("permission-denied", "The person didn't allow the app the calendar.")

    /**
     * Calls [done] on this module's thread once the app has the calendar or
     * the person has refused it, asking them first when it doesn't know, or
     * with the error to answer with: another module's prompt being open, or
     * the page closing.
     */
    private fun whenAnswered(done: (JavaOnlyMap?) -> Unit) {
        if (granted()) return done(null)
        // Once the person has refused, the answer stands, as iOS's does and
        // as LynxCalendar promises: Android would show the prompt once more.
        // Allowing it in Settings meanwhile passes the check above.
        if (refused) return done(null)
        prompt.ask(done)
    }

    private fun ReadableMap.flag(name: String): Boolean =
        hasKey(name) && getType(name) == ReadableType.Boolean && getBoolean(name)
    // /angular-lynx:calendar-access

    // angular-lynx:calendar-full
    // Who hears about changes to the calendars and their events.
    private val watches by lazy {
        DataWatches("AngularLynxCalendar", CalendarContract.CONTENT_URI, mLynxContext, handler)
    }

    /**
     * Sends the runtime [DataWatches]' event after each change to the calendars,
     * until [unwatch] takes the id. The runtime calls it only once the person
     * has allowed access.
     */
    @LynxMethod
    fun watch(id: Double, options: ReadableMap?) {
        handler.post { watches.add(id.toInt()) }
    }

    @LynxMethod
    fun unwatch(id: Double) {
        handler.post { watches.remove(id.toInt()) }
    }

    /**
     * Reads the calendars the calendar app shows, which are those [events]
     * reads: `{ id, title, account?, color? }`.
     */
    @LynxMethod
    fun calendars(callback: Callback) {
        handler.post {
            whenAnswered { problem ->
                if (problem != null) return@whenAnswered callback.invoke(problem)
                if (!granted()) return@whenAnswered callback.invoke(refusal())
                callback.invoke(
                    try {
                        permissionAnswer().apply { putArray("calendars", readCalendars()) }
                    } catch (failure: RuntimeException) {
                        error(FAILED, failure.message ?: "The calendars couldn't be read.")
                    },
                )
            }
        }
    }

    private fun readCalendars(): JavaOnlyArray {
        val calendars = JavaOnlyArray()
        appContext.contentResolver.query(
            CalendarContract.Calendars.CONTENT_URI,
            arrayOf(
                CalendarContract.Calendars._ID,
                CalendarContract.Calendars.CALENDAR_DISPLAY_NAME,
                CalendarContract.Calendars.ACCOUNT_NAME,
                CalendarContract.Calendars.CALENDAR_COLOR,
            ),
            "${CalendarContract.Calendars.VISIBLE} = 1",
            null,
            "${CalendarContract.Calendars._ID} ASC",
        )?.use { cursor ->
            while (cursor.moveToNext()) {
                calendars.pushMap(
                    JavaOnlyMap().apply {
                        putString("id", cursor.getLong(0).toString())
                        putString("title", cursor.getString(1).orEmpty())
                        cursor.getString(2)?.takeIf { it.isNotEmpty() }?.let { putString("account", it) }
                        // Android keeps the color as ARGB, and a calendar's
                        // is opaque.
                        if (!cursor.isNull(3)) {
                            putString("color", String.format(Locale.ROOT, "#%06x", cursor.getInt(3) and 0xFFFFFF))
                        }
                    },
                )
            }
        }
        return calendars
    }

    /**
     * Reads the events between `{ start, end, calendars? }`: each occurrence
     * of every event the calendar app shows that overlaps it, in the
     * calendars whose ids `calendars` holds, or in all of them without it.
     */
    @LynxMethod
    fun events(range: ReadableMap, callback: Callback) {
        val start = range.time("start")
        val end = range.time("end")
        if (start == null || end == null) {
            callback.invoke(error(FAILED, "The range needs a start and an end."))
            return
        }
        // Read here, on Lynx's thread: the map is only the call's.
        val wanted = range.texts("calendars")
        handler.post {
            whenAnswered { problem ->
                if (problem != null) return@whenAnswered callback.invoke(problem)
                if (!granted()) return@whenAnswered callback.invoke(refusal())
                callback.invoke(
                    try {
                        permissionAnswer().apply { putArray("events", read(start, end, wanted)) }
                    } catch (failure: RuntimeException) {
                        error(FAILED, failure.message ?: "The calendar couldn't be read.")
                    },
                )
            }
        }
    }

    /**
     * The instances between [start] and [end]. An all-day instance's times are
     * UTC midnights, so they're read as the phone's days, and the range is
     * widened by a day each way to find them; each is then kept only if it
     * overlaps the range, and is in one of the [wanted] calendars, if any are
     * named.
     */
    private fun read(start: Long, end: Long, wanted: Set<String>?): JavaOnlyArray {
        val uri = CalendarContract.Instances.CONTENT_URI.buildUpon().also {
            ContentUris.appendId(it, start - DAY)
            ContentUris.appendId(it, end + DAY)
        }.build()
        val events = JavaOnlyArray()
        appContext.contentResolver.query(
            uri,
            arrayOf(
                CalendarContract.Instances.EVENT_ID,
                CalendarContract.Instances.TITLE,
                CalendarContract.Instances.BEGIN,
                CalendarContract.Instances.END,
                CalendarContract.Instances.ALL_DAY,
                CalendarContract.Instances.EVENT_LOCATION,
                CalendarContract.Instances.DESCRIPTION,
                CalendarContract.Instances.CALENDAR_ID,
            ),
            "${CalendarContract.Instances.VISIBLE} = 1",
            null,
            "${CalendarContract.Instances.BEGIN} ASC",
        )?.use { cursor ->
            while (cursor.moveToNext()) {
                val calendar = cursor.getLong(7).toString()
                if (wanted != null && calendar !in wanted) continue
                val allDay = cursor.getInt(4) == 1
                val begin = cursor.getLong(2)
                val finish = cursor.getLong(3)
                // The first day's local midnight, and the last day's: the
                // provider's end is the midnight after it.
                val from = if (allDay) localMidnightOfUtcDay(begin) else begin
                val to = if (allDay) localMidnightOfUtcDay(maxOf(begin, finish - DAY)) else finish
                // An all-day event takes the whole of its last day.
                val until = if (allDay) localMidnightOfUtcDay(maxOf(begin, finish - DAY) + DAY) else finish
                // As the runtime reads a range: events that end after it
                // starts and start before it ends.
                if (until <= start || from >= end) continue
                events.pushMap(
                    JavaOnlyMap().apply {
                        putString("id", cursor.getLong(0).toString())
                        putString("title", cursor.getString(1).orEmpty())
                        putDouble("start", from.toDouble())
                        putDouble("end", to.toDouble())
                        putBoolean("allDay", allDay)
                        cursor.getString(5)?.takeIf { it.isNotEmpty() }?.let { putString("location", it) }
                        cursor.getString(6)?.takeIf { it.isNotEmpty() }?.let { putString("notes", it) }
                        putString("calendarId", calendar)
                    },
                )
            }
        }
        return events
    }

    /** The texts in the list [name], or null for a map without one. */
    private fun ReadableMap.texts(name: String): Set<String>? {
        if (!hasKey(name) || getType(name) != ReadableType.Array) return null
        val list = getArray(name) ?: return null
        return (0 until list.size()).mapNotNull { list.getString(it) }.toSet()
    }

    /** The phone's midnight on the UTC day of [time]. */
    private fun localMidnightOfUtcDay(time: Long): Long {
        val utc = Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply { timeInMillis = time }
        return Calendar.getInstance().apply {
            clear()
            set(utc.get(Calendar.YEAR), utc.get(Calendar.MONTH), utc.get(Calendar.DAY_OF_MONTH))
        }.timeInMillis
    }
    // /angular-lynx:calendar-full

    /**
     * Opens the editor with [event]: `{ title, start, end, allDay, location?,
     * notes? }`, with the times in milliseconds since 1970.
     */
    @LynxMethod
    fun addEvent(event: ReadableMap, callback: Callback) {
        val title = event.text("title")
        val start = event.time("start")
        val end = event.time("end")
        if (title == null || start == null || end == null) {
            callback.invoke(error("failed", "The event needs a title, a start and an end."))
            return
        }
        val allDay = event.hasKey("allDay") && event.getType("allDay") == ReadableType.Boolean &&
            event.getBoolean("allDay")
        val intent = Intent(Intent.ACTION_INSERT)
            .setData(CalendarContract.Events.CONTENT_URI)
            .putExtra(CalendarContract.Events.TITLE, title)
            // Calendar apps read an all-day event's times as UTC midnights,
            // as the calendar provider stores them, with the end the
            // midnight after the last day. The runtime sends the instants the
            // app gave, whose days are the phone's: east of UTC, local
            // midnight is the day before in UTC.
            .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, if (allDay) utcMidnightOfDay(start) else start)
            .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, if (allDay) utcMidnightOfDay(end, 1) else end)
            .putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, allDay)
        event.text("location")?.let { intent.putExtra(CalendarContract.Events.EVENT_LOCATION, it) }
        event.text("notes")?.let { intent.putExtra(CalendarContract.Events.DESCRIPTION, it) }
        if (host == null) return callback.invoke(error("unavailable", "The app is in the background."))
        // Lynx calls modules off the main thread, and activities start from it.
        main.post {
            try {
                val opened = host.openCalendarEditor(intent) { code ->
                    val result = if (code == Activity.RESULT_OK) "saved" else "unknown"
                    callback.invoke(JavaOnlyMap().apply { putString("result", result) })
                }
                if (!opened) {
                    callback.invoke(error("failed", "The event editor is already open."))
                }
            } catch (_: android.content.ActivityNotFoundException) {
                callback.invoke(error("unavailable", "There's no calendar app on this phone to add the event to."))
            }
        }
    }

    /**
     * UTC midnight on the phone's day of [time], [daysLater] days on: the
     * calendar provider's form of an all-day event's day.
     */
    private fun utcMidnightOfDay(time: Long, daysLater: Int = 0): Long {
        val local = Calendar.getInstance().apply { timeInMillis = time }
        return Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply {
            clear()
            // Calendar rolls a day past the month's end over into the next.
            set(local.get(Calendar.YEAR), local.get(Calendar.MONTH), local.get(Calendar.DAY_OF_MONTH) + daysLater)
        }.timeInMillis
    }

    private fun ReadableMap.text(name: String): String? =
        if (hasKey(name) && getType(name) == ReadableType.String) getString(name) else null

    // The runtime sends the times as numbers, which arrive as whichever of
    // Lynx's number types fits them.
    private fun ReadableMap.time(name: String): Long? =
        if (hasKey(name) && getType(name) in NUMBERS) getDouble(name).toLong() else null

    private fun error(code: String, message: String) = JavaOnlyMap().apply {
        putString("error", code)
        putString("message", message)
    }

    companion object {
        const val NAME = "AngularLynxCalendar"
        private const val TAG = "AngularLynxCalendar"
        private const val FAILED = "failed"
        private const val DAY = 24 * 60 * 60 * 1000L
        private val NUMBERS = setOf(ReadableType.Int, ReadableType.Long, ReadableType.Number)
        private val CALENDAR_PERMISSIONS =
            arrayOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR)
    }
}
