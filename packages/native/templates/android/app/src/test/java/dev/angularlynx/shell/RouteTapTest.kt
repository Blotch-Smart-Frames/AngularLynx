package dev.angularlynx.shell

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RouteTapTest {
    /**
     * A tap's intent is the app's own, but what's in it goes straight to the
     * router. A regression would let a route name another site.
     */
    @Test
    fun takesOnlyPathsInTheApp() {
        for (route in listOf("/", "/walks/today?tab=map#end", "/caf\u00e9")) assertTrue(route, RouteTap.isRoute(route))
        for (route in listOf("", "walks", "//example.com", "/\\example.com", "https://example.com", "/a\nb", "/" + "a".repeat(500))) {
            assertFalse(route, RouteTap.isRoute(route))
        }
    }
}
