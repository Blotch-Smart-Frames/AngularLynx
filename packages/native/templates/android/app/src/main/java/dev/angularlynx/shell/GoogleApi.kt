package dev.angularlynx.shell

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.random.Random
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** Google has nothing at an address. */
internal class GoogleMissing(service: GoogleService) :
    GoogleFailure(FAILED, "${service.name} has nothing at the address it was asked for.")

/** Google refused the token in the middle of work that mustn't go on with another. */
internal class GoogleTokenRefused(service: GoogleService) :
    GoogleFailure(FAILED, "${service.name} refused the app's access while it was at work.")

/**
 * One piece of the app's work with a [service]'s web API, such as reading
 * every page of a list, whose requests share the access token.
 *
 * The token goes from Play services into the `Authorization` header and
 * nowhere else: not to the app's JavaScript, a file, the log or an error.
 *
 * Every call blocks, the first included, which gets the token.
 */
internal class GoogleSession(
    private val service: GoogleService,
    private val access: GoogleAccess,
    private val client: OkHttpClient,
    private val pause: (Long) -> Unit,
    private val newToken: () -> String = access::token,
) {
    private var token = newToken()

    /**
     * Whether a request goes on with a new token when Google refuses the one
     * it had. The new one can be for another account, so work that mustn't
     * mix two of them turns this off, and gets a [GoogleTokenRefused].
     */
    var renewsToken = true

    /** What Google answered, with its reasons when it's an error. */
    private class Reply(val status: Int, val text: String) {
        private val error = try {
            JSONObject(text).optJSONObject("error")
        } catch (_: JSONException) {
            // An error from in front of the API can be a web page.
            null
        }
        val message = error?.text("message")

        /** The reasons in both of the places Google's APIs give them. */
        val reasons = (error?.optJSONArray("errors").items() + error?.optJSONArray("details").items())
            .mapNotNull { it.text("reason") }
    }

    /** The answer to [request], which is JSON. */
    fun send(request: Request.Builder): JSONObject = try {
        JSONObject(text(request))
    } catch (_: JSONException) {
        throw GoogleFailure(GoogleFailure.FAILED, "What ${service.name} answered couldn't be read.")
    }

    /**
     * The answer to [request] as it came. It gets a new token once when
     * Google refuses the one Play services kept, and waits and tries again
     * when Google is busy, as it asks its clients to.
     */
    fun text(request: Request.Builder): String {
        var renewed = false
        var waits = 0
        while (true) {
            val reply = reply(request)
            val limited = reply.status == 429 || reply.reasons.any { it in TOO_FAST }
            when {
                reply.status in 200..299 -> return reply.text
                reply.status == 401 && !renewed -> {
                    // Play services keeps handing out a token after the
                    // person takes the access back. Without that one it asks
                    // Google, and newToken() then throws the refusal.
                    access.forget(token)
                    if (!renewsToken) throw GoogleTokenRefused(service)
                    token = newToken()
                    renewed = true
                }
                (limited || reply.status >= 500) && waits < WAITS_MS.size -> {
                    // Not the same moment for every phone that was refused.
                    pause(WAITS_MS[waits] + Random.nextLong(JITTER_MS))
                    waits++
                }
                reply.status == 404 -> throw GoogleMissing(service)
                else -> throw failure(reply, limited)
            }
        }
    }

    private fun reply(request: Request.Builder): Reply {
        return try {
            client.newCall(request.header("Authorization", "Bearer $token").build()).execute()
                .use { Reply(it.code, it.body?.string().orEmpty()) }
        } catch (_: IOException) {
            if (Thread.interrupted()) throw InterruptedException()
            throw GoogleFailure(GoogleFailure.NETWORK, "${service.name} couldn't be reached. Is the phone online?")
        }
    }

    private fun failure(reply: Reply, limited: Boolean): GoogleFailure {
        val said = reply.message?.let { ": $it" }.orEmpty()
        return when {
            limited || reply.reasons.any { it in USED_UP } ->
                GoogleFailure(GoogleFailure.RATE_LIMITED, "The app has asked ${service.name} too often$said")
            reply.reasons.any { it in NOT_ALLOWED } -> {
                access.refused()
                service.refused()
            }
            reply.reasons.any { it in FULL } ->
                GoogleFailure(GoogleFailure.FULL, "The person's ${service.name} is full$said")
            else -> GoogleFailure(GoogleFailure.FAILED, "${service.name} answered ${reply.status}$said")
        }
    }

    private companion object {
        // The reasons Google's APIs give with a 403, which is also what they
        // answer for much else. The Tasks API's own aren't documented, so
        // these are from the others. One that isn't here is `failed`, with
        // Google's own message.
        val TOO_FAST = setOf("rateLimitExceeded", "userRateLimitExceeded", "RATE_LIMIT_EXCEEDED")
        val USED_UP = setOf("dailyLimitExceeded", "quotaExceeded")
        val NOT_ALLOWED = setOf("insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT")

        // The person's own storage at Google, not the app's quota.
        val FULL = setOf("storageQuotaExceeded")

        /** How long to wait before each new try, while the person waits too. */
        val WAITS_MS = longArrayOf(1_000, 2_000)
        const val JITTER_MS = 500L
    }
}

/**
 * The client the requests go through, without the app's cookies. Google's
 * documentation names no redirect, and the token must not follow one anywhere:
 * the request fails with the status instead.
 */
internal val GOOGLE_CLIENT by lazy {
    OkHttpClient.Builder()
        .followRedirects(false)
        .callTimeout(30, TimeUnit.SECONDS)
        .build()
}

internal fun JSONArray?.items(): List<JSONObject> =
    if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

/** A text, or null for none: optString() reads a null as "null". */
internal fun JSONObject.text(name: String): String? = (opt(name) as? String)?.takeIf { it.isNotEmpty() }
