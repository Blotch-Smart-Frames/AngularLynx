package dev.angularlynx.shell

import android.content.Context
import android.os.Build
import androidx.health.connect.client.HealthConnectClient
import java.io.File
import java.io.IOException

/**
 * Why the app can't read from Health Connect on this phone, or null when it
 * can, for [HealthModule] and [StepHistory]. Health Connect is part of Android
 * 14 and later, and an app from Google Play on Android 9 to 13. Android has
 * none for a work profile.
 */
internal fun healthConnectUnavailable(context: Context): String? {
    // The client library's minimum: it reads with java.time.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return NO_HEALTH_CONNECT
    return when (HealthConnectClient.getSdkStatus(context)) {
        HealthConnectClient.SDK_AVAILABLE -> null
        // The client library says the same for an old Health Connect app and
        // for none, on a phone that can have it.
        HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED ->
            "This phone needs the Health Connect app, or an update to it, from Google Play before the app can read from it."
        else -> NO_HEALTH_CONNECT
    }
}

/**
 * A few lines the app keeps in [file] for its next run. A phone whose storage
 * is full can't write them. They're then kept for this run alone, since
 * what's noted here must not stop the app from reading Health Connect, which
 * is fine.
 *
 * The app can have two pages at once, each with modules of its own: a refresh
 * in the background goes on in its page when the person opens the app. So no
 * instance keeps the lines for itself. Each call reads what the others wrote,
 * and [update] lets none of them write in between.
 */
internal class Notes(private val file: File) {
    /**
     * The lines, or none when there's no file that can be read. One without
     * its end was cut short, and is left out: the start of a time is another
     * time, and of a permission's name can be another permission's.
     */
    fun read(): List<String> = synchronized(UNWRITTEN) {
        UNWRITTEN[file] ?: try {
            file.readText().split("\n").dropLast(1)
        } catch (_: IOException) {
            emptyList()
        }
    }

    /** Writes what [change] makes of the lines, unless that's the same, and returns it. */
    fun update(change: (List<String>) -> Collection<String>): List<String> = synchronized(UNWRITTEN) {
        val before = read()
        change(before).toList().also { if (it != before) write(it) }
    }

    /** Writes a file of its own first, so that failing leaves the lines there were. */
    private fun write(lines: List<String>) {
        val whole = File("${file.path}.new")
        val isWritten = try {
            whole.writeText(lines.joinToString("") { "$it\n" })
            whole.renameTo(file)
        } catch (_: IOException) {
            false
        }
        if (isWritten) UNWRITTEN.remove(file) else UNWRITTEN[file] = lines
    }

    fun clear(): Unit = synchronized(UNWRITTEN) {
        // Without a file there's nothing to write, or to fail at.
        if (file.exists() && !file.delete()) UNWRITTEN[file] = emptyList() else UNWRITTEN.remove(file)
    }

    private companion object {
        /** What couldn't be written, in place of what its file holds. */
        val UNWRITTEN = HashMap<File, List<String>>()
    }
}

/**
 * Since when the app has had a permission of Health Connect's, in a file.
 * Health Connect gives an app nothing older than 30 days before that, unless
 * the person allows it (`READ_HEALTH_DATA_HISTORY`), doesn't say that it
 * leaves something out, and tells only the system when that was.
 *
 * So this notes when the app first saw a permission. For one it asked for,
 * that's as the person allowed it. One they allowed in Health Connect's
 * settings, or while the app was still built without this, it sees later, and
 * then takes less to be there than there is, which is the safe way to be
 * wrong. It's wrong the other way only for someone who takes back every
 * permission there and allows one again before the app looks, which Android
 * doesn't tell it.
 *
 * [HealthModule] and [StepHistory] both note it, since the first permission
 * counts, whichever of them asked. Auto Backup leaves the file out, as a new
 * phone's Health Connect starts anew.
 */
internal class AllowedSince(file: File, private val now: () -> Long = System::currentTimeMillis) {
    constructor(context: Context) : this(File(context.noBackupFilesDir, "angular-lynx-health-allowed"))

    private val notes = Notes(file)

    /**
     * The time in milliseconds since 1970, for an app that has [granted] now,
     * or null when that's none. Health Connect forgets the time once the app
     * has none left, and so does this.
     */
    fun note(granted: Set<String>): Long? {
        if (granted.isEmpty()) {
            notes.clear()
            return null
        }
        // The first to look notes the time, and the others find it there.
        return notes.update { lines -> lines.takeIf { time(it) != null } ?: listOf(now().toString()) }.let(::time)
    }

    private fun time(lines: List<String>) = lines.firstOrNull()?.toLongOrNull()
}

private const val NO_HEALTH_CONNECT =
    "This phone doesn't have Health Connect, which keeps Android's health data: Android 14 and later have it built in, and Android 9 to 13 get it from Google Play."
