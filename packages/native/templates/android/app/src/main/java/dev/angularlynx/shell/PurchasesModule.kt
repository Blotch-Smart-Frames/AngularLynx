package dev.angularlynx.shell

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClient.BillingResponseCode
import com.android.billingclient.api.BillingClient.ProductType
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.ConsumeParams
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.tasm.behavior.LynxContext

// cspell:words INAPP DWMY

/**
 * The native module behind the runtime's `LynxPurchases`, which calls it as
 * `NativeModules.AngularLynxPurchases` (from the background thread, where
 * NativeModules lives). MainActivity registers it with itself as the param:
 * Google Play's purchase sheet opens over it. iOS's shell has one of the
 * same name, over StoreKit 2.
 *
 * - `products({ ids })` answers `{ products }`: each product Play sells
 *   here, as `{ id, type, title, description, displayPrice, price,
 *   currency, subscriptionPeriod? }`, a subscription's at its base plan's
 *   price.
 * - `purchase({ productId })` opens Play's sheet and answers
 *   `{ status: 'purchased', purchase }`, `{ status: 'pending' }` or
 *   `{ status: 'canceled' }`.
 * - `finish({ token, consume })` consumes the purchase when `consume` is
 *   true, and answers `{}`.
 * - `restore()` and `entitlements()` answer `{ purchases }`: what the person
 *   owns.
 *
 * Each purchase is `{ id, productId, purchasedAt, token, quantity }`, `token`
 * being Play's purchase token. A call that fails answers `{ error, message }`,
 * `error` being `notAllowed`, `notFound`, `alreadyOwned`, `network`, `busy`
 * or `failed`. The module sends the `angularLynxPurchases` global event when what
 * the person owns changes.
 *
 * Play refunds a purchase the app doesn't acknowledge within 3 days, so the
 * module acknowledges each one as it sees it go through: from the sheet, or
 * as it reads the entitlements (a pending purchase paid later, or one made
 * on another device). Consuming a purchase acknowledges it too, and Play
 * lets an acknowledged one be consumed.
 *
 * The generator leaves this file, the lines in MainActivity that register it
 * and Play's Billing Library out of an app whose angular.json doesn't set
 * `inAppPurchases`.
 */
class PurchasesModule : LynxContextModule {
    // Lynx creates a module through whichever of its constructors it finds.
    constructor(context: LynxContext) : super(context)
    constructor(context: LynxContext, param: Any?) : super(context, param) {
        activity = param as? Activity
    }

    private var activity: Activity? = null

    // Every field below is read and written on the main thread. Lynx calls
    // the methods from its JavaScript thread, which post here, and Play calls
    // its listeners here.
    private val main = Handler(Looper.getMainLooper())

    // Set once Lynx destroys the module: nothing is sent after it.
    @Volatile
    private var destroyed = false

    /** What Play said about the products the app read, by ID, to buy them. */
    private val details = mutableMapOf<String, ProductDetails>()

    /** The open purchase: Play shows one sheet at a time. */
    private val sheet = PurchaseSheet<Callback>()

    /** The calls waiting for the connection to Play to be set up. */
    private val connecting = mutableListOf<(BillingResult, BillingClient) -> Unit>()

    // Notes the sheet's launches as Play calls it, before the update waits its
    // turn on the main thread behind a launch that was already queued.
    private val updates = PurchasesUpdatedListener { result, purchases ->
        purchasesUpdated(sheet.launches, result, purchases)
    }

    // Made on the first call, so destroying a module the app never called
    // connects nothing, and made again after a connection that failed (see
    // connected).
    private var client: BillingClient? = null

    private fun newClient(): BillingClient = BillingClient.newBuilder(mContext.applicationContext)
        .setListener(updates)
        // A purchase paid later, such as in cash at a shop, comes back as
        // pending rather than failing.
        .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
        // Play's service can drop the connection while the app runs; this
        // has the library reconnect on the next call.
        .enableAutoServiceReconnection()
        .build()

    override fun destroy() {
        destroyed = true
        main.post {
            sheet.clear()
            client?.endConnection()
            client = null
        }
        super.destroy()
    }

    @LynxMethod
    fun products(options: ReadableMap?, callback: Callback) {
        val ids = options?.getArray("ids")?.let { array ->
            (0 until array.size()).mapNotNull { array.getString(it) }
        } ?: emptyList()
        main.post {
            connected({ callback.invoke(it) }) { client ->
                queryDetails(client, ids) { result, found ->
                    if (result.responseCode != BillingResponseCode.OK) {
                        callback.invoke(failure(result))
                        return@queryDetails
                    }
                    val products = JavaOnlyArray()
                    for (product in found) encode(product)?.let { products.pushMap(it) }
                    callback.invoke(JavaOnlyMap().apply { putArray("products", products) })
                }
            }
        }
    }

    @LynxMethod
    fun purchase(options: ReadableMap?, callback: Callback) {
        val id = options?.getString("productId")
        main.post {
            val activity = activity
            when {
                id.isNullOrEmpty() -> callback.invoke(error("failed", "purchase() needs a product ID."))
                activity == null || activity.isFinishing ->
                    callback.invoke(error("failed", "There's no screen to show Google Play's sheet over."))
                else -> {
                    // Taken before connecting and reading the product, which
                    // answer later: a purchase from another instance of the
                    // runtime's service meanwhile finds it taken, rather than
                    // replacing this one's callback.
                    val open = sheet.take(id, callback)
                    if (open == null) {
                        callback.invoke(error("busy", "Another purchase is still open."))
                        return@post
                    }
                    val fail = { answer: JavaOnlyMap ->
                        sheet.release(open)
                        callback.invoke(answer)
                    }
                    connected(fail) { client ->
                        val known = details[id]
                        if (known != null) {
                            launch(client, activity, known, open, fail)
                            return@connected
                        }
                        queryDetails(client, listOf(id)) { result, found ->
                            val product = found.firstOrNull()
                            when {
                                result.responseCode != BillingResponseCode.OK -> fail(failure(result))
                                product == null -> fail(error("notFound", "Google Play sells no product $id here."))
                                else -> launch(client, activity, product, open, fail)
                            }
                        }
                    }
                }
            }
        }
    }

    @LynxMethod
    fun finish(options: ReadableMap?, callback: Callback) {
        val token = options?.getString("token")
        val consume = options?.getBoolean("consume", false) ?: false
        main.post {
            // The module acknowledged the purchase as it went through, so
            // without `consume` there's nothing left to do.
            if (!consume || token.isNullOrEmpty()) {
                callback.invoke(JavaOnlyMap())
                return@post
            }
            connected({ callback.invoke(it) }) { client ->
                val params = ConsumeParams.newBuilder().setPurchaseToken(token).build()
                client.consumeAsync(params) { result, _ ->
                    main.post {
                        if (result.responseCode == BillingResponseCode.OK) {
                            callback.invoke(JavaOnlyMap())
                            tell()
                        } else {
                            callback.invoke(failure(result))
                        }
                    }
                }
            }
        }
    }

    // Play keeps the person's purchases for the account the Play Store is
    // signed in with, and hands them to every install, so restoring is
    // reading them again.
    @LynxMethod
    fun restore(callback: Callback) = entitlements(callback)

    @LynxMethod
    fun entitlements(callback: Callback) {
        main.post {
            connected({ callback.invoke(it) }) { client ->
                owned(client) { result, purchases ->
                    if (result.responseCode != BillingResponseCode.OK) {
                        callback.invoke(failure(result))
                        return@owned
                    }
                    val list = JavaOnlyArray()
                    for (purchase in purchases.sortedByDescending { it.purchaseTime }) {
                        list.pushMap(encode(purchase))
                    }
                    callback.invoke(JavaOnlyMap().apply { putArray("purchases", list) })
                }
            }
        }
    }

    /**
     * Runs `then` with the client once the connection to Play is set up, or
     * calls `fail` with why it couldn't be.
     */
    private fun connected(fail: (JavaOnlyMap) -> Unit, then: (BillingClient) -> Unit) {
        client?.takeIf { it.isReady }?.let {
            then(it)
            return
        }
        connecting += { result, client ->
            if (result.responseCode == BillingResponseCode.OK) then(client) else fail(failure(result))
        }
        if (connecting.size > 1) return
        val setting = client ?: newClient().also { client = it }
        var settled = false
        lateinit var giveUp: Runnable
        val settle = { result: BillingResult ->
            if (!settled) {
                settled = true
                main.removeCallbacks(giveUp)
                if (result.responseCode != BillingResponseCode.OK) {
                    // A client whose setup failed stays "connecting" in the
                    // library, which queues the next startConnection's
                    // listener and never calls it (seen with Billing 9.2 on
                    // an emulator whose Play Store has no account). A new
                    // client for the next call tries again from the start.
                    setting.endConnection()
                    if (client === setting) client = null
                }
                val calls = connecting.toList()
                connecting.clear()
                for (call in calls) call(result, setting)
                // Purchases that went through while the app wasn't
                // connected, such as pending ones paid since, are
                // acknowledged as they're read.
                if (result.responseCode == BillingResponseCode.OK) tell()
            }
        }
        // Play's service retries a failing connection itself, which can take
        // a while; a call shouldn't wait on it for ever. Answered as
        // unavailable, which the runtime reads as `network`: Billing 9
        // deprecates SERVICE_TIMEOUT.
        giveUp = Runnable {
            settle(
                BillingResult.newBuilder()
                    .setResponseCode(BillingResponseCode.SERVICE_UNAVAILABLE)
                    .setDebugMessage("Google Play's billing service didn't answer.")
                    .build(),
            )
        }
        main.postDelayed(giveUp, CONNECT_TIMEOUT_MS)
        setting.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {
                main.post { settle(result) }
            }

            override fun onBillingServiceDisconnected() {
                // The library reconnects on the next call
                // (enableAutoServiceReconnection).
            }
        })
    }

    /**
     * Asks Play about the products with these IDs: one-time products and
     * subscriptions in a query each, since a query is of one type.
     */
    private fun queryDetails(client: BillingClient, ids: List<String>, done: (BillingResult, List<ProductDetails>) -> Unit) {
        if (ids.isEmpty()) {
            done(BillingResult.newBuilder().setResponseCode(BillingResponseCode.OK).build(), emptyList())
            return
        }
        val found = mutableListOf<ProductDetails>()
        var left = 2
        var failed: BillingResult? = null
        for (type in listOf(ProductType.INAPP, ProductType.SUBS)) {
            val products = ids.map {
                QueryProductDetailsParams.Product.newBuilder().setProductId(it).setProductType(type).build()
            }
            val params = QueryProductDetailsParams.newBuilder().setProductList(products).build()
            client.queryProductDetailsAsync(params) { result, answer ->
                main.post {
                    if (result.responseCode == BillingResponseCode.OK) {
                        found += answer.productDetailsList
                    } else if (failed == null) {
                        failed = result
                    }
                    left--
                    if (left > 0) return@post
                    for (product in found) details[product.productId] = product
                    // One query that failed still fails the call, unless the
                    // other found every product.
                    val result = failed?.takeIf { found.size < ids.size }
                        ?: BillingResult.newBuilder().setResponseCode(BillingResponseCode.OK).build()
                    done(result, found)
                }
            }
        }
    }

    /**
     * Opens Play's sheet to buy `product`. The purchase `open` holds hears how
     * it ends in purchasesUpdated; `fail` answers it, and frees the sheet, if
     * the sheet doesn't open.
     */
    private fun launch(
        client: BillingClient,
        activity: Activity,
        product: ProductDetails,
        open: PurchaseSheet.Open<Callback>,
        fail: (JavaOnlyMap) -> Unit,
    ) {
        val params = BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(product)
        offerToken(product)?.let { params.setOfferToken(it) }
        val flow = BillingFlowParams.newBuilder().setProductDetailsParamsList(listOf(params.build())).build()
        // Before launching: Play answers through the listener, which posts to
        // this thread, so its answer always finds the sheet launched.
        sheet.launched(open)
        val result = client.launchBillingFlow(activity, flow)
        if (result.responseCode != BillingResponseCode.OK) {
            fail(if (result.responseCode == BillingResponseCode.USER_CANCELED) status("canceled") else failure(result))
        }
    }

    /** What Play hands the listener: the open purchase's answer, or one made outside it. */
    private fun purchasesUpdated(launches: Int, result: BillingResult, purchases: List<Purchase>?) {
        main.post {
            // Only if the sheet had opened when Play called, and the update is
            // about its product: Play also reports purchases made outside the
            // app, such as a promo code redeemed in the Play Store, or a
            // pending purchase of another product that went through. Neither
            // is that purchase's answer.
            val bought = purchases.orEmpty()
            val open = sheet.settle(launches) { productId ->
                result.responseCode != BillingResponseCode.OK || bought.isEmpty() ||
                    bought.any { productId in it.productIds }
            }
            client?.let { client -> for (purchase in bought) acknowledge(client, purchase) }
            if (bought.isNotEmpty()) tell()
            if (open == null || destroyed) return@post
            val productId = open.productId
            val callback = open.caller
            when (result.responseCode) {
                BillingResponseCode.OK -> {
                    val purchase = bought.firstOrNull { productId in it.productIds }
                    callback.invoke(
                        when (purchase?.purchaseState) {
                            Purchase.PurchaseState.PURCHASED ->
                                status("purchased").apply { putMap("purchase", encode(purchase)) }
                            Purchase.PurchaseState.PENDING -> status("pending")
                            else -> error("failed", "Google Play answered without the purchase.")
                        },
                    )
                }
                BillingResponseCode.USER_CANCELED -> callback.invoke(status("canceled"))
                else -> callback.invoke(failure(result))
            }
        }
    }

    /**
     * The purchases the person owns, one-time products and subscriptions,
     * leaving out the pending ones. Each one not yet acknowledged is.
     */
    private fun owned(client: BillingClient, done: (BillingResult, List<Purchase>) -> Unit) {
        val found = mutableListOf<Purchase>()
        var left = 2
        var failed: BillingResult? = null
        for (type in listOf(ProductType.INAPP, ProductType.SUBS)) {
            val params = QueryPurchasesParams.newBuilder().setProductType(type).build()
            client.queryPurchasesAsync(params) { result, purchases ->
                main.post {
                    if (result.responseCode == BillingResponseCode.OK) {
                        found += purchases.filter { it.purchaseState == Purchase.PurchaseState.PURCHASED }
                    } else if (failed == null) {
                        failed = result
                    }
                    left--
                    if (left > 0) return@post
                    for (purchase in found) acknowledge(client, purchase)
                    done(failed ?: BillingResult.newBuilder().setResponseCode(BillingResponseCode.OK).build(), found)
                }
            }
        }
    }

    /** Acknowledges a purchase that went through, which Play refunds after 3 days without. */
    private fun acknowledge(client: BillingClient, purchase: Purchase) {
        if (purchase.purchaseState != Purchase.PurchaseState.PURCHASED || purchase.isAcknowledged) return
        val params = AcknowledgePurchaseParams.newBuilder().setPurchaseToken(purchase.purchaseToken).build()
        client.acknowledgePurchase(params) { result ->
            if (result.responseCode != BillingResponseCode.OK) {
                // Read again with the entitlements, at the latest as the app
                // comes back to the front.
                Log.w(TAG, "Google Play didn't acknowledge a purchase: ${result.debugMessage}")
            }
        }
    }

    /** Tells the runtime the person's purchases changed. */
    private fun tell() {
        if (destroyed) return
        mLynxContext.sendGlobalEvent(EVENT, JavaOnlyArray())
    }

    companion object {
        const val NAME = "AngularLynxPurchases"
        private const val EVENT = "angularLynxPurchases"
        private const val TAG = "AngularLynxPurchases"
        private const val CONNECT_TIMEOUT_MS = 30_000L

        /** The base plan's offer of a subscription, or a one-time product's first. */
        fun offerToken(product: ProductDetails): String? =
            if (product.productType == ProductType.SUBS) {
                val offers = product.subscriptionOfferDetails.orEmpty()
                (offers.firstOrNull { it.offerId == null } ?: offers.firstOrNull())?.offerToken
            } else {
                product.oneTimePurchaseOfferDetailsList?.firstOrNull()?.offerToken
            }

        /** A product as the runtime reads one, or null for one Play gave no price. */
        fun encode(product: ProductDetails): JavaOnlyMap? {
            val map = JavaOnlyMap().apply {
                putString("id", product.productId)
                putString("title", product.name)
                putString("description", product.description)
            }
            if (product.productType == ProductType.SUBS) {
                val offers = product.subscriptionOfferDetails.orEmpty()
                val offer = offers.firstOrNull { it.offerId == null } ?: offers.firstOrNull() ?: return null
                // The base plan's recurring price: its last phase, after any
                // free trial or introductory price.
                val phase = offer.pricingPhases.pricingPhaseList.lastOrNull() ?: return null
                map.putString("type", "subscription")
                map.putString("displayPrice", phase.formattedPrice)
                map.putDouble("price", phase.priceAmountMicros / 1_000_000.0)
                map.putString("currency", phase.priceCurrencyCode)
                period(phase.billingPeriod)?.let { map.putMap("subscriptionPeriod", it) }
            } else {
                val offer = product.oneTimePurchaseOfferDetailsList?.firstOrNull()
                    ?: product.oneTimePurchaseOfferDetails
                    ?: return null
                map.putString("type", "oneTime")
                map.putString("displayPrice", offer.formattedPrice)
                map.putDouble("price", offer.priceAmountMicros / 1_000_000.0)
                map.putString("currency", offer.priceCurrencyCode)
            }
            return map
        }

        /** An ISO 8601 period such as P1M, as `{ unit, value }`. */
        fun period(iso: String): JavaOnlyMap? {
            val match = Regex("^P(\\d+)([DWMY])$").matchEntire(iso) ?: return null
            val unit = when (match.groupValues[2]) {
                "D" -> "day"
                "W" -> "week"
                "M" -> "month"
                else -> "year"
            }
            return JavaOnlyMap().apply {
                putString("unit", unit)
                putInt("value", match.groupValues[1].toInt())
            }
        }

        /** A purchase as the runtime reads one, its time in milliseconds since 1970. */
        fun encode(purchase: Purchase): JavaOnlyMap = JavaOnlyMap().apply {
            // A purchase Play gave no order ID, such as a pending one, is
            // known by its token.
            putString("id", purchase.orderId?.takeIf { it.isNotEmpty() } ?: purchase.purchaseToken)
            val product = purchase.productsList.firstOrNull()
            putString("productId", product?.productId ?: "")
            putDouble("purchasedAt", purchase.purchaseTime.toDouble())
            putString("token", purchase.purchaseToken)
            putInt("quantity", product?.quantity ?: 1)
        }

        fun status(status: String) = JavaOnlyMap().apply { putString("status", status) }

        fun error(code: String, message: String) = JavaOnlyMap().apply {
            putString("error", code)
            putString("message", message)
        }

        /** The answer for a failed Play call, with the code the runtime knows it by. */
        fun failure(result: BillingResult): JavaOnlyMap {
            val code = when (result.responseCode) {
                BillingResponseCode.BILLING_UNAVAILABLE, BillingResponseCode.FEATURE_NOT_SUPPORTED -> "notAllowed"
                BillingResponseCode.ITEM_UNAVAILABLE, BillingResponseCode.ITEM_NOT_OWNED -> "notFound"
                BillingResponseCode.ITEM_ALREADY_OWNED -> "alreadyOwned"
                BillingResponseCode.SERVICE_DISCONNECTED,
                BillingResponseCode.SERVICE_UNAVAILABLE,
                BillingResponseCode.NETWORK_ERROR,
                -> "network"
                else -> "failed"
            }
            val message = result.debugMessage.takeIf { it.isNotEmpty() }
                ?: "Google Play answered with code ${result.responseCode}."
            return error(code, message)
        }
    }
}

/**
 * The IDs of the products in a purchase, from Billing 9's `productsList`,
 * which replaces the deprecated `products`.
 */
private val Purchase.productIds: List<String> get() = productsList.map { it.productId }

/**
 * The one purchase Play's sheet is open for, or about to be. A purchase takes
 * it before it connects to Play and reads its product, so a second one finds
 * it taken, and it's settled only by an update Play sent after the sheet
 * launched. A plain class, which the JVM tests can make, where the module is
 * a LynxModule they can't.
 */
internal class PurchaseSheet<C> {
    /** A purchase holding the sheet, and which launch opened the sheet for it (0 before it opens). */
    class Open<C>(val productId: String, val caller: C) {
        var launch = 0
            internal set
    }

    /**
     * How many times the sheet has launched. Play's listener reads it as Play
     * calls it, on whichever thread, and the update's turn on the main thread
     * can come after a later launch: the count says which launches it can
     * answer.
     */
    @Volatile
    var launches = 0
        private set

    private var open: Open<C>? = null

    /** Takes the sheet for `productId`, or answers null when a purchase holds it. */
    fun take(productId: String, caller: C): Open<C>? {
        if (open != null) return null
        return Open(productId, caller).also { open = it }
    }

    /** Marks the sheet as opened for `purchase`, so an update Play sends after this answers it. */
    fun launched(purchase: Open<C>) {
        if (open !== purchase) return
        launches += 1
        purchase.launch = launches
    }

    /** Frees the sheet, if `purchase` still holds it, for a purchase that failed before Play answered. */
    fun release(purchase: Open<C>) {
        if (open === purchase) open = null
    }

    /**
     * The purchase an update from Play answers, which frees the sheet: the one
     * holding it, if its sheet had launched by the time Play sent the update,
     * when [launches] was `launches`, and the update `answers` its product.
     * Null for any other update, which leaves the purchase holding it.
     */
    fun settle(launches: Int, answers: (productId: String) -> Boolean = { true }): Open<C>? {
        val purchase = open?.takeIf { it.launch in 1..launches && answers(it.productId) } ?: return null
        open = null
        return purchase
    }

    /** Frees the sheet without answering, as the module goes away. */
    fun clear() {
        open = null
    }
}
