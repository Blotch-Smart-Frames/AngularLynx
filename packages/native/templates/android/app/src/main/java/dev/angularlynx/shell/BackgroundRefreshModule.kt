package dev.angularlynx.shell

import android.app.ActivityManager
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.res.Configuration
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import androidx.core.os.ConfigurationCompat
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.jsbridge.LynxModule
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.tasm.LynxBooleanOption
import com.lynx.tasm.LynxView
import com.lynx.tasm.LynxViewBuilder
import com.lynx.tasm.ThreadStrategyForRendering
import com.lynx.tasm.behavior.LynxContext
import java.util.TimeZone

/**
 * Android's half of `provideBackgroundRefresh()`: the job Android runs now and
 * then, also when it has to start the app for it, without an activity. A
 * refresh runs in the page the app has, or in a [headless] one, which goes
 * when the refresh ends.
 *
 * Only an app whose angular.json sets `backgroundRefresh` has this file, the
 * service in its manifest, and MainActivity's lines between
 * `// angular-lynx:background-refresh` markers.
 *
 * Everything here belongs to the main thread.
 */
internal object BackgroundRefresh {
    /** The global event that says a refresh is waiting, which the runtime then takes. */
    private const val EVENT = "angularLynxBackgroundRefresh"

    /**
     * The job's id, which Android keeps for each app. Below zero, since a
     * library an app adds, such as WorkManager, counts its own up from there.
     */
    private const val JOB_ID = -0x414C

    private const val TAG = "AngularLynxRefresh"

    /**
     * How long the app asked to leave between refreshes, in milliseconds, and
     * nothing while they're off. Written before the app hears that they're on
     * or off, since its process may end at any time, also during a refresh,
     * when the job can't be changed yet.
     */
    private const val PREFERENCES = "angular-lynx-background-refresh"
    private const val INTERVAL = "interval"

    /**
     * The modules that need no activity, and their classes in the shell's
     * package, which the generator leaves some of out of the app.
     */
    private val MODULES = mapOf(
        "AngularLynxLocalStorage" to "LocalStorageModule",
        "AngularLynxSecureStorage" to "SecureStorageModule",
        "AngularLynxAssets" to "AssetsModule",
        "AngularLynxCrypto" to "CryptoModule",
        "AngularLynxWebSocket" to "WebSocketModule",
        "AngularLynxCalendar" to "CalendarModule",
        "AngularLynxContacts" to "ContactsModule",
        "AngularLynxGeolocation" to "GeolocationModule",
        "AngularLynxHealth" to "HealthModule",
        "AngularLynxNotifications" to "NotificationsModule",
        "AngularLynxNowPlaying" to "NowPlayingModule",
        "AngularLynxPedometer" to "PedometerModule",
        "AngularLynxReminders" to "RemindersModule",
        "AngularLynxPhotoAlbums" to "PhotoAlbumsModule",
    )

    /** The activity's page, and whether the person can see it. */
    class Page(val lynxView: LynxView, val isOnScreen: () -> Boolean)

    var page: Page? = null

    /** A refresh Android has asked for, until it ends. */
    private class Run(val id: Int, val interval: Long, val ended: () -> Unit) {
        /** The app's own page, which Lynx had paused. */
        var resumed: Page? = null

        /** The app without a screen, when it wasn't running. */
        var headless: LynxView? = null
        var isTaken = false
    }

    private var run: Run? = null
    private var lastId = 0

    fun status(context: Context): String {
        val restricted = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
            context.getSystemService(ActivityManager::class.java).isBackgroundRestricted
        return if (restricted) "denied" else "available"
    }

    /** Turns the refreshes on, every so many [minutes], also after the phone restarts. */
    fun start(context: Context, minutes: Double) {
        preferences(context).edit().putLong(INTERVAL, (minutes * 60_000).toLong()).commit()
        update(context)
    }

    /** Turns the refreshes off. One that's running goes on to its end. */
    fun stop(context: Context) {
        preferences(context).edit().remove(INTERVAL).commit()
        update(context)
    }

    private fun preferences(context: Context) =
        context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

    /** What the app asked for, or 0 while the refreshes are off. */
    private fun interval(context: Context) = preferences(context).getLong(INTERVAL, 0)

    /**
     * Has Android run the job as the app asked. Android stops a job that's
     * running as it's replaced or canceled, and with it the refresh, so
     * during one this waits for its end.
     */
    private fun update(context: Context) {
        if (run != null) return
        val scheduler = context.getSystemService(JobScheduler::class.java)
        val interval = interval(context)
        if (interval == 0L) return scheduler.cancel(JOB_ID)
        // The job it already has is left as it is, since a new one would start
        // its wait again.
        if (scheduler.getPendingJob(JOB_ID)?.intervalMillis == interval) return
        val answer = scheduler.schedule(
            JobInfo.Builder(JOB_ID, ComponentName(context, BackgroundRefreshService::class.java))
                .setPeriodic(interval)
                .setPersisted(true)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .build(),
        )
        // As on iOS, which refuses later. The next start() asks again.
        if (answer != JobScheduler.RESULT_SUCCESS) Log.w(TAG, "Android refused the background refresh")
    }

    /**
     * Runs a refresh, and calls [ended] once it's over. False when the app has
     * turned them off, and there's nothing to run.
     */
    fun begin(context: Context, ended: () -> Unit): Boolean {
        // Turned off during a refresh whose process ended before the job could
        // be canceled.
        val interval = interval(context)
        if (interval == 0L) {
            update(context)
            return false
        }
        // Android runs one at a time. Should it ever start another, the first
        // is over.
        run?.let { finish(context, it.id) }
        val started = Run(++lastId, interval, ended)
        run = started
        val open = page
        if (open == null) {
            // The runtime takes the refresh as it starts.
            started.headless = headless(context.applicationContext)
            return true
        }
        // Lynx paused the app's timers when it left the screen, and Angular
        // draws, and runs its effects, from one.
        if (!open.isOnScreen()) {
            open.lynxView.onEnterForeground()
            started.resumed = open
        }
        open.lynxView.sendGlobalEvent(EVENT, JavaOnlyArray())
        return true
    }

    /** Hands the waiting refresh to whoever asks first. */
    fun take(): Int? {
        val waiting = run?.takeIf { !it.isTaken } ?: return null
        waiting.isTaken = true
        return waiting.id
    }

    /** Ends refresh [id], or the one under way. */
    fun finish(context: Context, id: Int? = null) {
        val over = run?.takeIf { id == null || it.id == id } ?: return
        run = null
        // Paused again, as Lynx had it, unless the person opened the app, or
        // closed it, meanwhile.
        over.resumed?.let { if (it === page && !it.isOnScreen()) it.lynxView.onEnterBackground() }
        over.headless?.destroy()
        over.ended()
        // Only for another interval than it began with. An app calls start()
        // each time it starts, also for a refresh, and a new job for the same
        // one could run at once, and start the app again, without end.
        if (interval(context) != over.interval) update(context)
    }

    /** The module class called [name], or null when the generator left it out. */
    private fun optionalModule(name: String): Class<out LynxModule>? =
        try {
            Class.forName("dev.angularlynx.shell.$name").asSubclass(LynxModule::class.java)
        } catch (_: ClassNotFoundException) {
            null
        }

    /**
     * The app without an activity: its providers and initializers run, and
     * the `headless` prop has the runtime make no component. It has the
     * modules that need no activity. The runtime takes the others as it does
     * on a host without them.
     */
    private fun headless(app: Context): LynxView {
        val metrics = app.resources.displayMetrics
        val view = LynxViewBuilder().apply {
            // As MainActivity's.
            setThreadStrategyForRendering(ThreadStrategyForRendering.MOST_ON_TASM)
            setTemplateProvider(AssetTemplateProvider(app))
            setTemplateResourceFetcher(AssetTemplateResourceFetcher(app))
            setMediaResourceFetcher(AssetMediaResourceFetcher())
            setEnableGenericResourceFetcher(LynxBooleanOption.TRUE)
            setGenericResourceFetcher(AssetGenericResourceFetcher(app))
            // Nothing lays it out.
            setPresetMeasuredSpec(
                View.MeasureSpec.makeMeasureSpec(metrics.widthPixels, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(metrics.heightPixels, View.MeasureSpec.EXACTLY),
            )
            registerModule(BackgroundRefreshModule.NAME, BackgroundRefreshModule::class.java, null)
            for ((name, module) in MODULES) optionalModule(module)?.let { registerModule(name, it, null) }
            setEnableMTSModule(true)
        }.build(app)
        val config = app.resources.configuration
        val night = config.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        view.updateGlobalProps(
            buildMap<String, Any> {
                put("platform", "android")
                put("headless", true)
                put("appState", "background")
                put("theme", if (night) "Dark" else "Light")
                put("osVersion", Build.VERSION.RELEASE)
                put("appTimeZone", TimeZone.getDefault().id)
                ConfigurationCompat.getLocales(config)[0]?.let { put("appLocale", it.toLanguageTag()) }
            },
        )
        view.renderTemplateUrl(DevServer.bundleUrl(app) ?: BundleAssets.MAIN_BUNDLE, "")
        return view
    }
}

/** What Android starts for the job. It calls it on the main thread. */
class BackgroundRefreshService : JobService() {
    override fun onStartJob(params: JobParameters): Boolean =
        BackgroundRefresh.begin(this) { jobFinished(params, false) }

    // Its time is up, or the phone lost its connection. The next one comes in
    // its turn.
    override fun onStopJob(params: JobParameters): Boolean {
        BackgroundRefresh.finish(this)
        return false
    }
}

/**
 * The native module behind the runtime's `LynxBackgroundRefresh` and
 * `provideBackgroundRefresh()`, which call it as
 * `NativeModules.AngularLynxBackgroundRefresh` (from the background thread,
 * where NativeModules lives).
 *
 * - `status` calls back with `{ status }`: `available` or `denied`.
 * - `start(minutes)` turns the refreshes on, and `stop` off. Both answer as
 *   `status` does.
 * - `take` calls back with `{ id }` of the refresh that's waiting, or `{}`.
 * - `finish(id, succeeded)` ends it. Android doesn't ask how a periodic job
 *   went.
 */
class BackgroundRefreshModule(context: LynxContext, param: Any?) : LynxContextModule(context, param) {
    private val appContext: Context = context.applicationContext
    private val main = Handler(Looper.getMainLooper())

    // The refresh this page took. Main thread only.
    private var taken: Int? = null

    // The page is going, such as in a reload, so nothing will end the refresh
    // it took.
    override fun destroy() {
        main.post { taken?.let { BackgroundRefresh.finish(appContext, it) } }
        super.destroy()
    }

    @LynxMethod
    fun status(callback: Callback) = answer(callback) {}

    @LynxMethod
    fun start(minutes: Double, callback: Callback) =
        answer(callback) { BackgroundRefresh.start(appContext, minutes) }

    @LynxMethod
    fun stop(callback: Callback) = answer(callback) { BackgroundRefresh.stop(appContext) }

    @LynxMethod
    fun take(callback: Callback) {
        main.post {
            val id = BackgroundRefresh.take()
            // None is waiting for a page that has taken it already, as it
            // may ask twice: as it starts, and for the event.
            if (id != null) taken = id
            callback.invoke(JavaOnlyMap().apply { if (id != null) putInt("id", id) })
        }
    }

    @LynxMethod
    fun finish(id: Double, @Suppress("UNUSED_PARAMETER") succeeded: Boolean, callback: Callback) {
        main.post {
            // Not when a later one was taken since, after this one's time ran
            // out: that one is still this page's to end.
            if (taken == id.toInt()) taken = null
            callback.invoke(JavaOnlyMap())
            BackgroundRefresh.finish(appContext, id.toInt())
        }
    }

    // Lynx calls modules on its own thread.
    private fun answer(callback: Callback, work: () -> Unit) {
        main.post {
            work()
            callback.invoke(JavaOnlyMap().apply { putString("status", BackgroundRefresh.status(appContext)) })
        }
    }

    companion object {
        const val NAME = "AngularLynxBackgroundRefresh"
    }
}
