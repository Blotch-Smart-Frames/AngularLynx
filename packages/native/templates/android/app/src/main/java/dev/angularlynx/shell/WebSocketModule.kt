package dev.angularlynx.shell

import android.os.Handler
import android.os.Looper
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableArray
import com.lynx.tasm.behavior.LynxContext
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.decodeBase64
import okio.ByteString.Companion.encodeUtf8
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * The sockets behind the runtime's `WebSocket` on Lynx's main thread
 * (network/websocket.ts), which calls this module as
 * `lynx.module("AngularLynxWebSocket")`, through main-thread modules: Lynx
 * has no socket in a release app (issue #1106). OkHttp's, which the shell
 * already has.
 *
 * Each method takes the socket's id, which the runtime numbers: `connect`,
 * `sendText`, `sendBinary` (base64, as Lynx's bridge carries no binary),
 * `close` and `bufferedAmount`, which answers at once with the bytes OkHttp
 * has queued and not yet written (its `queueSize()`). What a socket does on
 * its own comes back as one global event, `angularLynxWebSocket`, with a
 * `type` (`open`, `message`, `error` or `close`) and the id. It's not
 * `LynxWebSocketModule` and its `websocket…` events, which the debug build's
 * live reload socket (DevWebSocketModule) uses: @lynx-js/websocket tells
 * its sockets apart only by an id it numbers from 1 too.
 *
 * A send that would queue more than OkHttp's 16 MiB closes the socket
 * without the closing handshake, with an `error` and a `close` of 1006, as
 * the iOS module does and the standard says of a socket whose buffer is
 * full, rather than OkHttp's own close with 1001. A socket that hasn't
 * connected and finished its opening handshake 240 seconds after
 * `connect` fails the same way, as on iOS and in Chromium.
 *
 * A handshake sends the app's cookies for the socket's host, the ones
 * `fetch()` stored (Cookies.kt), and stores a `Set-Cookie` it's answered
 * with, as a browser's does. `"webSocketCookies": false` in angular.json,
 * which the generator writes into the app's resources, does neither, as on
 * iOS, where a handshake never stores one.
 *
 * Only an app whose code names `WebSocket` has it: the generator deletes
 * this file, and the lines between MainActivity's `// angular-lynx:websocket`
 * markers, from the others (`webSocket` in @blotch/angular-lynx-native's
 * features.ts).
 */
class WebSocketModule : LynxContextModule {
    // Lynx creates a module through whichever of its constructors it finds.
    constructor(context: LynxContext) : super(context)
    constructor(context: LynxContext, param: Any?) : super(context, param)

    /**
     * A socket, whether it has opened, and its deadline for opening, which
     * fails it (see failUnopened) until it opens or ends.
     */
    private class Socket(val webSocket: WebSocket) {
        @Volatile var opened = false
        var deadline: Runnable? = null
    }

    private val sockets = ConcurrentHashMap<Int, Socket>()

    // Held while connect() adds a socket, so its listener, which OkHttp may
    // call from its own thread before newWebSocket() has returned, finds it.
    private val adding = Any()

    /** The socket `id` names, if it's still `webSocket`. */
    private fun live(id: Int, webSocket: WebSocket): Socket? =
        synchronized(adding) { sockets[id] }?.takeIf { it.webSocket === webSocket }

    /** Lets go of the socket `id` names, if it's still `webSocket`. */
    private fun remove(id: Int, webSocket: WebSocket): Boolean {
        val socket = live(id, webSocket) ?: return false
        return forget(id, socket)
    }

    /**
     * Lets go of `socket`, if `id` still names it, and of its deadline,
     * which would otherwise hold it for the rest of the 240 seconds.
     */
    private fun forget(id: Int, socket: Socket): Boolean {
        if (!sockets.remove(id, socket)) return false
        socket.deadline?.let(deadlines::removeCallbacks)
        return true
    }

    // No read timeout: a socket may stay quiet for as long as it likes. No
    // redirects: the standard fails a handshake answered with anything but
    // 101, where OkHttp would follow a 3xx and open the socket elsewhere.
    // No call timeout for the opening handshake's limit (see
    // OPEN_WAIT_SECONDS): OkHttp starts it only once its dispatcher runs
    // the call, and an open socket keeps its call running, so past the
    // dispatcher's 64 (maxRequests) a new socket would wait in its queue
    // with no limit at all.
    // OkHttp sends and stores a handshake's cookies through the client's
    // jar, as for any request.
    private val client = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .followRedirects(false)
        .cookieJar(
            if (mLynxContext.resources.getBoolean(R.bool.websocket_cookies)) Cookies.store else CookieJar.NO_COOKIES,
        )
        .build()

    // Runs the sockets' deadlines; a removed one lets go of its socket.
    private val deadlines = Handler(Looper.getMainLooper())

    @LynxMethod
    fun connect(socketID: Double, url: String, protocols: ReadableArray?) {
        val id = socketID.toInt()
        val request = try {
            Request.Builder()
                .url(url)
                .apply {
                    val names = (0 until (protocols?.size() ?: 0)).mapNotNull { protocols?.getString(it) }
                    if (names.isNotEmpty()) addHeader("Sec-WebSocket-Protocol", names.joinToString(", "))
                }
                .build()
        } catch (error: IllegalArgumentException) {
            emitFailure(id, error.message ?: "$url is not a valid URL.")
            return
        }
        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val socket = live(id, webSocket) ?: return
                // Against the deadline, which may have failed the socket
                // since: one or the other, never an open after the failure.
                synchronized(socket) {
                    if (sockets[id] !== socket) return
                    socket.opened = true
                }
                socket.deadline?.let(deadlines::removeCallbacks)
                emit(
                    JavaOnlyMap().apply {
                        putString("type", "open")
                        putInt("id", id)
                        putString("protocol", response.header("Sec-WebSocket-Protocol") ?: "")
                        putString("extensions", response.header("Sec-WebSocket-Extensions") ?: "")
                    },
                )
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (live(id, webSocket) == null) return
                emit(
                    JavaOnlyMap().apply {
                        putString("type", "message")
                        putInt("id", id)
                        putString("data", text)
                    },
                )
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                if (live(id, webSocket) == null) return
                emit(
                    JavaOnlyMap().apply {
                        putString("type", "message")
                        putInt("id", id)
                        putBoolean("binary", true)
                        putString("data", bytes.base64())
                    },
                )
            }

            // The server started the closing handshake: answer it with its
            // own code, as a browser does, or 1000 for one a close frame
            // can't carry (1005, a close frame without a code).
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                try {
                    webSocket.close(code, null)
                } catch (_: IllegalArgumentException) {
                    webSocket.close(NORMAL_CLOSURE, null)
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (!remove(id, webSocket)) return
                emitClose(id, code, reason, true)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (!remove(id, webSocket)) return
                emitFailure(id, t.message ?: t.toString())
            }
        }
        // Connecting and the opening handshake get 240 seconds from here, as
        // Chromium gives them, so a server that never answers the upgrade, or
        // a socket the dispatcher never gets to, fails (error, then close
        // 1006) rather than connecting for good. Set before OkHttp can call
        // the listener, so an open finds it to cancel.
        synchronized(adding) {
            val socket = Socket(client.newWebSocket(request, listener))
            val deadline = Runnable {
                failUnopened(id, socket, "The opening handshake didn't finish in $OPEN_WAIT_SECONDS seconds.")
            }
            socket.deadline = deadline
            sockets[id] = socket
            deadlines.postDelayed(deadline, TimeUnit.SECONDS.toMillis(OPEN_WAIT_SECONDS))
        }
    }

    /**
     * Fails a socket that hasn't opened: lets go of it, cancels its
     * connection, and reports an `error` and a `close` of 1006. False, and
     * nothing done, when it has opened or ended already.
     */
    private fun failUnopened(id: Int, socket: Socket, message: String): Boolean {
        // Against onOpen, under the same lock: one or the other.
        val failed = synchronized(socket) { !socket.opened && forget(id, socket) }
        if (!failed) return false
        // OkHttp then reports the failure too, which finds the socket gone.
        socket.webSocket.cancel()
        emitFailure(id, message)
        return true
    }

    @LynxMethod
    fun sendText(socketID: Double, text: String) {
        send(socketID.toInt(), text.encodeUtf8().size.toLong()) { it.send(text) }
    }

    @LynxMethod
    fun sendBinary(socketID: Double, base64: String) {
        val bytes = base64.decodeBase64() ?: ByteString.EMPTY
        send(socketID.toInt(), bytes.size.toLong()) { it.send(bytes) }
    }

    /**
     * Queues a message, or fails the socket when the message would take its
     * queue past MAX_QUEUE (see the class's description).
     */
    private fun send(id: Int, size: Long, write: (WebSocket) -> Boolean) {
        val socket = sockets[id] ?: return
        if (socket.webSocket.queueSize() + size > MAX_QUEUE) {
            if (forget(id, socket)) {
                socket.webSocket.cancel()
                emitFailure(id, "The socket's send queue is full: more than 16 MiB waits to be written.")
            }
            return
        }
        write(socket.webSocket)
    }

    /**
     * Starts the closing handshake, or before the socket has opened, gives
     * up on the connection, which the runtime hears as a failure, as the
     * standard has it.
     */
    @LynxMethod
    fun close(socketID: Double, code: Double, reason: String) {
        val id = socketID.toInt()
        val socket = sockets[id] ?: return
        if (!failUnopened(id, socket, "The connection was closed before it opened.") && socket.opened) {
            socket.webSocket.close(code.toInt(), reason.ifEmpty { null })
        }
    }

    // Answered at once, on the engine thread.
    @LynxMethod
    fun bufferedAmount(socketID: Double): Double =
        (sockets[socketID.toInt()]?.webSocket?.queueSize() ?: 0L).toDouble()

    // The page went: its sockets go with it, an open one with a close of
    // 1001 ("going away"). One that hasn't opened is canceled: OkHttp only
    // queues a close until the socket opens, so against a server that never
    // answers the upgrade, with its deadline gone too, it stayed connected.
    override fun destroy() {
        deadlines.removeCallbacksAndMessages(null)
        sockets.values.forEach {
            if (it.opened) it.webSocket.close(GOING_AWAY, null) else it.webSocket.cancel()
        }
        sockets.clear()
        super.destroy()
    }

    /** A socket that ended without the closing handshake: `error`, then `close` with 1006. */
    private fun emitFailure(id: Int, message: String) {
        emit(
            JavaOnlyMap().apply {
                putString("type", "error")
                putInt("id", id)
                putString("message", message)
            },
        )
        emitClose(id, ABNORMAL_CLOSURE, "", false)
    }

    private fun emitClose(id: Int, code: Int, reason: String, wasClean: Boolean) {
        emit(
            JavaOnlyMap().apply {
                putString("type", "close")
                putInt("id", id)
                putInt("code", code)
                putString("reason", reason)
                putBoolean("wasClean", wasClean)
            },
        )
    }

    private fun emit(payload: JavaOnlyMap) {
        mLynxContext.sendGlobalEvent(EVENT, JavaOnlyArray().apply { pushMap(payload) })
    }

    companion object {
        const val NAME = "AngularLynxWebSocket"
        private const val EVENT = "angularLynxWebSocket"

        // OkHttp's limit on what one socket queues (RealWebSocket's MAX_QUEUE_SIZE).
        private const val MAX_QUEUE = 16L * 1024 * 1024

        // How long a socket has to connect and finish its opening handshake,
        // from connect(): the 240 seconds Chromium gives them, as on iOS.
        private const val OPEN_WAIT_SECONDS = 240L

        private const val NORMAL_CLOSURE = 1000
        private const val GOING_AWAY = 1001
        private const val ABNORMAL_CLOSURE = 1006
    }
}
