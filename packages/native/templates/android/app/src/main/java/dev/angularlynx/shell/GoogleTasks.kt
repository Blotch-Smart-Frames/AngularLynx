package dev.angularlynx.shell

import java.io.IOException
import java.util.GregorianCalendar
import java.util.TimeZone
import java.util.concurrent.TimeUnit
import kotlin.random.Random
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/**
 * Why the reminders can't be read. [code] is one of the runtime's
 * `RemindersErrorCode`s, which an app reads, and the message is for its
 * developer. A message never has the access token in it.
 */
internal open class RemindersFailure(val code: String, override val message: String) : Exception(message) {
    companion object {
        const val UNAVAILABLE = "unavailable"
        const val PERMISSION_DENIED = "permission-denied"
        const val NETWORK = "network"
        const val RATE_LIMITED = "rate-limited"
        const val FAILED = "failed"

        fun refused() = RemindersFailure(PERMISSION_DENIED, "The person didn't allow the app to read their Google Tasks.")
    }
}

/**
 * Reads the person's lists and tasks from the Google Tasks API, for
 * [RemindersModule]. Android has no reminders of the system's own: Google
 * keeps them, Google Keep's included, in Google Tasks.
 *
 * Every call blocks, so it runs on a thread of the module's. It needs no
 * phone, so the shell's unit tests (GoogleTasksTest) run it on the JVM, with
 * a [client] that answers as Google does.
 *
 * The access token goes from Play services into the `Authorization` header and
 * nowhere else: not to the app's JavaScript, a file, the log or an error.
 */
internal class GoogleTasks(
    private val access: TasksAccess,
    private val client: OkHttpClient = CLIENT,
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
    fun lists(): List<TaskList> = lists(Session())

    /**
     * What's in the lists with the ids in [wanted], or in every list without
     * it. Asks the person first if nobody has.
     */
    fun reminders(wanted: Set<String>?, includeCompleted: Boolean): List<Reminder> {
        val session = Session()
        if (wanted?.isEmpty() == true) return emptyList()
        // The ids an app saved are only compared with the person's lists, and
        // never sent: a list they've deleted since is left out, as on iOS.
        return lists(session)
            .filter { wanted == null || it.id in wanted }
            .flatMap { list -> reminders(session, list.id, includeCompleted) }
    }

    private fun lists(session: Session): List<TaskList> {
        val url = API.newBuilder()
            .addPathSegments("users/@me/lists")
            .addQueryParameter("maxResults", LISTS_A_PAGE)
            .addQueryParameter("fields", "nextPageToken,items(id,title)")
            .build()
        return session.pages(url) { list ->
            TaskList(id = list.text("id") ?: return@pages null, title = list.text("title").orEmpty())
        }
    }

    private fun reminders(session: Session, listId: String, includeCompleted: Boolean): List<Reminder> {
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
            session.pages(url) { task ->
                Reminder(
                    id = task.text("id") ?: return@pages null,
                    listId = listId,
                    title = task.text("title").orEmpty(),
                    notes = task.text("notes"),
                    due = due(task),
                    completed = task.text("status") == "completed",
                )
            }
        } catch (_: Missing) {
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

    /** Google has nothing at an address. */
    private class Missing : RemindersFailure(FAILED, "Google Tasks has nothing at the address it was asked for.")

    /** What Google answered, with its reasons when it's an error. */
    private class Reply(val status: Int, val body: JSONObject) {
        private val error = body.optJSONObject("error")
        val message = error?.text("message")

        /** The reasons in both of the places Google's APIs give them. */
        val reasons = (error?.optJSONArray("errors").items() + error?.optJSONArray("details").items())
            .mapNotNull { it.text("reason") }
    }

    /** One read of the app's, whose requests share the access token. */
    private inner class Session {
        private var token = access.token()

        /** What [read] makes of each item on every page of [url]. */
        fun <T : Any> pages(url: HttpUrl, read: (JSONObject) -> T?): List<T> {
            val found = mutableListOf<T>()
            var page: String? = null
            do {
                val body = get(url.newBuilder().apply { page?.let { addQueryParameter("pageToken", it) } }.build())
                found += body.optJSONArray("items").items().mapNotNull(read)
                page = body.text("nextPageToken")
            } while (page != null)
            return found
        }

        /**
         * The answer at [url]. It gets a new token once when Google refuses
         * the one Play services kept, and waits and tries again when Google
         * is busy, as it asks its clients to.
         */
        private fun get(url: HttpUrl): JSONObject {
            var renewed = false
            var waits = 0
            while (true) {
                val reply = send(url)
                val limited = reply.status == 429 || reply.reasons.any { it in TOO_FAST }
                when {
                    reply.status == 200 -> return reply.body
                    reply.status == 401 && !renewed -> {
                        // Play services keeps handing out a token after the
                        // person takes the access back. Without that one it
                        // asks Google, and access.token() then throws the
                        // refusal.
                        access.forget(token)
                        token = access.token()
                        renewed = true
                    }
                    (limited || reply.status >= 500) && waits < WAITS_MS.size -> {
                        // Not the same moment for every phone that was refused.
                        pause(WAITS_MS[waits] + Random.nextLong(JITTER_MS))
                        waits++
                    }
                    reply.status == 404 -> throw Missing()
                    else -> throw failure(reply, limited)
                }
            }
        }

        private fun send(url: HttpUrl): Reply {
            val request = Request.Builder().url(url).header("Authorization", "Bearer $token").build()
            val (status, text) = try {
                client.newCall(request).execute().use { it.code to it.body?.string().orEmpty() }
            } catch (_: IOException) {
                if (Thread.interrupted()) throw InterruptedException()
                throw RemindersFailure(RemindersFailure.NETWORK, "Google Tasks couldn't be reached. Is the phone online?")
            }
            val body = try {
                JSONObject(text)
            } catch (_: JSONException) {
                // An error from in front of the API can be a web page.
                if (status == 200) throw RemindersFailure(RemindersFailure.FAILED, "Google Tasks' answer couldn't be read.")
                JSONObject()
            }
            return Reply(status, body)
        }

        private fun failure(reply: Reply, limited: Boolean): RemindersFailure {
            val said = reply.message?.let { ": $it" }.orEmpty()
            return when {
                limited || reply.reasons.any { it in USED_UP } ->
                    RemindersFailure(RemindersFailure.RATE_LIMITED, "The app has asked Google Tasks too often$said")
                reply.reasons.any { it in NOT_ALLOWED } -> {
                    access.refused()
                    RemindersFailure.refused()
                }
                else -> RemindersFailure(RemindersFailure.FAILED, "Google Tasks answered ${reply.status}$said")
            }
        }
    }

    private companion object {
        val API = "https://tasks.googleapis.com/tasks/v1/".toHttpUrl()

        /** The most Google gives on a page. */
        const val LISTS_A_PAGE = "1000"
        const val TASKS_A_PAGE = "100"

        val DATE = Regex("""^(\d{4})-(\d{2})-(\d{2})""")

        // The reasons Google's APIs give with a 403, which is also what
        // they answer for much else. The Tasks API's own aren't documented,
        // so these are from the others. One that isn't here is `failed`, with
        // Google's own message.
        val TOO_FAST = setOf("rateLimitExceeded", "userRateLimitExceeded", "RATE_LIMIT_EXCEEDED")
        val USED_UP = setOf("dailyLimitExceeded", "quotaExceeded")
        val NOT_ALLOWED = setOf("insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT")

        /** How long to wait before each new try, while the person waits too. */
        val WAITS_MS = longArrayOf(1_000, 2_000)
        const val JITTER_MS = 500L

        /**
         * Its own client, without the app's cookies. The API never redirects,
         * and the token must not follow it anywhere if it did.
         */
        val CLIENT by lazy {
            OkHttpClient.Builder()
                .followRedirects(false)
                .callTimeout(30, TimeUnit.SECONDS)
                .build()
        }

        fun JSONArray?.items(): List<JSONObject> =
            if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

        /** A text, or null for none: optString() reads a null as "null". */
        fun JSONObject.text(name: String): String? = (opt(name) as? String)?.takeIf { it.isNotEmpty() }
    }
}
