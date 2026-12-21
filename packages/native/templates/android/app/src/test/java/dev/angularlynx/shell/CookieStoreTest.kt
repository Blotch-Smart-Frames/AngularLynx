package dev.angularlynx.shell

import okhttp3.Cookie
import okhttp3.Headers.Companion.headersOf
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.net.URI

/**
 * How the Android shell keeps the app's cookies (Cookies.kt), which
 * `fetch()`, WebSocket handshakes and the resource loaders share, as a
 * browser and iOS keep them (issue #1541). A response's `Set-Cookie`
 * headers are parsed as OkHttp parses them for the jar.
 */
class CookieStoreTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val api = "https://api.example.com/v1/items".toHttpUrl()

    private fun store(file: File? = null) = CookieStore { file }

    /** What a request to [url] would send in its `Cookie` header. */
    private fun CookieStore.header(url: HttpUrl = api): String =
        loadForRequest(url).joinToString("; ") { "${it.name}=${it.value}" }

    private fun CookieStore.receive(url: HttpUrl, vararg setCookies: String) {
        val headers = headersOf(*setCookies.flatMap { listOf("Set-Cookie", it) }.toTypedArray())
        saveFromResponse(url, Cookie.parseAll(url, headers))
    }

    @Test
    fun sendsACookieBackToTheHostThatSetIt() {
        val cookies = store()
        cookies.receive(api, "session=abc; Path=/")
        assertEquals("session=abc", cookies.header())
        assertEquals("", cookies.header("https://other.example.com/".toHttpUrl()))
    }

    @Test
    fun aDomainCookieGoesToSubdomainsAndAHostOnlyOneDoesNot() {
        val cookies = store()
        cookies.receive("https://example.com/".toHttpUrl(), "shared=1; Domain=example.com", "own=2")
        assertEquals("shared=1", cookies.header())
        assertEquals("shared=1; own=2", cookies.header("https://example.com/".toHttpUrl()))
    }

    @Test
    fun replacesACookieInItsPlaceAndDeletesAnExpiredOne() {
        val cookies = store()
        cookies.receive(api, "a=1; Path=/", "b=2; Path=/")
        cookies.receive(api, "a=3; Path=/")
        assertEquals("a=3; b=2", cookies.header())
        cookies.receive(api, "a=gone; Path=/; Max-Age=0")
        assertEquals("b=2", cookies.header())
    }

    @Test
    fun sendsTheLongestPathsFirst() {
        val cookies = store()
        cookies.receive(api, "wide=1; Path=/", "narrow=2; Path=/v1")
        assertEquals("narrow=2; wide=1", cookies.header())
        assertEquals("wide=1", cookies.header("https://api.example.com/v2".toHttpUrl()))
    }

    @Test
    fun keepsASecureCookieOffPlainHttp() {
        val cookies = store()
        cookies.receive(api, "token=1; Secure")
        assertEquals("", cookies.header("http://api.example.com/v1/items".toHttpUrl()))
    }

    @Test
    fun dropsACookieOverChromiumsSizeLimit() {
        val cookies = store()
        cookies.receive(api, "big=${"x".repeat(4096)}", "small=1")
        assertEquals("small=1", cookies.header())
    }

    @Test
    fun keepsLastingCookiesAcrossLaunchesAndSessionCookiesForOneOnly() {
        val file = File(folder.root, "cookies")
        store(file).receive(
            api,
            "lasting=1; Max-Age=3600; Path=/; Domain=example.com; Secure; HttpOnly",
            "session=2; Path=/",
            "host=3; Max-Age=3600; Path=/",
        )
        val relaunched = store(file)
        assertEquals("lasting=1; host=3", relaunched.header())
        val cookie = relaunched.loadForRequest(api).first()
        assertTrue(cookie.secure && cookie.httpOnly && cookie.persistent)
        // The domain cookie still goes to a subdomain, and the host-only
        // one still doesn't.
        assertEquals("lasting=1", relaunched.header("https://v2.api.example.com/v1/items".toHttpUrl()))
    }

    @Test
    fun forgetsADeletedLastingCookieOnTheNextLaunch() {
        val file = File(folder.root, "cookies")
        store(file).receive(api, "lasting=1; Max-Age=3600")
        store(file).receive(api, "lasting=1; Max-Age=0")
        assertEquals("", store(file).header())
    }

    @Test
    fun startsEmptyFromAFileItCantRead() {
        val file = File(folder.root, "cookies").apply { writeText("not a cookie file") }
        val cookies = store(file)
        assertEquals("", cookies.header())
        cookies.receive(api, "fresh=1; Max-Age=3600")
        assertEquals("fresh=1", store(file).header())
    }

    @Test
    fun sharesTheStoreWithHttpUrlConnection() {
        val cookies = store()
        val handler = JarCookieHandler(cookies)
        val uri = URI("https://api.example.com/v1/items")
        // HttpURLConnection's headers have the status line under a null key.
        handler.put(uri, mapOf(null to listOf("HTTP/1.1 200 OK"), "set-cookie" to listOf("image=1")))
        assertEquals("image=1", cookies.header())
        cookies.receive(api, "fetch=2")
        assertEquals(
            mapOf("Cookie" to listOf("image=1; fetch=2")),
            handler.get(uri, emptyMap()),
        )
        assertEquals(emptyMap<String, List<String>>(), handler.get(URI("https://elsewhere.example/"), emptyMap()))
    }
}
