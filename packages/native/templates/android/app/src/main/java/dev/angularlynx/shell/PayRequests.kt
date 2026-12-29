package dev.angularlynx.shell

import org.json.JSONArray
import org.json.JSONObject

/** One line of what's paid for: `amount` is a decimal string, below zero for a discount. */
internal class PayItem(val label: String, val amount: String)

/**
 * What `LynxPay.pay()` asks for, as the runtime sent it: it has already checked
 * the amounts, and written them as Google takes them (`500` or `24.99`).
 */
internal class PayOrder(
    val amount: String,
    val currency: String,
    val items: List<PayItem> = emptyList(),
    val email: Boolean = false,
    val shippingAddress: Boolean = false,
    val phone: Boolean = false,
    val billingAddress: Boolean = false,
)

/**
 * The requests PayModule and PayButtonUI make Google Pay, in the JSON its API
 * takes, for the merchant, card networks and provider [settings] name
 * (`res/raw/angular_lynx_pay.json`, which the generator writes from
 * angular.json's `pay`).
 */
internal class PayRequests(private val settings: JSONObject) {
    /** Whether the token is a fake one, which no provider charges. */
    val test = settings.getString("environment") != "production"

    /**
     * How the app takes cards, which every request names. `PAN_ONLY` is a card
     * saved to the Google account and `CRYPTOGRAM_3DS` one in the phone's
     * wallet: a person with only one of them can pay either way.
     */
    private fun cardMethod(billingAddress: Boolean = false): JSONObject {
        val networks = settings.getJSONArray("networks")
        val parameters = JSONObject()
            .put("allowedAuthMethods", JSONArray(listOf("PAN_ONLY", "CRYPTOGRAM_3DS")))
            .put(
                "allowedCardNetworks",
                JSONArray((0 until networks.length()).map { networks.getString(it).uppercase() }),
            )
        if (billingAddress) {
            parameters
                .put("billingAddressRequired", true)
                .put("billingAddressParameters", JSONObject().put("format", "FULL"))
        }
        val tokenization = JSONObject(settings.getJSONObject("tokenization").toString())
        val direct = tokenization.has("publicKey")
        // The only version Google encrypts for a business's own key with.
        if (direct && !tokenization.has("protocolVersion")) tokenization.put("protocolVersion", "ECv2")
        return JSONObject()
            .put("type", "CARD")
            .put("parameters", parameters)
            .put(
                "tokenizationSpecification",
                JSONObject()
                    .put("type", if (direct) "DIRECT" else "PAYMENT_GATEWAY")
                    .put("parameters", tokenization),
            )
    }

    /** The cards the app takes, which Google's button may show one of. */
    fun cardMethods(): String = JSONArray().put(cardMethod()).toString()

    /**
     * Asks whether the phone can pay with Google Pay, or, with [withCard],
     * whether the person already has a card the app takes.
     */
    fun ready(withCard: Boolean): String = base()
        .put("allowedPaymentMethods", JSONArray().put(cardMethod()))
        .put("existingPaymentMethodRequired", withCard)
        .toString()

    /** Asks the person to pay for [order]. */
    fun payment(order: PayOrder): String {
        val merchantName = settings.getString("merchantName")
        val transaction = JSONObject()
            .put("totalPriceStatus", "FINAL")
            .put("totalPrice", order.amount)
            .put("currencyCode", order.currency)
            .put("countryCode", settings.getString("country"))
            // The button says "Pay", not "Continue": nothing comes after it.
            .put("checkoutOption", "COMPLETE_IMMEDIATE_PURCHASE")
        if (order.items.isNotEmpty()) {
            val lines = JSONArray()
            for (item in order.items) {
                lines.put(
                    JSONObject()
                        .put("label", item.label)
                        .put("type", "LINE_ITEM")
                        .put("price", item.amount),
                )
            }
            // Google asks for the total's own label beside the lines. The
            // merchant's name, as Apple asks for on iOS, needs no translating.
            transaction.put("displayItems", lines).put("totalPriceLabel", merchantName)
        }
        val request = base()
            .put("allowedPaymentMethods", JSONArray().put(cardMethod(order.billingAddress)))
            .put("merchantInfo", JSONObject().put("merchantName", merchantName))
            .put("transactionInfo", transaction)
            .put("emailRequired", order.email)
        if (order.shippingAddress) {
            request
                .put("shippingAddressRequired", true)
                .put("shippingAddressParameters", JSONObject().put("phoneNumberRequired", order.phone))
        }
        return request.toString()
    }

    private fun base() = JSONObject().put("apiVersion", 2).put("apiVersionMinor", 0)

    companion object {
        /**
         * The payment in Google Pay's `PaymentData`, [json], as `LynxPay` gives
         * it to the app, or null without a token. An address is a map of its
         * own, with only the parts the person gave.
         *
         * Throws a JSONException for an answer it can't read, whose message
         * quotes the answer, token and all: never show it.
         */
        fun read(json: String): Map<String, Any>? {
            val data = JSONObject(json)
            val method = data.getJSONObject("paymentMethodData")
            val token = method.getJSONObject("tokenizationData").text("token") ?: return null
            val info = method.optJSONObject("info")
            val payment = mutableMapOf<String, Any>("token" to token, "wallet" to "googlePay")
            method.text("description")?.let { payment["card"] = it }
            info?.text("cardNetwork")?.let { payment["network"] = it.lowercase() }
            data.text("email")?.let { payment["email"] = it }
            data.optJSONObject("shippingAddress")?.let { payment["shippingAddress"] = address(it) }
            info?.optJSONObject("billingAddress")?.let { payment["billingAddress"] = address(it) }
            return payment
        }

        private fun address(from: JSONObject): Map<String, Any> {
            val address = mutableMapOf<String, Any>()
            val street = listOfNotNull(from.text("address1"), from.text("address2"), from.text("address3"))
            if (street.isNotEmpty()) address["street"] = street.joinToString("\n")
            for ((key, name) in ADDRESS_PARTS) from.text(name)?.let { address[key] = it }
            return address
        }

        private val ADDRESS_PARTS = mapOf(
            "name" to "name",
            "phone" to "phoneNumber",
            "city" to "locality",
            "region" to "administrativeArea",
            "postalCode" to "postalCode",
            "country" to "countryCode",
        )

        /** The string under [name], or null for none, an empty one or JSON's null. */
        private fun JSONObject.text(name: String): String? =
            if (isNull(name)) null else optString(name).ifEmpty { null }
    }
}
