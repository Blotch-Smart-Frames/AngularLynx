package dev.angularlynx.shell

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.core.location.LocationListenerCompat
import androidx.core.location.LocationManagerCompat
import androidx.core.location.LocationRequestCompat
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.tasm.behavior.LynxContext
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.ceil
import kotlin.math.min

/**
 * The native module behind the runtime's `LynxGeolocation`, which calls it as
 * `NativeModules.AngularLynxGeolocation` (from the background thread, where
 * NativeModules lives): where the phone is, once or as it moves, while the
 * app is in use, from Android's own `LocationManager`, so it needs no Google
 * Play services.
 *
 * Only an app whose angular.json sets `permissions.location` has this file,
 * and the location permissions its manifest declares: the generator deletes
 * it from every other app, with MainActivity's lines that register it.
 *
 * Each method calls back once: with its result, or with `{ error, message }`,
 * as the iOS module does. The rest arrives as `angularLynxGeolocation`
 * global events, each an object with a `type`: the `state` changing, a
 * watch's `position`s and a `watchStopped`, each with the `watch` id its
 * startWatch was given.
 *
 * It asks for both location permissions, so Android 12 and later let the
 * person choose precise or approximate in the prompt, and reports an app
 * granted only the coarse one as `approximate` rather than refused.
 */
// Lint's MissingPermission check wants every location call next to a
// permission check it can see. Here that check is whenPermitted(), which
// each method that finds the phone goes through first, and lint can't follow
// it through the callbacks. A permission revoked anyway surfaces as a
// SecurityException, which is answered `denied`.
@SuppressLint("MissingPermission")
class GeolocationModule : LynxContextModule {
    // Lynx creates a module through whichever of its constructors it finds.
    constructor(context: LynxContext) : super(context)
    constructor(context: LynxContext, param: Any?) : super(context, param)

    private val appContext: Context = mContext.applicationContext
    private val manager: LocationManager? = appContext.getSystemService(LocationManager::class.java)

    // Every field below is read and written on this one thread. The methods
    // (which Lynx calls from its JavaScript thread), the location callbacks
    // and the mode broadcast all post to it, so nothing needs a lock.
    private val thread = HandlerThread(TAG).apply { start() }
    private val location = Handler(thread.looper)
    private val executor = Executor { location.post(it) }

    // The activity's permission prompt runs on the UI thread.
    private val main = Handler(Looper.getMainLooper())

    // Set once Lynx destroys the module: nothing is posted or sent after it.
    @Volatile
    private var destroyed = false

    // Whether the person refused when this app last asked. Android can't
    // tell an app whether a permission it doesn't hold was ever asked for,
    // so it's kept across launches: until the app has asked, the state is
    // `unknown`, which tells it that asking may still work.
    private val preferences = appContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    private var refused = preferences.getBoolean(REFUSED, false)

    // Who's waiting for the permission prompt this module has open, so a
    // second call joins it instead of opening another.
    private val askers = mutableListOf<(Answer) -> Unit>()

    // The state the app last heard, so a `state` event goes out only when it
    // changes.
    private var reportedState: String? = null

    // The one-off requests running, which destroy() stops.
    private val requests = mutableSetOf<LocationListenerCompat>()

    // The watches running, by the id the runtime gave them.
    private val watches = HashMap<Int, LocationListenerCompat>()

    // Location being turned on or off for the whole phone, which arrives on
    // the module's thread.
    private val modeChanges = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            guarded {
                stateChanged()
                if (!enabled()) endWatches(Failure(OFF, OFF_MESSAGE))
            }
        }
    }

    init {
        post {
            reportedState = state()
            // A broadcast only the system sends needs neither
            // RECEIVER_EXPORTED nor RECEIVER_NOT_EXPORTED, which apps
            // targeting Android 14 must otherwise choose between.
            appContext.registerReceiver(
                modeChanges,
                IntentFilter(LocationManager.MODE_CHANGED_ACTION),
                null,
                location,
            )
        }
    }

    /** `{ state }`, without asking for anything. */
    @LynxMethod
    fun getState(callback: Callback) = serve(callback) { reply ->
        stateChanged()
        reply.ok(stateResult())
    }

    /**
     * Asks for the location permissions, unless one is granted, and answers
     * `{ state }` once the person has chosen.
     */
    @LynxMethod
    fun requestPermission(callback: Callback) = serve(callback) { reply ->
        if (manager == null || granted() != null) {
            stateChanged()
            return@serve reply.ok(stateResult())
        }
        ask(reply) { answer ->
            when (answer) {
                Answer.ANSWERED -> reply.ok(stateResult())
                Answer.BUSY -> reply.fail(BUSY, PROMPT_OPEN)
                Answer.CLOSED -> reply.fail(FAILED, PAGE_CLOSED)
            }
        }
    }

    /**
     * Finds the phone once: `options.accuracy` (`precise` or
     * `approximate`), `options.timeout` in milliseconds, and
     * `options.maximumAge`, the oldest position already known that answers
     * at once. Calls back `{ position }`.
     */
    @LynxMethod
    fun getCurrentPosition(options: ReadableMap?, callback: Callback) = serve(callback) { reply ->
        val precise = options?.getString("accuracy", PRECISE) != APPROXIMATE
        // A timeout under a millisecond is still one: rounded up, not to 0,
        // which would read as none.
        val timeout = options?.getDouble("timeout", 0.0)?.let { ceil(it).toLong() }?.takeIf { it > 0 }
            ?: DEFAULT_TIMEOUT_MS
        val maximumAge = options?.getDouble("maximumAge", 0.0)?.toLong() ?: 0L
        whenPermitted(reply) { manager ->
            // The oldest fix that answers, for a fix Android already has and
            // one a provider hands over first alike: one from before the
            // request only within maximumAge. Not getCurrentLocation(), which
            // takes any fix from the last few seconds, older than a maximumAge
            // of 0 allows.
            // Capped first: a maximumAge of centuries would overflow a Long
            // in nanoseconds. Any age past the phone's uptime takes any fix.
            val oldest = SystemClock.elapsedRealtimeNanos() - min(maximumAge, Long.MAX_VALUE / 1_000_000) * 1_000_000
            if (maximumAge > 0) {
                lastKnown(manager)?.takeIf { it.elapsedRealtimeNanos >= oldest }?.let {
                    return@whenPermitted reply.ok(JavaOnlyMap().apply { putMap("position", position(it)) })
                }
            }
            val provider = provider(manager, precise)
                ?: return@whenPermitted reply.fail(OFF, OFF_MESSAGE)
            lateinit var deadline: Runnable
            val listener = object : LocationListenerCompat {
                override fun onLocationChanged(found: Location) {
                    if (found.elapsedRealtimeNanos < oldest || !requests.remove(this)) return
                    location.removeCallbacks(deadline)
                    LocationManagerCompat.removeUpdates(manager, this)
                    reply.ok(JavaOnlyMap().apply { putMap("position", position(found)) })
                }
            }
            deadline = Runnable {
                if (!requests.remove(listener)) return@Runnable
                LocationManagerCompat.removeUpdates(manager, listener)
                reply.fail(TIMEOUT, "No position came in time.")
            }
            requests += listener
            location.postDelayed(deadline, timeout)
            val request = LocationRequestCompat.Builder(0L)
                .setQuality(quality(precise))
                .build()
            try {
                LocationManagerCompat.requestLocationUpdates(manager, provider, request, executor, listener)
            } catch (error: RuntimeException) {
                // A permission taken back meanwhile throws: nothing is left
                // waiting for a deadline that answers nobody.
                requests -= listener
                location.removeCallbacks(deadline)
                throw error
            }
        }
    }

    /**
     * Starts watch `options.watch`: a position each time the phone moves
     * `options.distanceFilter` meters, at `options.accuracy`. Calls back
     * `{}` once it's started; the positions arrive as `position` events.
     */
    @LynxMethod
    fun startWatch(options: ReadableMap?, callback: Callback) = serve(callback) { reply ->
        val id = options?.getDouble("watch", 0.0)?.toInt() ?: 0
        val precise = options?.getString("accuracy", PRECISE) != APPROXIMATE
        val distance = options?.getDouble("distanceFilter", 0.0)?.toFloat() ?: 0f
        whenPermitted(reply) { manager ->
            val provider = provider(manager, precise)
                ?: return@whenPermitted reply.fail(OFF, OFF_MESSAGE)
            val request = LocationRequestCompat.Builder(if (precise) PRECISE_INTERVAL_MS else APPROXIMATE_INTERVAL_MS)
                .setQuality(quality(precise))
                .setMinUpdateDistanceMeters(distance)
                .build()
            val listener = object : LocationListenerCompat {
                override fun onLocationChanged(found: Location) {
                    if (watches[id] === this) {
                        emit("position") {
                            putInt("watch", id)
                            putMap("position", position(found))
                        }
                    }
                }
            }
            // A start for an id the runtime already has running replaces it.
            watches.remove(id)?.let { LocationManagerCompat.removeUpdates(manager, it) }
            watches[id] = listener
            LocationManagerCompat.requestLocationUpdates(manager, provider, request, executor, listener)
            reply.ok()
        }
    }

    @LynxMethod
    fun stopWatch(id: Int, callback: Callback) = serve(callback) { reply ->
        val listener = watches.remove(id)
        if (listener != null) manager?.let { LocationManagerCompat.removeUpdates(it, listener) }
        reply.ok()
    }

    // Lynx destroys the module with its page (and the debug build's reload):
    // every request and watch stops, and the thread goes. Nobody's left to
    // hear about it, so there are no events.
    override fun destroy() {
        destroyed = true
        location.post {
            guarded {
                try {
                    appContext.unregisterReceiver(modeChanges)
                } catch (_: IllegalArgumentException) {
                    // It wasn't registered: the module went before it started.
                }
                manager?.let { manager -> requests.forEach { LocationManagerCompat.removeUpdates(manager, it) } }
                requests.clear()
                manager?.let { manager -> watches.values.forEach { LocationManagerCompat.removeUpdates(manager, it) } }
                watches.clear()
                askers.toList().also { askers.clear() }.forEach { it(Answer.CLOSED) }
            }
        }
        // Runs what's posted before it, the teardown above included.
        thread.quitSafely()
        super.destroy()
    }

    // State

    private fun permitted(name: String) =
        ContextCompat.checkSelfPermission(appContext, name) == PackageManager.PERMISSION_GRANTED

    /** `precise` or `approximate` for the permission granted, or null for none. */
    private fun granted(): String? = when {
        permitted(Manifest.permission.ACCESS_FINE_LOCATION) -> PRECISE
        permitted(Manifest.permission.ACCESS_COARSE_LOCATION) -> APPROXIMATE
        else -> null
    }

    private fun enabled(): Boolean = manager?.let { LocationManagerCompat.isLocationEnabled(it) } ?: false

    private fun state(): String {
        if (manager == null) return "unsupported"
        if (!enabled()) return OFF
        return granted() ?: if (refused) DENIED else "unknown"
    }

    private fun stateResult() = JavaOnlyMap().apply { putString("state", state()) }

    /** Sends a `state` event when the state isn't what the app last heard. */
    private fun stateChanged() {
        val state = state()
        if (state == reportedState) return
        reportedState = state
        emit("state") { putString("state", state) }
    }

    /**
     * Runs [action] once the app may find the phone: with Location on, and
     * with a location permission granted (asked for first when neither is).
     * Otherwise [reply] answers why not.
     */
    private fun whenPermitted(reply: Reply, action: (LocationManager) -> Unit) {
        val manager = manager ?: return reply.fail(FAILED, "This device has no location service.")
        if (!enabled()) return reply.fail(OFF, OFF_MESSAGE)
        if (granted() == null) {
            return ask(reply) { answer ->
                when {
                    answer == Answer.BUSY -> reply.fail(BUSY, PROMPT_OPEN)
                    answer == Answer.CLOSED -> reply.fail(FAILED, PAGE_CLOSED)
                    granted() != null -> whenPermitted(reply, action)
                    else -> reply.fail(DENIED, DENIED_MESSAGE)
                }
            }
        }
        action(manager)
    }

    /**
     * Shows Android's permission prompt through the activity, and calls
     * [done] on the module's thread once it's answered. While this module's
     * prompt is open, a second call waits for the same answer. [done] carries
     * on the method [reply] answers, so it answers as [serve] would when
     * [done] throws.
     */
    private fun ask(reply: Reply, done: (Answer) -> Unit) {
        askers += { answer -> answering(reply) { done(answer) } }
        if (askers.size > 1) return
        val host = mParam as? PermissionHost
        main.post {
            // The page can close first, unregistering the activity's
            // launcher, which then throws: destroy() has answered the calls
            // waiting already.
            if (destroyed) return@post
            val asked = host?.requestPermissions(PERMISSIONS) { post { answered(Answer.ANSWERED) } } ?: false
            // No host can't ask, which is as good as refused; another
            // module's prompt being open is only for now.
            if (!asked) post { answered(if (host == null) Answer.ANSWERED else Answer.BUSY) }
        }
    }

    private fun answered(answer: Answer) {
        if (answer == Answer.ANSWERED) {
            refused = granted() == null
            preferences.edit().putBoolean(REFUSED, refused).apply()
        }
        val waiting = askers.toList()
        askers.clear()
        stateChanged()
        waiting.forEach { it(answer) }
    }

    // Finding the phone

    /**
     * The provider to ask: the fused one from Android 12, which mixes GPS,
     * Wi-Fi and cell towers as the request's quality asks; before it GPS for
     * a precise position, which only the fine permission allows, and the
     * network otherwise. Null when none is on.
     */
    private fun provider(manager: LocationManager, precise: Boolean): String? {
        val candidates = buildList {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) add(LocationManager.FUSED_PROVIDER)
            val fine = granted() == PRECISE
            if (precise && fine) add(LocationManager.GPS_PROVIDER)
            add(LocationManager.NETWORK_PROVIDER)
            if (!precise && fine) add(LocationManager.GPS_PROVIDER)
        }
        return candidates.firstOrNull {
            LocationManagerCompat.hasProvider(manager, it) && manager.isProviderEnabled(it)
        }
    }

    private fun quality(precise: Boolean) =
        if (precise) {
            LocationRequestCompat.QUALITY_HIGH_ACCURACY
        } else {
            LocationRequestCompat.QUALITY_BALANCED_POWER_ACCURACY
        }

    /** The newest position any provider already has. */
    private fun lastKnown(manager: LocationManager): Location? =
        manager.getProviders(true)
            .mapNotNull { manager.getLastKnownLocation(it) }
            .maxByOrNull { it.elapsedRealtimeNanos }

    /** Ends every watch, as Location turning off does. */
    private fun endWatches(failure: Failure) {
        val manager = manager ?: return
        watches.toList().also { watches.clear() }.forEach { (id, listener) ->
            LocationManagerCompat.removeUpdates(manager, listener)
            emit("watchStopped") {
                putInt("watch", id)
                putString("error", failure.code)
                putString("message", failure.message)
            }
        }
    }

    // Plumbing

    private fun post(action: () -> Unit) {
        if (!destroyed) location.post { guarded(action) }
    }

    private fun guarded(action: () -> Unit) {
        try {
            action()
        } catch (error: RuntimeException) {
            Log.w(TAG, "Location failed", error)
        }
    }

    /**
     * Runs a method's [work] on the module's thread. A page that's gone
     * answers `failed`, and anything [work] didn't expect answers `failed`
     * (or `denied`, for a permission Android says is missing) rather than
     * ending the app.
     */
    private fun serve(callback: Callback, work: (Reply) -> Unit) {
        val reply = Reply(callback)
        val posted = !destroyed && location.post { answering(reply) { work(reply) } }
        if (!posted) reply.fail(FAILED, PAGE_CLOSED)
    }

    private fun answering(reply: Reply, work: () -> Unit) {
        try {
            work()
        } catch (_: SecurityException) {
            reply.fail(DENIED, DENIED_MESSAGE)
        } catch (error: RuntimeException) {
            Log.w(TAG, "Location failed", error)
            reply.fail(FAILED, error.message ?: "Finding the location failed.")
        }
    }

    private fun emit(type: String, fill: JavaOnlyMap.() -> Unit) {
        if (destroyed) return
        val payload = JavaOnlyMap().apply {
            putString("type", type)
            fill()
        }
        mLynxContext.sendGlobalEvent(EVENT, JavaOnlyArray().apply { pushMap(payload) })
    }

    /** A method's callback, which answers once: a second answer is dropped. */
    private class Reply(private val callback: Callback) {
        private val answered = AtomicBoolean(false)

        fun ok(result: JavaOnlyMap = JavaOnlyMap()) {
            if (answered.compareAndSet(false, true)) callback.invoke(result)
        }

        fun fail(code: String, message: String) {
            if (answered.compareAndSet(false, true)) {
                callback.invoke(
                    JavaOnlyMap().apply {
                        putString("error", code)
                        putString("message", message)
                    },
                )
            }
        }
    }

    /** One of the contract's error codes, and a sentence for the person. */
    private class Failure(val code: String, val message: String)

    /** How a permission prompt ended. */
    private enum class Answer {
        /** The person chose (or Android chose for them). */
        ANSWERED,

        /** Another module's prompt is open. */
        BUSY,

        /** The module was destroyed first. */
        CLOSED,
    }

    companion object {
        const val NAME = "AngularLynxGeolocation"

        private const val TAG = "AngularLynxGeolocation"

        /** The one global event, whose payload's `type` says what happened. */
        private const val EVENT = "angularLynxGeolocation"

        private const val PREFERENCES = "angular_lynx_geolocation"
        private const val REFUSED = "refused"

        // Both, so Android 12 and later offer the person the choice.
        private val PERMISSIONS = arrayOf(
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION,
        )

        // The states and accuracies, as the runtime names them.
        private const val PRECISE = "precise"
        private const val APPROXIMATE = "approximate"

        // The contract's error codes.
        private const val DENIED = "denied"
        private const val OFF = "off"
        private const val TIMEOUT = "timeout"
        private const val BUSY = "busy"
        private const val FAILED = "failed"

        private const val DENIED_MESSAGE = "The app isn't allowed to find the phone."
        private const val OFF_MESSAGE = "Location is turned off for the phone."
        private const val PROMPT_OPEN = "Another permission prompt is open."
        private const val PAGE_CLOSED = "The page closed."

        /** For a getCurrentPosition() without a timeout, which the runtime always gives. */
        private const val DEFAULT_TIMEOUT_MS = 10_000L

        // How often a watch asks for a position: about once a second for a
        // precise one, as GPS gives them, and less for an approximate one,
        // which barely changes.
        private const val PRECISE_INTERVAL_MS = 1_000L
        private const val APPROXIMATE_INTERVAL_MS = 10_000L

        /**
         * A position as the runtime reads it. What Android doesn't know is
         * left out, and the runtime reads it as null.
         */
        private fun position(found: Location) = JavaOnlyMap().apply {
            putDouble("latitude", found.latitude)
            putDouble("longitude", found.longitude)
            putDouble("accuracy", if (found.hasAccuracy()) found.accuracy.toDouble() else 0.0)
            // Above the WGS 84 ellipsoid, as the web and the iOS module give
            // it, not the sea level Android 14's mslAltitudeMeters measures.
            if (found.hasAltitude()) putDouble("altitude", found.altitude)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && found.hasVerticalAccuracy()) {
                putDouble("altitudeAccuracy", found.verticalAccuracyMeters.toDouble())
            }
            if (found.hasBearing()) putDouble("heading", found.bearing.toDouble())
            if (found.hasSpeed()) putDouble("speed", found.speed.toDouble())
            putDouble("timestamp", found.time.toDouble())
        }
    }
}
