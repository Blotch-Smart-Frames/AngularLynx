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
 *
 * A sheet can outlive the activity that opened it, when Android ends the app
 * behind it. The next activity's finds nobody waiting, and drops the answer:
 * the pass is in the wallet or not either way.
 */
class PassSheet(val activity: Activity) {
    /** Who hears how the open sheet closed. Main thread only. */
    private var closed: ((Int, String?) -> Unit)? = null

    val isOpen get() = closed != null

    /**
     * Has Google show the sheet for the passes in [token], and calls [done]
     * with the result code and Google's message, if it gave one.
     */
    fun open(client: PayClient, token: String, done: (Int, String?) -> Unit) {
        client.savePassesJwt(token, activity, REQUEST_CODE)
        closed = done
    }

    /** The page that opened the sheet has gone, so nobody waits for it. */
    fun forget() {
        closed = null
    }

    fun onResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != REQUEST_CODE) return
        val done = closed
        closed = null
        done?.invoke(resultCode, data?.getStringExtra(PayClient.EXTRA_API_ERROR_MESSAGE))
    }

    private companion object {
        /**
         * Tells the sheet's result from others. Below 65536, where the codes
         * AndroidX makes up for its own launchers start.
         */
        const val REQUEST_CODE = 7295
    }
}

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
 * The token is never logged, kept, or put in a message: it holds what's on
 * the person's pass.
 *
 * The generator leaves this file, the button, the lines in MainActivity that
 * register them and Google's libraries out of an app whose angular.json
 * doesn't set `walletPasses`.
 */
class WalletPassesModule(context: Context, param: Any?) : LynxModule(context, param) {
    private val sheet = param as PassSheet
    private val main = Handler(Looper.getMainLooper())
    private val client: PayClient by lazy { Pay.getClient(sheet.activity) }

    override fun destroy() {
        main.post { sheet.forget() }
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
                sheet.open(client, token) { code, message ->
                    callback.invoke(JavaOnlyMap.from(walletPassAnswer(code, message)))
                }
            } catch (error: RuntimeException) {
                callback.invoke(
                    answer("error" to "failed", "message" to "Google Wallet couldn't open: ${error.message}"),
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
