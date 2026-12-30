package dev.angularlynx.shell

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.pay.Pay
import com.google.android.gms.pay.PayApiAvailabilityStatus
import com.google.android.gms.pay.PayClient
import com.lynx.jsbridge.LynxMethod
import com.lynx.jsbridge.LynxModule
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap

/**
 * Google Wallet's sheet over [activity]. Google's library opens it with the
 * activity's old startActivityForResult() and takes no launcher, so
 * MainActivity passes on what it hears in onActivityResult() ([onResult]).
 */
class PassSheet(val activity: Activity) {
    private val answers = SheetAnswers()

    val isOpen get() = answers.isWaiting

    /**
     * Has Google show the sheet for the passes in [token], and calls [done]
     * with the result code and Google's message, if it gave one. Returns what
     * [forget] takes.
     */
    fun open(client: PayClient, token: String, done: (Int, String?) -> Unit): Int {
        val code = SheetAnswers.nextCode()
        client.savePassesJwt(token, activity, code)
        // Google's text is for the app's developer, and could quote what it
        // couldn't read.
        answers.wait(code) { result, message -> done(result, message?.let { withoutToken(it, token) }) }
        return code
    }

    /** The page that opened the sheet [open] gave [code] for has gone. */
    fun forget(code: Int) = answers.forget(code)

    fun onResult(requestCode: Int, resultCode: Int, data: Intent?) =
        answers.hear(requestCode, resultCode, data?.getStringExtra(PayClient.EXTRA_API_ERROR_MESSAGE))
}

/**
 * Who hears how the open sheet closed. Main thread only.
 *
 * A sheet can outlive the page that opened it, when the page starts again, and
 * the activity too, when Android ends it behind the sheet. Its answer then
 * finds nobody waiting, or a newer sheet's page, which mustn't take it for its
 * own. So each sheet has a code of its own, and an answer with another is
 * dropped: the pass is in the wallet or not either way.
 */
internal class SheetAnswers {
    private var waiting: Pair<Int, (Int, String?) -> Unit>? = null

    val isWaiting get() = waiting != null

    fun wait(code: Int, done: (Int, String?) -> Unit) {
        waiting = code to done
    }

    /** Stops waiting for the sheet with [code], and for no newer one. */
    fun forget(code: Int) {
        if (waiting?.first == code) waiting = null
    }

    fun hear(code: Int, result: Int, message: String?) {
        val (mine, done) = waiting ?: return
        if (code != mine) return
        waiting = null
        done(result, message)
    }

    companion object {
        /**
         * Below 65536, where the codes AndroidX makes up for its own launchers
         * start. The lower half is for the modules that always use the same
         * one, as GamesModule does for Google's screens: every answer comes to
         * the same onActivityResult(), and a closed leaderboard mustn't pass
         * for this sheet's.
         */
        val CODES = 32768..65535

        /**
         * Counts from a random one, so that an activity Android made again in
         * a new process doesn't start with the code of the sheet that's still
         * open over it.
         */
        private var last = CODES.random()

        fun nextCode(): Int {
            last = if (last == CODES.last) CODES.first else last + 1
            return last
        }
    }
}

/**
 * What the app is told when Google's sheet couldn't open. [error] is named and
 * not quoted: Android's own say what they were asked to open, which could be a
 * link with the token in it, in a form [withoutToken] wouldn't find.
 */
internal fun couldNotOpen(error: RuntimeException): String =
    "Google Wallet couldn't open (${error.javaClass.simpleName})."

/**
 * [message] without [token], or any of its three parts: they hold what's on
 * the person's pass, and an app's logs are no place for that.
 */
internal fun withoutToken(message: String, token: String): String =
    (listOf(token) + token.split('.'))
        .filter { it.isNotEmpty() }
        .fold(message) { text, part -> text.replace(part, "…") }

/**
 * The native module behind the runtime's `LynxWalletPasses`, which calls it
 * as `NativeModules.AngularLynxWalletPasses` (from the background thread,
 * where NativeModules lives): Google Wallet. MainActivity registers it with
 * its [PassSheet] as the param.
 *
 * `availability` says whether the person can add passes, and `add` shows
 * Google's sheet for the passes in a JWT the app's server signed, and calls
 * back once with `{ result }`, which is `added` or `canceled`, or with
 * `{ error, message }`, where `error` is `unavailable`, `busy` or `failed`.
 *
 * The token is never logged, or put in a message ([withoutToken]): it holds
 * what's on the person's pass.
 *
 * The generator leaves this file, the button, the lines in MainActivity that
 * register them and Google's libraries out of an app whose angular.json
 * doesn't set `walletPasses`.
 */
class WalletPassesModule(context: Context, param: Any?) : LynxModule(context, param) {
    private val sheet = param as PassSheet
    private val main = Handler(Looper.getMainLooper())
    private val client: PayClient by lazy { Pay.getClient(sheet.activity) }

    /** The sheet this page opened last. Main thread only. */
    private var opened: Int? = null

    override fun destroy() {
        // The app may have a new page by then, with a sheet of its own.
        main.post { opened?.let(sheet::forget) }
        super.destroy()
    }

    /**
     * Returns `{ available: true }`: the shell registers
     * `<add-to-wallet-button>` ([AddToWalletButtonUI]) with this module. The
     * runtime calls it from Lynx's main thread as it makes the element, since
     * on Android an element nothing is registered for stops the elements after
     * it from rendering.
     */
    @LynxMethod
    fun button(): JavaOnlyMap = JavaOnlyMap.from(mapOf("available" to true))

    /**
     * Calls back `{ takes: "jwt" }`, the kind of pass Google Wallet takes, or
     * `{}` where it can't be used, such as on a phone without Google Play
     * services.
     */
    @LynxMethod
    fun availability(callback: Callback) {
        main.post {
            val asked = try {
                client.getPayApiAvailabilityStatus(PayClient.RequestType.SAVE_PASSES_JWT)
            } catch (_: RuntimeException) {
                callback.invoke(JavaOnlyMap())
                return@post
            }
            asked.addOnCompleteListener { task ->
                val available = task.isSuccessful && task.result == PayApiAvailabilityStatus.AVAILABLE
                callback.invoke(
                    if (available) JavaOnlyMap.from(mapOf("takes" to "jwt")) else JavaOnlyMap(),
                )
            }
        }
    }

    /** Shows the sheet for `request`'s `token`, and calls back once it has closed. */
    @LynxMethod
    fun add(request: ReadableMap?, callback: Callback) {
        val token = request?.getString("token").orEmpty()
        // Lynx calls modules off the main thread, and the sheet is UI.
        main.post {
            if (sheet.isOpen) {
                callback.invoke(answer("error" to "busy", "message" to "Another pass is still open."))
                return@post
            }
            if (sheet.activity.isFinishing) {
                callback.invoke(
                    answer("error" to "failed", "message" to "The app has no screen to show Google Wallet over."),
                )
                return@post
            }
            try {
                opened = sheet.open(client, token) { code, message ->
                    callback.invoke(JavaOnlyMap.from(walletPassAnswer(code, message)))
                }
            } catch (error: RuntimeException) {
                callback.invoke(
                    answer("error" to "failed", "message" to couldNotOpen(error)),
                )
            }
        }
    }

    companion object {
        const val NAME = "AngularLynxWalletPasses"

        private fun answer(vararg entries: Pair<String, Any>) = JavaOnlyMap.from(mapOf(*entries))
    }
}

/**
 * What `add` calls back with once Google's sheet has closed with [code], and
 * with the [message] Google gives for a pass it refused.
 *
 * Google says only that a pass was saved, or that saving was canceled, not
 * whether the wallet had it before. Its library also sends a code of Play
 * services' own when it can't reach them, some of which are the same numbers:
 * 1 is `API_UNAVAILABLE`, and also a phone with no Play services.
 */
internal fun walletPassAnswer(code: Int, message: String?): Map<String, Any> = when (code) {
    Activity.RESULT_OK -> mapOf("result" to "added")
    Activity.RESULT_CANCELED -> mapOf("result" to "canceled")
    PayClient.SavePassesResult.API_UNAVAILABLE, CommonStatusCodes.API_NOT_CONNECTED -> mapOf(
        "error" to "unavailable",
        "message" to "This phone can't add passes to Google Wallet ($code).",
    )
    // The code tells the app's logs which: SAVE_ERROR (2) has Google's
    // reason, such as a class the server never made, and DEVELOPER_ERROR (10)
    // is an app Google hasn't been told of.
    else -> mapOf(
        "error" to "failed",
        "message" to "Google Wallet didn't add the pass: ${message ?: "no reason given"} ($code)",
    )
}
