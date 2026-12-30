package dev.angularlynx.shell

import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.tasks.Task
import com.google.android.gms.wallet.IsReadyToPayRequest
import com.google.android.gms.wallet.PaymentData
import com.google.android.gms.wallet.PaymentDataRequest
import com.google.android.gms.wallet.PaymentsClient
import com.google.android.gms.wallet.Wallet
import com.google.android.gms.wallet.WalletConstants
import com.google.android.gms.wallet.contract.ApiTaskResult
import com.google.android.gms.wallet.contract.TaskResultContracts
import com.lynx.jsbridge.LynxMethod
import com.lynx.jsbridge.LynxModule
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import org.json.JSONException
import org.json.JSONObject

/**
 * Google Pay's sheet over [activity], which makes one as it's created: an
 * activity takes no new launchers once it has started.
 *
 * A sheet can outlive the activity that opened it, when Android ends the app
 * behind it. The next activity's finds nobody waiting for the payment, and
 * drops it: the token never reaches the app's server, so nothing is charged.
 */
class PaySheet(val activity: ComponentActivity) {
    private var closed: ((ApiTaskResult<PaymentData>) -> Unit)? = null
    private val launcher =
        activity.registerForActivityResult(TaskResultContracts.GetPaymentDataResult()) { result ->
            val done = closed
            closed = null
            done?.invoke(result)
        }

    /**
     * Shows the sheet [request] asked for, once Google has it ready, and calls
     * [done] with how it ended. Throws when it can't open.
     */
    fun open(request: Task<PaymentData>, done: (ApiTaskResult<PaymentData>) -> Unit) {
        launcher.launch(request)
        closed = done
    }
}

/**
 * The native module behind the runtime's `LynxPay`, which calls it as
 * `NativeModules.AngularLynxPay` (from the background thread, where
 * NativeModules lives): Google Pay. MainActivity registers it with its
 * [PaySheet] as the param.
 *
 * `availability` says whether the person can pay this way, and `pay` shows
 * Google's sheet for an amount and calls back once with the payment, whose
 * token only the app's payment provider can decrypt, `{ closed: true }` when
 * the person closed the sheet, or `{ error, message }`, where `error` is
 * `unavailable`, `busy` or `failed`. Google's sheet closes as it gives the
 * token, so `complete`, which tells iOS's sheet how the charge went, has
 * nothing to show here.
 *
 * The token is never logged, kept, or put in a message.
 *
 * The generator writes angular.json's `pay` to `R.raw.angular_lynx_pay`
 * ([PayRequests]), and leaves this file, the resource, the button, the lines in
 * MainActivity that register them and Google Pay's library out of an app
 * without it.
 */
class PayModule(context: Context, param: Any?) : LynxModule(context, param) {
    private val sheet = param as PaySheet
    private val main = Handler(Looper.getMainLooper())
    private val requests by lazy { read(mContext) }
    private val client: PaymentsClient by lazy {
        Wallet.getPaymentsClient(
            sheet.activity,
            Wallet.WalletOptions.Builder()
                .setEnvironment(
                    if (requests.test) {
                        WalletConstants.ENVIRONMENT_TEST
                    } else {
                        WalletConstants.ENVIRONMENT_PRODUCTION
                    },
                )
                .build(),
        )
    }

    /**
     * The open `pay` call, read and written on the main thread only. Google
     * shows one sheet at a time.
     */
    private var open: Callback? = null

    override fun destroy() {
        main.post { open = null }
        super.destroy()
    }

    /**
     * Returns `{ available: true }`: the shell registers `<pay-button>`
     * ([PayButtonUI]) with this module. The runtime calls it from Lynx's main
     * thread as it makes the element, since on Android an element nothing is
     * registered for stops the elements after it from rendering.
     */
    @LynxMethod
    fun button(): JavaOnlyMap = JavaOnlyMap.from(mapOf("available" to true))

    /**
     * Calls back `{ availability }`: `ready` with a card the app takes,
     * `setupNeeded` without one, which Google's sheet offers to add, and
     * `unsupported` where Google Pay doesn't work, such as a phone without
     * Google Play services.
     */
    @LynxMethod
    fun availability(callback: Callback) {
        main.post {
            canPay(withCard = false) { supported ->
                if (!supported) {
                    callback.invoke(available("unsupported"))
                } else {
                    canPay(withCard = true) { ready ->
                        callback.invoke(available(if (ready) "ready" else "setupNeeded"))
                    }
                }
            }
        }
    }

    private fun canPay(withCard: Boolean, answer: (Boolean) -> Unit) {
        val asked = try {
            client.isReadyToPay(IsReadyToPayRequest.fromJson(requests.ready(withCard)))
        } catch (_: RuntimeException) {
            return answer(false)
        }
        // Called on the main thread, as every listener without an executor.
        asked.addOnCompleteListener { answer(it.isSuccessful && it.result) }
    }

    /** Shows the sheet for [options], and calls back once it has closed. */
    @LynxMethod
    fun pay(options: ReadableMap?, callback: Callback) {
        val order = order(options)
        // Lynx calls modules off the main thread, and the sheet is UI.
        main.post {
            if (open != null) {
                callback.invoke(error("busy", "Another payment is still open."))
                return@post
            }
            if (sheet.activity.isFinishing) {
                callback.invoke(error("failed", "The app has no screen to show Google Pay over."))
                return@post
            }
            open = callback
            showing {
                client.loadPaymentData(PaymentDataRequest.fromJson(requests.payment(order)))
                    .addOnCompleteListener { task ->
                        // The page went while Google got the sheet ready.
                        if (open != null) showing { sheet.open(task, ::closed) }
                    }
            }
        }
    }

    /**
     * Runs [show], and ends the call if it throws, as it does for a request
     * Google can't read. There's no payment yet, so the message has no token.
     */
    private fun showing(show: () -> Unit) {
        try {
            show()
        } catch (error: RuntimeException) {
            finish(error("failed", "Google Pay couldn't open: ${error.message}"))
        }
    }

    /** The sheet closed, with a payment or without one. */
    private fun closed(result: ApiTaskResult<PaymentData>) {
        val status = result.status
        when (status.statusCode) {
            CommonStatusCodes.SUCCESS -> finish(payment(result.result))
            CommonStatusCodes.CANCELED -> finish(CLOSED)
            // Asked only now, so a phone that can pay doesn't wait for it.
            else -> canPay(withCard = false) { supported ->
                finish(
                    if (supported) {
                        // The code tells the app's logs which: DEVELOPER_ERROR
                        // (10) is a request Google refuses, whose message says
                        // why, such as an app it hasn't approved for
                        // production.
                        error(
                            "failed",
                            "Google Pay failed: ${status.statusMessage ?: "no reason given"} (${status.statusCode})",
                        )
                    } else {
                        error("unavailable", "This phone can't use Google Pay (${status.statusCode}).")
                    },
                )
            }
        }
    }

    private fun payment(data: PaymentData?): JavaOnlyMap {
        val read = try {
            data?.let { PayRequests.read(it.toJson()) }
        } catch (_: JSONException) {
            // Its message quotes the answer, with the token in it.
            null
        } ?: return error("failed", "Google Pay gave no payment token.")
        val payment = JavaOnlyMap()
        for ((key, value) in read) {
            if (value is Map<*, *>) {
                val address = JavaOnlyMap()
                for ((part, text) in value) address.putString(part as String, text as String)
                payment.putMap(key, address)
            } else {
                payment.putString(key, value as String)
            }
        }
        return JavaOnlyMap().apply { putMap("payment", payment) }
    }

    /** Calls back the open call once, and lets the next one open. */
    private fun finish(answer: JavaOnlyMap) {
        val callback = open
        open = null
        callback?.invoke(answer)
    }

    /**
     * Calls back `{ closed: true }`: Google's sheet closed as it gave the
     * token, whatever came of the charge, which the app shows itself.
     */
    @LynxMethod
    fun complete(@Suppress("UNUSED_PARAMETER") outcome: ReadableMap?, callback: Callback) {
        callback.invoke(CLOSED)
    }

    companion object {
        const val NAME = "AngularLynxPay"

        private val CLOSED get() = JavaOnlyMap.from(mapOf("closed" to true))

        private fun error(code: String, message: String) =
            JavaOnlyMap.from(mapOf("error" to code, "message" to message))

        private fun available(availability: String) =
            JavaOnlyMap.from(mapOf("availability" to availability))

        /** angular.json's `pay`, as the generator wrote it. */
        internal fun read(context: Context): PayRequests = PayRequests(
            JSONObject(
                context.resources.openRawResource(R.raw.angular_lynx_pay)
                    .bufferedReader()
                    .use { it.readText() },
            ),
        )

        private fun order(options: ReadableMap?): PayOrder {
            val items = options?.getArray("items")
            return PayOrder(
                amount = options?.getString("amount").orEmpty(),
                currency = options?.getString("currency").orEmpty(),
                items = (0 until (items?.size() ?: 0)).mapNotNull { index ->
                    items?.getMap(index)?.let {
                        PayItem(it.getString("label").orEmpty(), it.getString("amount").orEmpty())
                    }
                },
                email = options?.getBoolean("email", false) == true,
                shippingAddress = options?.getBoolean("shippingAddress", false) == true,
                phone = options?.getBoolean("phone", false) == true,
                billingAddress = options?.getBoolean("billingAddress", false) == true,
            )
        }
    }
}
