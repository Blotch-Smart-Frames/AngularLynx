package dev.angularlynx.shell

import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * How the shell keeps a person's phones the same through their Google Drive,
 * with a stand-in for Google's API. A regression loses a value that one phone
 * saved, brings a removed one back, mixes two people's, or shows somebody who
 * was never asked Google's screen.
 */
class DriveSyncTest {
    @get:Rule
    val folder = TemporaryFolder()

    private class Saved(val name: String, var content: String, var modified: String?)

    private class Refusal(val status: Int, val reason: String)

    /** Google Drive, which never leaves the JVM: each account's app folder. */
    private class Drive {
        val folders = HashMap<String, LinkedHashMap<String, Saved>>()

        /** Whose folder a token opens. One that isn't here has run out. */
        val tokens = HashMap<String, String>()
        val requests = mutableListOf<Request>()
        var now = "2026-06-01T10:00:00.000Z"

        /** What goes wrong with a request, if anything. */
        var refuse: (Request) -> Refusal? = { null }

        /** What happens just before a request is answered. */
        var before: (Request) -> Unit = {}
        var filesAPage = 100
        private var lastId = 0

        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            synchronized(requests) { requests += request }
            before(request)
            val (status, body) = synchronized(this) { answer(request) }
            Response.Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(status)
                .message("")
                .body(body.toResponseBody("application/json".toMediaType()))
                .build()
        }.build()

        fun folder(account: String) = folders.getOrPut(account) { LinkedHashMap() }

        fun add(account: String, name: String, content: String, modified: String = now): String {
            val id = "file-${++lastId}"
            folder(account)[id] = Saved(name, content, modified)
            return id
        }

        private fun error(status: Int, reason: String) =
            status to """{"error":{"code":$status,"message":"Said by Google","errors":[{"reason":"$reason"}]}}"""

        private fun about(id: String, file: Saved) = JSONObject()
            .put("id", id)
            .put("name", file.name)
            .put("md5Checksum", MessageDigest.getInstance("MD5").digest(file.content.toByteArray()).joinToString("") { "%02x".format(it) })
            .put("modifiedTime", file.modified)

        private fun answer(request: Request): Pair<Int, String> {
            assertEquals("www.googleapis.com", request.url.host)
            assertTrue(request.url.isHttps)
            refuse(request)?.let { return error(it.status, it.reason) }
            val account = tokens[request.header("Authorization")!!.removePrefix("Bearer ")]
                ?: return error(401, "authError")
            val files = folder(account)
            val url = request.url
            val path = url.encodedPath.removePrefix("/upload").removePrefix("/drive/v3/").split("/")
            val id = path.getOrNull(1)
            if (path[0] == "about") return 200 to """{"user":{"permissionId":"$account"}}"""
            if (id == null && request.method == "GET") {
                assertEquals("appDataFolder", url.queryParameter("spaces"))
                val start = url.queryParameter("pageToken")?.toInt() ?: 0
                val page = files.entries.drop(start).take(filesAPage)
                val list = JSONObject().put("files", JSONArray(page.map { (id, file) -> about(id, file) }))
                if (start + filesAPage < files.size) list.put("nextPageToken", "${start + filesAPage}")
                return 200 to list.toString()
            }
            val body = Buffer().also { request.body?.writeTo(it) }.readUtf8()
            if (id == null) {
                assertEquals("multipart", url.queryParameter("uploadType"))
                val type = request.body!!.contentType()!!
                assertEquals("multipart/related", "${type.type}/${type.subtype}")
                val (about, content) = body.split("--${type.parameter("boundary")}").drop(1).dropLast(1)
                    .map { it.substringAfter("\r\n\r\n").removeSuffix("\r\n") }
                assertEquals("""["appDataFolder"]""", JSONObject(about).getJSONArray("parents").toString())
                val made = add(account, JSONObject(about).getString("name"), content)
                return 200 to about(made, files[made]!!).toString()
            }
            val file = files[id] ?: return error(404, "notFound")
            return when (request.method) {
                "GET" -> {
                    assertEquals("media", url.queryParameter("alt"))
                    200 to file.content
                }
                "PATCH" -> {
                    assertEquals("media", url.queryParameter("uploadType"))
                    file.content = body
                    file.modified = now
                    200 to about(id, file).toString()
                }
                "DELETE" -> {
                    files.remove(id)
                    204 to ""
                }
                else -> error(400, "badRequest")
            }
        }
    }

    private val drive = Drive()

    /** One of the person's phones, and Play services on it. */
    private inner class Phone(name: String) : GoogleAuthorization {
        private val dir = folder.root.resolve(name).apply { mkdir() }
        var token: String? = null
        var next: String? = null
        var asked = 0
        val waits = mutableListOf<Long>()
        val changed = mutableListOf<String>()
        val values = SyncedValues(dir.resolve("values.json"))
        val access = GoogleAccess(GOOGLE_DRIVE, this, dir.resolve("access"))
        var now = 1_780_000_000_000

        fun signIn(account: String): Phone {
            token = "$account's-token-${drive.tokens.size}".also { drive.tokens[it] = account }
            return this
        }

        override fun grant() = token?.let { GoogleGrant.Allowed(it) } ?: GoogleGrant.NotAllowed {
            asked++
            null
        }

        override fun forget(token: String) {
            this.token = next
        }

        fun sync(): List<String> {
            changed.clear()
            DriveSync(values, access, drive.client, { now }, { waits += it }).run { changed += it }
            return changed.sorted()
        }

        fun set(key: String, value: String?, changed: Long) {
            val was = values.read(listOf(key)).entries[key]
            val entry = """{"version":1,"changed":$changed${if (value == null) "" else ""","value":"$value""""}}"""
            assertTrue(values.write(listOf(SyncedValues.Change(key, was, entry))))
        }

        /** What the app has: the values, without the marks of removed ones. */
        val app: Map<String, String> get() = values.read(null).entries.mapValues { JSONObject(it.value) }
            .filterValues { it.has("value") }.mapValues { it.value.getString("value") }
    }

    private fun phone(name: String, account: String = "anna") = Phone(name).signIn(account)

    private fun failure(work: () -> Unit) = try {
        work()
        "none"
    } catch (failure: GoogleFailure) {
        failure.code
    } catch (failure: SyncedValuesFailure) {
        failure.code
    }

    private fun refuseUploads(status: Int, reason: String) {
        drive.refuse = { if ("/upload/" in it.url.encodedPath) Refusal(status, reason) else null }
    }

    @Test
    fun aValueSavedOnOnePhoneReachesTheOther() {
        val old = phone("old")
        old.set("units", "metric", 1)
        old.sync()
        val new = phone("new")

        assertEquals(listOf("units"), new.sync())
        assertEquals(mapOf("units" to "metric"), new.app)
        assertEquals(emptyList<String>(), new.sync())
        assertEquals(emptyList<String>(), old.sync())
    }

    @Test
    fun twoPhonesThatWereBothOfflineKeepEachOthersChanges() {
        val a = phone("a")
        val b = phone("b")
        a.set("units", "metric", 1)
        a.sync()
        b.sync()
        a.set("units", "imperial", 5)
        a.set("theme", "dark", 6)
        b.set("units", "metric again", 7)
        b.set("size", "large", 8)
        repeat(2) {
            a.sync()
            b.sync()
        }

        val all = mapOf("units" to "metric again", "theme" to "dark", "size" to "large")
        assertEquals(all, a.app)
        assertEquals(all, b.app)
    }

    @Test
    fun aRemovedValueDoesNotComeBack() {
        val a = phone("a")
        val b = phone("b")
        a.set("draft", "Hello", 1)
        a.sync()
        b.sync()
        b.set("draft", null, 2)
        b.sync()

        assertEquals(listOf("draft"), a.sync())
        assertEquals(emptyMap<String, String>(), a.app)
        b.sync()
        assertEquals(emptyMap<String, String>(), b.app)
        // Nor on a phone that's set up later.
        assertEquals(emptyMap<String, String>(), phone("c").apply { sync() }.app)
    }

    @Test
    fun readsAFileAgainOnlyOnceItChanged() {
        val a = phone("a").apply { set("units", "metric", 1) }
        a.sync()
        val b = phone("b").apply { sync() }
        drive.requests.clear()
        b.sync()

        assertEquals(listOf("/drive/v3/about", "/drive/v3/files"), drive.requests.map { it.url.encodedPath })
    }

    @Test
    fun readsEveryPageOfTheFolder() {
        drive.filesAPage = 2
        repeat(5) { phone("phone-$it").apply { set("key-$it", "value", 1) }.sync() }

        assertEquals(5, phone("last").apply { sync() }.app.size)
    }

    @Test
    fun nobodyIsAskedByASync() {
        val phone = Phone("a").apply { set("units", "metric", 1) }

        assertEquals("permission-denied", failure { phone.sync() })
        assertEquals(0, phone.asked)
        assertEquals("undetermined", phone.access.permission())
        assertEquals(mapOf("units" to "metric"), phone.app)
        assertEquals(emptyList<Request>(), drive.requests)
    }

    @Test
    fun aValueWaitsWhileThePhoneIsOffline() {
        val phone = phone("a").apply { set("units", "metric", 1) }
        drive.before = { throw IOException("offline") }
        assertEquals("network", failure { phone.sync() })
        assertEquals(mapOf("units" to "metric"), phone.app)

        drive.before = {}
        phone.sync()
        assertEquals(mapOf("units" to "metric"), phone("b").apply { sync() }.app)
    }

    @Test
    fun aFullDriveIsToldApartFromTheAppsOwnLimits() {
        val phone = phone("a").apply { set("units", "metric", 1) }
        refuseUploads(403, "storageQuotaExceeded")
        assertEquals("full", failure { phone.sync() })
        refuseUploads(403, "userRateLimitExceeded")
        assertEquals("rate-limited", failure { phone.sync() })
        assertEquals(2, phone.waits.size)
        refuseUploads(403, "accessNotConfigured")
        assertEquals("failed", failure { phone.sync() })

        assertEquals(mapOf("units" to "metric"), phone.app)
        drive.refuse = { null }
        phone.sync()
        assertEquals(1, drive.folder("anna").size)
    }

    @Test
    fun whatOtherPhonesSavedArrivesWhenThisOnesCannotBeUploaded() {
        phone("a").apply { set("theme", "dark", 1) }.sync()
        val b = phone("b").apply { set("units", "metric", 1) }
        refuseUploads(403, "storageQuotaExceeded")

        assertEquals("full", failure { b.sync() })
        assertEquals(listOf("theme"), b.changed)
        assertEquals(mapOf("units" to "metric", "theme" to "dark"), b.app)
    }

    @Test
    fun aValueSavedDuringASyncIsNotLeftBehind() {
        val phone = phone("a").apply { set("units", "metric", 1) }
        drive.before = {
            if (it.method == "POST") {
                drive.before = {}
                phone.set("theme", "dark", 2)
            }
        }
        phone.sync()
        phone.sync()

        assertEquals(mapOf("units" to "metric", "theme" to "dark"), phone("b").apply { sync() }.app)
    }

    @Test
    fun twoPeoplesValuesStayInTheirOwnDrives() {
        val phone = phone("shared").apply { set("units", "metric", 1) }
        phone.sync()
        phone.signIn("ben")

        assertEquals(listOf("units"), phone.sync())
        assertEquals(emptyMap<String, String>(), phone.app)
        phone.set("units", "imperial", 2)
        phone.sync()
        phone.signIn("anna")
        assertEquals(listOf("units"), phone.sync())

        assertEquals(mapOf("units" to "metric"), phone.app)
        assertEquals(mapOf("units" to "metric"), phone("annas", "anna").apply { sync() }.app)
        assertEquals(mapOf("units" to "imperial"), phone("bens", "ben").apply { sync() }.app)
    }

    /**
     * Play services can hand out another account's token once the person has
     * allowed the app again.
     */
    @Test
    fun aTokenThatRunsOutHalfwayDoesNotPutOnePersonsValuesInAnothersDrive() {
        val phone = phone("shared").apply { set("units", "metric", 1) }
        phone.sync()
        phone.set("units", "imperial", 2)
        val annas = phone.token!!
        phone.signIn("ben")
        phone.next = phone.token
        phone.token = annas
        drive.before = { if (it.method == "PATCH") drive.tokens.remove(annas) }
        phone.sync()

        assertEquals(0, drive.folder("ben").size)
        assertEquals(1, drive.folder("anna").size)
        assertEquals(emptyMap<String, String>(), phone.app)
        // Hers wait for her on this phone.
        drive.before = {}
        phone.signIn("anna").sync()
        assertEquals(mapOf("units" to "imperial"), phone("annas").apply { sync() }.app)
    }

    @Test
    fun aTokenThatRanOutIsReplaced() {
        val phone = phone("a").apply { set("units", "metric", 1) }
        phone.next = phone.token
        phone.token = "old"
        phone.sync()

        assertEquals(1, drive.folder("anna").size)
    }

    @Test
    fun aPersonWhoTookTheAccessBackHasRefused() {
        val phone = phone("a").apply { set("units", "metric", 1) }
        phone.sync()
        drive.tokens.clear()

        assertEquals("permission-denied", failure { phone.sync() })
        assertEquals("denied", phone.access.permission())
        assertEquals(mapOf("units" to "metric"), phone.app)
    }

    @Test
    fun whatThePersonDeletedInTheirDriveIsUploadedAgain() {
        val phone = phone("a").apply { set("units", "metric", 1) }
        phone.sync()
        drive.folder("anna").clear()
        phone.sync()

        assertEquals(mapOf("units" to "metric"), phone("b").apply { sync() }.app)
    }

    @Test
    fun aFileThatGoesWhileItIsSavedIsMadeAgain() {
        val phone = phone("a").apply { set("units", "metric", 1) }
        phone.sync()
        phone.set("units", "imperial", 2)
        drive.before = { if (it.method == "PATCH") drive.folder("anna").clear() }
        phone.sync()

        assertEquals(mapOf("units" to "imperial"), phone("b").apply { sync() }.app)
    }

    @Test
    fun aFileFromANewerVersionOfTheAppIsLeftAloneAndSaid() {
        val newer = """{"version":2,"entries":"something else"}"""
        val id = drive.add("anna", "other.json", newer, modified = "2020-01-01T00:00:00.000Z")
        val phone = phone("a").apply { set("units", "metric", 1) }

        assertEquals("unreadable", failure { phone.sync() })
        assertEquals(newer, drive.folder("anna")[id]?.content)
        // This phone's own values still got there.
        assertEquals(2, drive.folder("anna").size)

        val mine = drive.folder("anna").values.last()
        mine.content = newer
        phone.set("units", "imperial", 2)
        assertEquals("unreadable", failure { phone.sync() })
        assertEquals(newer, mine.content)
    }

    @Test
    fun aDamagedFileOfAnotherPhoneIsKeptAndThisPhonesIsWrittenAgain() {
        val id = drive.add("anna", "other.json", """{"vers""", modified = "2020-01-01T00:00:00.000Z")
        val phone = phone("a").apply { set("units", "metric", 1) }
        phone.sync()
        drive.folder("anna").values.last().content = "damaged"
        phone.sync()

        assertEquals("""{"vers""", drive.folder("anna")[id]?.content)
        assertEquals(mapOf("units" to "metric"), phone("b").apply { sync() }.app)
    }

    @Test
    fun theFileOfAPhoneNobodyUsesAnyMoreGoesOnceAnotherHasItAll() {
        phone("old").apply { set("units", "metric", 1) }.sync()
        drive.now = "2027-06-01T10:00:00.000Z"
        val new = phone("new").apply {
            now = 1_811_800_000_000
            sync()
        }

        val files = drive.folder("anna").values
        assertEquals(listOf(new.values.fileName), files.map { it.name })
        assertEquals(mapOf("units" to "metric"), phone("newest").apply { sync() }.app)
    }

    @Test
    fun theFileOfAnUnusedPhoneStaysWhenWhatIsInItCannotBeSavedElsewhere() {
        phone("old").apply { set("units", "metric", 1) }.sync()
        refuseUploads(403, "storageQuotaExceeded")
        val new = phone("new").apply { now = 1_811_800_000_000 }

        assertEquals("full", failure { new.sync() })
        assertEquals(1, drive.folder("anna").size)
    }

    @Test
    fun aPhoneWhoseUnusedFileIsGoneSavesItsValuesAgain() {
        val old = phone("old").apply { set("units", "metric", 1) }
        old.sync()
        phone("new").apply { now = 1_811_800_000_000 }.sync()
        old.set("theme", "dark", 2)
        old.sync()

        assertEquals(mapOf("units" to "metric", "theme" to "dark"), phone("newest").apply { sync() }.app)
    }

    @Test
    fun aFileWithoutADateIsNotTakenForAnOldOne() {
        val old = phone("old").apply { set("units", "metric", 1) }
        old.sync()
        drive.folder("anna").values.single().modified = null
        phone("new").apply { now = 1_811_800_000_000 }.sync()

        assertTrue(drive.folder("anna").values.any { it.name == old.values.fileName })
    }

    @Test
    fun anAppThatSavedNothingLeavesNothingInTheirDrive() {
        phone("a").sync()

        assertEquals(0, drive.folder("anna").size)
    }

    @Test
    fun onlyOneSyncRunsAtOnceInTheWholeApp() {
        val phone = phone("a").apply { set("units", "metric", 1) }
        val started = CountDownLatch(1)
        val goOn = CountDownLatch(1)
        drive.before = {
            started.countDown()
            goOn.await(5, TimeUnit.SECONDS)
        }
        val first = FutureTask { phone.sync() }
        val second = FutureTask { DriveSync(phone.values, phone.access, drive.client).run {} }
        thread { first.run() }
        assertTrue(started.await(5, TimeUnit.SECONDS))
        val waiting = thread { second.run() }
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (waiting.state != Thread.State.WAITING) {
            assertTrue("The second didn't wait", System.nanoTime() < end)
            Thread.sleep(1)
        }
        assertFalse(second.isDone)
        goOn.countDown()
        first.get(5, TimeUnit.SECONDS)
        second.get(5, TimeUnit.SECONDS)

        // Both at once would each have made this phone's file.
        assertEquals(1, drive.folder("anna").size)
    }

    @Test
    fun aSyncWhosePageClosesWhileItWaitsEnds() {
        val phone = phone("a")
        val started = CountDownLatch(1)
        val goOn = CountDownLatch(1)
        drive.before = {
            started.countDown()
            goOn.await(5, TimeUnit.SECONDS)
        }
        val first = thread { phone.sync() }
        assertTrue(started.await(5, TimeUnit.SECONDS))
        val second = FutureTask { DriveSync(phone.values, phone.access, drive.client).run {} }
        thread { second.run() }.interrupt()

        val ended = assertThrows(ExecutionException::class.java) { second.get(5, TimeUnit.SECONDS) }
        assertTrue(ended.cause is InterruptedException)
        goOn.countDown()
        first.join()
        phone.sync()
    }

    @Test
    fun theTokenIsNowhereButInTheRequests() {
        val phone = phone("a").apply { set("units", "metric", 1) }
        phone.sync()

        drive.requests.forEach { assertFalse("token" in it.url.toString()) }
        folder.root.walk().filter { it.isFile }.forEach { assertFalse(it.path, "token" in it.readText()) }
    }
}
