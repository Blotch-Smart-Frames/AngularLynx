package dev.angularlynx.shell

import com.google.android.gms.maps.CameraUpdateFactory
import com.google.android.gms.maps.GoogleMap
import com.google.android.gms.maps.model.CameraPosition
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.ReadableMap
import com.lynx.tasm.behavior.LynxUIMethodConstants

/**
 * Where the app sends [MapUI]'s map: its `camera`, `moveCamera` and
 * `fitCoordinates`. Google's map comes after the first of them, and has no
 * size until it's laid out, so each waits for both. Like [MapOverlays], this
 * is apart from the view for JVM tests to check that they get to Google's
 * map: on CI's emulator, whose key Google refuses, the map doesn't say so.
 *
 * [size] is the map's, or null while it has none.
 */
internal class MapMoves(private val size: () -> MapSize?) {
    /** Google's map, once it's there, or null after it's gone. */
    var map: GoogleMap? = null

    /** Whether Google Play services can't draw the map, for now at least. */
    var unavailable = false

    private val waiting = ArrayDeque<(GoogleMap, MapSize) -> Unit>()

    /** Goes to a `camera`, at once: it's where the map is, not a trip there. */
    fun show(camera: MapCamera) {
        waiting += { map, _ -> map.go(camera, smooth = false) }
        run()
    }

    /** Puts `{ latitude, longitude, zoom }` in the middle, at the zoom it has without one. */
    fun moveCamera(params: ReadableMap?, callback: Callback?) {
        val fields = params?.asHashMap()
        if (mapPoint(fields) == null) {
            callback?.invoke(LynxUIMethodConstants.PARAM_INVALID, "moveCamera needs a latitude and a longitude.")
            return
        }
        answering(callback) { map, _ ->
            mapCamera(fields, map.cameraPosition.zoom.toDouble())?.let { map.go(it, isSmooth(fields)) }
        }
    }

    /** Shows all of `coordinates`, `padding` from the map's edges. */
    fun fitCoordinates(params: ReadableMap?, callback: Callback?) {
        val fields = params?.asHashMap()
        val points = mapPoints(fields?.get("coordinates"))
        if (points.isEmpty()) {
            callback?.invoke(LynxUIMethodConstants.PARAM_INVALID, "fitCoordinates needs coordinates to show.")
            return
        }
        answering(callback) { map, size ->
            cameraFitting(points, size.width, size.height, mapPadding(fields?.get("padding")))
                ?.let { map.go(it, isSmooth(fields)) }
        }
    }

    /** Makes the moves that waited, and says whether the map is ready for them. */
    fun run(): Boolean {
        val map = map ?: return false
        val size = size() ?: return false
        while (waiting.isNotEmpty()) waiting.removeFirst()(map, size)
        return true
    }

    /** The map is gone, and nothing goes anywhere anymore. */
    fun stop() {
        map = null
        waiting.clear()
    }

    /** Answers a method's [callback] now: what comes of it is `cameraidle`'s to say. */
    private fun answering(callback: Callback?, move: (GoogleMap, MapSize) -> Unit) {
        if (unavailable && map == null) {
            callback?.invoke(LynxUIMethodConstants.INVALID_STATE_ERROR, NO_PLAY_SERVICES)
            return
        }
        waiting += move
        run()
        callback?.invoke(LynxUIMethodConstants.SUCCESS)
    }

    private fun isSmooth(fields: Map<String, Any?>?) = fields?.get("smooth") == true

    private fun GoogleMap.go(camera: MapCamera, smooth: Boolean) {
        val update = CameraUpdateFactory.newCameraPosition(camera.position())
        if (smooth) animateCamera(update) else moveCamera(update)
    }
}

/** A map's size in dp, as the app's lengths are. */
internal data class MapSize(val width: Double, val height: Double)

internal const val NO_PLAY_SERVICES =
    "Google Play services, which draws the map, is missing or out of date on this phone."

internal fun MapCamera.position() =
    CameraPosition(center.latLng(), zoom.toFloat(), 0f, 0f)
