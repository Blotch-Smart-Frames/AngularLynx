package dev.angularlynx.shell

import com.google.android.gms.dynamic.IObjectWrapper
import com.google.android.gms.dynamic.ObjectWrapper
import com.google.android.gms.maps.CameraUpdateFactory
import com.google.android.gms.maps.GoogleMap
import com.google.android.gms.maps.internal.ICameraUpdateFactoryDelegate
import com.google.android.gms.maps.internal.IGoogleMapDelegate
import com.google.android.gms.maps.model.CameraPosition
import com.google.android.gms.maps.model.LatLng
import com.google.android.gms.maps.model.MarkerOptions
import com.google.android.gms.maps.model.PolylineOptions
import java.lang.reflect.Method
import java.lang.reflect.Proxy

/** A marker on the map. [id] is its tag, which a tap is told by. */
internal data class Drawn(var id: String?, val title: String?, var at: LatLng)

/** A place the map was sent to, and whether it was to travel there. */
internal data class Moved(val to: CameraPosition, val smooth: Boolean)

/**
 * Google Play services' side of a map: what Google's library was told to draw
 * and hasn't been told to remove, and where it was told to go. Only the map's
 * interface has readable names, so a marker's and a line's calls are told
 * apart by what they take.
 */
internal class PlayServices {
    val markers = mutableListOf<Drawn>()
    val lines = mutableListOf<PolylineOptions>()

    /** Where the map is, and how it got to each place since it opened. */
    var camera = CameraPosition(LatLng(51.5, -0.12), 12f, 0f, 0f)
    val moves = mutableListOf<Moved>()

    /** How many markers and lines it has made, those since removed too. */
    var added = 0

    var makesMarkers = true

    val map = GoogleMap(
        standIn(IGoogleMapDelegate::class.java) { method, taken ->
            when (method.name) {
                "addMarker" -> if (makesMarkers) marker(method.returnType, taken as MarkerOptions) else null
                "addPolyline" -> line(method.returnType, taken as PolylineOptions)
                "getCameraPosition" -> camera
                "moveCamera", "animateCamera" -> {
                    camera = ObjectWrapper.unwrap(taken as IObjectWrapper) as CameraPosition
                    moves += Moved(camera, smooth = method.name == "animateCamera")
                    null
                }
                else -> error("Not expected: ${method.name}")
            }
        },
    )

    init {
        // Google's library gets the maker of its camera updates from Play
        // services too, as MapsInitializer runs. The function that takes it
        // has no readable name.
        val updates = ICameraUpdateFactoryDelegate::class.java
        CameraUpdateFactory::class.java.methods
            .single { it.parameterTypes.contentEquals(arrayOf(updates)) }
            .invoke(
                null,
                standIn(updates) { method, taken ->
                    if (method.name != "newCameraPosition") error("Not expected: ${method.name}")
                    ObjectWrapper.wrap(taken as CameraPosition)
                },
            )
    }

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
