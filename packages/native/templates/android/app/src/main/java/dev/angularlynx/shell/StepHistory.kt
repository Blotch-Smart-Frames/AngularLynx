package dev.angularlynx.shell

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.time.TimeRangeFilter
import com.lynx.react.bridge.JavaOnlyMap
import java.time.Instant
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine

/**
 * `LynxMotion.stepsBetween()` on Android, for [PedometerModule]: the steps
 * Health Connect recorded between two times. The step counter is a total
 * since the phone started that counts only while an app listens, so Android
 * keeps its history in Health Connect instead, which the phone's own fitness
 * app and others write to. Health Connect is part of Android 14 and later,
 * and an app from Google Play on Android 9 to 13; its client library needs
 * Android 8.
 *
 * Reading needs Health Connect's own permission, `READ_STEPS`, apart from
 * the step counter's `ACTIVITY_RECOGNITION`: the first read asks for it with
 * Health Connect's screen, through MainActivity's launcher
 * ([PermissionHost.requestHealthPermissions]). Health Connect lets an app
 * read only what it recorded from 30 days before the person first granted
 * it.
 *
 * [read] answers `{ steps }`, or `{ error, message }`: `unavailable` without
 * Health Connect, `permission-denied` when the person doesn't allow it,
 * `busy` while another permission prompt is open, `failed` for anything
 * else.
 *
 * Only an app whose angular.json sets `permissions.stepHistory` has this
 * file, Health Connect's client library and the screen Health Connect opens
 * to say why the app reads the steps (StepHistoryRationaleActivity.kt): the
 * generator deletes them, and the lines between `// angular-lynx:step-history`
 * markers, from the others.
 */
class StepHistory(context: Context) {
    private val appContext = context.applicationContext

    // Health Connect's calls are suspending binder calls, kept off Lynx's
    // JavaScript thread, which calls [read].
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    // The latest request for the permission, which every read made while
    // it was open waits for and takes the answer of, rather than finding the
    // launcher busy, or asking again once the person refused: Health Connect
    // stops asking after two refusals. A read made after it closes asks
    // anew. [opened] counts the requests, so a read can tell whether one
    // opened since it was made. Both are read and set under [asking], a
    // plain lock rather than a coroutine's Mutex, so [read] can take them on
    // Lynx's thread as the call comes in.
    private var prompt: Deferred<Asked>? = null
    private var opened = 0
    private val asking = Any()

    // MainActivity's launcher runs on the UI thread.
    private val main = Handler(Looper.getMainLooper())

    // Set once Lynx lets the module go (a reload), so a request posted to
    // the UI thread before then isn't opened after.
    @Volatile private var closed = false

    private sealed interface Asked {
        data class Answered(val granted: Set<String>) : Asked

        data object Busy : Asked

        data object Closed : Asked
    }

    /**
     * The request open as a read is made, and how many had opened by then:
     * whatever opens from that moment on is one the read takes the answer
     * of.
     */
    private class Made(val open: Deferred<Asked>?, val opened: Int)

    /** Stops what's on its way: nobody's left to answer. */
    fun close() {
        closed = true
        scope.cancel()
    }

    /**
     * Calls [done] with the steps between [start] and [end], in
     * milliseconds since the epoch, asking for the permission through [host]
     * first if the app doesn't have it.
     */
    fun read(start: Double, end: Double, host: PermissionHost?, done: (JavaOnlyMap) -> Unit) {
        // The client library's minimum: it reads with java.time.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return done(failure(UNAVAILABLE, NO_HEALTH_CONNECT))
        }
        // Taken now, as the call comes in, rather than once the coroutine
        // runs: a request may be opened and answered before then, and this
        // read still takes that answer rather than asking again.
        val made = synchronized(asking) { Made(prompt?.takeIf { it.isActive }, opened) }
        scope.launch {
            val answer = try {
                answer(start, end, host, made)
            } catch (error: CancellationException) {
                throw error
            } catch (error: SecurityException) {
                // The person took the permission back between the check and
                // the read.
                failure(PERMISSION_DENIED, REFUSED)
            } catch (error: Exception) {
                failure(FAILED, error.message ?: "Health Connect couldn't read the steps.")
            }
            done(answer)
        }
    }

    private suspend fun answer(start: Double, end: Double, host: PermissionHost?, made: Made): JavaOnlyMap {
        when (HealthConnectClient.getSdkStatus(appContext)) {
            HealthConnectClient.SDK_AVAILABLE -> Unit
            HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED ->
                return failure(UNAVAILABLE, "Health Connect needs an update from Google Play before the app can read the steps.")
            else -> return failure(UNAVAILABLE, NO_HEALTH_CONNECT)
        }
        val client = HealthConnectClient.getOrCreate(appContext)
        when (val asked = allowed(client, host, made)) {
            is Asked.Answered -> if (READ_STEPS !in asked.granted) return failure(PERMISSION_DENIED, REFUSED)
            Asked.Busy -> return failure(BUSY, "Another permission prompt is open: try again once it's answered.")
            Asked.Closed -> return failure(FAILED, "The page closed before the person answered.")
        }
        val from = Instant.ofEpochMilli(start.toLong())
        val to = Instant.ofEpochMilli(end.toLong())
        // TimeRangeFilter refuses a range that ends where it starts, which
        // holds no steps.
        val steps = if (from.isBefore(to)) {
            client.aggregate(
                AggregateRequest(
                    metrics = setOf(StepsRecord.COUNT_TOTAL),
                    timeRangeFilter = TimeRangeFilter.between(from, to),
                ),
            )[StepsRecord.COUNT_TOTAL] ?: 0L
        } else {
            0L
        }
        return JavaOnlyMap().apply { putDouble("steps", steps.toDouble()) }
    }

    /**
     * The permissions the app has, after asking for [READ_STEPS] if it
     * doesn't have it yet.
     */
    private suspend fun allowed(client: HealthConnectClient, host: PermissionHost?, made: Made): Asked {
        val granted = client.permissionController.getGrantedPermissions()
        if (READ_STEPS in granted) return Asked.Answered(granted)
        val open = synchronized(asking) {
            made.open
                ?: prompt?.takeIf { it.isActive || opened > made.opened }
                ?: scope.async { ask(host) }.also {
                    prompt = it
                    opened++
                }
        }
        return open.await()
    }

    /**
     * Shows Health Connect's screen for [READ_STEPS], which answers with
     * what the person granted. Without a host nothing can ask, which is as
     * good as refused, as for the step counter.
     */
    private suspend fun ask(host: PermissionHost?): Asked =
        suspendCancellableCoroutine { continuation ->
            main.post {
                if (closed) return@post continuation.resume(Asked.Closed)
                if (host == null) return@post continuation.resume(Asked.Answered(emptySet()))
                val asked = try {
                    host.requestHealthPermissions(setOf(READ_STEPS)) { granted ->
                        continuation.resume(Asked.Answered(granted))
                    }
                } catch (_: IllegalStateException) {
                    // The activity's launcher throws once the activity is
                    // going.
                    return@post continuation.resume(Asked.Closed)
                }
                if (!asked) continuation.resume(Asked.Busy)
            }
        }

    private fun failure(code: String, message: String) = JavaOnlyMap().apply {
        putString("error", code)
        putString("message", message)
    }

    companion object {
        /** Health Connect's permission to read steps. */
        const val READ_STEPS = "android.permission.health.READ_STEPS"
        private const val BUSY = "busy"
        private const val FAILED = "failed"
        private const val PERMISSION_DENIED = "permission-denied"
        private const val UNAVAILABLE = "unavailable"
        private const val NO_HEALTH_CONNECT =
            "This phone doesn't have Health Connect, which keeps Android's step history: Android 14 and later have it built in, and Android 9 to 13 get it from Google Play."
        private const val REFUSED =
            "The person didn't allow the app to read their steps from Health Connect. Health Connect asks again until they've refused twice; after that, only its app permissions can allow it."
    }
}
