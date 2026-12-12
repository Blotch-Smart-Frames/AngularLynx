package dev.angularlynx.shell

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
 * so does [settle]; the host is asked on the main thread, which [postMain]
 * posts to. A module that keeps its state on the main thread passes a
 * function that runs the work at once for both. [settle] turns how the
 * prompt ended into the module's answer, once per prompt, and every call
 * waiting gets that answer.
 */
class PermissionPrompt<A>(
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
    private val settle: (Ended) -> A,
) {
    /** How a prompt ended, for [settle]. */
    sealed interface Ended {
        /**
         * Android's prompt closed with [results], whether each permission
         * was granted. They're empty when Android closed it without the
         * person answering (the activity going away mid-request), which
         * refused nothing.
         */
        class Answered(val results: Map<String, Boolean>) : Ended

        /**
         * The module has no host to ask through (a project ejected before
         * the prompt was lent to it), which is as good as refused.
         */
        object NoHost : Ended

        /**
         * Another module's prompt is open. That's only for now: the person
         * refused nothing, so the answer mustn't say they did.
         */
        object Busy : Ended

        /** The activity's launcher threw, as it does once the activity is going. */
        object Closed : Ended
    }

    private val waiting = mutableListOf<(A) -> Unit>()

    /**
     * Calls [done] with the module's answer once the prompt has ended:
     * shows it if it isn't open already, and otherwise waits for the one
     * that is. On the module's thread, which [done] is called on too.
     */
    fun ask(done: (A) -> Unit) {
        waiting += done
        if (waiting.size > 1) return
        // Read here, as the modules always have, rather than on the main
        // thread.
        val host = host()
        postMain {
            if (closed()) return@postMain
            val asked = try {
                host?.requestPermissions(names) { results -> post { end(Ended.Answered(results)) } } ?: false
            } catch (_: IllegalStateException) {
                // The activity's launcher throws once the activity is going.
                post { end(Ended.Closed) }
                return@postMain
            }
            if (!asked) post { end(if (host == null) Ended.NoHost else Ended.Busy) }
        }
    }

    /**
     * Answers every call waiting with [answer], without [settle]: the
     * module's destroy() tells them the page closed, as no answer the
     * prompt gives will reach them now. On the module's thread.
     */
    fun cancel(answer: A) {
        val answering = waiting.toList()
        waiting.clear()
        answering.forEach { it(answer) }
    }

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

    /**
     * The error a module answers its calls with when the prompt ended
     * without the person refusing anything: [code] is one of the runtime's
     * error codes for the module, which an app reads. A module's mapping of
     * [Ended] to one is a plain function of it, so the shell's unit tests
     * (PermissionAnswersTest) can check it on the JVM, where the module
     * itself, a LynxModule, can't be made.
     */
    data class Error(val code: String, val message: String)

    private fun end(ended: Ended) {
        // Cleared before anyone's told, so a call answered can ask again
        // straight away, which opens a new prompt.
        val answering = waiting.toList()
        waiting.clear()
        val answer = settle(ended)
        answering.forEach { it(answer) }
    }
}
