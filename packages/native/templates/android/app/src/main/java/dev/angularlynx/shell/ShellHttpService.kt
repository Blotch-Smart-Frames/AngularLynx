package dev.angularlynx.shell

import com.lynx.jsbridge.network.HttpRequest
import com.lynx.jsbridge.network.HttpResponse
import com.lynx.jsbridge.network.HttpStreamingDelegate
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.tasm.service.ILynxHttpService
import com.lynx.tasm.service.LynxHttpRequestCallback
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Headers.Companion.toHeaders
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException

// OkHttp's Headers.toMultimap().
// cspell:words Multimap

/**
 * Lynx's HTTP service, behind `fetch()` and `XMLHttpRequest`, with the app's
 * cookies (Cookies.kt). Adapted from Lynx's own (`LynxHttpService` in
 * lynx-family/lynx's lynx_service_http, Apache License 2.0), which makes
 * the same requests through a plain `OkHttpClient()`: it has no way to be
 * given a client or a cookie jar, so its requests stored no `Set-Cookie`
 * and sent no cookies, where iOS's URLSession keeps them (issue #1541). It's
 * the same as Lynx 4.3's but for the client.
 *
 * ShellApplication registers it in place of Lynx's, under the same
 * interface. A request that fails before a response comes answers with
 * status 499 and the error as its status text, which the runtime reads as a
 * network error, as from Lynx's.
 */
object ShellHttpService : ILynxHttpService {
    private const val CODE_FAILED_INTERNALLY = 499
    // The streaming flag of Lynx's older streaming API, which its JS SDK
    // may still send.
    private const val DEPRECATED_STREAMING_FLAG = "useStreaming"

    // Created on the first request, which runs after ShellApplication has
    // installed the cookie store.
    private val client by lazy { OkHttpClient.Builder().cookieJar(Cookies.store).build() }

    override fun request(request: HttpRequest, callback: LynxHttpRequestCallback) {
        send(request, callback, null)
    }

    override fun requestStreaming(
        request: HttpRequest,
        callback: LynxHttpRequestCallback,
        delegate: HttpStreamingDelegate,
    ) {
        send(request, callback, delegate)
    }

    private fun send(request: HttpRequest, callback: LynxHttpRequestCallback, delegate: HttpStreamingDelegate?) {
        val body = if ("GET".equals(request.httpMethod, true)) null else request.httpBody.toRequestBody()
        val okRequest = Request.Builder()
            .url(request.url)
            .method(request.httpMethod, body)
            .headers(request.httpHeaders.asHashMap().mapValues { it.value.toString() }.toHeaders())
            .build()

        val httpResponse = HttpResponse().also {
            it.url = request.url
            it.statusCode = CODE_FAILED_INTERNALLY
        }

        client.newCall(okRequest).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                callback.invoke(httpResponse.also { it.statusText = e.toString() })
            }

            override fun onResponse(call: Call, response: Response) {
                response.use {
                    val headers = JavaOnlyMap()
                    response.headers.toMultimap().forEach { headers.put(it.key, it.value.joinToString(", ")) }
                    callback.invoke(
                        httpResponse.also {
                            it.statusCode = response.code
                            it.statusText = response.message
                            it.httpHeaders = headers
                            if (delegate == null) it.httpBody = response.body?.bytes() ?: byteArrayOf()
                        },
                    )
                    if (delegate == null) return
                    val stream = response.body?.byteStream()
                    if (stream == null) {
                        delegate.onEnd()
                        return
                    }
                    stream.use {
                        if (request.customConfig.getBoolean(DEPRECATED_STREAMING_FLAG, false)) {
                            delegate.deprecatedChunkedStreamingBody(it)
                        } else {
                            delegate.streamingBody(it)
                        }
                        delegate.onEnd()
                    }
                }
            }
        })
    }
}
