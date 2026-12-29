package dev.angularlynx.shell

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The JSON PayModule asks Google Pay with and reads its answer from. A
 * regression charges the wrong amount, encrypts the card for nobody the app
 * can charge it through, or drops the token.
 */
class PayRequestsTest {
    private fun requests(change: JSONObject.() -> Unit = {}) = PayRequests(
        JSONObject(
            """
            {
              "environment": "test",
              "merchantName": "Example Shop",
              "country": "GB",
              "networks": ["amex", "visa"],
              "tokenization": { "gateway": "example", "gatewayMerchantId": "1234" }
            }
            """,
        ).apply(change),
    )

    private fun JSONObject.card() = getJSONArray("allowedPaymentMethods").getJSONObject(0)

    /** Its strings, by name. */
    private fun JSONObject.strings() = keys().asSequence().associateWith { getString(it) }

    @Test
    fun aPaymentAsksForTheAmountInTheMerchantsNameAndCountry() {
        val request = JSONObject(requests().payment(PayOrder("24.99", "GBP")))

        val transaction = request.getJSONObject("transactionInfo")
        assertEquals("24.99", transaction.getString("totalPrice"))
        assertEquals("FINAL", transaction.getString("totalPriceStatus"))
        assertEquals("GBP", transaction.getString("currencyCode"))
        assertEquals("GB", transaction.getString("countryCode"))
        assertFalse(transaction.has("displayItems"))
        assertEquals("Example Shop", request.getJSONObject("merchantInfo").getString("merchantName"))
        assertFalse(request.getBoolean("emailRequired"))
        assertFalse(request.has("shippingAddressRequired"))
        assertFalse(request.card().getJSONObject("parameters").has("billingAddressRequired"))
    }

    @Test
    fun theLinesAddUpUnderATotalWithALabelOfItsOwn() {
        val order = PayOrder("20", "JPY", listOf(PayItem("Tea", "25"), PayItem("Discount", "-5")))
        val transaction = JSONObject(requests().payment(order)).getJSONObject("transactionInfo")

        val lines = transaction.getJSONArray("displayItems")
        assertEquals(2, lines.length())
        assertEquals("Tea", lines.getJSONObject(0).getString("label"))
        assertEquals("-5", lines.getJSONObject(1).getString("price"))
        assertEquals("Example Shop", transaction.getString("totalPriceLabel"))
    }

    @Test
    fun itAsksOnlyForTheContactDetailsTheAppWants() {
        val order = PayOrder(
            "5.00",
            "GBP",
            email = true,
            shippingAddress = true,
            phone = true,
            billingAddress = true,
        )
        val request = JSONObject(requests().payment(order))

        assertTrue(request.getBoolean("emailRequired"))
        assertTrue(request.getBoolean("shippingAddressRequired"))
        assertTrue(request.getJSONObject("shippingAddressParameters").getBoolean("phoneNumberRequired"))
        val parameters = request.card().getJSONObject("parameters")
        assertTrue(parameters.getBoolean("billingAddressRequired"))
        assertEquals("FULL", parameters.getJSONObject("billingAddressParameters").getString("format"))
    }

    @Test
    fun aGatewaysParametersGoToGoogleAsTheyAre() {
        val card = JSONArray(requests().cardMethods()).getJSONObject(0)

        assertEquals(
            "[\"AMEX\",\"VISA\"]",
            card.getJSONObject("parameters").getJSONArray("allowedCardNetworks").toString(),
        )
        val tokenization = card.getJSONObject("tokenizationSpecification")
        assertEquals("PAYMENT_GATEWAY", tokenization.getString("type"))
        assertEquals(
            mapOf("gateway" to "example", "gatewayMerchantId" to "1234"),
            tokenization.getJSONObject("parameters").strings(),
        )
    }

    /**
     * Each kind is all some people have: leaving one out turns them away as
     * if they had no card.
     */
    @Test
    fun cardsSavedToTheAccountAndCardsInThePhoneBothPay() {
        val request = JSONObject(requests().payment(PayOrder("5.00", "GBP")))

        assertEquals(
            "[\"PAN_ONLY\",\"CRYPTOGRAM_3DS\"]",
            request.card().getJSONObject("parameters").getJSONArray("allowedAuthMethods").toString(),
        )
    }

    @Test
    fun aPublicKeyDecryptsOnTheAppsOwnServer() {
        val direct = requests { put("tokenization", JSONObject().put("publicKey", "BO39")) }
        val tokenization = JSONArray(direct.cardMethods()).getJSONObject(0)
            .getJSONObject("tokenizationSpecification")

        assertEquals("DIRECT", tokenization.getString("type"))
        assertEquals(
            mapOf("publicKey" to "BO39", "protocolVersion" to "ECv2"),
            tokenization.getJSONObject("parameters").strings(),
        )
    }

    @Test
    fun onlyProductionTakesRealCards() {
        assertTrue(requests().test)
        assertFalse(requests { put("environment", "production") }.test)
    }

    @Test
    fun readyAsksForACardOnlyWhenTheModuleDoes() {
        assertFalse(JSONObject(requests().ready(false)).getBoolean("existingPaymentMethodRequired"))
        assertTrue(JSONObject(requests().ready(true)).getBoolean("existingPaymentMethodRequired"))
    }

    @Test
    fun thePaymentIsReadWithTheAddressesInTheAppsTerms() {
        val payment = PayRequests.read(
            """
            {
              "email": "ada@example.com",
              "shippingAddress": {
                "name": "Ada Lovelace", "phoneNumber": "+44 1632 960000",
                "address1": "Flat 1", "address2": "12 High Street", "address3": "",
                "locality": "London", "administrativeArea": "", "postalCode": "SW1A 1AA",
                "countryCode": "GB", "sortingCode": ""
              },
              "paymentMethodData": {
                "description": "Visa •••• 1234",
                "info": {
                  "cardNetwork": "VISA", "cardDetails": "1234",
                  "billingAddress": { "name": "Ada Lovelace", "countryCode": "GB" }
                },
                "tokenizationData": { "type": "PAYMENT_GATEWAY", "token": "a-token" }
              }
            }
            """,
        )

        assertEquals(
            mapOf(
                "token" to "a-token",
                "wallet" to "googlePay",
                "card" to "Visa •••• 1234",
                "network" to "visa",
                "email" to "ada@example.com",
                "shippingAddress" to mapOf(
                    "name" to "Ada Lovelace",
                    "phone" to "+44 1632 960000",
                    "street" to "Flat 1\n12 High Street",
                    "city" to "London",
                    "postalCode" to "SW1A 1AA",
                    "country" to "GB",
                ),
                "billingAddress" to mapOf("name" to "Ada Lovelace", "country" to "GB"),
            ),
            payment,
        )
    }

    @Test
    fun aPaymentWithoutATokenIsNone() {
        assertNull(
            PayRequests.read(
                """{ "paymentMethodData": { "tokenizationData": { "type": "DIRECT", "token": "" } } }""",
            ),
        )
    }
}
