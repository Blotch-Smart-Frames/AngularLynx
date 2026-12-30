package dev.angularlynx.shell

import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.content.Context
import android.os.Build
import android.os.Bundle
import androidx.core.content.ContextCompat
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.tasm.behavior.LynxContext
import java.io.File
import kotlinx.coroutines.Dispatchers

/**
 * The native module behind the runtime's `LynxHealth`, which calls it as
 * `NativeModules.AngularLynxHealth` (from the background thread, where
 * NativeModules lives). MainActivity registers it with its [PermissionHost]
 * as the param, and a refresh in the background without one. The iOS shell's
 * reads Apple Health, and this one Health Connect ([HealthReader]). It never
 * writes any.
 *
 * Data goes by name: a metric, `sleep`, `activityRings` or `workouts`. Times
 * are in milliseconds since 1970.
 * - `permission` takes `{ data }`, the names, and answers `{ permission }`
 *   without asking: `undetermined` when the person hasn't been asked about one
 *   of them, `asked`, or `unsupported` on a phone without Health Connect, and
 *   for data it doesn't have or the app doesn't declare. Those among others
 *   are left out.
 * - `requestPermission` takes `{ data }`, shows Health Connect's screen if it
 *   needs to, and answers `{ permission }` once it closes. It asks again for
 *   what the person refused, until Health Connect stops asking.
 * - `refused` takes `{ data }`, and answers `{ refused }`: the names of what
 *   the person was asked about and didn't allow, which iOS doesn't say, or
 *   `{}` when it's `unsupported`.
 * - `readings` takes `{ metric, start, end, every }`, asks if nobody has, and
 *   answers `{ readings }`: `{ start, end, value, min?, max?, measure? }` for
 *   each `hour` or `day` that has data. The heart rate's variability is
 *   RMSSD, and says so in `measure`: `rmssd`.
 * - `sleep` takes `{ start, end }`, asks if nobody has, and answers
 *   `{ stages }`: `{ start, end, stage, source }`.
 * - `workouts` takes `{ start, end }`, asks if nobody has, and answers
 *   `{ workouts }`: `{ start, end, activity, duration, energy?, distance?,
 *   source }`, with the duration in seconds, and the energy and the distance
 *   when the person allowed the app to read those too.
 * - `activityRings` answers `unavailable`: Android has none.
 * - `watch` takes an id and `{ data }`, and sends the runtime `DataWatches`'
 *   event after a change to any of it until `unwatch` takes the id.
 *
 * What the person refused reads as data they don't have, as on iOS. The
 * others answer `{ error, message }` instead when they can't: `unavailable`
 * (as `unsupported`), `permission-denied` (nobody has asked, and nothing can
 * in the background) or `failed`. A read that starts before Health Connect
 * lets the app read is `unavailable` too, with `readableFrom`, when that is.
 *
 * Only an app whose angular.json names some data Android has, in
 * `permissions.health.data`, has this module: the generator deletes it, and
 * the lines between `MainActivity.kt`'s `// angular-lynx:health` markers, from
 * the others.
 */
class HealthModule(context: LynxContext, param: Any?) : LynxContextModule(context, param) {
    private val app: Context = context.applicationContext

    // Null on Android 7, which has neither Health Connect nor the java.time
    // the reader is made of: loading it there would end the app.
    private val reader = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
        null
    } else {
        HealthReader(
            store = HealthConnectStore(app),
            asked = AskedPermissions(File(app.noBackupFilesDir, "angular-lynx-health-asked")),
            since = AllowedSince(app),
            host = param as? PermissionHost,
            main = ContextCompat.getMainExecutor(app),
            dispatcher = Dispatchers.Default,
            inFront = ::isInFront,
        ) { id -> tellDataChanged(mLynxContext, NAME, id) }
    }

    private val lifecycle =
        object : Application.ActivityLifecycleCallbacks {
            override fun onActivityResumed(resumed: Activity) {
                reader?.resumed(true)
            }

            override fun onActivityPaused(paused: Activity) {
                reader?.resumed(false)
            }

            override fun onActivityCreated(created: Activity, state: Bundle?) = Unit

            override fun onActivityStarted(started: Activity) = Unit

            override fun onActivityStopped(stopped: Activity) = Unit

            override fun onActivitySaveInstanceState(saved: Activity, state: Bundle) = Unit

            override fun onActivityDestroyed(destroyed: Activity) = Unit
        }

    init {
        (app as? Application)?.registerActivityLifecycleCallbacks(lifecycle)
    }

    override fun destroy() {
        (app as? Application)?.unregisterActivityLifecycleCallbacks(lifecycle)
        reader?.close()
        super.destroy()
    }

    /**
     * Whether the person can see the app, also under a dialog. A service that
     * plays or records on in the background doesn't count.
     */
    private fun isInFront(): Boolean {
        val state = ActivityManager.RunningAppProcessInfo()
        ActivityManager.getMyMemoryState(state)
        return state.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND ||
            state.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
    }

    @LynxMethod
    fun permission(options: ReadableMap?, callback: Callback) {
        val reader = reader ?: return callback.invoke(unsupported())
        reader.permission(data(options)) { callback.invoke(it) }
    }

    @LynxMethod
    fun requestPermission(options: ReadableMap?, callback: Callback) {
        val reader = reader ?: return callback.invoke(unsupported())
        reader.requestPermission(data(options)) { callback.invoke(it) }
    }

    @LynxMethod
    fun refused(options: ReadableMap?, callback: Callback) {
        val reader = reader ?: return callback.invoke(JavaOnlyMap())
        reader.refused(data(options)) { callback.invoke(it) }
    }

    @LynxMethod
    fun readings(options: ReadableMap?, callback: Callback) = read(options, callback) { start, end ->
        val metric = options?.getString("metric", null).orEmpty()
        val hourly = options?.getString("every", null) == "hour"
        readings(metric, start, end, hourly) { callback.invoke(it) }
    }

    @LynxMethod
    fun sleep(range: ReadableMap?, callback: Callback) = read(range, callback) { start, end ->
        sleep(start, end) { callback.invoke(it) }
    }

    @LynxMethod
    fun workouts(range: ReadableMap?, callback: Callback) = read(range, callback) { start, end ->
        workouts(start, end) { callback.invoke(it) }
    }

    @LynxMethod
    fun activityRings(range: ReadableMap?, callback: Callback) = read(range, callback) { _, _ ->
        activityRings { callback.invoke(it) }
    }

    @LynxMethod
    fun watch(id: Double, options: ReadableMap?) {
        reader?.watch(id.toInt(), data(options))
    }

    @LynxMethod
    fun unwatch(id: Double) {
        reader?.unwatch(id.toInt())
    }

    private fun data(options: ReadableMap?): List<String> {
        val names = options?.getArray("data", null) ?: return emptyList()
        return (0 until names.size()).map { names.getString(it) }
    }

    /** Calls [read] with the range's start and end, or answers why it can't. */
    private fun read(options: ReadableMap?, callback: Callback, read: HealthReader.(Long, Long) -> Unit) {
        val reader = reader
            ?: return callback.invoke(failure("unavailable", healthConnectUnavailable(app).orEmpty()))
        val start = options?.getDouble("start", Double.NaN) ?: Double.NaN
        val end = options?.getDouble("end", Double.NaN) ?: Double.NaN
        if (start <= end) return reader.read(start.toLong(), end.toLong())
        callback.invoke(failure("failed", "The range needs a start and an end."))
    }

    private fun unsupported() = JavaOnlyMap().apply { putString("permission", "unsupported") }

    private fun failure(code: String, message: String) = JavaOnlyMap().apply {
        putString("error", code)
        putString("message", message)
    }

    companion object {
        /** The name the runtime calls it by, and MainActivity registers it with. */
        const val NAME = "AngularLynxHealth"
    }
}
