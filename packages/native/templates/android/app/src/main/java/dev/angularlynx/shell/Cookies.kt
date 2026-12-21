package dev.angularlynx.shell

import android.content.Context
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.IOException
import java.net.CookieHandler
import java.net.URI

/**
 * The app's cookies, which every request the shell makes stores and sends,
 * as a browser does and as iOS's do through `HTTPCookieStorage.shared`:
 * `fetch()` and `XMLHttpRequest` (ShellHttpService), `WebSocket` handshakes
 * (WebSocketModule, unless angular.json's `webSocketCookies` is false), the
 * bundle and resource loaders (ResourceFetchers), and through
 * [CookieHandler] whatever uses `HttpURLConnection`, such as Fresco's
 * `<image>` downloads and a plugin's requests. Without it each OkHttp client
 * had OkHttp's default, `CookieJar.NO_COOKIES`, so a server that signs a
 * user in with a cookie saw every later request arrive without it (issue
 * #1541).
 */
internal object Cookies {
    /** Set by [install], before the first request. */
    lateinit var store: CookieStore
        private set

    /**
     * Makes the app's store, kept in the app's no-backup folder, and hands
     * it to `HttpURLConnection`. Reads nothing yet: the store loads its file
     * on the first request, which OkHttp makes off the UI thread.
     */
    fun install(context: Context) {
        val app = context.applicationContext
        store = CookieStore { File(app.noBackupFilesDir, FILE_NAME) }
        CookieHandler.setDefault(JarCookieHandler(store))
    }

    // Outside Auto Backup, which would carry a signed-in session to another
    // device: a browser's and iOS's cookies stay on the device too.
    private const val FILE_NAME = "angular_lynx_cookies"
}

/**
 * A cookie jar that follows RFC 6265 as browsers do. OkHttp parses each
 * `Set-Cookie` (rejecting one for another domain or a public suffix) and
 * says which cookies a URL matches; this keeps them. A new cookie replaces
 * the one with the same name, domain and path, in its place, so cookies
 * keep the order they were first set in; one that has expired (`Max-Age=0`,
 * or an `Expires` in the past) deletes it. A request gets its matching
 * cookies with the longest paths first, then the oldest, as RFC 6265's
 * section 5.4 orders them.
 *
 * A cookie with an expiry outlives the app, written to [file] as each
 * change comes. A session cookie, without one, lasts until the process
 * ends, as a browser keeps it until it closes. A cookie whose name and
 * value come to more than 4096 characters is dropped, as Chromium drops
 * one over 4096 bytes.
 *
 * @param file Where the lasting cookies are kept, read on the first use;
 *   null keeps them in memory only.
 */
internal class CookieStore(private val file: () -> File?) : CookieJar {
    // Guarded by this, as OkHttp calls the jar from its own threads.
    private val cookies = ArrayList<Cookie>()
    private var loaded = false

    @Synchronized
    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        load()
        val now = System.currentTimeMillis()
        var lasting = false
        for (cookie in cookies) {
            if (cookie.name.length + cookie.value.length > MAX_COOKIE_SIZE) continue
            val index = this.cookies.indexOfFirst {
                it.name == cookie.name && it.domain == cookie.domain && it.path == cookie.path
            }
            val old = this.cookies.getOrNull(index)
            lasting = lasting || cookie.persistent || old?.persistent == true
            when {
                cookie.expiresAt <= now -> if (old != null) this.cookies.removeAt(index)
                old != null -> this.cookies[index] = cookie
                else -> this.cookies.add(cookie)
            }
        }
        if (lasting) save()
    }

    @Synchronized
    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        load()
        val now = System.currentTimeMillis()
        // Expired ones go from memory; the file drops them on its next
        // write, and reading it skips them meanwhile.
        cookies.removeAll { it.expiresAt <= now }
        // sortedByDescending is stable: among equal paths, the oldest first.
        return cookies.filter { it.matches(url) }.sortedByDescending { it.path.length }
    }

    /** Reads the lasting cookies, once. A file it can't read is a store without them. */
    private fun load() {
        if (loaded) return
        loaded = true
        val source = file()?.takeIf { it.exists() } ?: return
        val now = System.currentTimeMillis()
        try {
            DataInputStream(source.inputStream().buffered()).use { input ->
                if (input.readInt() != VERSION) return
                repeat(input.readInt()) {
                    val cookie = readCookie(input)
                    if (cookie.expiresAt > now) cookies.add(cookie)
                }
            }
        } catch (_: IOException) {
            cookies.clear()
        } catch (_: IllegalArgumentException) {
            // A cookie Cookie.Builder refuses: the file is damaged.
            cookies.clear()
        }
    }

    /**
     * Writes the lasting cookies, through a second file renamed over the
     * first, so a write the process doesn't live to finish leaves the last
     * one whole.
     */
    private fun save() {
        val target = file() ?: return
        val lasting = cookies.filter { it.persistent }
        try {
            target.parentFile?.mkdirs()
            val next = File(target.path + ".new")
            DataOutputStream(next.outputStream().buffered()).use { output ->
                output.writeInt(VERSION)
                output.writeInt(lasting.size)
                lasting.forEach { writeCookie(output, it) }
            }
            if (!next.renameTo(target)) throw IOException("Couldn't replace $target")
        } catch (_: IOException) {
            // Kept in memory still; the next change tries the file again.
        }
    }

    private fun writeCookie(output: DataOutputStream, cookie: Cookie) {
        output.writeUTF(cookie.name)
        output.writeUTF(cookie.value)
        output.writeLong(cookie.expiresAt)
        output.writeUTF(cookie.domain)
        output.writeUTF(cookie.path)
        output.writeBoolean(cookie.secure)
        output.writeBoolean(cookie.httpOnly)
        output.writeBoolean(cookie.hostOnly)
    }

    private fun readCookie(input: DataInputStream): Cookie {
        val builder = Cookie.Builder()
            .name(input.readUTF())
            .value(input.readUTF())
            .expiresAt(input.readLong())
        val domain = input.readUTF()
        builder.path(input.readUTF())
        if (input.readBoolean()) builder.secure()
        if (input.readBoolean()) builder.httpOnly()
        // A host-only cookie goes to its host alone, not its subdomains.
        if (input.readBoolean()) builder.hostOnlyDomain(domain) else builder.domain(domain)
        return builder.build()
    }

    private companion object {
        // Bumped when the file's layout changes, which drops the old file's cookies.
        const val VERSION = 1
        // Chromium's limit on a cookie's name and value together.
        const val MAX_COOKIE_SIZE = 4096
    }
}

/**
 * The store, for `HttpURLConnection`, which asks `CookieHandler.getDefault()`
 * for each request's `Cookie` header and hands it each response's headers.
 */
internal class JarCookieHandler(private val jar: CookieJar) : CookieHandler() {
    override fun get(uri: URI, requestHeaders: Map<String?, List<String>?>): Map<String, List<String>> {
        val url = uri.toHttpUrlOrNull() ?: return emptyMap()
        val cookies = jar.loadForRequest(url)
        if (cookies.isEmpty()) return emptyMap()
        return mapOf("Cookie" to listOf(cookies.joinToString("; ") { "${it.name}=${it.value}" }))
    }

    override fun put(uri: URI, responseHeaders: Map<String?, List<String>?>) {
        val url = uri.toHttpUrlOrNull() ?: return
        val headers = Headers.Builder()
        // The status line is in the map too, under a null key.
        for ((name, values) in responseHeaders) {
            if (name == null || !name.equals("Set-Cookie", ignoreCase = true)) continue
            values?.forEach { headers.addUnsafeNonAscii("Set-Cookie", it) }
        }
        val cookies = Cookie.parseAll(url, headers.build())
        if (cookies.isNotEmpty()) jar.saveFromResponse(url, cookies)
    }
}
