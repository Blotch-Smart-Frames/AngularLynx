package dev.angularlynx.shell

/**
 * Asks the person for runtime permissions on a native module's behalf.
 *
 * Android's permission prompt belongs to an activity, and an activity has to
 * register for its result as it's created, before a module that wants it
 * exists. So MainActivity registers once and lends the prompt to whichever
 * module asks, which it hands this as its param. It's generic, so a module
 * that needs a permission later reuses it rather than adding a launcher of
 * its own.
 */
interface PermissionHost {
    /**
     * Shows Android's prompt for [names] and calls [done] once, on the main
     * thread, with whether each was granted. Must be called on the main
     * thread. Returns false, without asking, while another request is open:
     * the activity shows one prompt at a time.
     *
     * Android answers at once, without a prompt, for a permission the person
     * already granted or refused for good, and for one the manifest doesn't
     * declare (which counts as refused).
     */
    fun requestPermissions(names: Array<String>, done: (Map<String, Boolean>) -> Unit): Boolean

    /**
     * Whether Android would show its prompt again for [name], which the
     * person refused: true after a refusal they may still change their mind
     * about, false once they've ticked "Don't ask again" (and for a
     * permission never asked for). Only an activity can tell, so a module
     * that reports `denied` and `undetermined` apart asks it here. Any
     * thread.
     */
    fun canAskAgain(name: String): Boolean = false

    /**
     * Whether a request is open, so that another would be refused. Must be
     * called on the main thread.
     */
    fun isAsking(): Boolean = false

    /**
     * Shows Health Connect's screen for its permissions [names] (such as
     * `android.permission.health.READ_STEPS`), which Android's own prompt
     * doesn't ask for, and calls [done] once, on the main thread, with those
     * the app has after it. Android 14 and later leave out any other the app
     * has. Must be called on the main thread. Returns false, without asking,
     * while another request is open, and in an app without Health Connect:
     * only an app whose angular.json has it read from there has its launcher
     * (HealthModule.kt, StepHistory.kt).
     */
    fun requestHealthPermissions(names: Set<String>, done: (Set<String>) -> Unit): Boolean = false
}

/**
 * MainActivity's [PermissionHost]: keeps the one request that's open, Android's
 * prompt or Health Connect's screen, and hands its answer to whoever asked.
 *
 * The activity registers the launchers as it's created and passes them in as
 * [prompt] and [healthPrompt], and their callbacks call [permissionsAnswered]
 * and [healthPermissionsAnswered]. Taking them as functions lets the shell's
 * unit tests (PermissionRequestsTest) answer a request, or leave it open, on
 * the JVM: the bugs here depend on timing a device can't be made to repeat,
 * such as a second request while the first is open, or an answer that reaches
 * a recreated activity. Every call comes on the main thread, so it keeps no
 * locks.
 */
class PermissionRequests(
    private val prompt: (Array<String>) -> Unit,
    private val rationale: (String) -> Boolean,
    // Null in an app without Health Connect's launcher: only an app whose
    // angular.json has it read from there has it (HealthModule.kt,
    // StepHistory.kt).
    private val healthPrompt: ((Set<String>) -> Unit)? = null,
) : PermissionHost {
    private var answered: ((Map<String, Boolean>) -> Unit)? = null
    private var healthAnswered: ((Set<String>) -> Unit)? = null

    // The activity shows one prompt at a time, Health Connect's screen
    // included.
    private val open get() = answered != null || healthAnswered != null

    override fun isAsking(): Boolean = open

    override fun requestPermissions(names: Array<String>, done: (Map<String, Boolean>) -> Unit): Boolean {
        if (open) return false
        answered = done
        try {
            prompt(names)
        } catch (error: Throwable) {
            // Once the activity is going its launcher throws, which the
            // module asking catches. Nothing opened, so nothing is left open.
            answered = null
            throw error
        }
        return true
    }

    override fun canAskAgain(name: String): Boolean = rationale(name)

    override fun requestHealthPermissions(names: Set<String>, done: (Set<String>) -> Unit): Boolean {
        val healthPrompt = healthPrompt ?: return false
        if (open) return false
        healthAnswered = done
        try {
            healthPrompt(names)
        } catch (error: Throwable) {
            healthAnswered = null
            throw error
        }
        return true
    }

    /**
     * Android's prompt has closed with [results]. Answers the open request
     * once. It's closed before [done] runs, so [done] can ask for another
     * permission straight away. A result with no request open, for one an
     * earlier activity opened before Android recreated it, has nobody left
     * to tell: that activity's page, and the call waiting for it, ended
     * with it.
     */
    fun permissionsAnswered(results: Map<String, Boolean>) {
        val done = answered ?: return
        answered = null
        done(results)
    }

    /** Health Connect's screen has closed with [granted], as [permissionsAnswered]. */
    fun healthPermissionsAnswered(granted: Set<String>) {
        val done = healthAnswered ?: return
        healthAnswered = null
        done(granted)
    }
}
