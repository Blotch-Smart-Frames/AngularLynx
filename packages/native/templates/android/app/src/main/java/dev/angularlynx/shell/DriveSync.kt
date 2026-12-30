package dev.angularlynx.shell

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

/**
 * The app's own folder in the person's Google Drive, which neither they nor
 * other apps see into. It lets the app at none of their files.
 */
internal val GOOGLE_DRIVE = GoogleService(
    name = "Google Drive",
    scope = "https://www.googleapis.com/auth/drive.appdata",
    refusal = "The person didn't allow the app to keep its data in their Google Drive.",
)

/** The requests of [DriveSync]. */
internal class AppDataFolder(private val session: GoogleSession) {
    class Found(val id: String, val name: String, val checksum: String, val modified: String?)

    /** The Google account the person chose, as an ID that says nothing else about them. */
    fun account(): String =
        session.send(Request.Builder().url(API.newBuilder().addPathSegment("about").fields("user(permissionId)").build()))
            .optJSONObject("user")?.text("permissionId")
            ?: throw GoogleFailure(GoogleFailure.FAILED, "Google Drive didn't say whose it is.")

    /** Every file in the folder. */
    fun files(): List<Found> {
        val url = API.newBuilder()
            .addPathSegment("files")
            .addQueryParameter("spaces", "appDataFolder")
            .addQueryParameter("pageSize", FILES_A_PAGE)
            .fields("nextPageToken,files(id,name,md5Checksum,modifiedTime)")
            .build()
        val found = mutableListOf<Found>()
        var page: String? = null
        do {
            val body = session.send(
                Request.Builder().url(url.newBuilder().apply { page?.let { addQueryParameter("pageToken", it) } }.build()),
            )
            found += body.optJSONArray("files").items().mapNotNull(::found)
            page = body.text("nextPageToken")
        } while (page != null)
        return found
    }

    fun read(id: String): String =
        session.text(Request.Builder().url(file(id).addQueryParameter("alt", "media").build()))

    fun create(name: String, content: String): Found {
        val about = JSONObject().put("name", name).put("parents", JSONArray().put("appDataFolder"))
        val body = MultipartBody.Builder()
            .setType("multipart/related".toMediaType())
            .addPart(about.toString().toRequestBody(JSON))
            .addPart(content.toRequestBody(JSON))
            .build()
        return saved(Request.Builder().url(upload("multipart").build()).post(body))
    }

    fun update(id: String, content: String): Found =
        saved(Request.Builder().url(upload("media").addPathSegment(id).build()).patch(content.toRequestBody(JSON)))

    fun delete(id: String) {
        session.text(Request.Builder().url(file(id).build()).delete())
    }

    private fun saved(request: Request.Builder): Found =
        found(session.send(request)) ?: throw GoogleFailure(GoogleFailure.FAILED, "Google Drive didn't say what it saved.")

    private fun found(file: JSONObject): Found? {
        return Found(
            id = file.text("id") ?: return null,
            name = file.text("name").orEmpty(),
            checksum = file.text("md5Checksum") ?: return null,
            modified = file.text("modifiedTime"),
        )
    }

    private fun file(id: String) = API.newBuilder().addPathSegment("files").addPathSegment(id)

    private fun upload(type: String) =
        UPLOADS.newBuilder().addPathSegment("files").addQueryParameter("uploadType", type)
            .fields("id,name,md5Checksum,modifiedTime")

    private fun HttpUrl.Builder.fields(names: String) = addQueryParameter("fields", names)

    private companion object {
        val API = "https://www.googleapis.com/drive/v3/".toHttpUrl()
        val UPLOADS = "https://www.googleapis.com/upload/drive/v3/".toHttpUrl()
        val JSON = "application/json; charset=UTF-8".toMediaType()
        const val FILES_A_PAGE = "1000"
    }
}

/**
 * Keeps [values] and the app's folder in the person's Google Drive the same,
 * for [SyncedStorageModule].
 *
 * Every installation of the app has a file of its own there, with all it
 * knows, and reads the others'. One file for all of them would lose values:
 * Google Drive has no way to save a file only if nobody else changed it
 * meanwhile. A file no phone has changed for [UNUSED_DAYS] is deleted once
 * this phone's has everything in it.
 *
 * It never asks the person. It needs no phone, so the shell's unit tests
 * (DriveSyncTest) run it on the JVM, with a [client] that answers as Google
 * does.
 */
internal class DriveSync(
    private val values: SyncedValues,
    private val access: GoogleAccess,
    private val client: OkHttpClient = GOOGLE_CLIENT,
    private val now: () -> Long = { System.currentTimeMillis() },
    private val pause: (Long) -> Unit = { Thread.sleep(it) },
) {
    /**
     * Returns once Google Drive and the phone have the same. [changed] hears
     * the keys other phones changed as they arrive, also when the rest then
     * fails. One runs at a time in the whole app, and the next waits: it may
     * be for a value the one before has passed by.
     */
    fun run(changed: (Set<String>) -> Unit) {
        one.lockInterruptibly()
        try {
            try {
                sync(changed)
            } catch (_: GoogleTokenRefused) {
                // With a new token, and from the start: it may be for another
                // account.
                sync(changed)
            }
        } finally {
            one.unlock()
        }
    }

    private fun sync(changed: (Set<String>) -> Unit) {
        val session = GoogleSession(GOOGLE_DRIVE, access, client, pause, access::tokenWithoutAsking)
        val folder = AppDataFolder(session)
        val account = folder.account()
        session.renewsToken = false
        tell(values.join(account), changed)

        val files = folder.files()
        val mine = files.filter { it.name == values.fileName }.minByOrNull { it.id }
        val damaged = HashSet<String>()
        val newer = HashSet<String>()
        for (file in files) {
            if (values.hasSeen(account, file.id, file.checksum)) continue
            val entries = try {
                SyncedFile.read(folder.read(file.id))
            } catch (_: GoogleMissing) {
                // Another phone has just deleted it, with all of it in its own.
                continue
            } catch (_: SyncedFile.Newer) {
                newer += file.id
                continue
            }
            if (entries == null) {
                damaged += file.id
                continue
            }
            tell(values.merge(account, file.id, file.checksum, entries), changed)
        }
        if (mine != null && mine.id in newer) throw isTooOld()

        // Not one this phone couldn't read: what's in it is nowhere else.
        val unused = files.filter {
            it !== mine && it.id !in damaged && it.id !in newer && it.modified != null && it.modified < unusedSince()
        }
        val (entries, isPending) = values.toUpload(account)
        val isMissing = if (mine == null) entries.isNotEmpty() else mine.id in damaged
        if (isPending || isMissing || unused.isNotEmpty()) {
            val content = SyncedFile.write(entries)
            val saved = try {
                mine?.let { folder.update(it.id, content) }
            } catch (_: GoogleMissing) {
                null
            } ?: folder.create(values.fileName, content)
            values.uploaded(account, saved.id, saved.checksum, entries, files.mapTo(HashSet()) { it.id })
        }
        for (file in unused) {
            try {
                folder.delete(file.id)
            } catch (_: GoogleMissing) {
                // Another phone was first.
            }
        }
        if (newer.isNotEmpty()) throw isTooOld()
    }

    private fun isTooOld() = SyncedValuesFailure(
        SyncedValuesFailure.UNREADABLE,
        "A newer version of the app saved values in the person's Google Drive that this one can't read.",
    )

    private fun tell(keys: Set<String>, changed: (Set<String>) -> Unit) {
        if (keys.isNotEmpty()) changed(keys)
    }

    /**
     * The moment a file must be older than, as Google writes one, so the two
     * compare as text. A phone whose clock is wrong deletes only what it has
     * itself, and another phone whose file is gone saves a new one.
     */
    private fun unusedSince(): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.ROOT)
            .apply { timeZone = TimeZone.getTimeZone("UTC") }
            .format(Date(now() - TimeUnit.DAYS.toMillis(UNUSED_DAYS)))

    companion object {
        /** Long enough for a phone in a drawer, and few enough files to read. */
        const val UNUSED_DAYS = 180L

        private val one = ReentrantLock()
    }
}
