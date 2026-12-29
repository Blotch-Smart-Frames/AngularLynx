package dev.angularlynx.shell

import android.content.SharedPreferences

/**
 * A module's own permission prompt, which every call that needs the
 * permission waits for: the first call shows Android's prompt for [names],
 * through the [PermissionHost] MainActivity lends the module, and the calls
 * that come while it's open wait for the same answer rather than asking
 * again. Android shows one prompt at a time, and limits how often it asks.
 *
 * Each module had the same wait written out (its `askers`), with the same
 * timing to get right: a second call while the prompt is open, another
 * module's prompt open at the same moment, the page closing between the call
 * and the prompt. Keeping it here lets the shell's unit tests
 * (PermissionPromptTest) check it once on the JVM, where they can hold a
 * prompt open while another call comes in, which the emulator can't.
 *
 * [ask] and [cancel] run on the module's thread, which [post] posts to, and
 * so does [answered]; the host is asked on the main thread, which [postMain]
 * posts to. A module that keeps its state on the main thread passes a
 * function that runs the work at once for both.
 *
 * A prompt can also end without the person answering it: Android closes it,
 * another module's is open, or there's no screen to show it on. They refused
 * nothing then, so the calls waiting get an [Error] that says so, and
 * [answered] doesn't run. It's the only place for a module to take a missing
 * permission for a refusal: one that did so for a prompt nobody answered
 * would tell the app to send the person to Settings, and might never ask
 * them again.
 */
class PermissionPrompt(
    private val names: Array<String>,
    private val host: () -> PermissionHost?,
    private val post: (() -> Unit) -> Unit,
    private val postMain: (() -> Unit) -> Unit,
    // Set once Lynx lets the module go (a reload), so a prompt posted to the
    // main thread before then isn't opened after: its answer would reach a
    // thread that has quit, and the prompt would hold the activity's one
    // prompt until the person answered it, keeping the next page's modules
    // `busy`. The module's destroy() answers the calls waiting, with
    // [cancel].
    private val closed: () -> Boolean = { false },
    // The runtime's error code for another module's prompt being open:
    // `busy`, for a service that has it.
    private val busy: String = FAILED,
    // Runs once the person has answered, once per prompt and before the
    // calls waiting hear of it. What they answered is the permission, which
    // the module checks.
    private val answered: () -> Unit = {},
) {
    /**
     * Why nobody answered the prompt, as a module answers its calls: [code]
     * is one of the runtime's error codes for the module, which an app
     * reads.
     */
    data class Error(val code: String, val message: String)

    private val waiting = mutableListOf<(Error?) -> Unit>()

    /**
     * Calls [done] once the prompt has ended, with null when the person
     * answered it, and otherwise with why they didn't: shows it if it isn't
     * open already, and otherwise waits for the one that is. On the
     * module's thread, which [done] is called on too.
     */
    fun ask(done: (Error?) -> Unit) {
        waiting += done
        if (waiting.size > 1) return
        // Read here, as the modules always have, rather than on the main
        // thread.
        val host = host()
        postMain {
            if (closed()) return@postMain
            if (host == null) return@postMain post { end(noScreen) }
            val asked = try {
                host.requestPermissions(names) { results ->
                    // Android answers for each permission it asked about,
                    // and with none when the prompt closed first.
                    post { end(if (results.isEmpty()) unanswered else null) }
                }
            } catch (_: IllegalStateException) {
                // The activity's launcher throws once the activity is going.
                return@postMain post { end(pageClosed) }
            }
            if (!asked) post { end(Error(busy, "Another permission prompt is open: try again once it's answered.")) }
        }
    }

    /**
     * Answers every call waiting that the page closed, without [answered]:
     * for the module's destroy(), as no answer the prompt gives will reach
     * them now. On the module's thread.
     */
    fun cancel() = tell(pageClosed)

    /**
     * Whether Android would show its prompt again for any of [names], which
     * tells `denied` (only Settings can change it now) from `undetermined`
     * (asking shows the prompt). False without a host, which can't ask.
     * Any thread.
     */
    fun canAskAgain(): Boolean {
        val host = host() ?: return false
        return names.any { host.canAskAgain(it) }
    }

    private fun end(error: Error?) {
        if (error == null) answered()
        tell(error)
    }

    private fun tell(error: Error?) {
        // Cleared before anyone's told, so a call answered can ask again
        // straight away, which opens a new prompt.
        val telling = waiting.toList()
        waiting.clear()
        telling.forEach { it(error) }
    }

    internal companion object {
        private const val FAILED = "failed"

        private val unanswered = Error(FAILED, "The permission prompt closed before the person answered: try again.")

        private val pageClosed = Error(FAILED, "The page closed before the person answered.")

        /**
         * For a module without a host: the app has no activity while Android
         * runs it for a background refresh, and a project ejected before a
         * module asked for permissions doesn't lend it one.
         */
        val noScreen = Error(
            FAILED,
            "There's no screen to show the permission prompt on: ask while the app is open. In an ejected project, MainActivity must register the module with its permissionHost.",
        )
    }
}

/**
 * What a module keeps across launches about the person's answer to its
 * prompt, as Android can't tell an app whether it ever asked for a
 * permission it doesn't hold: that they refused, or that they answered.
 *
 * The shell once kept it under [earlierKey], and also for a prompt nobody
 * answered, so what's there may be wrong. Android tells which: without the
 * permission, it would ask again ([canAskAgain]) only once the person has
 * refused it or turned it off in Settings, so they did decide. Its docs
 * don't say so, but its source does, from Android 7 on. When it wouldn't,
 * they either never answered or refused for good. The earlier value doesn't
 * count then, and the module asks once more: the first are shown the
 * prompt, and Android refuses for the second at once, without one, which
 * [set] keeps.
 */
internal class SavedAnswer(
    private val preferences: SharedPreferences,
    private val key: String,
    private val earlierKey: String,
    private val canAskAgain: () -> Boolean,
) {
    fun get(): Boolean =
        preferences.getBoolean(key, false) || (preferences.getBoolean(earlierKey, false) && canAskAgain())

    fun set(value: Boolean) = preferences.edit().putBoolean(key, value).remove(earlierKey).apply()
}
