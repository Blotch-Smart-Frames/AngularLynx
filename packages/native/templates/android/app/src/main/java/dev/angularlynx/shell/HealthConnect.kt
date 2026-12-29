package dev.angularlynx.shell

import android.content.Context
import android.os.Build
import androidx.health.connect.client.HealthConnectClient
import java.io.File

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
 * Since when the app has had a permission of Health Connect's, in a file.
 * Health Connect gives an app nothing older than 30 days before that, unless
 * the person allows it (`READ_HEALTH_DATA_HISTORY`), doesn't say that it
 * leaves something out, and tells only the system when that was.
 *
 * So this notes when the app first saw a permission. For one it asked for,
 * that's as the person allowed it. One they allowed in Health Connect's
 * settings it sees later, and then takes less to be there than there is,
 * which is the safe way to be wrong. It's wrong the other way only for someone
 * who takes back every permission there and allows one again before the app
 * looks, which Android doesn't tell it.
 *
 * [HealthModule] and [StepHistory] both note it, since the first permission
 * counts, whichever of them asked. Auto Backup leaves the file out, as a new
 * phone's Health Connect starts anew.
 */
internal class AllowedSince(private val file: File, private val now: () -> Long = System::currentTimeMillis) {
    constructor(context: Context) : this(File(context.noBackupFilesDir, "angular-lynx-health-allowed"))

    /**
     * The time in milliseconds since 1970, for an app that has [granted] now,
     * or null when that's none. Health Connect forgets the time once the app
     * has none left, and so does this.
     */
    fun note(granted: Set<String>): Long? = synchronized(LOCK) {
        if (granted.isEmpty()) {
            file.delete()
            return null
        }
        val noted = if (file.exists()) file.readText().toLongOrNull() else null
        noted ?: now().also { file.writeText(it.toString()) }
    }

    private companion object {
        /** For the file, which both modules' instances write. */
        val LOCK = Any()
    }
}

private const val NO_HEALTH_CONNECT =
    "This phone doesn't have Health Connect, which keeps Android's health data: Android 14 and later have it built in, and Android 9 to 13 get it from Google Play."
