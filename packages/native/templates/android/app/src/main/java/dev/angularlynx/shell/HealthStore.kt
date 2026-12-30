package dev.angularlynx.shell

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.aggregate.AggregateMetric
import androidx.health.connect.client.aggregate.AggregationResult
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ExerciseSegment
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.FloorsClimbedRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord
import androidx.health.connect.client.records.HydrationRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.records.metadata.DataOrigin
import androidx.health.connect.client.request.AggregateGroupByDurationRequest
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ChangesTokenRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import java.time.Duration
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import kotlin.reflect.KClass

/** What a metric comes to: a total, or an average with the least and the most. */
internal data class Amount(val value: Double, val min: Double? = null, val max: Double? = null)

/** A time someone was asleep, with the parts whatever recorded it told apart. */
@RequiresApi(Build.VERSION_CODES.O)
internal data class Night(
    val start: Instant,
    val end: Instant,
    val stages: List<Stage> = emptyList(),
    val source: String = "",
) {
    /** A part of it, with Health Connect's number for what the person was doing. */
    data class Stage(val start: Instant, val end: Instant, val type: Int)
}

/** A workout, with Health Connect's number for what the person did. */
@RequiresApi(Build.VERSION_CODES.O)
internal data class Session(
    val start: Instant,
    val end: Instant,
    val type: Int,
    /** How long they paused or rested, which isn't part of the workout. */
    val paused: Duration = Duration.ZERO,
    val source: String = "",
    val energy: Double? = null,
    val distance: Double? = null,
)

/**
 * What [HealthReader] asks Health Connect: [HealthConnectStore] on a phone,
 * and a stand-in in the unit tests, which run on the JVM without it.
 *
 * Data goes by the name `LynxHealth` has for it. A read throws a
 * SecurityException without the permission for it, and also in the background
 * without [HealthReader.BACKGROUND].
 */
internal interface HealthStore {
    /** Why the app can't read Health Connect on this phone, or null when it can. */
    fun unavailable(): String?

    /** The permissions the app's manifest declares, which are the ones it can ask for. */
    val declared: Set<String>

    /**
     * Those of [HealthReader.HISTORY] and [HealthReader.BACKGROUND] that this
     * phone's Health Connect knows. Older ones have neither, and allow
     * neither.
     */
    fun known(): Set<String>

    /** The Health Connect permissions the app has. */
    suspend fun granted(): Set<String>

    /** What [metric] comes to from [start] to [end], or null without any data. */
    suspend fun amount(metric: String, start: Instant, end: Instant): Amount?

    /**
     * What [metric] comes to in each [every] from [start] to [end], by when
     * each starts, without those that have no data.
     */
    suspend fun amounts(metric: String, start: Instant, end: Instant, every: Duration): Map<Instant, Amount>

    /** Each time the heart rate's variability was measured, in milliseconds. */
    suspend fun variability(start: Instant, end: Instant): List<Pair<Instant, Double>>

    /** The nights that start from [start] to [end]. */
    suspend fun nights(start: Instant, end: Instant): List<Night>

    /**
     * The workouts that start from [start] to [end], each with its energy
     * and distance if [granted] allows reading them.
     */
    suspend fun sessions(start: Instant, end: Instant, granted: Set<String>): List<Session>

    /** Where [changedSince] starts from for [data]: now. */
    suspend fun mark(data: Set<String>): String

    /** Whether any of the [mark]'s data changed since. */
    suspend fun changedSince(mark: String): Boolean
}

/** [HealthStore] with Health Connect's client library. */
@RequiresApi(Build.VERSION_CODES.O)
internal class HealthConnectStore(private val context: Context) : HealthStore {
    private val client by lazy { HealthConnectClient.getOrCreate(context) }

    override fun unavailable() = healthConnectUnavailable(context)

    override val declared: Set<String> by lazy {
        val app = context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS)
        app.requestedPermissions.orEmpty().toSet()
    }

    override fun known(): Set<String> = FEATURES.filterValues { feature ->
        client.features.getFeatureStatus(feature) == HealthConnectFeatures.FEATURE_STATUS_AVAILABLE
    }.keys

    override suspend fun granted(): Set<String> = client.permissionController.getGrantedPermissions()

    override suspend fun amount(metric: String, start: Instant, end: Instant): Amount? {
        val aggregate = AGGREGATES.getValue(metric)
        val request = AggregateRequest(aggregate.metrics, TimeRangeFilter.between(start, end))
        return aggregate.of(client.aggregate(request))
    }

    override suspend fun amounts(
        metric: String,
        start: Instant,
        end: Instant,
        every: Duration,
    ): Map<Instant, Amount> {
        val aggregate = AGGREGATES.getValue(metric)
        val request = AggregateGroupByDurationRequest(aggregate.metrics, TimeRangeFilter.between(start, end), every)
        return client.aggregateGroupByDuration(request)
            .mapNotNull { group -> aggregate.of(group.result)?.let { group.startTime to it } }
            .toMap()
    }

    override suspend fun variability(start: Instant, end: Instant) =
        readAll(HeartRateVariabilityRmssdRecord::class, start, end)
            .map { it.time to it.heartRateVariabilityMillis }

    override suspend fun nights(start: Instant, end: Instant) =
        readAll(SleepSessionRecord::class, start, end).map { night ->
            Night(
                night.startTime,
                night.endTime,
                night.stages.map { Night.Stage(it.startTime, it.endTime, it.stage) },
                nameOf(night.metadata.dataOrigin),
            )
        }

    override suspend fun sessions(start: Instant, end: Instant, granted: Set<String>): List<Session> {
        val totals = setOf("activeEnergy", "distance").filter { HEALTH_PERMISSIONS[it] in granted }
        return readAll(ExerciseSessionRecord::class, start, end).map { session ->
            // Health Connect keeps them apart from the workout. Only what the
            // app that recorded the workout measured is the workout's own.
            val amounts = if (totals.isEmpty()) {
                null
            } else {
                client.aggregate(
                    AggregateRequest(
                        totals.flatMap { AGGREGATES.getValue(it).metrics }.toSet(),
                        TimeRangeFilter.between(session.startTime, session.endTime),
                        setOf(session.metadata.dataOrigin),
                    ),
                )
            }
            Session(
                session.startTime,
                session.endTime,
                session.exerciseType,
                session.segments.filter { it.segmentType in PAUSES }
                    .fold(Duration.ZERO) { paused, it -> paused + Duration.between(it.startTime, it.endTime) },
                nameOf(session.metadata.dataOrigin),
                amounts?.let { AGGREGATES.getValue("activeEnergy").of(it) }?.value,
                amounts?.let { AGGREGATES.getValue("distance").of(it) }?.value,
            )
        }
    }

    override suspend fun mark(data: Set<String>): String =
        client.getChangesToken(ChangesTokenRequest(data.map(RECORDS::getValue).toSet()))

    override suspend fun changedSince(mark: String): Boolean {
        val changes = client.getChanges(mark)
        // Health Connect keeps a month of changes. After longer there may be
        // some, and there's no telling.
        return changes.changesTokenExpired || changes.changes.isNotEmpty()
    }

    /** The records of [type] that start from [start] to [end], by when they start. */
    private suspend fun <T : Record> readAll(type: KClass<T>, start: Instant, end: Instant): List<T> {
        val records = mutableListOf<T>()
        var page: String? = null
        do {
            val response = client.readRecords(
                ReadRecordsRequest(type, TimeRangeFilter.between(start, end), pageToken = page),
            )
            records += response.records
            page = response.pageToken
        } while (!page.isNullOrEmpty())
        return records
    }

    /**
     * The name of the app that recorded something, or its package's name once
     * it's gone from the phone. The manifest's `<queries>` lets this app see
     * the ones that write to Health Connect.
     */
    private fun nameOf(origin: DataOrigin): String = names.getOrPut(origin.packageName) {
        val packages = context.packageManager
        try {
            val app = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                packages.getApplicationInfo(origin.packageName, PackageManager.ApplicationInfoFlags.of(0))
            } else {
                packages.getApplicationInfo(origin.packageName, 0)
            }
            packages.getApplicationLabel(app).toString()
        } catch (_: PackageManager.NameNotFoundException) {
            origin.packageName
        }
    }

    private val names = ConcurrentHashMap<String, String>()

    /** What Health Connect works out for a metric, and how to read it. */
    private class Aggregate(val metrics: Set<AggregateMetric<*>>, private val read: (AggregationResult) -> Amount?) {
        fun of(result: AggregationResult): Amount? =
            // Some versions of Health Connect total nothing to 0, which isn't
            // the 0 that someone's tracker recorded.
            read(result)?.takeUnless { it.value == 0.0 && result.dataOrigins.isEmpty() }
    }

    private companion object {
        val FEATURES = mapOf(
            HealthReader.HISTORY to HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_HISTORY,
            HealthReader.BACKGROUND to HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND,
        )

        /** What Health Connect leaves out of how long someone worked out. */
        val PAUSES = setOf(ExerciseSegment.EXERCISE_SEGMENT_TYPE_PAUSE, ExerciseSegment.EXERCISE_SEGMENT_TYPE_REST)

        fun <T : Any> total(metric: AggregateMetric<T>, number: (T) -> Double) =
            Aggregate(setOf(metric)) { result -> result[metric]?.let { Amount(number(it)) } }

        fun <T : Any> average(
            average: AggregateMetric<T>,
            min: AggregateMetric<T>,
            max: AggregateMetric<T>,
            number: (T) -> Double,
        ) = Aggregate(setOf(average, min, max)) { result ->
            result[average]?.let { Amount(number(it), result[min]?.let(number), result[max]?.let(number)) }
        }

        /** In the units LynxHealth promises. The variability has none: see [variability]. */
        val AGGREGATES = mapOf(
            "steps" to total(StepsRecord.COUNT_TOTAL) { it.toDouble() },
            "distance" to total(DistanceRecord.DISTANCE_TOTAL) { it.inMeters },
            "flightsClimbed" to total(FloorsClimbedRecord.FLOORS_CLIMBED_TOTAL) { it },
            "activeEnergy" to
                total(ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL) { it.inKilocalories },
            "exerciseTime" to
                total(ExerciseSessionRecord.EXERCISE_DURATION_TOTAL) { it.toMillis() / 60_000.0 },
            "water" to total(HydrationRecord.VOLUME_TOTAL) { it.inMilliliters },
            "heartRate" to
                average(HeartRateRecord.BPM_AVG, HeartRateRecord.BPM_MIN, HeartRateRecord.BPM_MAX) { it.toDouble() },
            "restingHeartRate" to average(
                RestingHeartRateRecord.BPM_AVG,
                RestingHeartRateRecord.BPM_MIN,
                RestingHeartRateRecord.BPM_MAX,
            ) { it.toDouble() },
            "weight" to
                average(WeightRecord.WEIGHT_AVG, WeightRecord.WEIGHT_MIN, WeightRecord.WEIGHT_MAX) { it.inKilograms },
        )

        /** What to watch for changes to each. */
        val RECORDS: Map<String, KClass<out Record>> = mapOf(
            "steps" to StepsRecord::class,
            "distance" to DistanceRecord::class,
            "flightsClimbed" to FloorsClimbedRecord::class,
            "activeEnergy" to ActiveCaloriesBurnedRecord::class,
            "exerciseTime" to ExerciseSessionRecord::class,
            "water" to HydrationRecord::class,
            "heartRate" to HeartRateRecord::class,
            "restingHeartRate" to RestingHeartRateRecord::class,
            "heartRateVariability" to HeartRateVariabilityRmssdRecord::class,
            "weight" to WeightRecord::class,
            "sleep" to SleepSessionRecord::class,
            "workouts" to ExerciseSessionRecord::class,
        )
    }
}

/**
 * Health Connect's permission to read each kind of data LynxHealth names, as
 * the generator declares them (`HEALTH_CONNECT_PERMISSIONS`). It has no
 * Activity rings, stand time or time in daylight.
 */
internal val HEALTH_PERMISSIONS: Map<String, String> = mapOf(
    "steps" to "READ_STEPS",
    "distance" to "READ_DISTANCE",
    "flightsClimbed" to "READ_FLOORS_CLIMBED",
    "activeEnergy" to "READ_ACTIVE_CALORIES_BURNED",
    "exerciseTime" to "READ_EXERCISE",
    "water" to "READ_HYDRATION",
    "heartRate" to "READ_HEART_RATE",
    "restingHeartRate" to "READ_RESTING_HEART_RATE",
    "heartRateVariability" to "READ_HEART_RATE_VARIABILITY",
    "weight" to "READ_WEIGHT",
    "sleep" to "READ_SLEEP",
    "workouts" to "READ_EXERCISE",
).mapValues { (_, name) -> "android.permission.health.$name" }
