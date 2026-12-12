package dev.angularlynx.shell

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import androidx.core.content.ContextCompat
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.tasm.behavior.LynxContext

/**
 * The native module behind the runtime's `LynxMotion` counting steps
 * (`steps()`, `stepsBetween()` and the physical activity permission), which
 * calls it as `NativeModules.AngularLynxPedometer` (from the background
 * thread, where NativeModules lives). MainActivity registers it with its
 * [PermissionHost] as the param. The sensors are [MotionModule]'s, which
 * need no permission.
 *
 * - `permission` answers `{ permission }`: `granted`, `denied` (the person
 *   refused when this module asked) or `undetermined`, without asking.
 *   Android can't tell an app whether a permission it doesn't hold was ever
 *   asked for, so until this module has asked, it's `undetermined`. Android
 *   9 and earlier grant it at install: `ACTIVITY_RECOGNITION` is a runtime
 *   permission from Android 10.
 * - `requestPermission` asks for `ACTIVITY_RECOGNITION` through
 *   MainActivity's prompt, and answers `{ permission }` once the person has
 *   chosen.
 * - `availability` answers `{ steps }`: whether the phone has a step
 *   counter (`TYPE_STEP_COUNTER`). Most emulators don't.
 * - `startSteps(id)` asks first if it needs to, starts counting for the
 *   subscription `id`, and answers `{ since }`, the time it counts from in
 *   milliseconds since the epoch; or `{ error, message }`:
 *   `permission-denied`, `unavailable` without a step counter, `busy` while
 *   another module's prompt is open, `failed`. Each new count goes to the
 *   runtime as the `angularLynxSteps` global event, `{ id, steps, timestamp }`.
 * - `stopSteps(id)` stops it, and doesn't answer.
 * - `stepsBetween(start, end)` answers `{ steps }`, the steps Health
 *   Connect recorded between the two times in milliseconds since the
 *   epoch, in an app whose angular.json sets `permissions.stepHistory`
 *   ([StepHistory]), which asks for Health Connect's `READ_STEPS` rather
 *   than `ACTIVITY_RECOGNITION`; or `{ error, message }` as `startSteps`.
 *   Without it, it answers `{ error: "unavailable" }`: the step counter is
 *   a total since the phone started, and keeps no history.
 *
 * The step counter counts only while an app is registered for it, so this
 * stays registered while the activity is paused, which costs little: the
 * counter is a low-power sensor that counts in hardware. A subscription's
 * count is the counter less its value at the first reading after it began.
 *
 * Only an app whose angular.json sets `permissions.motion` declares
 * `ACTIVITY_RECOGNITION` and has this module: the generator deletes it, and
 * the lines between `MainActivity.kt`'s `// angular-lynx:pedometer`
 * markers, from the others. An app without `permissions.stepHistory` loses
 * the lines between this file's `// angular-lynx:step-history` markers, and
 * one with it those between `// angular-lynx:no-step-history` markers.
 */
class PedometerModule : LynxContextModule {
    // Lynx creates a module through whichever of its constructors it finds.
    constructor(context: LynxContext) : super(context) {
        host = null
    }

    constructor(context: LynxContext, param: Any?) : super(context, param) {
        host = param as? PermissionHost
    }

    private val host: PermissionHost?

    // Every field below is read and written on this one thread, which the
    // methods (called from Lynx's JavaScript thread), the prompt's answer and
    // the step counter post to, so nothing needs a lock.
    private val thread = HandlerThread(NAME).apply { start() }
    private val handler = Handler(thread.looper)

    // The activity's permission prompt runs on the UI thread.
    private val main = Handler(Looper.getMainLooper())

    private val sensors = mLynxContext.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val counter: Sensor? = sensors.getDefaultSensor(Sensor.TYPE_STEP_COUNTER)

    // Whether the person refused when this module asked.
    private var refused = false

    private enum class Answer { GRANTED, DENIED, BUSY, CLOSED }

    // Who's waiting for the prompt this module has open, so a second call
    // joins it instead of opening another.
    private val askers = mutableListOf<(Answer) -> Unit>()

    // Set once Lynx lets the module go (a reload), so a prompt posted to the
    // UI thread before then isn't opened after, as ContactsModule's.
    @Volatile private var closed = false

    /**
     * A subscription's count: the counter's value it counts from, null until
     * the first reading after it began, and the count last sent.
     */
    private class Watch {
        var base: Float? = null
        var last = 0
    }

    private val watches = HashMap<Int, Watch>()

    // angular-lynx:step-history
    /** Health Connect's step history, for [stepsBetween]. */
    private val history = StepHistory(mLynxContext)
    // /angular-lynx:step-history

    /** The counter's latest value, while it's registered. */
    private var latest: Float? = null

    /**
     * The epoch time of the phone's start, read once, as MotionModule's: the
     * counter stamps its readings with the elapsed realtime.
     */
    private val epochAtBootMs = System.currentTimeMillis() - SystemClock.elapsedRealtimeNanos() / 1_000_000.0

    private val listener =
        object : SensorEventListener {
            override fun onSensorChanged(event: SensorEvent) = counted(event)

            override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) = Unit
        }

    override fun destroy() {
        closed = true
        // angular-lynx:step-history
        history.close()
        // /angular-lynx:step-history
        handler.post {
            answerAll(Answer.CLOSED)
            watches.clear()
            apply()
            thread.quitSafely()
        }
        super.destroy()
    }

    @LynxMethod
    fun permission(callback: Callback) {
        handler.post { callback.invoke(permissionAnswer()) }
    }

    @LynxMethod
    fun requestPermission(callback: Callback) {
        handler.post {
            whenAnswered { answer ->
                when (answer) {
                    Answer.CLOSED -> callback.invoke(failure(FAILED, PAGE_CLOSED))
                    Answer.BUSY -> callback.invoke(failure(BUSY, PROMPT_OPEN))
                    else -> callback.invoke(permissionAnswer())
                }
            }
        }
    }

    @LynxMethod
    fun availability(callback: Callback) {
        callback.invoke(JavaOnlyMap().apply { putBoolean("steps", counter != null) })
    }

    @LynxMethod
    fun startSteps(id: Double, callback: Callback) {
        // A whole Int, as MotionModule's watchId() checks.
        val key = id.toInt().takeIf { it.toDouble() == id }
            ?: return callback.invoke(failure(FAILED, "The subscription's id isn't a whole number."))
        // Without a step counter there's nothing to ask the person for.
        if (counter == null) return callback.invoke(failure(UNAVAILABLE, NO_STEP_COUNTER))
        handler.post {
            whenAnswered { answer ->
                when (answer) {
                    Answer.CLOSED -> callback.invoke(failure(FAILED, PAGE_CLOSED))
                    Answer.BUSY -> callback.invoke(failure(BUSY, PROMPT_OPEN))
                    Answer.DENIED -> callback.invoke(failure("permission-denied", refusal()))
                    Answer.GRANTED -> {
                        // From the latest reading, when the counter's already
                        // running for another subscription; otherwise from
                        // the first one, which Android sends once it's
                        // registered.
                        watches[key] = Watch().apply { base = latest }
                        apply()
                        if (registered) {
                            callback.invoke(JavaOnlyMap().apply { putDouble("since", System.currentTimeMillis().toDouble()) })
                        } else {
                            watches.remove(key)
                            callback.invoke(failure(FAILED, "Android didn't start the step counter."))
                        }
                    }
                }
            }
        }
    }

    @LynxMethod
    fun stopSteps(id: Double) {
        val key = id.toInt().takeIf { it.toDouble() == id } ?: return
        handler.post {
            if (watches.remove(key) != null) apply()
        }
    }

    @LynxMethod
    fun stepsBetween(start: Double, end: Double, callback: Callback) {
        // angular-lynx:step-history
        return history.read(start, end, host) { callback.invoke(it) }
        // /angular-lynx:step-history
        // angular-lynx:no-step-history
        callback.invoke(
            failure(
                UNAVAILABLE,
                "The step counter keeps no history: Android keeps it in Health Connect, which the app reads with angular.json's permissions.stepHistory. Count from now with LynxMotion.steps() instead.",
            ),
        )
        // /angular-lynx:no-step-history
    }

    /** Whether the listener is registered for the counter. */
    private var registered = false

    /** Registers the counter while a subscription counts, and only then. */
    private fun apply() {
        val sensor = counter ?: return
        val wanted = watches.isNotEmpty()
        if (wanted == registered) return
        if (wanted) {
            registered = sensors.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_NORMAL, handler)
        } else {
            sensors.unregisterListener(listener, sensor)
            registered = false
            latest = null
        }
    }

    private fun counted(event: SensorEvent) {
        val value = event.values[0]
        latest = value
        val timestamp = epochAtBootMs + event.timestamp / 1_000_000.0
        for ((id, watch) in watches) {
            val base = watch.base ?: value.also { watch.base = it }
            val steps = (value - base).toInt()
            if (steps == watch.last) continue
            watch.last = steps
            mLynxContext.sendGlobalEvent(
                EVENT,
                JavaOnlyArray().apply {
                    pushMap(
                        JavaOnlyMap().apply {
                            putInt("id", id)
                            putInt("steps", steps)
                            putDouble("timestamp", timestamp)
                        },
                    )
                },
            )
        }
    }

    private fun granted(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
            ContextCompat.checkSelfPermission(mLynxContext, Manifest.permission.ACTIVITY_RECOGNITION) ==
            PackageManager.PERMISSION_GRANTED

    private fun permissionAnswer() = JavaOnlyMap().apply {
        putString(
            "permission",
            when {
                granted() -> "granted"
                refused -> "denied"
                else -> "undetermined"
            },
        )
    }

    /**
     * Calls [done] with whether the app may count steps, asking the person
     * first when it doesn't know: [Answer.BUSY] while another module's
     * prompt is open, which says nothing about the permission, and
     * [Answer.CLOSED] once the page has closed.
     */
    private fun whenAnswered(done: (Answer) -> Unit) {
        if (granted()) return done(Answer.GRANTED)
        askers += done
        if (askers.size > 1) return
        main.post {
            if (closed) return@post
            val asked = try {
                host?.requestPermissions(arrayOf(Manifest.permission.ACTIVITY_RECOGNITION)) {
                    handler.post { answered() }
                } ?: false
            } catch (_: IllegalStateException) {
                // The activity's launcher throws once the activity is going.
                handler.post { answerAll(Answer.CLOSED) }
                return@post
            }
            if (asked) return@post
            // No host can't ask, which is as good as refused. Another
            // module's prompt being open is only for now: the person refused
            // nothing.
            handler.post { if (host == null) answered() else answerAll(Answer.BUSY) }
        }
    }

    /**
     * Why counting was refused, with what can still change it: after a
     * first refusal Android shows the prompt again, and only Settings can
     * grant it once the person has refused for good.
     */
    private fun refusal(): String {
        val again = host?.canAskAgain(Manifest.permission.ACTIVITY_RECOGNITION) == true
        return if (again) {
            "The person didn't allow the app to count their steps. Asking again shows Android's prompt."
        } else {
            "The person didn't allow the app to count their steps. Only Settings can change that now."
        }
    }

    private fun answered() {
        val allowed = granted()
        refused = !allowed
        answerAll(if (allowed) Answer.GRANTED else Answer.DENIED)
    }

    private fun answerAll(answer: Answer) {
        val waiting = askers.toList()
        askers.clear()
        waiting.forEach { it(answer) }
    }

    private fun failure(code: String, message: String) = JavaOnlyMap().apply {
        putString("error", code)
        putString("message", message)
    }

    companion object {
        /** The name the runtime calls it by, and MainActivity registers it with. */
        const val NAME = "AngularLynxPedometer"
        const val EVENT = "angularLynxSteps"
        private const val BUSY = "busy"
        private const val FAILED = "failed"
        private const val UNAVAILABLE = "unavailable"
        private const val NO_STEP_COUNTER = "This phone has no step counter."
        private const val PAGE_CLOSED = "The page closed before the person answered."
        private const val PROMPT_OPEN = "Another permission prompt is open: try again once it's answered."
    }
}
