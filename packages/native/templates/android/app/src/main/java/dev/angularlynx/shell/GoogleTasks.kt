package dev.angularlynx.shell

import java.util.GregorianCalendar
import java.util.TimeZone
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

/** The person's Google Tasks: to see them, and no more. */
internal val GOOGLE_TASKS = GoogleService(
    name = "Google Tasks",
    scope = "https://www.googleapis.com/auth/tasks.readonly",
    refusal = "The person didn't allow the app to read their Google Tasks.",
)

/**
 * Reads the person's lists and tasks from the Google Tasks API, for
 * [RemindersModule]. Android has no reminders of the system's own: Google
 * keeps them, Google Keep's included, in Google Tasks.
 *
 * Every call blocks, so it runs on a thread of the module's. It needs no
 * phone, so the shell's unit tests (GoogleTasksTest) run it on the JVM, with
 * a [client] that answers as Google does.
 *
 * [GoogleSession] sends the requests.
 */
internal class GoogleTasks(
    private val access: GoogleAccess,
    private val client: OkHttpClient = GOOGLE_CLIENT,
    private val zone: () -> TimeZone = { TimeZone.getDefault() },
    private val pause: (Long) -> Unit = { Thread.sleep(it) },
) {
    class TaskList(val id: String, val title: String)

    class Reminder(
        val id: String,
        val listId: String,
        val title: String,
        val notes: String?,
        /** The start of the day it's due, on this phone, in milliseconds. */
        val due: Long?,
        val completed: Boolean,
    )

    /** Every list of the person's. Asks them first if nobody has. */
    fun lists(): List<TaskList> = lists(session())

    /**
     * What's in the lists with the ids in [wanted], or in every list without
     * it. Asks the person first if nobody has.
     */
    fun reminders(wanted: Set<String>?, includeCompleted: Boolean): List<Reminder> {
        val session = session()
        if (wanted?.isEmpty() == true) return emptyList()
        // The ids an app saved are only compared with the person's lists, and
        // never sent: a list they've deleted since is left out, as on iOS.
        return lists(session)
            .filter { wanted == null || it.id in wanted }
            .flatMap { list -> reminders(session, list.id, includeCompleted) }
    }

    private fun session() = GoogleSession(GOOGLE_TASKS, access, client, pause)

    private fun lists(session: GoogleSession): List<TaskList> {
        val url = API.newBuilder()
            .addPathSegments("users/@me/lists")
            .addQueryParameter("maxResults", LISTS_A_PAGE)
            .addQueryParameter("fields", "nextPageToken,items(id,title)")
            .build()
        return pages(session, url) { list ->
            TaskList(id = list.text("id") ?: return@pages null, title = list.text("title").orEmpty())
        }
    }

    private fun reminders(session: GoogleSession, listId: String, includeCompleted: Boolean): List<Reminder> {
        val url = API.newBuilder()
            .addPathSegment("lists")
            .addPathSegment(listId)
            .addPathSegment("tasks")
            .addQueryParameter("maxResults", TASKS_A_PAGE)
            // The tasks assigned to them in a document or a chat, which
            // Google's own apps show among the rest.
            .addQueryParameter("showAssigned", "true")
            // Google hides a task ticked off in its own apps, so reading the
            // completed ones needs both.
            .addQueryParameter("showCompleted", includeCompleted.toString())
            .addQueryParameter("showHidden", includeCompleted.toString())
            .addQueryParameter("fields", "nextPageToken,items(id,title,notes,status,due,deadline)")
            .build()
        return try {
            pages(session, url) { task ->
                Reminder(
                    id = task.text("id") ?: return@pages null,
                    listId = listId,
                    title = task.text("title").orEmpty(),
                    notes = task.text("notes"),
                    due = due(task),
                    completed = task.text("status") == "completed",
                )
            }
        } catch (_: GoogleMissing) {
            // The person deleted the list since the lists were read.
            emptyList()
        }
    }

    /**
     * When [task] is due: the day it's scheduled for, or for one without, the
     * deadline the person gave it.
     *
     * Google gives a day alone, even for a task the person gave a time. The
     * scheduled day comes as midnight in UTC, whose moment is another day in
     * half the world, so only its date is read, and the day starts when it
     * does on this phone.
     */
    private fun due(task: JSONObject): Long? {
        val scheduled = task.text("due")?.let { DATE.find(it) }?.destructured
        if (scheduled != null) {
            val (year, month, day) = scheduled
            return dayStart(year.toInt(), month.toInt(), day.toInt())
        }
        val deadline = task.optJSONObject("deadline")?.optJSONObject("date") ?: return null
        val year = deadline.optInt("year")
        val month = deadline.optInt("month")
        val day = deadline.optInt("day")
        // Google writes a part of a date that it doesn't have as 0.
        return if (year == 0 || month == 0 || day == 0) null else dayStart(year, month, day)
    }

    /**
     * The first moment of a day on this phone. That isn't midnight where the
     * clocks go forward then. The calendar is named, since the phone's own can
     * be a Buddhist one, which would take the year for its own.
     */
    private fun dayStart(year: Int, month: Int, day: Int): Long =
        GregorianCalendar(zone()).apply {
            clear()
            set(year, month - 1, day)
        }.timeInMillis

    /** What [read] makes of each item on every page of [url]. */
    private fun <T : Any> pages(session: GoogleSession, url: HttpUrl, read: (JSONObject) -> T?): List<T> {
        val found = mutableListOf<T>()
        var page: String? = null
        do {
            val request = url.newBuilder().apply { page?.let { addQueryParameter("pageToken", it) } }.build()
            val body = session.send(Request.Builder().url(request))
            found += body.optJSONArray("items").items().mapNotNull(read)
            page = body.text("nextPageToken")
        } while (page != null)
        return found
    }

    private companion object {
        val API = "https://tasks.googleapis.com/tasks/v1/".toHttpUrl()

        /** The most Google gives on a page. */
        const val LISTS_A_PAGE = "1000"
        const val TASKS_A_PAGE = "100"

        val DATE = Regex("""^(\d{4})-(\d{2})-(\d{2})""")
    }
}
