package dev.angularlynx.shell

import com.lynx.tasm.LynxView

/**
 * Runs the app's page while it's off the screen: Lynx paused its timers when
 * it left, and Angular draws, and runs its effects, from one.
 *
 * Two things need it, and can at once: a refresh in the background
 * ([BackgroundRefresh]) and a question from the watch ([WatchApp]). So the page
 * is paused again only once neither does.
 *
 * An app whose angular.json sets neither `backgroundRefresh` nor `watchApp`
 * has neither this file nor MainActivity's lines between
 * `// angular-lynx:background-page` markers.
 *
 * Everything here belongs to the main thread.
 */
internal object BackgroundPage {
    /** The activity's page, and whether the person can see it. */
    class Page(val lynxView: LynxView, val isOnScreen: () -> Boolean)

    var page: Page? = null

    private var uses = 0

    /** The page this resumed. */
    private var resumed: Page? = null

    /** The app's page, running until [leave], or null when the app has none. */
    fun use(): LynxView? {
        val open = page ?: return null
        if (!open.isOnScreen() && resumed !== open) {
            open.lynxView.onEnterForeground()
            resumed = open
        }
        uses++
        return open.lynxView
    }

    /** Ends one [use] that gave a page. */
    fun leave() {
        if (--uses > 0) return
        // Paused again, as Lynx had it, unless the person opened the app, or
        // closed it, meanwhile.
        resumed?.let { if (it === page && !it.isOnScreen()) it.lynxView.onEnterBackground() }
        resumed = null
    }
}
