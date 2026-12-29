package dev.angularlynx.shell

import dev.angularlynx.shell.NowPlayingArtwork.Provider
import okhttp3.Cookie
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.io.OutputStream
import java.net.CookieHandler
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread

/** What a server does with a request: its lines, and where to answer. */
private typealias Answer = (request: String, out: OutputStream) -> Unit

/** Which of the addresses another app gives for its artwork this app opens, and as whom. */
class NowPlayingArtworkTest {
    private val providers = mapOf(
        "$THIS_APP.angularlynx.share" to Provider(THIS_APP, isExported = false, readPermission = null),
        "$THIS_APP.open" to Provider(THIS_APP, isExported = true, readPermission = null),
        "$PLAYER.covers" to Provider(PLAYER, isExported = true, readPermission = null),
        "$PLAYER.files" to Provider(PLAYER, isExported = false, readPermission = null),
        "$PLAYER.guarded" to Provider(PLAYER, isExported = true, readPermission = "$PLAYER.READ"),
        "com.example.gallery.open" to Provider("com.example.gallery", isExported = true, readPermission = null),
        "com.example.gallery.files" to Provider("com.example.gallery", isExported = false, readPermission = null),
        "com.android.contacts" to
            Provider("com.android.providers.contacts", isExported = true, "android.permission.READ_CONTACTS"),
        "media" to Provider("com.android.providers.media.module", isExported = true, readPermission = null),
    )

    private fun mayOpen(scheme: String?, authority: String?) =
        NowPlayingArtwork.mayOpen(scheme, authority, PLAYER, THIS_APP, providers::get)

    @Test
    fun opensWhatThePlayerHasItself() {
        assertTrue(mayOpen("content", "$PLAYER.covers"))
        // Android decides whether the player let this app in.
        assertTrue(mayOpen("content", "$PLAYER.files"))
        assertTrue(mayOpen("content", "$PLAYER.guarded"))
        assertTrue(mayOpen("android.resource", PLAYER))
    }

    @Test
    fun opensWhatEveryAppCan() {
        assertTrue(mayOpen("content", "com.example.gallery.open"))
        assertTrue(mayOpen("android.resource", "com.example.gallery"))
    }

    @Test
    fun leavesThisAppsOwnProviders() {
        assertFalse(mayOpen("content", "$THIS_APP.angularlynx.share"))
        assertFalse(mayOpen("content", "$THIS_APP.open"))
    }

    @Test
    fun leavesThisAppsOwnResources() {
        assertFalse(mayOpen("android.resource", THIS_APP))
    }

    @Test
    fun leavesAnAddressWithAUserId() {
        // Android looks up what comes after the last @.
        for (user in listOf("0@", "10@", "@", "0@0@", "$PLAYER@")) {
            assertFalse(user, mayOpen("content", "$user$THIS_APP.angularlynx.share"))
            assertFalse(user, mayOpen("content", "${user}com.android.contacts"))
            assertFalse(user, mayOpen("android.resource", "$user$THIS_APP"))
        }
    }

    @Test
    fun leavesAnAddressWithAUserIdWhateverTheLookupMakesOfIt() {
        // As if the lookup dropped the id too, and took it for the player's.
        val player = Provider(PLAYER, isExported = true, readPermission = null)
        assertFalse(NowPlayingArtwork.mayOpen("content", "0@$PLAYER.covers", PLAYER, THIS_APP) { player })
    }

    @Test
    fun leavesWhatOnlyAPermissionOpens() {
        assertFalse(mayOpen("content", "com.android.contacts"))
    }

    @Test
    fun leavesMediaStoreWhichLetsThisAppReadItsOwnPhotos() {
        assertFalse(mayOpen("content", "media"))
    }

    @Test
    fun leavesAnotherAppsProviderThatIsNotExported() {
        assertFalse(mayOpen("content", "com.example.gallery.files"))
    }

    @Test
    fun leavesAProviderAndroidDoesNotTellOf() {
        assertFalse(mayOpen("content", "com.example.unknown"))
        assertFalse(mayOpen("content", null))
        assertFalse(mayOpen("android.resource", null))
    }

    @Test
    fun leavesEveryOtherScheme() {
        assertFalse(mayOpen("file", "$PLAYER.covers"))
        assertFalse(mayOpen(null, "$PLAYER.covers"))
        // Android's own schemes are lowercase, and it knows no other spelling.
        assertFalse(mayOpen("ANDROID.RESOURCE", "$PLAYER.covers"))
    }

    @Test
    fun downloadsWithoutTheAppsCookies() {
        val store = CookieStore { null }
        val before = CookieHandler.getDefault()
        // As the app starts (Cookies.install).
        CookieHandler.setDefault(JarCookieHandler(store))
        try {
            serve("200 OK") { address ->
                val url = address.toHttpUrl()
                store.saveFromResponse(url, listOfNotNull(Cookie.parse(url, "session=secret")))
                val request = NowPlayingArtwork.download(address)?.decodeToString().orEmpty()
                assertTrue(request, request.startsWith("GET /cover"))
                assertFalse(request, request.contains("secret"))
                // Nor does the server get to set one.
                assertEquals(listOf("session"), store.loadForRequest(url).map { it.name })
            }
        } finally {
            CookieHandler.setDefault(before)
        }
    }

    @Test
    fun hasNoArtworkWhenTheServerRefuses() {
        serve("404 Not Found") { assertNull(NowPlayingArtwork.download(it)) }
    }

    @Test
    fun givesUpOnADownloadThatNeverEnds() {
        // Each part comes well within the limit, and the whole never does.
        val slowly: Answer = { _, out ->
            out.write("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".toByteArray())
            repeat(40) {
                Thread.sleep(50)
                out.write(1)
            }
        }
        val elsewhere: Answer = { _, out ->
            Thread.sleep(200)
            out.write(
                "HTTP/1.1 302 Found\r\nLocation: /large\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
                    .toByteArray(),
            )
        }
        val atOnce: Answer = { _, out ->
            out.write("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\ncover".toByteArray())
        }
        serve(slowly) { assertThrows(IOException::class.java) { NowPlayingArtwork.download(it, 500) } }
        // A redirect doesn't start the time again. The same ones are read with more.
        val redirects = arrayOf(elsewhere, elsewhere, elsewhere, elsewhere, atOnce)
        serve(*redirects) { assertThrows(IOException::class.java) { NowPlayingArtwork.download(it, 500) } }
        serve(*redirects) { assertEquals("cover", NowPlayingArtwork.download(it, 20_000)?.decodeToString()) }
    }

    @Test
    fun givesUpOnAnImageThatIsTooLarge() {
        val part = ByteArray(1024 * 1024)
        serve({ _, out ->
            out.write("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".toByteArray())
            repeat(64) { out.write(part) }
        }) { assertNull(NowPlayingArtwork.download(it)) }
    }

    /** A server that answers one request with what the request said. */
    private fun serve(status: String, test: (address: String) -> Unit) = serve({ request, out ->
        out.write(
            (
                "HTTP/1.1 $status\r\nSet-Cookie: other=1\r\nConnection: close\r\n" +
                    "Content-Length: ${request.length}\r\n\r\n$request"
                ).toByteArray(),
        )
    }, test = test)

    /** A server that answers a request with each of [answers], in turn. */
    private fun serve(vararg answers: Answer, test: (address: String) -> Unit) {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            val answering = thread {
                try {
                    for (answer in answers) {
                        server.accept().use { socket ->
                            val lines = socket.getInputStream().bufferedReader().lineSequence()
                            answer(lines.takeWhile { it.isNotEmpty() }.joinToString("\n"), socket.getOutputStream())
                        }
                    }
                } catch (_: IOException) {
                    // The app hung up, or the test is over.
                }
            }
            test("http://127.0.0.1:${server.localPort}/cover")
            server.close()
            answering.join()
        }
    }

    private companion object {
        const val THIS_APP = "com.example.app"
        const val PLAYER = "com.example.player"
    }
}
