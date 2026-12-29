package dev.angularlynx.shell

import android.os.Build
import androidx.annotation.RequiresApi
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import java.io.File
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.temporal.ChronoUnit
import java.util.concurrent.Executor
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The permissions the person has been asked for, in a file, since Health
 * Connect says only what they allowed. Not in the preferences: Auto Backup
 * would carry those to a new phone, whose Health Connect has asked nothing.
 */
internal class AskedPermissions(file: File) {
    private val notes = Notes(file)
    private var names: Set<String>? = null

    @Synchronized
    operator fun contains(name: String): Boolean = name in read()

    @Synchronized
    fun add(more: Set<String>) {
        val all = read() + more
        if (all == names) return
        names = all
        notes.write(all.toList())
    }

    private fun read(): Set<String> = names ?: notes.read().toSet().also { names = it }
}

/**
 * What [HealthModule] answers the runtime's `LynxHealth` with, from Health
 * Connect ([HealthStore]). The module says what each call takes and answers.
 *
 * Everything it needs of the phone comes from outside, so the shell's unit
 * tests (HealthReaderTest.kt, in app/src/test) can change the clocks, refuse a
 * permission and hold one request open during another, which the emulator
 * can't.
 *
 * It needs Android 8, for java.time.
 */
@RequiresApi(Build.VERSION_CODES.O)
internal class HealthReader(
    private val store: HealthStore,
    private val asked: AskedPermissions,
    private val since: AllowedSince,
    // Null without an activity, during a refresh in the background: nothing
    // can ask there.
    private val host: PermissionHost?,
    // MainActivity's launcher runs on the UI thread.
    private val main: Executor,
    // Health Connect's calls are suspending binder calls, kept off Lynx's
    // JavaScript thread.
    dispatcher: CoroutineDispatcher,
    /** Whether the person can see the app, which can't ask otherwise. */
    private val inFront: () -> Boolean,
    private val zone: () -> ZoneId = ZoneId::systemDefault,
    /** Tells the runtime that what a watch watches changed. */
    private val changed: (Int) -> Unit,
) {
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)

    /** Why a call can't be answered, with one of LynxHealth's codes. */
    private class Refusal(
        val code: String,
        override val message: String,
        /** For a read of what's too old: when what the app may read starts. */
        val readableFrom: Instant? = null,
    ) : Exception(message)

    // One request at a time. A read that waits for another's finds its own
    // data asked about.
    private val asking = Mutex()

    // Which closing of Health Connect's screen last asked for each
    // permission, so that a request made while it was open, as a second tap
    // on a button does, takes that answer rather than asking again: after two
    // refusals Health Connect never asks for a permission again.
    private val closings = HashMap<String, Int>()

    @Volatile private var closing = 0

    // Set once Lynx lets the module go (a reload), so a request posted to
    // the UI thread before then isn't opened after.
    @Volatile private var closed = false

    /** Stops what's on its way: nobody's left to answer. */
    fun close() {
        closed = true
        scope.cancel()
    }

    fun permission(data: List<String>, done: (JavaOnlyMap) -> Unit) = answer(done) { status(data) }

    fun requestPermission(data: List<String>, done: (JavaOnlyMap) -> Unit) {
        // Taken now, as the call comes in, rather than once the coroutine
        // runs: the open request may close before then.
        val made = closing
        answer(done) {
            val wanted = readable(data)
            if (wanted.isNotEmpty()) ask(wanted, made)
            status(data)
        }
    }

    fun refused(data: List<String>, done: (JavaOnlyMap) -> Unit) = answer(done) {
        // Nobody can refuse what the phone doesn't have.
        if (readable(data).isEmpty()) return@answer JavaOnlyMap()
        val granted = granted()
        val refused = data.filter { name ->
            val permission = readable(listOf(name)).singleOrNull()
            permission != null && permission !in granted && wasAsked(permission)
        }
        JavaOnlyMap().apply {
            putArray("refused", JavaOnlyArray().apply { refused.forEach { pushString(it) } })
        }
    }

    fun readings(metric: String, start: Long, end: Long, hourly: Boolean, done: (JavaOnlyMap) -> Unit) =
        answer(done) {
            val (from, to) = Instant.ofEpochMilli(start) to Instant.ofEpochMilli(end)
            val readings = read(metric, from, to) {
                val buckets = buckets(from, to, hourly, zone())
                if (metric == VARIABILITY) variability(buckets) else amounts(metric, buckets)
            }
            list("readings", readings) { (bucket, amount) ->
                putTimes(bucket.start, bucket.end)
                putDouble("value", amount.value)
                amount.min?.let { putDouble("min", it) }
                amount.max?.let { putDouble("max", it) }
                // HealthKit's is another measure, whose numbers aren't
                // comparable with these.
                if (metric == VARIABILITY) putString("measure", "rmssd")
            }
        }

    fun sleep(start: Long, end: Long, done: (JavaOnlyMap) -> Unit) = answer(done) {
        val (from, to) = Instant.ofEpochMilli(start) to Instant.ofEpochMilli(end)
        val parts = read("sleep", from, to) {
            started(from, to) { early, late -> store.nights(early, late) }
                .flatMap { night -> parts(night).map { it to night.source } }
                .filter { (part) -> part.end > from && part.start < to }
                .sortedBy { (part) -> part.start }
        }
        list("stages", parts) { (part, source) ->
            putTimes(part.start, part.end)
            putString("stage", part.stage)
            putString("source", source)
        }
    }

    fun workouts(start: Long, end: Long, done: (JavaOnlyMap) -> Unit) = answer(done) {
        val (from, to) = Instant.ofEpochMilli(start) to Instant.ofEpochMilli(end)
        val sessions = read("workouts", from, to) {
            val granted = granted()
            started(from, to) { early, late -> store.sessions(early, late, granted) }
                .filter { it.end > from && it.start < to }
                .sortedBy { it.start }
        }
        list("workouts", sessions) { session ->
            putTimes(session.start, session.end)
            putString("activity", ACTIVITIES[session.type] ?: "other")
            putDouble("duration", (Duration.between(session.start, session.end) - session.paused).toMillis() / 1000.0)
            session.energy?.let { putDouble("energy", it) }
            session.distance?.let { putDouble("distance", it) }
            putString("source", session.source)
        }
    }

    fun activityRings(done: (JavaOnlyMap) -> Unit) = answer(done) {
        throw Refusal(UNAVAILABLE, missing("activityRings"))
    }

    // What the person is asked.

    /**
     * The permissions the app has, noting since when it has had one. The
     * person has answered about each, though not always to this module: they
     * may have allowed it to `LynxMotion.stepsBetween()`, or in Health
     * Connect's settings. If they take it back, that's a refusal.
     */
    private suspend fun granted(): Set<String> = store.granted().also {
        since.note(it)
        asked.add(it)
    }

    /** The permissions of those of [data] the app can read on this phone. */
    private fun readable(data: List<String>): Set<String> {
        if (store.unavailable() != null) return emptySet()
        return data.mapNotNull(HEALTH_PERMISSIONS::get).filter { it in store.declared }.toSet()
    }

    private suspend fun status(data: List<String>): JavaOnlyMap {
        val wanted = readable(data)
        val permission = when {
            wanted.isEmpty() -> "unsupported"
            unasked(wanted, granted()).isEmpty() -> "asked"
            else -> "undetermined"
        }
        return JavaOnlyMap().apply { putString("permission", permission) }
    }

    /**
     * Whether the person has answered about a permission the app doesn't have.
     * Android 14 and later also remember a first refusal themselves, such as
     * one of `LynxMotion.stepsBetween()`'s READ_STEPS.
     */
    private fun wasAsked(permission: String) = permission in asked || host?.canAskAgain(permission) == true

    /**
     * What the person can allow besides the data itself, which Health Connect
     * asks about only once they've allowed some.
     */
    private fun extras(): Set<String> = store.known().filter { it in store.declared }.toSet()

    /** Those of [wanted], and of what goes with it, that the person hasn't been asked about. */
    private fun unasked(wanted: Set<String>, granted: Set<String>): List<String> {
        val all = if (wanted.any { it in granted }) wanted + extras() else wanted
        return (all - granted).filterNot(::wasAsked)
    }

    /**
     * Shows Health Connect's screen for those of [wanted] the person hasn't
     * been asked about. With [made], for an app that asks again, also for
     * those they refused, but for one they were asked for since then.
     * [withExtras] asks for the [extras] even when that's all there is to ask.
     *
     * Health Connect shows nothing, for any of them, when one has been refused
     * for good. So those Android says it would show again go with the new
     * ones, and those it can't tell about only by themselves.
     */
    private suspend fun ask(
        wanted: Set<String>,
        made: Int? = null,
        withExtras: Boolean = made != null,
    ) = asking.withLock {
        val granted = granted()
        val missing = wanted - granted
        val isRefusedBefore = { name: String -> made != null && (closings[name] ?: 0) <= made }
        val wouldShow = { name: String ->
            !wasAsked(name) || (isRefusedBefore(name) && host?.canAskAgain(name) == true)
        }
        var data = missing.filter(wouldShow).toSet()
        val others = (extras() - granted).filter(wouldShow).toSet()
        val isForOthers = withExtras && others.isNotEmpty() && wanted.any { it in granted }
        if (data.isEmpty() && !isForOthers) data = missing.filter(isRefusedBefore).toSet()
        if (data.isEmpty() && !isForOthers) return@withLock
        val names = data + others
        // The answer leaves out what the app had already: Android 14 and
        // later answer only about what was asked for.
        val now = granted + show(names)
        // The person hasn't seen the others when they allowed no data.
        val seen = if (wanted.any { it in now }) names else data
        asked.add(seen)
        closing++
        seen.forEach { closings[it] = closing }
        // A watch may have waited for this.
        check.trySend(Unit)
    }

    /** Shows Health Connect's screen for [names], and gives those the person allowed. */
    private suspend fun show(names: Set<String>): Set<String> {
        val host = host ?: throw Refusal(PERMISSION_DENIED, NOT_ASKED)
        while (true) {
            open(host, names)?.let { return it }
            // Another permission's prompt is open. Health Connect's comes
            // after it, as iOS has its sheets wait for each other.
            delay(PROMPT_WAIT_MS)
        }
    }

    private suspend fun open(host: PermissionHost, names: Set<String>): Set<String>? =
        suspendCancellableCoroutine { continuation ->
            main.execute {
                when {
                    closed -> return@execute
                    host.isAsking() -> continuation.resume(null)
                    // Android doesn't open a screen over another app, and
                    // wouldn't say so: the request would stay open.
                    !inFront() -> continuation.resumeWithException(Refusal(PERMISSION_DENIED, NOT_ASKED))
                    else -> try {
                        val shown = host.requestHealthPermissions(names) { continuation.resume(it) }
                        if (!shown) continuation.resume(null)
                    } catch (_: IllegalStateException) {
                        // The activity's launcher throws once the activity
                        // is going.
                        continuation.resumeWithException(Refusal(FAILED, "The page closed before the person answered."))
                    }
                }
            }
        }

    // What it reads.

    /**
     * What [work] reads of [data] from [start] to [end], or nothing when the
     * person refused it, as on iOS, which doesn't say that they did.
     */
    private suspend fun <T> read(
        data: String,
        start: Instant,
        end: Instant,
        work: suspend () -> List<T>,
    ): List<T> {
        store.unavailable()?.let { throw Refusal(UNAVAILABLE, it) }
        val permission = HEALTH_PERMISSIONS[data] ?: throw Refusal(UNAVAILABLE, missing(data))
        if (permission !in store.declared) {
            throw Refusal(
                UNAVAILABLE,
                "The app doesn't say that it reads \"$data\" on Android: add it to \"data\" in angular.json's permissions.health.",
            )
        }
        ask(setOf(permission))
        if (permission !in granted()) return emptyList()
        if (start < end) reachBack(start, permission)
        return try {
            work()
        } catch (_: SecurityException) {
            // Health Connect throws the same for two things: the person took
            // the permission back since the check above, or the app is in the
            // background without the permission to read there.
            if (permission in granted()) throw Refusal(FAILED, NOT_IN_FRONT)
            emptyList()
        }
    }

    /**
     * Refuses to read from [start] when that's before the app may read. Health
     * Connect would leave out what's older and say nothing, so days with data
     * would look like days without. First asks for [HISTORY], if the app
     * declares it and nobody has: this read needs it.
     */
    private suspend fun reachBack(start: Instant, permission: String) {
        if (start >= (readableFrom() ?: return) - ANSWER_TIME) return
        if (HISTORY in extras() && !wasAsked(HISTORY)) ask(setOf(permission), withExtras = true)
        val from = readableFrom() ?: return
        val why = when (HISTORY) {
            !in store.declared -> "Reading further back needs \"history\": true in angular.json's permissions.health, and the person's permission for it."
            !in store.known() -> "This phone's Health Connect can't let it read further back."
            else -> "The person didn't allow it to read further back."
        }
        throw Refusal(
            UNAVAILABLE,
            "Health Connect lets the app read only what's from $from on, 30 days before the person first allowed it. $why",
            from,
        )
    }

    /** When what the app may read starts, or null when nothing's too old. */
    private suspend fun readableFrom(): Instant? {
        val granted = granted()
        if (HISTORY in granted) return null
        return since.note(granted)?.let(Instant::ofEpochMilli)?.minus(READABLE_BEFORE)
    }

    /** An hour or a day of the person's, and the part of it the range covers. */
    private class Bucket(val start: Instant, val end: Instant, val from: Instant, val to: Instant) {
        val isWhole get() = from == start && to == end
        val length: Duration get() = Duration.between(start, end)
    }

    /**
     * The hours or the days on the person's clock from [start] to [end]. A day
     * has 23 or 25 hours when the clocks change.
     */
    private fun buckets(start: Instant, end: Instant, hourly: Boolean, zone: ZoneId): List<Bucket> {
        // The day an empty range is in would be one, without a moment to read.
        if (start == end) return emptyList()
        val buckets = mutableListOf<Bucket>()
        var from: ZonedDateTime = start.atZone(zone).let {
            // Some places change the clocks at midnight, and have no 0:00
            // that day.
            if (hourly) it.truncatedTo(ChronoUnit.HOURS) else it.toLocalDate().atStartOfDay(zone)
        }
        while (from.toInstant() < end) {
            val to = if (hourly) {
                // Where the clocks change by half an hour, the hour after
                // starts on the hour again.
                from.plusHours(1).truncatedTo(ChronoUnit.HOURS).takeIf { it.isAfter(from) } ?: from.plusHours(1)
            } else {
                from.toLocalDate().plusDays(1).atStartOfDay(zone)
            }
            val (first, last) = from.toInstant() to to.toInstant()
            // Where the clocks go back by half an hour, the hour that a range
            // starts in can be the second half of one that began before.
            if (last > start) buckets += Bucket(first, last, maxOf(first, start), minOf(last, end))
            from = to
        }
        return buckets
    }

    /**
     * What [metric] comes to in each of [buckets] that has data. Health
     * Connect limits how often an app reads, so buckets of the same length go
     * in one read, and only those the range or a change of the clocks cuts
     * short have their own.
     */
    private suspend fun amounts(metric: String, buckets: List<Bucket>): List<Pair<Bucket, Amount>> {
        val amounts = mutableListOf<Pair<Bucket, Amount>>()
        var next = 0
        while (next < buckets.size) {
            val first = buckets[next]
            val run = buckets.subList(next, buckets.size).take(MOST_BUCKETS)
                .takeWhile { it.isWhole && it.length == first.length }
            if (run.size > 1) {
                val found = store.amounts(metric, first.start, run.last().end, first.length)
                run.forEach { bucket -> found[bucket.start]?.let { amounts += bucket to it } }
                next += run.size
            } else {
                store.amount(metric, first.from, first.to)?.let { amounts += first to it }
                next++
            }
        }
        return amounts
    }

    /** The heart rate's variability, which Health Connect only lists. */
    private suspend fun variability(buckets: List<Bucket>): List<Pair<Bucket, Amount>> {
        if (buckets.isEmpty()) return emptyList()
        val measured = store.variability(buckets.first().from, buckets.last().to).sortedBy { (time) -> time }
        var next = 0
        return buckets.mapNotNull { bucket ->
            val values = mutableListOf<Double>()
            while (next < measured.size && measured[next].first < bucket.to) values += measured[next++].second
            if (values.isEmpty()) null else bucket to Amount(values.average(), values.min(), values.max())
        }
    }

    /**
     * What [work] reads from [LONGEST] before [from] to [to]. Health Connect
     * finds a record by when it starts, so a night that began before the range
     * isn't in it, though the rest of it is.
     */
    private suspend fun <T> started(from: Instant, to: Instant, work: suspend (Instant, Instant) -> List<T>): List<T> =
        if (from < to) work(from - LONGEST, to) else emptyList()

    /** A part of a night, as LynxHealth names it. */
    private class Part(val start: Instant, val end: Instant, val stage: String)

    /**
     * A night's parts. What none of its stages covers is `asleep`, all of it
     * for something that tells no stages apart: Health Connect counts all of a
     * night but the stages awake as sleep.
     */
    private fun parts(night: Night): List<Part> {
        val parts = mutableListOf<Part>()
        var reached = night.start
        val sleepUntil = { time: Instant ->
            // An app that rounds its stages leaves a moment between them.
            if (Duration.between(reached, time) >= LEAST_GAP) parts += Part(reached, time, ASLEEP)
        }
        for (stage in night.stages.sortedBy { it.start }) {
            sleepUntil(stage.start)
            parts += Part(stage.start, stage.end, STAGES[stage.type] ?: ASLEEP)
            reached = maxOf(reached, stage.end)
        }
        sleepUntil(night.end)
        return parts
    }

    // What changes.

    private class Watch(val data: Set<String>) {
        /** What the app can read of it, once the person has been asked. */
        var readable: Set<String>? = null

        /** Where the changes to that, which it hasn't heard of, start. */
        var mark = ""
    }

    private val watches = HashMap<Int, Watch>()
    private var checking: Job? = null
    private val check = Channel<Unit>(Channel.CONFLATED)

    @Volatile private var isResumed = inFront()

    /**
     * Calls [changed] with [id] after each change to any of [data], until
     * [unwatch]. Health Connect tells an app nothing by itself, so this asks
     * it, now and then while the app is in front, and as it comes back. It
     * waits until the person has been asked about them all, and never asks.
     */
    fun watch(id: Int, data: List<String>): Unit = synchronized(watches) {
        watches[id] = Watch(data.toSet())
        if (checking == null) checking = scope.launch { checkOnAndOn() }
        check.trySend(Unit)
    }

    fun unwatch(id: Int): Unit = synchronized(watches) {
        watches.remove(id)
        if (watches.isEmpty()) {
            checking?.cancel()
            checking = null
        }
    }

    /** The app is in front again, or no longer. */
    fun resumed(isResumed: Boolean) {
        this.isResumed = isResumed
        if (isResumed) check.trySend(Unit)
    }

    private suspend fun checkOnAndOn() {
        while (true) {
            if (isResumed) {
                withTimeoutOrNull(CHECK_EVERY_MS) { check.receive() }
            } else {
                check.receive()
            }
            if (!isResumed) continue
            for ((id, watch) in synchronized(watches) { watches.toMap() }) {
                try {
                    if (isChanged(watch)) changed(id)
                } catch (error: CancellationException) {
                    throw error
                } catch (_: Exception) {
                    // The app went to the background meanwhile, or it has read
                    // too often. The next time finds the same changes.
                }
            }
        }
    }

    private suspend fun isChanged(watch: Watch): Boolean {
        val permissions = readable(watch.data.toList())
        val granted = if (permissions.isEmpty()) emptySet() else granted()
        if ((permissions - granted).any { !wasAsked(it) }) return false
        val before = watch.readable
        val now = watch.data.filter { HEALTH_PERMISSIONS[it] in permissions intersect granted }.toSet()
        if (now == before && (now.isEmpty() || !store.changedSince(watch.mark))) return false
        // From here on, before the app is told: it reads what changed until
        // then.
        if (now.isNotEmpty()) watch.mark = store.mark(now)
        watch.readable = now
        // What the person allowed since, or took back, reads differently too.
        return before != null
    }

    // How it answers.

    private fun answer(done: (JavaOnlyMap) -> Unit, work: suspend () -> JavaOnlyMap) {
        scope.launch {
            done(
                try {
                    work()
                } catch (error: CancellationException) {
                    throw error
                } catch (refusal: Refusal) {
                    failure(refusal.code, refusal.message).apply {
                        refusal.readableFrom?.let { putDouble("readableFrom", it.toEpochMilli().toDouble()) }
                    }
                } catch (error: Exception) {
                    failure(FAILED, error.message ?: "Health Connect couldn't read the data.")
                },
            )
        }
    }

    private fun failure(code: String, message: String) = JavaOnlyMap().apply {
        putString("error", code)
        putString("message", message)
    }

    private fun <T> list(name: String, items: List<T>, item: JavaOnlyMap.(T) -> Unit) = JavaOnlyMap().apply {
        putArray(
            name,
            JavaOnlyArray().apply { items.forEach { pushMap(JavaOnlyMap().apply { item(it) }) } },
        )
    }

    private fun JavaOnlyMap.putTimes(start: Instant, end: Instant) {
        putDouble("start", start.toEpochMilli().toDouble())
        putDouble("end", end.toEpochMilli().toDouble())
    }

    companion object {
        /** Health Connect's permission to read what's older than 30 days. */
        const val HISTORY = "android.permission.health.READ_HEALTH_DATA_HISTORY"

        /** Health Connect's permission to read in the background. */
        const val BACKGROUND = "android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND"

        /** How often a watch asks for changes, in milliseconds. */
        const val CHECK_EVERY_MS = 30_000L

        /** How long to wait for another permission's prompt, in milliseconds. */
        const val PROMPT_WAIT_MS = 250L

        /** How long before its first permission Health Connect lets an app read. */
        val READABLE_BEFORE: Duration = Duration.ofDays(30)

        /**
         * How much earlier than that a read may still start. An app that wants
         * the last 30 days works out the start before Health Connect's screen
         * opens, and the person takes a while to answer it, which would make
         * the very first read start too early.
         */
        val ANSWER_TIME: Duration = Duration.ofMinutes(10)

        /** Fewer than the 5000 Health Connect gives in one read. */
        const val MOST_BUCKETS = 1000

        /** Longer than any night, and than all but the longest workouts. */
        val LONGEST: Duration = Duration.ofDays(7)

        private val LEAST_GAP = Duration.ofMinutes(1)
        private const val VARIABILITY = "heartRateVariability"
        private const val ASLEEP = "asleep"
        private const val FAILED = "failed"
        private const val PERMISSION_DENIED = "permission-denied"
        private const val UNAVAILABLE = "unavailable"
        private const val NOT_ASKED =
            "The person hasn't been asked about this data, and Android can ask only while the app is in front."
        private const val NOT_IN_FRONT =
            "Health Connect refused to read the data, though the person allowed it, as it does for an app in the background. Reading there needs \"background\": true in angular.json's permissions.health, and the person's permission for it."

        private fun missing(data: String) = "Android has no \"$data\": Health Connect doesn't keep it."

        /**
         * Health Connect's stages, by number. Those without a name here, one
         * that's unknown and one that says only that the person slept, are
         * `asleep`, as Health Connect counts them.
         */
        private val STAGES = mapOf(1 to "awake", 3 to "awake", 4 to "core", 5 to "deep", 6 to "rem", 7 to "awake")

        /**
         * Health Connect's workouts, by number, as HealthKit names the same
         * ones. One that HealthKit has no name for, or only for a part of,
         * keeps Health Connect's.
         */
        private val ACTIVITIES = mapOf(
            2 to "badminton", 4 to "baseball", 5 to "basketball", 8 to "cycling", 9 to "cycling",
            10 to "bootCamp", 11 to "boxing", 13 to "calisthenics", 14 to "cricket", 16 to "dance",
            25 to "elliptical", 26 to "exerciseClass", 27 to "fencing", 28 to "americanFootball",
            29 to "australianFootball", 31 to "discSports", 32 to "golf", 33 to "guidedBreathing",
            34 to "gymnastics", 35 to "handball", 36 to "highIntensityIntervalTraining", 37 to "hiking",
            38 to "hockey", 39 to "skatingSports", 44 to "martialArts", 46 to "paddleSports",
            47 to "paragliding", 48 to "pilates", 50 to "racquetball", 51 to "climbing", 52 to "hockey",
            53 to "rowing", 54 to "rowing", 55 to "rugby", 56 to "running", 57 to "running",
            58 to "sailing", 59 to "underwaterDiving", 60 to "skatingSports", 61 to "skiing",
            62 to "snowboarding", 63 to "snowshoeing", 64 to "soccer", 65 to "softball", 66 to "squash",
            // HealthKit's `stairClimbing` is the machine.
            68 to "stairs", 69 to "stairClimbing", 70 to "strengthTraining", 71 to "flexibility",
            72 to "surfingSports", 73 to "swimming", 74 to "swimming", 75 to "tableTennis", 76 to "tennis",
            78 to "volleyball", 79 to "walking", 80 to "waterPolo", 81 to "traditionalStrengthTraining",
            82 to "wheelchair", 83 to "yoga",
        )
    }
}
