package dev.angularlynx.shell

import com.google.android.gms.dynamic.IObjectWrapper
import com.google.android.gms.dynamic.ObjectWrapper
import com.google.android.gms.maps.GoogleMap
import com.google.android.gms.maps.internal.IGoogleMapDelegate
import com.google.android.gms.maps.model.LatLng
import com.google.android.gms.maps.model.MarkerOptions
import com.google.android.gms.maps.model.PolylineOptions
import com.lynx.react.bridge.Dynamic
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.tasm.behavior.StylesDiffMap
import java.lang.reflect.Method
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * That the app's markers and lines get to Google's map: from the lists Lynx
 * gives the element's setters, through Google's own [GoogleMap], to the
 * interface Google Play services is behind on a phone ([PlayServices]). CI's
 * emulator can't show it, since Google draws none without a real key.
 */
class MapOverlaysTest {
    private val google = PlayServices()
    private val overlays = MapOverlays { line ->
        PolylineOptions().addAll(line.points.map { it.latLng() }).width(line.width.toFloat())
    }

    /** An attribute's value as Lynx's setters read it from the element's props. */
    private fun attribute(value: Any?): Dynamic? =
        StylesDiffMap(JavaOnlyMap().apply { put("value", value) }).getDynamic("value")

    private fun place(latitude: Double, longitude: Double, vararg more: Pair<String, Any?>) =
        JavaOnlyMap().apply { putAll(mapOf("latitude" to latitude, "longitude" to longitude, *more)) }

    private fun marker(id: String, title: String?, latitude: Double = 51.5) =
        place(latitude, -0.12, "id" to id, "title" to title)

    private fun setMarkers(vararg markers: JavaOnlyMap) =
        overlays.setMarkers(attribute(JavaOnlyArray.of(*markers)))

    private fun setLines(vararg lines: JavaOnlyMap) =
        overlays.setLines(attribute(JavaOnlyArray.of(*lines)))

    private val line = JavaOnlyMap().apply {
        put("coordinates", JavaOnlyArray.of(place(51.5, -0.12), place(48.87, 2.33)))
        put("width", 6)
    }

    private fun assertDrawn() {
        assertEquals(listOf(Drawn("first", "Cafe", LatLng(51.5, -0.12))), google.markers)
        assertEquals(1, google.lines.size)
        assertEquals(listOf(LatLng(51.5, -0.12), LatLng(48.87, 2.33)), google.lines.single().points)
        assertEquals(6f, google.lines.single().width)
    }

    @Test
    fun drawsWhatTheAppSetBeforeGooglesMapCame() {
        setMarkers(marker("first", "Cafe"))
        setLines(line)
        overlays.map = google.map
        assertDrawn()
    }

    @Test
    fun drawsWhatTheAppSetsOnceGooglesMapIsThere() {
        overlays.map = google.map
        setMarkers(marker("first", "Cafe"))
        setLines(line)
        assertDrawn()
    }

    @Test
    fun leavesWhatStaysTheSame() {
        overlays.map = google.map
        repeat(2) {
            setMarkers(marker("first", "Cafe"))
            setLines(line)
        }
        assertDrawn()
        assertEquals(2, google.added)
    }

    @Test
    fun movesAMarkerAndMakesANewOneForANewTitle() {
        overlays.map = google.map
        setMarkers(marker("first", "Cafe"), marker("second", null))
        setMarkers(marker("first", "Cafe", latitude = 52.0), marker("second", "Shop"))
        assertEquals(
            listOf(
                Drawn("first", "Cafe", LatLng(52.0, -0.12)),
                Drawn("second", "Shop", LatLng(51.5, -0.12)),
            ),
            google.markers,
        )
        assertEquals(3, google.added)
    }

    @Test
    fun takesAwayWhatTheAppNoLongerHas() {
        overlays.map = google.map
        setMarkers(marker("first", "Cafe"), marker("second", null))
        setLines(line)
        setMarkers(marker("second", null))
        overlays.setLines(null)
        assertEquals(listOf("second"), google.markers.map { it.id })
        assertEquals(emptyList<PolylineOptions>(), google.lines)
        // No list, as an attribute that's gone, has none either.
        overlays.setMarkers(attribute("second"))
        assertEquals(emptyList<Drawn>(), google.markers)
    }

    @Test
    fun asksAgainForAMarkerGoogleDidNotMake() {
        google.makesMarkers = false
        overlays.map = google.map
        setMarkers(marker("first", "Cafe"))
        assertEquals(emptyList<Drawn>(), google.markers)
        google.makesMarkers = true
        setMarkers(marker("first", "Cafe"))
        assertEquals(listOf("first"), google.markers.map { it.id })
    }

    @Test
    fun drawsNothingOnceTheMapIsGone() {
        overlays.map = google.map
        overlays.map = null
        setMarkers(marker("first", "Cafe"))
        setLines(line)
        assertEquals(0, google.added)
    }
}

/** A marker on the map. [id] is its tag, which a tap is told by. */
private data class Drawn(var id: String?, val title: String?, var at: LatLng)

/**
 * Google Play services' side of a map: what Google's library was told to draw
 * and hasn't been told to remove. Only the map's interface has readable names,
 * so a marker's and a line's calls are told apart by what they take.
 */
private class PlayServices {
    val markers = mutableListOf<Drawn>()
    val lines = mutableListOf<PolylineOptions>()

    /** How many markers and lines it has made, those since removed too. */
    var added = 0

    var makesMarkers = true

    val map = GoogleMap(
        standIn(IGoogleMapDelegate::class.java) { method, taken ->
            when (method.name) {
                "addMarker" -> if (makesMarkers) marker(method.returnType, taken as MarkerOptions) else null
                "addPolyline" -> line(method.returnType, taken as PolylineOptions)
                else -> error("Not expected: ${method.name}")
            }
        },
    )

    private fun marker(type: Class<*>, options: MarkerOptions): Any {
        val drawn = Drawn(null, options.title, options.position)
        markers += drawn
        added++
        return standIn(type) { _, taken ->
            when (taken) {
                null -> markers.removeIf { it === drawn }
                is LatLng -> drawn.at = taken
                is IObjectWrapper -> drawn.id = ObjectWrapper.unwrap(taken) as String
                else -> error("Not expected: $taken")
            }
            null
        }
    }

    private fun line(type: Class<*>, options: PolylineOptions): Any {
        lines += options
        added++
        return standIn(type) { _, _ ->
            lines.removeIf { it === options }
            null
        }
    }

    /** An object of [type], whose calls [answer] gets with the first thing they take. */
    private fun <T> standIn(type: Class<T>, answer: (Method, Any?) -> Any?): T = type.cast(
        Proxy.newProxyInstance(type.classLoader, arrayOf(type)) { _, method, arguments ->
            answer(method, arguments?.firstOrNull())
        },
    )!!
}
