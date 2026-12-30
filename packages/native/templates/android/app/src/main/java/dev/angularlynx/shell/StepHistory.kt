package dev.angularlynx.shell

import android.content.Context
import androidx.core.content.ContextCompat
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.time.TimeRangeFilter
import com.lynx.react.bridge.JavaOnlyMap
import java.time.Instant
import java.util.concurrent.Executor
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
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
 * file: the generator deletes it, and the lines between
 * `// angular-lynx:step-history` markers, from the others. It shares Health
 * Connect's client library and the screen that says why the app reads from it
 * (HealthConnectRationaleActivity.kt) with [HealthModule].
 *
 * The internal constructor takes Health Connect ([Health]), the UI thread
 * and the dispatcher apart, so the shell's unit tests (StepHistoryTest.kt,
 * in app/src/test) can hold one read's permission check while another
 * read's request is answered, which the emulator can't.
 */
class StepHistory internal constructor(
    private val health: Health,
    private val since: AllowedSince,
    // MainActivity's launcher runs on the UI thread.
    private val main: Executor,
    // Health Connect's calls are suspending binder calls, kept off Lynx's
    // JavaScript thread, which calls [read].
    dispatcher: CoroutineDispatcher,
) {
    constructor(context: Context) : this(
        HealthConnect(context.applicationContext),
        AllowedSince(context.applicationContext),
        ContextCompat.getMainExecutor(context),
        Dispatchers.Default,
    )

    private val scope = CoroutineScope(SupervisorJob() + dispatcher)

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

    // Set once Lynx lets the module go (a reload), so a request posted to
    // the UI thread before then isn't opened after.
    @Volatile private var closed = false

    private sealed interface Asked {
        data class Answered(val granted: Set<String>) : Asked

        data object Busy : Asked

        data object Closed : Asked

        data object NoScreen : Asked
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
        // Taken now, as the call comes in, rather than once the coroutine
        // runs: a request may be opened and answered before then, and this
        // read still takes that answer rather than asking again.
        val made = synchronized(asking) { Made(prompt?.takeIf { it.isActive }, opened) }
        scope.launch {
            val answer = try {
                answer(start, end, host, made)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                failure(FAILED, error.message ?: "Health Connect couldn't read the steps.")
            }
            done(answer)
        }
    }

    private suspend fun answer(start: Double, end: Double, host: PermissionHost?, made: Made): JavaOnlyMap {
        health.unavailable()?.let { return failure(UNAVAILABLE, it) }
        when (val asked = allowed(host, made)) {
            is Asked.Answered -> if (READ_STEPS !in asked.granted) return failure(PERMISSION_DENIED, REFUSED)
            Asked.Busy -> return failure(BUSY, "Another permission prompt is open: try again once it's answered.")
            Asked.Closed -> return failure(FAILED, "The page closed before the person answered.")
            Asked.NoScreen -> return PermissionPrompt.noScreen.let { failure(it.code, it.message) }
        }
        val from = start.toLong()
        val to = end.toLong()
        // TimeRangeFilter refuses a range that ends where it starts, which
        // holds no steps.
        val steps = try {
            if (from < to) health.steps(from, to) else 0L
        } catch (_: SecurityException) {
            // Health Connect throws the same for two things: the person took
            // the permission back since the check above, or the app is in
            // the background, where reading needs a permission of its own
            // (READ_HEALTH_DATA_IN_BACKGROUND) that the shell doesn't ask
            // for. Only the first is a refusal (issue #1712).
            return if (READ_STEPS in granted()) {
                failure(FAILED, NOT_IN_FRONT)
            } else {
                failure(PERMISSION_DENIED, REFUSED)
            }
        }
        return JavaOnlyMap().apply { putDouble("steps", steps.toDouble()) }
    }

    /** The permissions the app has, noting since when it has had one. */
    private suspend fun granted(): Set<String> = health.granted().also(since::note)

    /**
     * The permissions the app has, after asking for [READ_STEPS] if it
     * doesn't have it yet.
     */
    private suspend fun allowed(host: PermissionHost?, made: Made): Asked {
        val granted = granted()
        if (READ_STEPS in granted) return Asked.Answered(granted)
        val open = synchronized(asking) {
            made.open
                ?: prompt?.takeIf { it.isActive || opened > made.opened }
                ?: scope.async { ask(host).also(::noteAllowed) }.also {
                    prompt = it
                    opened++
                }
        }
        return open.await()
    }

    /**
     * Notes that the person allowed the steps, as they do: the app may next
     * look for its permissions days later, and `LynxHealth` goes by when it
     * had the first. Nothing to note when they refused, and that says nothing
     * of the permissions the app had already, since Android 14 and later
     * answer only about the one that was asked for.
     */
    private fun noteAllowed(asked: Asked) {
        if (asked is Asked.Answered && READ_STEPS in asked.granted) since.note(asked.granted)
    }

    /**
     * Shows Health Connect's screen for [READ_STEPS], which answers with
     * what the person granted. Without a host there's no screen to ask on,
     * so they refused nothing, as for the step counter's prompt.
     */
    private suspend fun ask(host: PermissionHost?): Asked =
        suspendCancellableCoroutine { continuation ->
            main.execute {
                if (closed) return@execute continuation.resume(Asked.Closed)
                if (host == null) return@execute continuation.resume(Asked.NoScreen)
                val asked = try {
                    host.requestHealthPermissions(setOf(READ_STEPS)) { granted ->
                        continuation.resume(Asked.Answered(granted))
                    }
                } catch (_: IllegalStateException) {
                    // The activity's launcher throws once the activity is
                    // going.
                    return@execute continuation.resume(Asked.Closed)
                }
                if (!asked) continuation.resume(Asked.Busy)
            }
        }

    private fun failure(code: String, message: String) = JavaOnlyMap().apply {
        putString("error", code)
        putString("message", message)
    }

    /**
     * What [StepHistory] asks Health Connect: [HealthConnect] on a phone,
     * and a stand-in in the unit tests, which run on the JVM without it.
     */
    internal interface Health {
        /** Why the app can't read Health Connect on this phone, or null when it can. */
        fun unavailable(): String?

        /** The Health Connect permissions the app has. */
        suspend fun granted(): Set<String>

        /** The steps recorded between [start] and [end], in milliseconds since the epoch. */
        suspend fun steps(start: Long, end: Long): Long
    }

    private class HealthConnect(private val context: Context) : Health {
        private val client by lazy { HealthConnectClient.getOrCreate(context) }

        override fun unavailable(): String? = healthConnectUnavailable(context)

        override suspend fun granted(): Set<String> = client.permissionController.getGrantedPermissions()

        override suspend fun steps(start: Long, end: Long): Long =
            client.aggregate(
                AggregateRequest(
                    metrics = setOf(StepsRecord.COUNT_TOTAL),
                    timeRangeFilter = TimeRangeFilter.between(Instant.ofEpochMilli(start), Instant.ofEpochMilli(end)),
                ),
            )[StepsRecord.COUNT_TOTAL] ?: 0L
    }

    companion object {
        /** Health Connect's permission to read steps. */
        const val READ_STEPS = "android.permission.health.READ_STEPS"
        private const val BUSY = "busy"
        private const val FAILED = "failed"
        private const val PERMISSION_DENIED = "permission-denied"
        private const val UNAVAILABLE = "unavailable"
        private const val NOT_IN_FRONT =
            "Health Connect refused to read the steps, though the person allowed it, as it does for an app in the background. Read them while the app is in front."
        private const val REFUSED =
            "The person didn't allow the app to read their steps from Health Connect. Health Connect asks again until they've refused twice; after that, only its app permissions can allow it."
    }
}
