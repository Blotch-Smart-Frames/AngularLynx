package dev.angularlynx.shell

import java.io.IOException
import java.util.GregorianCalendar
import java.util.Locale
import java.util.TimeZone
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * How the shell reads Google Tasks, with a stand-in for Google's API. A
 * regression shows a task on the wrong day in half the world, leaves out what's
 * past the first page, tells an app that's asked too often that the person
 * refused, or lets the access token out.
 */
class GoogleTasksTest {
    @get:Rule
    val folder = TemporaryFolder()

    private class Answer(val status: Int, val body: String)

    private val requests = mutableListOf<HttpUrl>()
    private val tokens = mutableListOf<String?>()
    private val waits = mutableListOf<Long>()
    private var answer: (HttpUrl) -> Answer = { ok("{}") }

    /** Google's API, which never leaves the JVM. */
    private val client = OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        requests += request.url
        tokens += request.header("Authorization")
        val answer = answer(request.url)
        Response.Builder()
            .request(request)
            .protocol(Protocol.HTTP_2)
            .code(answer.status)
            .message("")
            .body(answer.body.toResponseBody("application/json".toMediaType()))
            .build()
    }.build()

    /** Play services: a token until the person takes the access back. */
    private inner class Google : GoogleAuthorization {
        var token: String? = "token-1"
        val forgotten = mutableListOf<String>()

        /** What it has in place of a token it's told to forget. */
        var next: String? = null

        override fun grant() = token?.let { GoogleGrant.Allowed(it) } ?: GoogleGrant.NotAllowed { null }

        override fun forget(token: String) {
            forgotten += token
            this.token = next
        }
    }

    private val google = Google()
    private val access by lazy { GoogleAccess(GOOGLE_TASKS, google, folder.root.resolve("access")) }

    private fun tasks(zone: String = "UTC") =
        GoogleTasks(access, client, { TimeZone.getTimeZone(zone) }, { waits += it })

    private fun ok(body: String) = Answer(200, body)

    private fun error(status: Int, reason: String, message: String = "Said by Google") =
        Answer(status, """{"error":{"code":$status,"message":"$message","errors":[{"reason":"$reason"}]}}""")

    private fun isLists(url: HttpUrl) = url.encodedPath == "/tasks/v1/users/@me/lists"

    /** One list, "home", with [items] in it. */
    private fun home(items: String) {
        answer = { url ->
            ok(if (isLists(url)) """{"items":[{"id":"home","title":"Home"}]}""" else """{"items":[$items]}""")
        }
    }

    private fun failure(read: () -> Unit): GoogleFailure = assertThrows(GoogleFailure::class.java) { read() }

    @Test
    fun readsEveryPageOfTheLists() {
        answer = { url ->
            ok(
                when (url.queryParameter("pageToken")) {
                    null -> """{"items":[{"id":"a","title":"Home"}],"nextPageToken":"p2=&"}"""
                    // The token goes back as Google gave it, whatever is in it.
                    "p2=&" -> """{"nextPageToken":"p3"}"""
                    else -> """{"items":[{"id":"b"},{"title":"No id"}]}"""
                },
            )
        }

        val lists = tasks().lists()

        assertEquals(listOf("a" to "Home", "b" to ""), lists.map { it.id to it.title })
        assertEquals(3, requests.size)
        assertEquals(listOf("Bearer token-1"), tokens.distinct())
        requests.forEach {
            assertEquals("https", it.scheme)
            assertEquals("tasks.googleapis.com", it.host)
            assertEquals("1000", it.queryParameter("maxResults"))
        }
    }

    @Test
    fun readsEveryPageOfEveryList() {
        answer = { url ->
            ok(
                when {
                    isLists(url) -> """{"items":[{"id":"home"},{"id":"work"}]}"""
                    url.queryParameter("pageToken") == null ->
                        """{"items":[{"id":"${url.pathSegments[3]}-1"}],"nextPageToken":"2"}"""
                    else -> """{"items":[{"id":"${url.pathSegments[3]}-2"}]}"""
                },
            )
        }

        val reminders = tasks().reminders(null, includeCompleted = false)

        assertEquals(
            listOf("home" to "home-1", "home" to "home-2", "work" to "work-1", "work" to "work-2"),
            reminders.map { it.listId to it.id },
        )
        assertEquals("100", requests.last().queryParameter("maxResults"))
    }

    @Test
    fun readsWhatGoogleSaysOfATaskAndMakesUpNothing() {
        home(
            """
            {"id":"full","title":"Buy milk","notes":"Oat","status":"needsAction","due":"2027-01-05T00:00:00.000Z"},
            {"id":"bare","notes":null},
            {"id":"done","title":"Post it","notes":"","status":"completed"}
            """,
        )

        val (full, bare, done) = tasks().reminders(null, includeCompleted = true)

        assertEquals(listOf("full", "home", "Buy milk", "Oat"), listOf(full.id, full.listId, full.title, full.notes))
        assertFalse(full.completed)
        assertEquals("", bare.title)
        assertNull(bare.notes)
        assertNull(bare.due)
        assertFalse(bare.completed)
        assertNull(done.notes)
        assertTrue(done.completed)
    }

    @Test
    fun aTaskIsDueOnTheDayGoogleNamesWhereverThePhoneIs() {
        home("""{"id":"a","due":"2027-01-05T00:00:00.000Z"}""")

        // Midnight in UTC is still the 4th in one and well into the 5th in
        // the other.
        for (zone in listOf("America/Los_Angeles", "UTC", "Pacific/Auckland")) {
            val due = GregorianCalendar(TimeZone.getTimeZone(zone))
            due.timeInMillis = tasks(zone).reminders(null, false).single().due!!

            assertEquals(
                zone,
                listOf(2027, 0, 5, 0, 0, 0, 0),
                listOf(
                    GregorianCalendar.YEAR, GregorianCalendar.MONTH, GregorianCalendar.DAY_OF_MONTH,
                    GregorianCalendar.HOUR_OF_DAY, GregorianCalendar.MINUTE, GregorianCalendar.SECOND,
                    GregorianCalendar.MILLISECOND,
                ).map(due::get),
            )
        }
    }

    @Test
    fun aDayWithNoMidnightStartsWhenTheClocksGoForward() {
        // Cairo's clocks went from midnight to 1:00 on this day.
        home("""{"id":"a","due":"2024-04-26T00:00:00.000Z"}""")

        // 1:00 at UTC+3.
        assertEquals(1_714_082_400_000, tasks("Africa/Cairo").reminders(null, false).single().due)
    }

    @Test
    fun aPhoneWithAnotherCalendarReadsTheSameDay() {
        home("""{"id":"a","due":"2027-01-05T00:00:00.000Z"}""")
        val before = Locale.getDefault()
        try {
            // Calendar.getInstance() is a Buddhist calendar here.
            Locale.setDefault(Locale.forLanguageTag("th-TH-u-ca-buddhist"))
            assertEquals(1_799_107_200_000, tasks().reminders(null, false).single().due)
        } finally {
            Locale.setDefault(before)
        }
    }

    @Test
    fun aDeadlineStandsInForADayOnlyWhenThereIsNoneAndItIsWhole() {
        home(
            """
            {"id":"both","due":"2027-01-05T00:00:00.000Z","deadline":{"date":{"year":2027,"month":2,"day":1}}},
            {"id":"deadline","deadline":{"date":{"year":2027,"month":1,"day":5}}},
            {"id":"month","deadline":{"date":{"year":2027,"month":1,"day":0}}},
            {"id":"empty","deadline":{}},
            {"id":"strange","due":"soon"}
            """,
        )

        assertEquals(
            listOf(1_799_107_200_000, 1_799_107_200_000, null, null, null),
            tasks().reminders(null, false).map { it.due },
        )
    }

    @Test
    fun asksForCompletedTasksOnlyWhenTheAppDoes() {
        home("")

        for (includeCompleted in listOf(false, true)) {
            requests.clear()
            tasks().reminders(null, includeCompleted)
            val url = requests.last()
            assertEquals("$includeCompleted", url.queryParameter("showCompleted"))
            // Google hides the ones ticked off in its own apps.
            assertEquals("$includeCompleted", url.queryParameter("showHidden"))
            assertEquals("true", url.queryParameter("showAssigned"))
        }
    }

    @Test
    fun readsOnlyTheListsAskedForAndNeverSendsAnIdThatIsNotTheirs() {
        answer = { url ->
            ok(if (isLists(url)) """{"items":[{"id":"home"},{"id":"a/../b?c"}]}""" else """{"items":[{"id":"1"}]}""")
        }

        assertEquals(listOf("home"), tasks().reminders(setOf("home", "../../else", "gone"), false).map { it.listId })
        assertEquals(listOf("lists", "tasks/v1/lists/home/tasks"), requests.map { if (isLists(it)) "lists" else it.pathSegments.joinToString("/") })

        // Their own is one segment of the address, whatever is in it.
        requests.clear()
        tasks().reminders(setOf("a/../b?c"), false)
        assertEquals(listOf("tasks", "v1", "lists", "a/../b?c", "tasks"), requests.last().pathSegments)

        requests.clear()
        assertEquals(0, tasks().reminders(emptySet(), false).size)
        assertEquals(0, requests.size)
    }

    @Test
    fun leavesOutAListDeletedSinceTheListsWereRead() {
        answer = { url ->
            when {
                isLists(url) -> ok("""{"items":[{"id":"gone"},{"id":"home"}]}""")
                "gone" in url.pathSegments -> error(404, "notFound")
                else -> ok("""{"items":[{"id":"1"}]}""")
            }
        }

        assertEquals(listOf("home"), tasks().reminders(null, false).map { it.listId })
    }

    @Test
    fun getsANewTokenOnceWhenGoogleRefusesTheOneItHas() {
        google.next = "token-2"
        answer = { if (tokens.last() == "Bearer token-2") ok("""{"items":[{"id":"a"}]}""") else error(401, "authError") }

        assertEquals(1, tasks().lists().size)
        assertEquals(listOf("token-1"), google.forgotten)
        assertEquals("granted", access.permission())

        // Refused again, it's something else, and asking Google forever
        // wouldn't help.
        answer = { error(401, "authError") }
        requests.clear()
        assertEquals("failed", failure { tasks().lists() }.code)
        assertEquals(2, requests.size)
    }

    @Test
    fun saysThePersonRefusedOnceTheyTakeTheAccessBack() {
        assertEquals("granted", access.permission())
        answer = { error(401, "authError") }

        assertEquals("permission-denied", failure { tasks().lists() }.code)
        assertEquals("denied", access.permission())
    }

    @Test
    fun saysThePersonRefusedWhenTheAccessDoesNotCoverTasks() {
        answer = { error(403, "insufficientPermissions") }

        assertEquals("permission-denied", failure { tasks().lists() }.code)
        assertEquals(1, requests.size)
    }

    @Test
    fun waitsAndTriesAgainWhenGoogleIsBusy() {
        for (busy in listOf(error(429, "rateLimitExceeded"), error(403, "userRateLimitExceeded"), Answer(503, "<html>"))) {
            requests.clear()
            waits.clear()
            answer = { if (requests.size < 3) busy else ok("""{"items":[{"id":"a"}]}""") }

            assertEquals(1, tasks().lists().size)
            // Longer the second time.
            assertTrue("$waits", waits.size == 2 && waits[0] in 1_000..1_500 && waits[1] in 2_000..2_500)
        }
    }

    @Test
    fun givesUpOnAGoogleThatStaysBusy() {
        for ((reply, code) in listOf(
            error(429, "rateLimitExceeded") to "rate-limited",
            Answer(429, "") to "rate-limited",
            error(403, "rateLimitExceeded") to "rate-limited",
            Answer(500, "") to "failed",
        )) {
            requests.clear()
            answer = { reply }
            assertEquals(code, failure { tasks().lists() }.code)
            assertEquals(3, requests.size)
        }
    }

    @Test
    fun doesNotTryAgainOnceTheDaysRequestsAreUsedUp() {
        answer = { error(403, "quotaExceeded") }

        assertEquals("rate-limited", failure { tasks().lists() }.code)
        assertEquals(1, requests.size)
    }

    @Test
    fun passesOnWhatGoogleSaysOfAProjectWithoutTheApi() {
        answer = { error(403, "accessNotConfigured", "Google Tasks API has not been used in project 1 before") }

        val failure = failure { tasks().lists() }

        assertEquals("failed", failure.code)
        assertEquals("Google Tasks answered 403: Google Tasks API has not been used in project 1 before", failure.message)
        // The developer's mistake isn't the person's answer.
        assertEquals("granted", access.permission())
    }

    @Test
    fun tellsAPhoneThatIsOfflineFromAnAnswerItCannotRead() {
        answer = { throw IOException("Unable to resolve host") }
        assertEquals("network", failure { tasks().lists() }.code)

        answer = { ok("<html>Sign in to this Wi-Fi</html>") }
        assertEquals("failed", failure { tasks().lists() }.code)
    }

    @Test
    fun stopsWhenThePageItReadsForCloses() {
        answer = {
            // As shutdownNow() does to the thread a request waits on.
            Thread.currentThread().interrupt()
            throw IOException("interrupted")
        }

        assertThrows(InterruptedException::class.java) { tasks().lists() }
        assertFalse(Thread.interrupted())
    }

    @Test
    fun neverPutsTheTokenInAnError() {
        val answers = listOf(401, 403, 404, 429, 500, 200).map { status -> { _: HttpUrl -> Answer(status, "") } } +
            { _: HttpUrl -> throw IOException("offline") }
        for (each in answers) {
            google.token = "token-1"
            google.next = "token-1"
            answer = each
            val failure = failure { tasks().lists() }
            assertFalse("$failure ${failure.stackTraceToString()}", "token-1" in failure.stackTraceToString())
        }
        assertFalse("token-1" in GoogleGrant.Allowed("token-1").toString())
    }
}
