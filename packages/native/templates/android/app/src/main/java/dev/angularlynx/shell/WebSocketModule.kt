package dev.angularlynx.shell

import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableArray
import com.lynx.tasm.behavior.LynxContext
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
 * connected and finished its opening handshake in 240 seconds fails the
 * same way, as on iOS and in Chromium.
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

    /** A socket, and whether it has opened. */
    private class Socket(val webSocket: WebSocket) {
        @Volatile var opened = false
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
        return sockets.remove(id, socket)
    }

    // No read timeout: a socket may stay quiet for as long as it likes. But
    // connecting and the opening handshake get 240 seconds, as Chromium
    // gives them, so a server that never answers the upgrade fails the
    // socket (error, then close 1006) rather than leaving it connecting for
    // good. OkHttp stops the call timeout once the socket opens. No
    // redirects: the standard fails a handshake answered with anything but
    // 101, where OkHttp would follow a 3xx and open the socket elsewhere.
    private val client = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .callTimeout(240, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .followRedirects(false)
        .build()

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
                socket.opened = true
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
        synchronized(adding) {
            sockets[id] = Socket(client.newWebSocket(request, listener))
        }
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
            if (sockets.remove(id, socket)) {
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
        if (socket.opened) {
            socket.webSocket.close(code.toInt(), reason.ifEmpty { null })
        } else if (sockets.remove(id, socket)) {
            socket.webSocket.cancel()
            emitFailure(id, "The connection was closed before it opened.")
        }
    }

    // Answered at once, on the engine thread.
    @LynxMethod
    fun bufferedAmount(socketID: Double): Double =
        (sockets[socketID.toInt()]?.webSocket?.queueSize() ?: 0L).toDouble()

    // The page went: its sockets go with it.
    override fun destroy() {
        sockets.values.forEach { it.webSocket.close(GOING_AWAY, null) }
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
        private const val NORMAL_CLOSURE = 1000
        private const val GOING_AWAY = 1001
        private const val ABNORMAL_CLOSURE = 1006
    }
}
