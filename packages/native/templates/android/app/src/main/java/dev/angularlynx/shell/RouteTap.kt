package dev.angularlynx.shell

import android.content.Intent

/**
 * The route that a tap on a widget or a live activity opens. It's an extra of
 * an intent of the app's own ([PrivateStart]), not a link, so LynxLinking
 * doesn't hear of an address the app never declared: MainActivity gives it to
 * the router alone.
 *
 * Only an app with angular.json's `widgets` or `liveActivities` has this file,
 * and the lines between `// angular-lynx:route-taps` markers that use it.
 */
internal object RouteTap {
    private const val EXTRA_ROUTE = "angularLynxWidgetRoute"

    /** The longest route, in UTF-16 units, as the runtime counts them. */
    private const val MOST_CHARACTERS = 500
    private val ROUTE = Regex("/(?![/\\\\])[^\\p{Cc}]*")

    fun put(intent: Intent, route: String): Intent = intent.putExtra(EXTRA_ROUTE, route)

    /**
     * The route [intent] carries, or null when it's a tap on something else.
     * MainActivity asks only about an intent that [PrivateStart] sent.
     */
    fun route(intent: Intent): String? = intent.getStringExtra(EXTRA_ROUTE)?.takeIf(::isRoute)

    /** A path in the app, and nothing that names another place. */
    fun isRoute(route: String): Boolean = route.length <= MOST_CHARACTERS && ROUTE.matches(route)
}
