package dev.angularlynx.shell

import com.google.android.gms.maps.model.CameraPosition
import com.google.android.gms.maps.model.LatLng
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.tasm.behavior.LynxUIMethodConstants.INVALID_STATE_ERROR
import com.lynx.tasm.behavior.LynxUIMethodConstants.PARAM_INVALID
import com.lynx.tasm.behavior.LynxUIMethodConstants.SUCCESS
import com.lynx.tasm.behavior.utils.LynxUIMethodsCache
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * That the element's methods, and its `camera`, move Google's map: from what
 * Lynx calls them with, through Google's own library, to the interface Google
 * Play services is behind on a phone ([PlayServices]). CI's emulator can't
 * show it, since its map never says it went anywhere.
 */
class MapMovesTest {
    private val google = PlayServices()
    private var size: MapSize? = MapSize(288.0, 240.0)
    private val moves = MapMoves { size }
    private val answers = mutableListOf<Any?>()
    private val callback = Callback { answer -> answers += answer.first() }

    private val london = JavaOnlyMap().apply {
        putDouble("latitude", 51.53)
        putDouble("longitude", -0.12)
    }
    private val paris = JavaOnlyMap().apply {
        putDouble("latitude", 48.87)
        putDouble("longitude", 2.33)
    }

    private fun params(from: JavaOnlyMap = JavaOnlyMap(), vararg more: Pair<String, Any?>) =
        JavaOnlyMap().apply {
            putAll(from)
            putAll(more.toMap())
        }

    private fun both(vararg more: Pair<String, Any?>) =
        params(JavaOnlyMap(), "coordinates" to JavaOnlyArray.of(london, paris), *more)

    private fun at(latitude: Double, longitude: Double, zoom: Float) =
        CameraPosition(LatLng(latitude, longitude), zoom, 0f, 0f)

    /** Lynx looks them up by name as the app runs, and calls no other form. */
    @Test
    fun lynxFindsBothMethods() {
        val found = LynxUIMethodsCache.getNativeMethodsForLynxUIClass(MapUI::class.java)
        for (name in listOf("moveCamera", "fitCoordinates")) {
            assertEquals(
                listOf(ReadableMap::class.java, Callback::class.java),
                found[name]?.parameterTypes?.toList(),
            )
        }
    }

    @Test
    fun fitCoordinatesShowsEveryPlace() {
        moves.map = google.map
        moves.fitCoordinates(both("padding" to 48, "smooth" to true), callback)
        val (to, smooth) = google.moves.single()
        assertEquals(50.22, to.target.latitude, 0.01)
        assertEquals(1.105, to.target.longitude, 0.01)
        assertEquals(true, smooth)
        assertEquals(listOf(SUCCESS), answers)
        // The same places need the map to be further away with more around them.
        moves.fitCoordinates(both("padding" to 96), callback)
        assertEquals(false, google.moves.last().smooth)
        assertEquals(true, google.moves.last().to.zoom < to.zoom)
    }

    @Test
    fun moveCameraKeepsTheZoomWithoutOne() {
        moves.map = google.map
        moves.moveCamera(params(paris), callback)
        moves.moveCamera(params(london, "zoom" to 10, "smooth" to true), callback)
        assertEquals(
            listOf(
                Moved(at(48.87, 2.33, 12f), smooth = false),
                Moved(at(51.53, -0.12, 10f), smooth = true),
            ),
            google.moves,
        )
        assertEquals(listOf(SUCCESS, SUCCESS), answers)
    }

    @Test
    fun waitsForGooglesMapAndForItsSize() {
        size = null
        moves.show(MapCamera(MapPoint(51.53, -0.12), 12.0))
        moves.fitCoordinates(both(), callback)
        assertEquals(false, moves.run())
        moves.map = google.map
        assertEquals(false, moves.run())
        assertEquals(emptyList<Moved>(), google.moves)
        size = MapSize(288.0, 240.0)
        assertEquals(true, moves.run())
        assertEquals(at(51.53, -0.12, 12f), google.moves.first().to)
        assertEquals(50.22, google.moves.last().to.target.latitude, 0.01)
        // Each once.
        moves.run()
        assertEquals(2, google.moves.size)
    }

    @Test
    fun refusesWhatIsNoPlace() {
        moves.map = google.map
        moves.moveCamera(null, callback)
        moves.moveCamera(params(JavaOnlyMap(), "latitude" to 51.53), callback)
        moves.fitCoordinates(null, callback)
        moves.fitCoordinates(params(JavaOnlyMap(), "coordinates" to JavaOnlyArray()), callback)
        assertEquals(List(4) { PARAM_INVALID }, answers)
        assertEquals(emptyList<Moved>(), google.moves)
    }

    @Test
    fun saysThatPlayServicesCannotDrawTheMap() {
        moves.unavailable = true
        moves.moveCamera(params(paris), callback)
        moves.fitCoordinates(both(), callback)
        assertEquals(listOf(INVALID_STATE_ERROR, INVALID_STATE_ERROR), answers)
        // The person updated Play services, and the map came after all.
        moves.map = google.map
        moves.moveCamera(params(paris), callback)
        assertEquals(SUCCESS, answers.last())
        assertEquals(1, google.moves.size)
    }

    @Test
    fun goesNowhereOnceTheMapIsGone() {
        moves.map = google.map
        size = null
        moves.moveCamera(params(paris), callback)
        moves.stop()
        size = MapSize(288.0, 240.0)
        assertEquals(false, moves.run())
        moves.map = google.map
        moves.run()
        assertEquals(emptyList<Moved>(), google.moves)
    }
}
