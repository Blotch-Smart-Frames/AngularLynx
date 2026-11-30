package dev.angularlynx.shell

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Handler
import android.os.Looper

/**
 * Whether the phone has a connection to the internet, for LynxNetwork, which
 * MainActivity sends in the `online` global prop. Lynx tells the app's code
 * nothing about the connection, and has no `navigator.onLine`, so the shell
 * watches it itself.
 *
 * Online while the default network can reach the internet and Android has
 * checked that it does (NET_CAPABILITY_VALIDATED): a Wi-Fi network behind a
 * captive portal, or one with no way out, counts as offline, as the status
 * bar's "!" shows. It needs ACCESS_NETWORK_STATE, a permission Android grants
 * at install without asking.
 *
 * [onChange] is called on the main thread each time [online] changes, and
 * only then: a new network with the same answer (Wi-Fi to cellular) would
 * only make the app run its change detection for nothing. [close] stops it.
 */
class NetworkStatus(context: Context, private val onChange: (Boolean) -> Unit) : AutoCloseable {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)

    // The callbacks come on a ConnectivityManager thread, and the LynxView
    // takes its updates on the main one. The overload that takes a Handler
    // needs Android 8, above the app's minSdk, so each callback posts.
    private val main = Handler(Looper.getMainLooper())

    // The default network the callbacks last named, on the main thread. A
    // switch to another one can report the old one lost after the new one is
    // available, which mustn't take the app offline.
    private var current: Network? = null

    // Set by close(), on the main thread. A callback already running on the
    // ConnectivityManager thread as the callback is unregistered can still
    // post after close() cleared the queue, and its update mustn't reach a
    // LynxView that has gone.
    private var closed = false

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            // Android 8 and later always follow onAvailable with
            // onCapabilitiesChanged, which answers for the network. Android 7
            // may not, so a network that is already validated as it becomes
            // the default would otherwise never take the app online. Its
            // capabilities are read once the main thread runs the post, not in
            // the callback, where a ConnectivityManager call can race the
            // update it is reporting.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) return
            main.post {
                current = network
                update(isOnline(connectivity.getNetworkCapabilities(network)))
            }
        }

        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
            val online = isOnline(capabilities)
            main.post {
                current = network
                update(online)
            }
        }

        override fun onLost(network: Network) {
            main.post {
                if (current == null || current == network) {
                    current = null
                    update(false)
                }
            }
        }
    }

    init {
        // Registered before the first read, so no change can fall between the
        // two: Android reports the default network to a new callback, but says
        // nothing when there is none, so a network lost after the read and
        // before the registration would leave the app online until the next
        // change. A loss after the registration reaches the callback, whose
        // posts run after this.
        connectivity.registerDefaultNetworkCallback(callback)
    }

    /**
     * Whether the phone is online now. Read synchronously from the active
     * network as this starts, so the first global props, which go out from
     * onCreate before any callback, are already right.
     */
    var online: Boolean = isOnline(connectivity.getNetworkCapabilities(connectivity.activeNetwork))
        private set

    private fun update(online: Boolean) {
        if (closed || this.online == online) return
        this.online = online
        onChange(online)
    }

    /**
     * Stops watching, as the activity goes. Android caps how many callbacks
     * an app can hold, and keeps each one, and what it reaches, until it's
     * unregistered.
     */
    override fun close() {
        closed = true
        connectivity.unregisterNetworkCallback(callback)
        main.removeCallbacksAndMessages(null)
    }

    private companion object {
        fun isOnline(capabilities: NetworkCapabilities?): Boolean =
            capabilities != null &&
                capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    }
}
