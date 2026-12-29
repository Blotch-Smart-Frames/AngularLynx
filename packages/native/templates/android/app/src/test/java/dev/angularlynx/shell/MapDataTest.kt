package dev.angularlynx.shell

import kotlin.math.log2
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What [MapUI] makes of the app's attributes, which may hold a server's data,
 * and where [cameraFitting] puts the map. iOS's MapData.swift does the same.
 */
class MapDataTest {
    private fun place(latitude: Any?, longitude: Any?, vararg more: Pair<String, Any?>) =
        mapOf("latitude" to latitude, "longitude" to longitude, *more)

    private fun assertCamera(latitude: Double, longitude: Double, zoom: Double, camera: MapCamera?) {
        assertEquals("latitude", latitude, camera!!.center.latitude, 0.0001)
        assertEquals("longitude", longitude, camera.center.longitude, 0.0001)
        assertEquals("zoom", zoom, camera.zoom, 0.0001)
    }

    @Test
    fun readsAPlace() {
        assertEquals(MapPoint(51.5, -0.12), mapPoint(place(51.5, -0.12)))
        // The bridge sends a whole number as an Int.
        assertEquals(MapPoint(-90.0, 180.0), mapPoint(place(-90, 180)))
    }

    @Test
    fun leavesOutWhatIsNoPlace() {
        val none = listOf(
            null, "51.5,-0.12", listOf(51.5, -0.12), emptyMap<String, Any>(),
            place(51.5, null), place("51.5", "-0.12"), place(Double.NaN, 0.0),
            place(0.0, Double.POSITIVE_INFINITY), place(90.1, 0.0), place(0.0, -180.1),
        )
        for (value in none) assertNull("$value", mapPoint(value))
        assertEquals(listOf(MapPoint(1.0, 2.0)), mapPoints(none + place(1, 2)))
        assertEquals(emptyList<MapPoint>(), mapPoints(place(1, 2)))
    }

    @Test
    fun readsACamera() {
        val center = MapPoint(1.0, 2.0)
        assertEquals(MapCamera(center, 12.5), mapCamera(place(1, 2, "zoom" to 12.5)))
        // An attribute without a zoom is no camera. A method's keeps the map's.
        assertNull(mapCamera(place(1, 2)))
        assertEquals(MapCamera(center, 7.0), mapCamera(place(1, 2), zoom = 7.0))
        assertEquals(MapCamera(center, 7.0), mapCamera(place(1, 2, "zoom" to "3"), zoom = 7.0))
        assertNull(mapCamera(place(91, 2, "zoom" to 3), zoom = 7.0))
    }

    @Test
    fun keepsTheZoomWithinWhatAMapHas() {
        assertEquals(22.0, mapCamera(place(1, 2, "zoom" to 99))!!.zoom, 0.0)
        assertEquals(0.0, mapCamera(place(1, 2, "zoom" to -1))!!.zoom, 0.0)
    }

    @Test
    fun readsMarkersByTheirIds() {
        val markers = mapMarkers(
            listOf(
                place(1, 2, "id" to "a", "title" to "First"),
                place(1, 2, "id" to "b", "title" to ""),
                place(3, 4, "id" to "a", "title" to "Last"),
                place(1, 2),
                place(1, 2, "id" to 5),
                place(99, 2, "id" to "c"),
                "d",
            ),
        )
        assertEquals(
            mapOf(
                "a" to MapMarker("a", MapPoint(3.0, 4.0), "Last"),
                "b" to MapMarker("b", MapPoint(1.0, 2.0), null),
            ),
            markers,
        )
        assertEquals(emptyMap<String, MapMarker>(), mapMarkers(null))
    }

    @Test
    fun readsLines() {
        val ends = listOf(place(1, 2), place(3, 4))
        val points = listOf(MapPoint(1.0, 2.0), MapPoint(3.0, 4.0))
        val lines = mapLines(
            listOf(
                mapOf("coordinates" to ends),
                mapOf("coordinates" to ends + place(99, 0), "color" to "red", "width" to 2),
                mapOf("coordinates" to ends, "width" to 1000),
                mapOf("coordinates" to ends, "width" to -1),
                // Neither joins two places.
                mapOf("coordinates" to listOf(place(1, 2), place(99, 0))),
                mapOf("color" to "red"),
                "line",
            ),
        )
        assertEquals(
            listOf(
                MapLine(points, null, 4.0),
                MapLine(points, "red", 2.0),
                MapLine(points, null, 64.0),
                MapLine(points, null, 0.5),
            ),
            lines,
        )
        assertEquals(emptyList<MapLine>(), mapLines(null))
    }

    @Test
    fun fitsPlacesSideBySide() {
        // 90 degrees is a quarter of the world: 256 dp at zoom 2.
        val across = listOf(MapPoint(0.0, -45.0), MapPoint(0.0, 45.0))
        assertCamera(0.0, 0.0, 2.0, cameraFitting(across, 256.0, 1000.0, 0.0))
        // The padding comes off both sides.
        assertCamera(0.0, 0.0, 1.0, cameraFitting(across, 256.0, 1000.0, 64.0))
    }

    @Test
    fun fitsPlacesOneAboveTheOther() {
        // The map reaches 85.05 degrees each way, so the equator to there is
        // half its height. The middle on the map isn't the middle in degrees.
        val down = listOf(MapPoint(0.0, 10.0), MapPoint(90.0, 10.0))
        assertCamera(66.51326, 10.0, 1.0, cameraFitting(down, 1000.0, 256.0, 0.0))
    }

    @Test
    fun fitsTheSideThatNeedsMoreRoom() {
        val places = listOf(MapPoint(0.0, 0.0), MapPoint(66.51326, 45.0))
        // A quarter of the world down, and an eighth across.
        assertCamera(40.97990, 22.5, 2.0, cameraFitting(places, 256.0, 256.0, 0.0))
        assertCamera(40.97990, 22.5, 1.0, cameraFitting(places, 64.0, 256.0, 0.0))
    }

    @Test
    fun goesTheShortWayRoundTheGlobe() {
        // Fiji and Samoa, on either side of the 180th meridian.
        val places = listOf(MapPoint(0.0, 170.0), MapPoint(0.0, -170.0))
        val camera = cameraFitting(places, 256.0, 256.0, 0.0)!!
        assertEquals(180.0, kotlin.math.abs(camera.center.longitude), 0.0001)
        assertEquals(log2(360.0 / 20), camera.zoom, 0.0001)
        // With a third between them and the gap, it's still the short way.
        assertCamera(
            0.0, -175.0, log2(360.0 / 30),
            cameraFitting(places + MapPoint(0.0, -160.0), 256.0, 256.0, 0.0),
        )
    }

    @Test
    fun stopsShortOfOneDoorstep() {
        val place = MapPoint(51.5, -0.12)
        assertCamera(51.5, -0.12, 16.0, cameraFitting(listOf(place), 256.0, 256.0, 0.0))
        assertCamera(51.5, -0.12, 16.0, cameraFitting(listOf(place, place), 256.0, 256.0, 0.0))
    }

    @Test
    fun fitsInAMapSmallerThanItsPadding() {
        val places = listOf(MapPoint(0.0, -45.0), MapPoint(0.0, 45.0))
        val camera = cameraFitting(places, 100.0, 100.0, 200.0)
        assertTrue(camera!!.zoom.isFinite())
        assertCamera(0.0, 0.0, 0.0, camera)
    }

    @Test
    fun readsAPadding() {
        assertEquals(24.0, mapPadding(24), 0.0)
        for (value in listOf(null, "24", -1, Double.NaN, Double.POSITIVE_INFINITY, true)) {
            assertEquals("$value", 0.0, mapPadding(value), 0.0)
        }
    }

    @Test
    fun fitsNothingWithNoPlaces() {
        assertNull(cameraFitting(emptyList(), 256.0, 256.0, 0.0))
    }
}
