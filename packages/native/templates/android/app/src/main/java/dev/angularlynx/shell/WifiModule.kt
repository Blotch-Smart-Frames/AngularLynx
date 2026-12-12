package dev.angularlynx.shell

// angular-lynx:wifi-read
import android.Manifest
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.wifi.WifiManager
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
// /angular-lynx:wifi-read
import android.content.Context
// angular-lynx:wifi-join
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiNetworkSpecifier
import android.net.wifi.WifiNetworkSuggestion
import android.os.Build
import com.lynx.react.bridge.ReadableMap
// /angular-lynx:wifi-join
import android.os.Handler
import android.os.Looper
import com.lynx.jsbridge.LynxMethod
import com.lynx.jsbridge.LynxModule
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyMap

// cspell:words BSSID

/**
 * The native module behind the runtime's `LynxWifi`, which calls it as
 * `NativeModules.AngularLynxWifi` (from the background thread, where
 * NativeModules lives). MainActivity registers it with its [PermissionHost] as the param. Every
 * method calls back once, with its answer or `{ error, message }`.
 *
 * - `currentNetwork` calls back with `{ ssid, bssid }` from `WifiManager`, or
 *   `{ none: true }` off Wi-Fi. Android gives the network's name only to an
 *   app with `ACCESS_FINE_LOCATION`, while Location is on, so it first asks
 *   the person for their location through MainActivity's prompt (the
 *   [PermissionHost] MainActivity registers the module with), and answers
 *   `denied` only once they've refused.
 * - `join` with `joinOnce` asks for the network through a
 *   `WifiNetworkSpecifier`: Android shows its dialog, the person picks the
 *   network, and the module keeps the app's traffic on it
 *   (`bindProcessToNetwork`), since a device's access point has no internet
 *   and Android would otherwise keep using mobile data. Without `joinOnce` it
 *   adds a `WifiNetworkSuggestion`, which the phone joins whenever it's in
 *   range, once the person allows the app's suggestions. Both need Android 10.
 * - `leave` releases the specifier's network and removes the suggestion.
 *
 * The generator leaves this file and the lines in MainActivity that register
 * it out of an app whose angular.json doesn't set `wifi`, and each part's
 * lines (`// angular-lynx:wifi-read`, `// angular-lynx:wifi-join`) out of an
 * app that doesn't turn it on, with its manifest permissions. A method taken
 * out isn't on the module, so the runtime rejects it with `unavailable`.
 */
class WifiModule(context: Context, param: Any?) : LynxModule(context, param) {
    private val appContext = context.applicationContext

    // The module's state is the main thread's, where MainActivity's prompt
    // and Android's network callbacks answer.
    private val main = Handler(Looper.getMainLooper())

    // angular-lynx:wifi-read
    /**
     * MainActivity's permission prompt. It's null for a module registered
     * without it, as a project ejected before the prompt was lent to this
     * module registers it: that app can't ask, so a read without the
     * permission answers `denied`.
     */
    private val permissions = param as? PermissionHost

    /**
     * The location prompt, which the reads waiting for the person's answer
     * share: the first one opens it, and those that come while it's open
     * wait for the same answer, since the activity shows one prompt at a
     * time. It's all on the main thread, so it runs its work at once. Each
     * read waiting is handed what to do with its callback.
     */
    private val prompt = PermissionPrompt<(Callback) -> Unit>(
        names = LOCATION_PERMISSIONS,
        host = { permissions },
        post = { it() },
        postMain = { it() },
    ) { ended ->
        val notAsked = locationPromptError(ended)
        when {
            notAsked != null -> {
                val answer = error(notAsked.code, notAsked.message)
                ({ it.invoke(answer) })
            }
            // The person answered: each waiting read goes on or fails.
            locationGranted() -> ::read
            else -> {
                val answer = error("denied", REFUSED)
                ({ it.invoke(answer) })
            }
        }
    }

    /** Set once Lynx lets the module go, after which it asks no more. */
    private var destroyed = false

    @LynxMethod
    fun currentNetwork(callback: Callback) {
        if (locationGranted()) {
            read(callback)
            return
        }
        main.post { askForLocation(callback) }
    }

    private fun locationGranted(): Boolean =
        ContextCompat.checkSelfPermission(
            appContext, Manifest.permission.ACCESS_FINE_LOCATION,
        ) == PackageManager.PERMISSION_GRANTED

    /**
     * Asks for the person's location, then reads the network for [callback]
     * if they gave it. Coarse location is asked for with fine, as Android 12
     * and later require: the person then picks between precise and
     * approximate, and only precise gives the network's name.
     */
    private fun askForLocation(callback: Callback) {
        if (destroyed) {
            callback.invoke(error("failed", PAGE_CLOSED))
            return
        }
        prompt.ask { answer -> answer(callback) }
    }

    /** Reads the network, once the app has the location permission. */
    private fun read(callback: Callback) {
        val locations = appContext.getSystemService(LocationManager::class.java)
        if (locations == null || !LocationManagerCompat.isLocationEnabled(locations)) {
            callback.invoke(
                error(
                    "denied",
                    "Location is off. Android gives the Wi-Fi network's name only while it's on.",
                ),
            )
            return
        }
        val wifi = appContext.getSystemService(WifiManager::class.java)
        // Deprecated from Android 12 for NetworkCapabilities' transport
        // info, which hides the name unless asked for through a network
        // callback, and still answering for an app with the permission.
        @Suppress("DEPRECATION")
        val info = wifi?.connectionInfo
        @Suppress("DEPRECATION")
        val ssid = info?.ssid?.let(::unquoted)
        // Off Wi-Fi, Android answers the placeholder, or nothing.
        if (info == null || ssid.isNullOrEmpty() || ssid == UNKNOWN_SSID) {
            callback.invoke(JavaOnlyMap().apply { putBoolean("none", true) })
            return
        }
        callback.invoke(
            JavaOnlyMap().apply {
                putString("ssid", ssid)
                @Suppress("DEPRECATION")
                val bssid = info.bssid
                // Android answers this placeholder when it hides the address.
                if (bssid != null && bssid != HIDDEN_BSSID) putString("bssid", bssid)
            },
        )
    }

    /**
     * The SSID without the quotes Android puts round one it could read as
     * UTF-8. One it couldn't comes as hex digits, without quotes.
     */
    private fun unquoted(ssid: String): String =
        if (ssid.length >= 2 && ssid.startsWith('"') && ssid.endsWith('"')) {
            ssid.substring(1, ssid.length - 1)
        } else {
            ssid
        }
    // /angular-lynx:wifi-read

    // angular-lynx:wifi-join
    private val connectivity = appContext.getSystemService(ConnectivityManager::class.java)

    /**
     * A network `join` asked for with `joinOnce`: its callback keeps the
     * network up until `leave` releases it.
     */
    private inner class Request(private val ssid: String, private val done: Callback) :
        ConnectivityManager.NetworkCallback() {
        /** Whether `join` has called back, which it does once. */
        private var answered = false

        /**
         * The network this request bound the process to, so releasing it
         * unbinds only its own network, not one another request bound.
         */
        private var bound: Network? = null

        override fun onAvailable(network: Network) {
            // Android otherwise keeps the app's traffic on the network with
            // internet, and the device would be unreachable. It refuses when
            // the network went before this ran: the app couldn't reach the
            // device then, so the join fails rather than reporting a route it
            // doesn't have.
            if (connectivity?.bindProcessToNetwork(network) != true) {
                if (requests[ssid] === this) requests.remove(ssid)
                release("Android couldn't send the app's traffic over $ssid: the phone lost the network.")
                return
            }
            bound = network
            answer(JavaOnlyMap().apply { putBoolean("done", true) })
        }

        override fun onLost(network: Network) {
            unbind(network)
        }

        // Android calls it when the person closes its dialog, or when no such
        // network is in range, and doesn't say which.
        override fun onUnavailable() {
            if (requests[ssid] === this) requests.remove(ssid)
            answer(
                error(
                    "notFound",
                    "The phone didn't join $ssid: it isn't in range, or the person closed Android's dialog.",
                ),
            )
        }

        /**
         * Stops asking for the network and gives it up. Android calls an
         * unregistered callback no more, so a join still waiting for the
         * person is answered here, or its promise would never settle.
         */
        fun release(why: String) {
            try {
                connectivity?.unregisterNetworkCallback(this)
            } catch (_: IllegalArgumentException) {
                // Android already let it go.
            }
            bound?.let(::unbind)
            answer(error("failed", why))
        }

        private fun unbind(network: Network) {
            if (bound != network) return
            bound = null
            connectivity?.let {
                if (it.boundNetworkForProcess == network) it.bindProcessToNetwork(null)
            }
        }

        private fun answer(result: JavaOnlyMap) {
            if (answered) return
            answered = true
            done.invoke(result)
        }
    }

    /** The networks `join` asked for with `joinOnce`, by SSID. */
    private val requests = mutableMapOf<String, Request>()

    /** The suggestions `join` added, by SSID, for `leave` to remove. */
    private val suggestions = mutableMapOf<String, WifiNetworkSuggestion>()

    /** Joins [options]: `{ ssid, password?, joinOnce }`. */
    @LynxMethod
    fun join(options: ReadableMap, callback: Callback) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            callback.invoke(error("unavailable", "Joining a Wi-Fi network needs Android 10 or later."))
            return
        }
        val ssid = options.getString("ssid")
        if (ssid.isNullOrEmpty()) {
            callback.invoke(error("failed", "The network needs its name."))
            return
        }
        val password = if (options.hasKey("password")) options.getString("password") else null
        val joinOnce = options.hasKey("joinOnce") && options.getBoolean("joinOnce")
        // The module's state is the main thread's, as are Android's network
        // callbacks (see requestNetwork's handler).
        main.post {
            try {
                if (joinOnce) joinOnce(ssid, password, callback) else suggest(ssid, password, callback)
            } catch (error: SecurityException) {
                callback.invoke(error("failed", error.message ?: "Android refused the network."))
            } catch (error: IllegalArgumentException) {
                // The builders refuse a name or passphrase they can't take.
                callback.invoke(error("failed", error.message ?: "Android refused the network's name or password."))
            }
        }
    }

    /** Leaves the network `join` joined as [ssid], however it joined. */
    @LynxMethod
    fun leave(ssid: String, callback: Callback) {
        main.post {
            requests.remove(ssid)?.release("The app left $ssid before the phone joined it.")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val added = suggestions.remove(ssid)
                // An earlier run's suggestions are still the phone's, which
                // Android 11 and later list.
                val listed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    appContext.getSystemService(android.net.wifi.WifiManager::class.java)
                        ?.networkSuggestions.orEmpty().filter { it.ssid == ssid }
                } else {
                    emptyList()
                }
                val remove = (listOfNotNull(added) + listed).distinct()
                if (remove.isNotEmpty()) {
                    appContext.getSystemService(android.net.wifi.WifiManager::class.java)
                        ?.removeNetworkSuggestions(remove)
                }
            }
            callback.invoke(JavaOnlyMap().apply { putBoolean("done", true) })
        }
    }

    private fun joinOnce(ssid: String, password: String?, callback: Callback) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || connectivity == null) {
            callback.invoke(error("unavailable", "This phone can't join a Wi-Fi network for the app."))
            return
        }
        // A second join for the same network replaces the first.
        requests.remove(ssid)?.release("Another join for $ssid replaced this one.")
        val specifier = WifiNetworkSpecifier.Builder().setSsid(ssid).apply {
            if (password != null) setWpa2Passphrase(password)
        }.build()
        val request = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            // A device's access point has no internet, which Android would
            // otherwise require of a network it hands the app.
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .setNetworkSpecifier(specifier)
            .build()
        val networkCallback = Request(ssid, callback)
        requests[ssid] = networkCallback
        connectivity.requestNetwork(request, networkCallback, main)
    }

    private fun suggest(ssid: String, password: String?, callback: Callback) {
        val wifi = appContext.getSystemService(android.net.wifi.WifiManager::class.java)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || wifi == null) {
            callback.invoke(error("unavailable", "This phone can't take the app's Wi-Fi networks."))
            return
        }
        val suggestion = WifiNetworkSuggestion.Builder().setSsid(ssid).apply {
            if (password != null) setWpa2Passphrase(password)
        }.build()
        // Android refuses a suggestion it already has, so one with a new
        // password replaces the old.
        suggestions.remove(ssid)?.let { wifi.removeNetworkSuggestions(listOf(it)) }
        var status = wifi.addNetworkSuggestions(listOf(suggestion))
        if (status == android.net.wifi.WifiManager.STATUS_NETWORK_SUGGESTIONS_ERROR_ADD_DUPLICATE) {
            wifi.removeNetworkSuggestions(listOf(suggestion))
            status = wifi.addNetworkSuggestions(listOf(suggestion))
        }
        when (status) {
            android.net.wifi.WifiManager.STATUS_NETWORK_SUGGESTIONS_SUCCESS -> {
                suggestions[ssid] = suggestion
                callback.invoke(JavaOnlyMap().apply { putBoolean("done", true) })
            }
            // The person turned off the app's suggestions in Settings.
            android.net.wifi.WifiManager.STATUS_NETWORK_SUGGESTIONS_ERROR_APP_DISALLOWED ->
                callback.invoke(error("canceled", "The person doesn't allow this app to suggest Wi-Fi networks."))
            else -> callback.invoke(error("failed", "Android refused the network (status $status)."))
        }
    }
    // /angular-lynx:wifi-join

    /**
     * Lets go of what the module holds when Lynx lets it go, as a reload of
     * the page does. A read waiting for the location prompt is answered,
     * since this module won't hear the person's answer. The networks the
     * app joined once are given up: the next module has none of them to
     * release, so they'd stay up, and the process bound, until the app ends.
     */
    override fun destroy() {
        main.post {
            // angular-lynx:wifi-read
            destroyed = true
            val answer = error("failed", PAGE_CLOSED)
            prompt.cancel { it.invoke(answer) }
            // /angular-lynx:wifi-read
            // angular-lynx:wifi-join
            for (request in requests.values) request.release("The app was reloaded.")
            requests.clear()
            // /angular-lynx:wifi-join
        }
        super.destroy()
    }

    private fun error(code: String, message: String) = JavaOnlyMap().apply {
        putString("error", code)
        putString("message", message)
    }

    companion object {
        const val NAME = "AngularLynxWifi"
        // angular-lynx:wifi-read
        /** What `WifiInfo.getSSID` answers when it hides the name. */
        private const val UNKNOWN_SSID = "<unknown ssid>"
        /** What `WifiInfo.getBSSID` answers when it hides the address. */
        private const val HIDDEN_BSSID = "02:00:00:00:00:00"
        private val LOCATION_PERMISSIONS = arrayOf(
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION,
        )
        private const val REFUSED =
            "The person didn't give the app their precise location, which Android needs to give the Wi-Fi network's name. Once they've refused it twice, Android stops asking, and only Settings can grant it."
        // /angular-lynx:wifi-read
    }
}
// angular-lynx:wifi-read

/**
 * What the reads waiting for the location prompt are answered once it has
 * ended, other than the network: null once Android has answered, when each
 * read checks the permission itself. Without a host the app can't ask, which
 * is as good as refused (`denied`). Another module's prompt being open is
 * only for now, and an activity that's going (its launcher threw) leaves
 * nobody to answer, so neither refused anything: both are `failed`, each
 * saying which, as WifiErrorCode has no `busy`.
 */
internal fun locationPromptError(ended: PermissionPrompt.Ended): PermissionPrompt.Error? = when (ended) {
    is PermissionPrompt.Ended.Answered -> null
    PermissionPrompt.Ended.NoHost -> PermissionPrompt.Error("denied", NO_PROMPT)
    PermissionPrompt.Ended.Busy -> PermissionPrompt.Error("failed", PROMPT_OPEN)
    PermissionPrompt.Ended.Closed -> PermissionPrompt.Error("failed", PAGE_CLOSED)
}

// Top-level, rather than in the module's companion, so locationPromptError
// reads them without loading the module's class, which the shell's JVM unit
// tests can't.
private const val NO_PROMPT =
    "ACCESS_FINE_LOCATION is not granted, and this app can't ask for it: its MainActivity doesn't lend the module its permission prompt. The person can grant it in Settings."
private const val PROMPT_OPEN =
    "Another permission prompt is open. Ask again once the person has answered it."
private const val PAGE_CLOSED = "The page closed before the person answered the location prompt."
// /angular-lynx:wifi-read
