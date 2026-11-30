package dev.angularlynx.shell

import android.content.Context
import android.os.Build
import android.os.PerformanceHintManager
import android.os.SystemClock
import android.util.Log
import android.view.MotionEvent
import androidx.annotation.RequiresApi
import java.io.File

/**
 * Tells Android, at every touch, that Lynx's engine thread has work coming.
 *
 * The engine thread runs the whole Angular app, layout and Lynx's animator
 * (see MainActivity's thread strategy), and it works in bursts: nothing while
 * the app is still, then a tap's handler, a navigation and a page to build,
 * all at once. Android's scheduler sizes a thread's core and that core's
 * frequency from how busy the thread has been, so each burst starts on a
 * core that's slow, and most are over before the scheduler has caught up. On
 * a Pixel 9 Pro Fold a push ran at an average of 1.2 GHz on a phone whose
 * cores reach 3.1, and took 44 ms from the tap's handler to the page's first
 * render. The UI thread and RenderThread don't have this problem: Android
 * keeps a performance hint session for them itself.
 *
 * This is one for the engine thread. A session takes a target for a piece of
 * the thread's work and reports of how long the work took, and the system
 * gives the thread faster cores while the reports run over the target.
 * Nothing here can time the engine thread's work, so the target is a frame
 * and each report says the last work took two, at the moments its longest
 * work starts: a finger going down, moving and lifting. With it the same
 * push took 22 ms. The reports stop when the touches do, and the system
 * lets the thread back down by itself.
 *
 * Android 12 and later. A phone whose system has no such sessions gives
 * none ([PerformanceHintManager.createHintSession] returns null), and the
 * touches then do nothing.
 */
@RequiresApi(Build.VERSION_CODES.S)
class EngineThreadHint(context: Context) {
    private val manager = context.getSystemService(PerformanceHintManager::class.java)

    // Made at the first touch that finds the engine thread: Lynx starts it
    // with the first LynxView, after the activity is made.
    private var session: PerformanceHintManager.Session? = null

    // Whether a session was asked for and refused, so it isn't asked for at
    // every touch.
    private var unsupported = false

    // When the last report was made, in SystemClock.uptimeMillis().
    private var reportedAt = 0L

    // When the engine thread was last looked for and not found, in
    // SystemClock.uptimeMillis(), or null when it hasn't been missed. Looking
    // reads every thread's name in /proc on the UI thread, so a miss holds
    // the next look off for SEARCH_INTERVAL_MILLIS: a thread that's late is
    // still found, a second at most after it starts, and one that never
    // comes (a Lynx that names it differently) costs a look a second, not
    // one at every touch.
    private var missedAt: Long? = null

    // The least time between two reports while a finger moves: the system
    // reads a session's reports no more often than this.
    private val moveInterval =
        (manager?.preferredUpdateRateNanos ?: 0L).coerceAtLeast(0L) / NANOS_PER_MILLISECOND

    /**
     * Reports for a touch `event` the activity is about to dispatch: always
     * for a finger going down or lifting, where a press, a tap or a swipe's
     * end starts the engine thread's work, and for a move no more often than
     * the system reads reports, for the handlers a drag runs. Reporting only
     * when a finger goes down pushed a page as fast, but over a scroll of
     * a long list the engine thread then ran 10% longer, for no measurable
     * saving in energy.
     */
    fun touched(event: MotionEvent) {
        val now = SystemClock.uptimeMillis()
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_UP -> {}
            MotionEvent.ACTION_MOVE -> if (now - reportedAt < moveInterval) return
            else -> return
        }
        val session = session ?: open(now) ?: return
        reportedAt = now
        try {
            session.reportActualWorkDuration(REPORTED_NANOS)
        } catch (error: RuntimeException) {
            // The session's threads are gone, or the system dropped it: start
            // again at the next touch.
            Log.w(TAG, "Engine thread hint: report failed", error)
            close()
        }
    }

    /** Ends the session, with the activity. */
    fun close() {
        session?.close()
        session = null
    }

    private fun open(now: Long): PerformanceHintManager.Session? {
        if (unsupported || manager == null) return null
        if (missedAt?.let { now - it < SEARCH_INTERVAL_MILLIS } == true) return null
        val threads = engineThreads()
        if (threads.isEmpty()) {
            missedAt = now
            return null
        }
        session = try {
            manager.createHintSession(threads, TARGET_NANOS)
        } catch (error: RuntimeException) {
            Log.w(TAG, "Engine thread hint: no session", error)
            null
        }
        unsupported = session == null
        return session
    }

    /**
     * The ids of the process's threads Lynx named as its engine thread
     * (`Lynx_TASM`, or `Lynx_TASM1` and up when it keeps several), read from
     * /proc: Lynx starts the thread itself, in native code, and has no call
     * that gives its id.
     */
    private fun engineThreads(): IntArray =
        (File("/proc/self/task").listFiles() ?: emptyArray())
            .filter { task ->
                try {
                    File(task, "comm").readText().startsWith(ENGINE_THREAD_NAME)
                } catch (_: java.io.IOException) {
                    // The thread ended between the listing and the read.
                    false
                }
            }
            .mapNotNull { it.name.toIntOrNull() }
            .toIntArray()

    private companion object {
        const val TAG = "AngularLynxShell"

        // Lynx's name for the thread, in its task runners' StartTASMThread().
        const val ENGINE_THREAD_NAME = "Lynx_TASM"
        const val NANOS_PER_MILLISECOND = 1_000_000L

        // The least time between two looks for an engine thread that wasn't
        // there.
        const val SEARCH_INTERVAL_MILLIS = 1_000L

        // A frame at 120 Hz, and two of them. What matters is that the
        // report is over the target: on the Pixel a report of twice the
        // target and one of twelve times it sped a push up alike.
        const val TARGET_NANOS = 8_333_333L
        const val REPORTED_NANOS = 2 * TARGET_NANOS
    }
}
