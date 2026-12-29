package dev.angularlynx.shell

import com.google.android.gms.maps.GoogleMap
import com.google.android.gms.maps.model.LatLng
import com.google.android.gms.maps.model.Marker
import com.google.android.gms.maps.model.MarkerOptions
import com.google.android.gms.maps.model.Polyline
import com.google.android.gms.maps.model.PolylineOptions
import com.lynx.react.bridge.Dynamic
import com.lynx.react.bridge.ReadableType

/**
 * The markers and lines [MapUI] has on Google's map. The app's attributes and
 * the map come in either order, so whichever comes last draws them. Google
 * draws nothing on a map whose key it refused, and doesn't say so, which looks
 * the same as a marker that never got there. So this is apart from the view,
 * which needs a phone, for JVM tests to check that they do.
 *
 * [lineOptions] says how a line looks.
 */
internal class MapOverlays(private val lineOptions: (MapLine) -> PolylineOptions) {
    /** Google's map, once it's there, or null after it's gone. */
    var map: GoogleMap? = null
        set(value) {
            field = value
            drawMarkers()
            drawLines()
        }

    private var markers = emptyMap<String, MapMarker>()
    private val shownMarkers = HashMap<String, Pair<MapMarker, Marker>>()
    private var lines = emptyList<MapLine>()
    private var shownLines = emptyList<MapLine>()
    private var polylines = emptyList<Polyline>()

    /** The `markers` attribute, as Lynx gives it. */
    fun setMarkers(value: Dynamic?) {
        markers = mapMarkers(value.list())
        drawMarkers()
    }

    /** The `lines` attribute, as Lynx gives it. */
    fun setLines(value: Dynamic?) {
        lines = mapLines(value.list())
        drawLines()
    }

    private fun drawMarkers() {
        val map = map ?: return
        // One whose title changed goes too: Google's marker keeps the words
        // TalkBack reads for good.
        for ((id, shown) in shownMarkers.toMap()) {
            val wanted = markers[id]
            if (wanted?.title == shown.first.title && wanted != null) continue
            shown.second.remove()
            shownMarkers -= id
        }
        for ((id, wanted) in markers) {
            val shown = shownMarkers[id]
            if (shown?.first == wanted) continue
            val marker = shown?.second?.also { it.position = wanted.at.latLng() }
                ?: map.addMarker(
                    MarkerOptions()
                        .position(wanted.at.latLng())
                        .title(wanted.title)
                        .contentDescription(wanted.title),
                )?.also { it.tag = id }
                ?: continue
            shownMarkers[id] = wanted to marker
        }
    }

    private fun drawLines() {
        val map = map ?: return
        if (lines == shownLines) return
        shownLines = lines
        polylines.forEach { it.remove() }
        polylines = lines.map { map.addPolyline(lineOptions(it)) }
    }
}

private fun Dynamic?.list(): List<Any?>? =
    this?.takeIf { it.type == ReadableType.Array }?.asArray()?.asArrayList()

internal fun MapPoint.latLng() = LatLng(latitude, longitude)
