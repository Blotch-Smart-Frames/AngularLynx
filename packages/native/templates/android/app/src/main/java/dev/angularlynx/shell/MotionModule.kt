package dev.angularlynx.shell

import android.app.Activity
import android.app.Application
import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import kotlin.math.ceil
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.tasm.behavior.LynxContext

/**
 * The native module behind the runtime's `LynxMotion`, which calls it as
 * `NativeModules.AngularLynxMotion` (from the background thread, where
 * NativeModules lives). MainActivity registers it with itself as the param,
 * so the sensors stop while the activity is paused.
 *
 * `addWatch(id, sensor, interval)` adds a watch of a sensor that wants a
 * sample every `interval` milliseconds, or a shake handler; `removeWatch(id)`
 * removes it; and `availability` calls back with which sensors the phone
 * has. Each sensor runs at the shortest interval any of its watches asks
 * for, and each watch has a gate of its own (`MotionGates`), which spaces
 * the samples measured after it started by its own interval. The sensors are
 * `acceleration` (`TYPE_ACCELEROMETER`, in m/s² with gravity), `rotation`
 * (`TYPE_GYROSCOPE`, in rad/s), `orientation` (`TYPE_GAME_ROTATION_VECTOR`,
 * which leaves the magnetometer out, as a rotation matrix), `heading`
 * (`TYPE_ROTATION_VECTOR`'s azimuth, which uses it) and `shake`, which this
 * module hears from the accelerometer itself, so a shake costs the runtime
 * one event rather than 50 samples a second. None needs a permission: the
 * runtime asks for no more than 200 Hz, past which Android 12 wants
 * HIGH_SAMPLING_RATE_SENSORS.
 *
 * The samples go to the runtime in the `angularLynxMotion` global event, one
 * map with a flat array of numbers for each sensor that sampled, each sample
 * tagged with the id of the watch it's for (see `MotionBatch` in the
 * runtime's motion.ts), at most once every 16 ms: each event is work for
 * Lynx's engine thread, where Angular runs.
 *
 * The generator leaves this file, and the lines in MainActivity that
 * register it, out of an app whose angular.json doesn't set `motion`.
 */
class MotionModule : LynxContextModule {
    // Lynx creates a module through whichever of its constructors it finds.
    constructor(context: LynxContext) : super(context) {
        activity = null
        watchLifecycle()
    }

    constructor(context: LynxContext, param: Any?) : super(context, param) {
        activity = param as? Activity
        watchLifecycle()
    }

    private val activity: Activity?

    /** Everything below belongs to this thread, where the sensors call back. */
    private val thread = HandlerThread("AngularLynxMotion").apply { start() }
    private val handler = Handler(thread.looper)
    private val sensors = mLynxContext.getSystemService(Context.SENSOR_SERVICE) as SensorManager

    /** Each watch's gate, and each shake handler's. */
    private var gates = MotionGates()
    /**
     * The callback each gate with a held sample waits on, removed with the
     * held sample: a watch that stops, or the activity pausing, leaves no
     * work queued for as long as its interval.
     */
    private val awaiting = HashMap<Int, Runnable>()
    /** The rate each piece of hardware was registered at, to change it only on a change. */
    private val registered = HashMap<Int, Int>()
    private val batch = HashMap<String, MutableList<Double>>()
    private var flushScheduled = false
    private var lastFlush = 0L
    private var paused = false
    private var shakes = ShakeDetector()

    /**
     * The epoch time of the phone's start, read once: each sample's time is
     * its elapsed realtime from there, so the times only go forward, and
     * spacing and shakes go by them, even when the system's clock is changed.
     * They stay milliseconds since the epoch, as the runtime's `Date.now()`.
     */
    private val epochAtBootMs = System.currentTimeMillis() - SystemClock.elapsedRealtimeNanos() / 1_000_000.0
    private val rotation = FloatArray(9)
    private val angles = FloatArray(3)

    private val listener =
        object : SensorEventListener {
            override fun onSensorChanged(event: SensorEvent) = sample(event)

            override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) = Unit
        }

    private val lifecycle =
        object : Application.ActivityLifecycleCallbacks {
            override fun onActivityResumed(resumed: Activity) {
                if (resumed === activity) handler.post { paused = false; apply() }
            }

            override fun onActivityPaused(paused: Activity) {
                if (paused === activity) {
                    handler.post {
                        this@MotionModule.paused = true
                        // Samples from before the pause aren't sent after
                        // it, held or not, and aren't half of a shake with
                        // one after it either.
                        batch.clear()
                        gates.dropHeld()
                        cancelAwaiting()
                        shakes = ShakeDetector()
                        apply()
                    }
                }
            }

            override fun onActivityCreated(created: Activity, state: Bundle?) = Unit

            override fun onActivityStarted(started: Activity) = Unit

            override fun onActivityStopped(stopped: Activity) = Unit

            override fun onActivitySaveInstanceState(saved: Activity, state: Bundle) = Unit

            override fun onActivityDestroyed(destroyed: Activity) = Unit
        }

    /**
     * Stops the sensors while the activity is paused, where Lynx pauses the
     * runtime and nobody sees what they'd measure, and the battery would pay
     * for them.
     */
    private fun watchLifecycle() {
        (mLynxContext.applicationContext as? Application)?.registerActivityLifecycleCallbacks(lifecycle)
    }

    /**
     * Adds a watch, or a shake handler (whose interval is ignored), with a
     * gate of its own. Each call registers the sensors again, so a rate
     * Android refused is tried again when another watch asks for it.
     */
    @LynxMethod
    fun addWatch(id: Double, sensor: String, interval: Double) {
        val key = watchId(id) ?: return
        handler.post {
            // The runtime never gives an id twice; another caller that does
            // replaces the gate, and the old one's timer goes with it.
            awaiting.remove(key)?.let(handler::removeCallbacks)
            // From now, on the samples' clock: a sensor event measured before,
            // still queued behind this post, isn't the new watch's.
            gates.add(
                key,
                sensor,
                // At most the runtime's longest, 2³¹−1 ms, for anything else
                // that calls the module: a held sample waits that long on
                // postDelayed, whose deadline a longer one would overflow.
                if (sensor == "shake") 0.0 else interval.coerceIn(5.0, Int.MAX_VALUE.toDouble()),
                since = milliseconds(SystemClock.elapsedRealtimeNanos()),
            )
            apply()
        }
    }

    @LynxMethod
    fun removeWatch(id: Double) {
        val key = watchId(id) ?: return
        handler.post {
            awaiting.remove(key)?.let(handler::removeCallbacks)
            val sensor = gates.remove(key) ?: return@post
            if (!gates.watches(sensor)) {
                // Samples still waiting for the next event were for the
                // watches that just stopped.
                batch.remove(sensor)
                // A shake begun for the last listener can't be finished for the next.
                if (sensor == "shake") shakes = ShakeDetector()
            }
            apply()
        }
    }

    /**
     * A watch's id as the gates key it, or null for one that isn't a whole
     * Int, which toInt() would round or clamp into another watch's id: the
     * runtime only sends whole numbers, as iOS's `Int(exactly:)` checks.
     */
    private fun watchId(id: Double): Int? = id.toInt().takeIf { it.toDouble() == id }

    /** Calls back with which sensors the phone has. */
    @LynxMethod
    fun availability(callback: Callback) {
        callback.invoke(
            JavaOnlyMap().apply {
                putBoolean("acceleration", sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) != null)
                putBoolean("rotation", sensors.getDefaultSensor(Sensor.TYPE_GYROSCOPE) != null)
                putBoolean("orientation", sensors.getDefaultSensor(Sensor.TYPE_GAME_ROTATION_VECTOR) != null)
                putBoolean("heading", sensors.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR) != null)
            },
        )
    }

    override fun destroy() {
        (mLynxContext.applicationContext as? Application)?.unregisterActivityLifecycleCallbacks(lifecycle)
        handler.post {
            gates = MotionGates()
            cancelAwaiting()
            apply()
            thread.quitSafely()
        }
        super.destroy()
    }

    /** Registers each sensor at the shortest interval anything asks of it, or not at all. */
    private fun apply() {
        /** The interval a sensor's watches want, in microseconds. */
        fun wanted(sensor: String): Int? = if (paused) null else gates.interval(sensor)?.let { (it * 1000).toInt() }
        // The accelerometer serves the acceleration and the shakes.
        val shake = if (!paused && gates.watches("shake")) SHAKE_INTERVAL_US else null
        set(Sensor.TYPE_ACCELEROMETER, listOfNotNull(wanted("acceleration"), shake).minOrNull())
        set(Sensor.TYPE_GYROSCOPE, wanted("rotation"))
        set(Sensor.TYPE_GAME_ROTATION_VECTOR, wanted("orientation"))
        set(Sensor.TYPE_ROTATION_VECTOR, wanted("heading"))
    }

    private fun set(type: Int, interval: Int?) {
        if (registered[type] == interval) return
        val sensor = sensors.getDefaultSensor(type) ?: return
        val previous = registered.remove(type)
        if (previous != null) sensors.unregisterListener(listener, sensor)
        if (interval == null) return
        // The interval is a hint: Android may sample faster, which the gates
        // throttle. Recorded only when Android took it, so the next addWatch()
        // or removeWatch() tries again rather than finding it already registered.
        // If Android refuses the new rate, the watches that were running keep
        // the old one rather than getting nothing.
        if (sensors.registerListener(listener, sensor, interval, handler)) {
            registered[type] = interval
        } else if (previous != null && sensors.registerListener(listener, sensor, previous, handler)) {
            registered[type] = previous
        }
    }

    private fun sample(event: SensorEvent) {
        // One the sensor queued before the pause unregistered it.
        if (paused) return
        val t = milliseconds(event.timestamp)
        val v = event.values
        when (event.sensor.type) {
            Sensor.TYPE_ACCELEROMETER -> {
                val (x, y, z) = Triple(v[0].toDouble(), v[1].toDouble(), v[2].toDouble())
                if (gates.watches("acceleration")) offer("acceleration", doubleArrayOf(t, x, y, z))
                if (gates.watches("shake") && shakes.add(t, x, y, z)) {
                    // For the handlers listening now: one that starts later
                    // isn't sent a shake heard before it.
                    for (id in gates.ids("shake", t)) add("shake", doubleArrayOf(id.toDouble(), t))
                }
            }
            Sensor.TYPE_GYROSCOPE ->
                if (gates.watches("rotation")) {
                    offer("rotation", doubleArrayOf(t, v[0].toDouble(), v[1].toDouble(), v[2].toDouble()))
                }
            Sensor.TYPE_GAME_ROTATION_VECTOR ->
                if (gates.watches("orientation")) {
                    // Turns a vector in the phone's frame into the earth's,
                    // row by row: the matrix the runtime reads.
                    SensorManager.getRotationMatrixFromVector(rotation, v)
                    offer("orientation", doubleArrayOf(t, *rotation.map { it.toDouble() }.toDoubleArray()))
                }
            Sensor.TYPE_ROTATION_VECTOR ->
                if (gates.watches("heading")) {
                    SensorManager.getRotationMatrixFromVector(rotation, v)
                    SensorManager.getOrientation(rotation, angles)
                    // The azimuth: where the top of the phone points, in
                    // radians clockwise from magnetic north (π/2 when it
                    // points east), from -π to π, as degrees from 0 to 360.
                    val heading = (Math.toDegrees(angles[0].toDouble()) + 360) % 360
                    // The estimated accuracy, in radians, where the sensor
                    // gives one, and -1 where it doesn't. Android has no true
                    // north without the phone's location, so that's -1.
                    val accuracy = if (v.size > 4 && v[4] >= 0) Math.toDegrees(v[4].toDouble()) else -1.0
                    offer("heading", doubleArrayOf(t, heading, -1.0, accuracy))
                }
        }
    }

    /**
     * Hands a sample, its time first, to each watch of the sensor it's due
     * for, and holds it for the others (see `MotionGates`).
     */
    private fun offer(sensor: String, sample: DoubleArray) {
        val (due, held) = gates.offer(sensor, sample, now())
        for (id in due) add(sensor, doubleArrayOf(id.toDouble(), *sample))
        for (id in held) if (id !in awaiting) settle(id)
    }

    /**
     * Sends a gate's held sample if nothing newer has come for an interval,
     * or waits until then, and looks again: a newer one may have replaced it.
     */
    private fun settle(id: Int) {
        when (val settled = gates.settle(id, now())) {
            null -> Unit
            is MotionGates.Settled.Wait -> {
                val callback = Runnable {
                    awaiting.remove(id)
                    settle(id)
                }
                awaiting[id] = callback
                handler.postDelayed(callback, ceil(settled.ms).toLong())
            }
            is MotionGates.Settled.Send -> add(settled.sensor, doubleArrayOf(id.toDouble(), *settled.sample))
        }
    }

    /** Removes every gate's callback, when the held samples they wait for are dropped. */
    private fun cancelAwaiting() {
        awaiting.values.forEach(handler::removeCallbacks)
        awaiting.clear()
    }

    /** Milliseconds on the clock the handler's timers wait on, for when a held sample came. */
    private fun now(): Double = SystemClock.uptimeMillis().toDouble()

    /** Adds a sample to the next event, which goes at most every 16 ms. */
    private fun add(sensor: String, values: DoubleArray) {
        batch.getOrPut(sensor) { ArrayList() }.addAll(values.asList())
        if (flushScheduled) return
        flushScheduled = true
        val wait = maxOf(0L, lastFlush + FLUSH_INTERVAL_MS - SystemClock.uptimeMillis())
        handler.postDelayed({ flush() }, wait)
    }

    private fun flush() {
        flushScheduled = false
        lastFlush = SystemClock.uptimeMillis()
        if (batch.isEmpty()) return
        val map = JavaOnlyMap()
        for ((sensor, values) in batch) {
            map.putArray(sensor, JavaOnlyArray().apply { values.forEach { pushDouble(it) } })
        }
        batch.clear()
        mLynxContext.sendGlobalEvent(EVENT, JavaOnlyArray().apply { pushMap(map) })
    }

    /**
     * A sensor event's time (nanoseconds of elapsed realtime) in milliseconds
     * since the epoch, as the runtime's `Date.now()` counts, from the epoch
     * time of the phone's start read once (`epochAtBootMs`).
     */
    private fun milliseconds(timestamp: Long): Double = epochAtBootMs + timestamp / 1_000_000.0

    companion object {
        const val NAME = "AngularLynxMotion"
        const val EVENT = "angularLynxMotion"

        /** The least time between events, about a frame. */
        private const val FLUSH_INTERVAL_MS = 16L

        /** How often the accelerometer samples for shakes, in microseconds: the runtime's `SHAKE.intervalMs`. */
        private const val SHAKE_INTERVAL_US = 20_000
    }
}

/**
 * Each watch's gate and each shake handler's (issue #1021), so a watch's
 * samples don't depend on what else watches its sensor:
 *
 * - A watch gets a sample once its own interval has passed since the last it
 *   got, by the samples' times, with the runtime's rule (`due()` in
 *   motion.ts): up to a quarter of the interval early, 4 ms at most, counts.
 *   A watch slower than another beside it is spaced over every sample the
 *   sensor sends, not over what the faster one's spacing left. The sensor
 *   sends at the faster rate, so where the intervals don't divide, it gets
 *   the first sample its interval lets through, by the rule above: a 40 ms
 *   watch beside a 25 ms one gets one every 50 ms, and a 27 ms one takes
 *   the sample at 25.
 * - A gate is made when its watch starts, and takes no sample measured
 *   before then (`since`): one already in the next event isn't tagged for
 *   it, and neither is one still queued for the module's thread.
 * - A sample that comes too soon is held. If nothing newer comes within the
 *   watch's interval of it, it's sent then (`settle`), with its own time, so
 *   a sensor that goes quiet doesn't leave the watch on the reading before.
 *
 * Swift's `MotionGates` in the iOS shell is the same.
 */
internal class MotionGates {
    /** `since` is when it was made, on the samples' clock. */
    private class Gate(val sensor: String, val interval: Double, val since: Double) {
        /** The time of the last sample sent. */
        var last: Double? = null
        /** The latest sample held back as too soon, its time first. */
        var held: DoubleArray? = null
        /** When the held sample came, by `now`. */
        var heldAt = 0.0
    }

    /** What `settle` finds for a gate with a held sample. */
    sealed interface Settled {
        /** Wait this many milliseconds and look again. */
        data class Wait(val ms: Double) : Settled

        /** Send this sample of this sensor now. */
        class Send(val sensor: String, val sample: DoubleArray) : Settled
    }

    /** By id, so the oldest comes first. */
    private val gates = sortedMapOf<Int, Gate>()

    fun add(id: Int, sensor: String, interval: Double, since: Double = Double.NEGATIVE_INFINITY) {
        gates[id] = Gate(sensor, interval, since)
    }

    /** Removes a gate, and says which sensor it was for. */
    fun remove(id: Int): String? = gates.remove(id)?.sensor

    fun watches(sensor: String): Boolean = gates.values.any { it.sensor == sensor }

    /** The ids of the sensor's gates, oldest first: those made by `t`, the time of a sample, when it's given. */
    fun ids(sensor: String, t: Double = Double.POSITIVE_INFINITY): List<Int> =
        gates.filterValues { it.sensor == sensor && it.since <= t }.keys.toList()

    /** The shortest interval the sensor's gates want, the rate to run it at. */
    fun interval(sensor: String): Double? =
        gates.values.filter { it.sensor == sensor }.minOfOrNull { it.interval }

    /**
     * Offers a sample, its time first, that came at `now`, to each of the
     * sensor's gates: the ids it's due for, oldest first, which take it as
     * their last, and those that held it, whose `settle` sends it later.
     */
    fun offer(sensor: String, sample: DoubleArray, now: Double): Pair<List<Int>, List<Int>> {
        val due = ArrayList<Int>()
        val held = ArrayList<Int>()
        for ((id, gate) in gates) {
            if (gate.sensor != sensor || gate.since > sample[0]) continue
            val last = gate.last
            if (last != null && sample[0] - last < gate.interval - minOf(4.0, gate.interval / 4)) {
                gate.held = sample
                gate.heldAt = now
                held.add(id)
            } else {
                gate.last = sample[0]
                gate.held = null
                due.add(id)
            }
        }
        return due to held
    }

    /**
     * What's to do at `now` with a gate's held sample, or null when it holds
     * none: it's sent once an interval has passed since it came with nothing
     * newer, which would have replaced it or, being due, taken its place.
     * Sent, its time is the gate's last: the sensor was quiet for an interval
     * after it, so the next sample is due as it comes.
     */
    fun settle(id: Int, now: Double): Settled? {
        val gate = gates[id] ?: return null
        val held = gate.held ?: return null
        val wait = gate.heldAt + gate.interval - now
        // A timer can fire a hair early by this clock.
        if (wait > 1) return Settled.Wait(wait)
        gate.held = null
        gate.last = held[0]
        return Settled.Send(gate.sensor, held)
    }

    /** Drops every held sample: the activity paused, and none is sent after. */
    fun dropHeld() {
        for (gate in gates.values) gate.held = null
    }
}

/**
 * Hears a shake in accelerometer samples: the runtime's `ShakeDetector`
 * (`motion/motion-math.ts`), after Square's Seismic. A sample accelerates
 * past 13 m/s², and the phone is shaking when three quarters of the samples
 * of the last half second do, over a quarter of a second or more.
 */
private class ShakeDetector {
    private val times = ArrayDeque<Double>()
    private val fast = ArrayDeque<Boolean>()
    private var accelerating = 0
    private var quietUntil = Double.NEGATIVE_INFINITY

    fun add(t: Double, x: Double, y: Double, z: Double): Boolean {
        val accelerates = x * x + y * y + z * z > 13.0 * 13.0
        times.addLast(t)
        fast.addLast(accelerates)
        if (accelerates) accelerating++
        while (times.isNotEmpty() && times.first() < t - 500) {
            times.removeFirst()
            if (fast.removeFirst()) accelerating--
        }
        if (t < quietUntil) return false
        if (times.size < 4 || t - times.first() < 250 || accelerating * 4 < times.size * 3) return false
        times.clear()
        fast.clear()
        accelerating = 0
        quietUntil = t + 750
        return true
    }
}
