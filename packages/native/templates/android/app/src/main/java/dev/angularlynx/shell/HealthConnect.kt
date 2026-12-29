package dev.angularlynx.shell

import android.content.Context
import android.os.Build
import androidx.health.connect.client.HealthConnectClient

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

private const val NO_HEALTH_CONNECT =
    "This phone doesn't have Health Connect, which keeps Android's health data: Android 14 and later have it built in, and Android 9 to 13 get it from Google Play."
