package dev.angularlynx.shell

import android.os.Handler
import android.os.Looper
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.react.bridge.ReadableType
import com.lynx.tasm.behavior.LynxContext
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

/**
 * The native module behind the runtime's `LynxReminders`, which calls it as
 * `NativeModules.AngularLynxReminders` (from the background thread, where
 * NativeModules lives), as it calls iOS's `RemindersModule.swift`. That one
 * reads Apple's Reminders. Android has no reminders of the system's own, so
 * this one reads Google Tasks ([GoogleTasks]), once the person has allowed it
 * on Google's screen ([GoogleAccess]). MainActivity registers it with that
 * screen, a [GoogleConsent], as the param.
 *
 * - `permission` answers `{ permission }` without asking: `granted`, `denied`,
 *   `undetermined`, or `unsupported` on a phone without Google Play services.
 * - `requestPermission` asks if the app has no access, and answers
 *   `{ permission }`.
 * - `lists` asks if nobody has, and answers `{ permission, lists }`, each
 *   `{ id, title }`. Google says neither the account nor a color.
 * - `reminders` takes `{ includeCompleted, lists? }`, asks if nobody has, and
 *   answers `{ permission, reminders }`, each `{ id, listId, title, notes?,
 *   due?, allDay, completed }` with `due` in milliseconds since 1970. Google
 *   says no time of day, so one that's due is always `allDay`, and no
 *   priority, which the runtime reads as none.
 * Each answers `{ error, message }` instead when it can't, with a code of
 * [GoogleFailure]'s.
 * - `watch` takes an id and options, and sends the runtime [DataWatches]'
 *   event each time the app comes back to the screen, until `unwatch` takes
 *   the id. The runtime calls it only once the person has allowed access.
 *
 * The generator leaves this file, GoogleTasks.kt, GoogleApi.kt,
 * GoogleAccess.kt, the `google-tasks` lines in MainActivity and Google's
 * library out of an app whose angular.json doesn't set
 * `permissions.reminders.googleTasks`.
 */
class RemindersModule(context: LynxContext, param: Any?) : LynxContextModule(context, param) {
    // None in a page without an activity (BackgroundRefresh), which can't
    // ask, but can read what the person has already allowed.
    private val consent = param as? GoogleConsent
    private val main = Handler(Looper.getMainLooper())

    // A thread for each call that's running: they wait for Google and for the
    // person, and one that does mustn't hold up the others.
    private val threads = Executors.newCachedThreadPool()

    private val access: GoogleAccess
    private val tasks: GoogleTasks

    init {
        val appContext = context.applicationContext
        access = GoogleAccess(
            GOOGLE_TASKS,
            PlayServicesAuthorization(GOOGLE_TASKS, appContext, consent),
            // Never in a backup: the person's answer is this phone's.
            File(appContext.noBackupFilesDir, "angular-lynx-google-tasks"),
        )
        tasks = GoogleTasks(access)
    }

    private val watches = DataWatches(NAME, context, main) { changed -> watchReturns(changed) }

    override fun destroy() {
        // Ends the calls that wait, each with its answer.
        threads.shutdownNow()
        main.post { watches.clear() }
        super.destroy()
    }

    @LynxMethod
    fun permission(callback: Callback) = answer(callback) { permitted(access.permission()) }

    @LynxMethod
    fun requestPermission(callback: Callback) = answer(callback) { permitted(access.request()) }

    @LynxMethod
    fun lists(callback: Callback) = answer(callback) {
        val lists = JavaOnlyArray()
        for (list in tasks.lists()) {
            lists.pushMap(
                JavaOnlyMap().apply {
                    putString("id", list.id)
                    putString("title", list.title)
                },
            )
        }
        permitted("granted").apply { putArray("lists", lists) }
    }

    @LynxMethod
    fun reminders(options: ReadableMap?, callback: Callback) {
        val wanted = options?.getArray("lists", null)
            ?.let { ids -> (0 until ids.size()).map { ids.getString(it) }.toSet() }
        val includeCompleted = options != null && options.hasKey("includeCompleted") &&
            options.getType("includeCompleted") == ReadableType.Boolean && options.getBoolean("includeCompleted")
        answer(callback) {
            val reminders = JavaOnlyArray()
            for (reminder in tasks.reminders(wanted, includeCompleted)) {
                reminders.pushMap(
                    JavaOnlyMap().apply {
                        putString("id", reminder.id)
                        putString("listId", reminder.listId)
                        putString("title", reminder.title)
                        reminder.notes?.let { putString("notes", it) }
                        reminder.due?.let { putDouble("due", it.toDouble()) }
                        putBoolean("allDay", reminder.due != null)
                        putBoolean("completed", reminder.completed)
                    },
                )
            }
            permitted("granted").apply { putArray("reminders", reminders) }
        }
    }

    @LynxMethod
    fun watch(id: Double, options: ReadableMap?) {
        main.post { watches.add(id.toInt()) }
    }

    @LynxMethod
    fun unwatch(id: Double) {
        main.post { watches.remove(id.toInt()) }
    }

    /**
     * Calls [changed] each time the person comes back to the app, which is
     * when they may have changed their tasks in another. Google tells an app
     * nothing, and asking it whether something changed takes as many requests
     * as reading again, of which it answers only so many a day. So this
     * doesn't ask, on a timer or otherwise.
     *
     * On the main thread, as [DataWatches]' calls are. Null without a screen
     * to come back to.
     */
    private fun watchReturns(changed: () -> Unit): (() -> Unit)? {
        val consent = consent ?: return null
        val lifecycle = consent.activity.lifecycle
        var away = false
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                // Google's screen covers the app too, and nobody leaves the
                // app for it.
                Lifecycle.Event.ON_STOP -> away = !consent.isOpen
                Lifecycle.Event.ON_START -> {
                    if (away) changed()
                    away = false
                }
                else -> {}
            }
        }
        lifecycle.addObserver(observer)
        return { lifecycle.removeObserver(observer) }
    }

    /** Answers [callback] once with what [read] makes, on a thread of its own. */
    private fun answer(callback: Callback, read: () -> JavaOnlyMap) {
        try {
            threads.execute {
                val answer = try {
                    read()
                } catch (failure: GoogleFailure) {
                    failed(failure.code, failure.message)
                } catch (_: InterruptedException) {
                    failed(GoogleFailure.FAILED, PAGE_CLOSED)
                } catch (error: RuntimeException) {
                    // The class alone: nothing says what a library puts in
                    // its message, and a request has the access token in it.
                    failed(GoogleFailure.FAILED, "The reminders couldn't be read: ${error.javaClass.simpleName}")
                }
                callback.invoke(answer)
            }
        } catch (_: RejectedExecutionException) {
            callback.invoke(failed(GoogleFailure.FAILED, PAGE_CLOSED))
        }
    }

    private fun permitted(permission: String) = JavaOnlyMap().apply { putString("permission", permission) }

    private fun failed(code: String, message: String) = JavaOnlyMap().apply {
        putString("error", code)
        putString("message", message)
    }

    companion object {
        /** The name the runtime calls it by, and MainActivity registers it with. */
        const val NAME = "AngularLynxReminders"
        private const val PAGE_CLOSED = "The page closed before Google answered."
    }
}
