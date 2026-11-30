package dev.angularlynx.shell

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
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

    /**
     * Whether the phone is online now. Read synchronously from the active
     * network as this starts, so the first global props, which go out from
     * onCreate before any callback, are already right.
     */
    var online: Boolean = isOnline(connectivity.getNetworkCapabilities(connectivity.activeNetwork))
        private set

    private val callback = object : ConnectivityManager.NetworkCallback() {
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
        connectivity.registerDefaultNetworkCallback(callback)
    }

    private fun update(online: Boolean) {
        if (this.online == online) return
        this.online = online
        onChange(online)
    }

    /**
     * Stops watching, as the activity goes. Android caps how many callbacks
     * an app can hold, and keeps each one, and what it reaches, until it's
     * unregistered.
     */
    override fun close() {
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
