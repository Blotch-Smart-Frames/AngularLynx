package dev.angularlynx.shell

import kotlin.math.PI
import kotlin.math.asin
import kotlin.math.ln
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.tanh

// What MapUI reads from the app's attributes and method calls, and the sum
// that fits places on the map, apart from the view so JVM tests can check
// them. iOS's MapData.swift is the same, so both platforms draw the same
// places at the same size.
//
// A list of places often comes from a server. A place that isn't one (no
// number, or off the globe) is left out rather than drawn somewhere else.

/** A place on the globe, in degrees. */
internal data class MapPoint(val latitude: Double, val longitude: Double)

/**
 * What the map shows: the place in its middle, and how close. At zoom 0 the
 * world is 256 dp wide, and each step doubles it, as Google's maps count.
 */
internal data class MapCamera(val center: MapPoint, val zoom: Double)

internal data class MapMarker(val id: String, val at: MapPoint, val title: String?)

/** [color] is CSS's, which Lynx reads, and [width] is in dp. */
internal data class MapLine(val points: List<MapPoint>, val color: String?, val width: Double)

/** The whole world, where a map without a `camera` starts. */
internal val WORLD = MapCamera(MapPoint(0.0, 0.0), 0.0)

private val ZOOMS = 0.0..22.0

/**
 * The closest `fitCoordinates` goes. One place, or a few in one spot, would
 * otherwise fill the map with a doorstep.
 */
private const val CLOSEST_FIT = 16.0

private const val LINE_WIDTH = 4.0
private val LINE_WIDTHS = 0.5..64.0

/** The world's width in dp at zoom 0. */
private const val WORLD_SIZE = 256.0

/** How far from the equator a square map of the world reaches. */
private const val EDGE_LATITUDE = 85.05112877980659

private fun number(value: Any?): Double? =
    (value as? Number)?.toDouble()?.takeIf { it.isFinite() }

internal fun mapPoint(value: Any?): MapPoint? {
    val fields = value as? Map<*, *> ?: return null
    val latitude = number(fields["latitude"])?.takeIf { it in -90.0..90.0 } ?: return null
    val longitude = number(fields["longitude"])?.takeIf { it in -180.0..180.0 } ?: return null
    return MapPoint(latitude, longitude)
}

/** [zoom] is for a value without one, which has no camera otherwise. */
internal fun mapCamera(value: Any?, zoom: Double? = null): MapCamera? {
    val center = mapPoint(value) ?: return null
    val closeness = number((value as Map<*, *>)["zoom"]) ?: zoom ?: return null
    return MapCamera(center, closeness.coerceIn(ZOOMS))
}

/** `fitCoordinates`' `padding`: none for what isn't a length. */
internal fun mapPadding(value: Any?): Double = max(number(value) ?: 0.0, 0.0)

internal fun mapPoints(value: Any?): List<MapPoint> =
    (value as? List<*>).orEmpty().mapNotNull(::mapPoint)

/** The last marker with an id wins, since a tap can only name one. */
internal fun mapMarkers(value: Any?): Map<String, MapMarker> =
    (value as? List<*>).orEmpty().mapNotNull { entry ->
        val fields = entry as? Map<*, *> ?: return@mapNotNull null
        val id = fields["id"] as? String ?: return@mapNotNull null
        val at = mapPoint(fields) ?: return@mapNotNull null
        MapMarker(id, at, (fields["title"] as? String)?.takeIf { it.isNotEmpty() })
    }.associateBy { it.id }

internal fun mapLines(value: Any?): List<MapLine> =
    (value as? List<*>).orEmpty().mapNotNull { entry ->
        val fields = entry as? Map<*, *> ?: return@mapNotNull null
        val points = mapPoints(fields["coordinates"]).takeIf { it.size > 1 } ?: return@mapNotNull null
        MapLine(
            points,
            fields["color"] as? String,
            (number(fields["width"]) ?: LINE_WIDTH).coerceIn(LINE_WIDTHS),
        )
    }

/**
 * The camera that shows every one of [points] in a map of this size, at least
 * [padding] from its edges, all in dp, or null with none to show.
 *
 * Google's `newLatLngBounds` and MapKit's `setVisibleMapRect` would each do
 * this their own way: how close one place gets, and which way round the globe
 * two places on either side of the 180th meridian go, would differ.
 */
internal fun cameraFitting(
    points: List<MapPoint>,
    width: Double,
    height: Double,
    padding: Double,
): MapCamera? {
    if (points.isEmpty()) return null
    // Across the map, from 0 to 1, the places leave a widest gap. They span
    // what's left, which crosses the 180th meridian if that's the short way.
    val across = points.map { (it.longitude + 180) / 360 }.sorted()
    var start = across.first()
    var spanAcross = across.last() - start
    for (index in 1 until across.size) {
        val span = 1 - (across[index] - across[index - 1])
        if (span < spanAcross) {
            spanAcross = span
            start = across[index]
        }
    }
    val down = points.map(::down)
    val top = down.min()
    val spanDown = down.max() - top
    val zoom = minOf(
        log2(max(width - 2 * padding, 1.0) / (WORLD_SIZE * spanAcross)),
        log2(max(height - 2 * padding, 1.0) / (WORLD_SIZE * spanDown)),
        CLOSEST_FIT,
    )
    val middle = (start + spanAcross / 2) % 1.0
    return MapCamera(
        MapPoint(latitude(top + spanDown / 2), middle * 360 - 180),
        zoom.coerceIn(ZOOMS),
    )
}

/** How far down a square map of the world a place is, from 0 to 1. */
private fun down(point: MapPoint): Double {
    val sine = sin(point.latitude.coerceIn(-EDGE_LATITUDE, EDGE_LATITUDE) * PI / 180)
    return 0.5 - ln((1 + sine) / (1 - sine)) / (4 * PI)
}

/** The latitude [down] the map: the other way round. */
private fun latitude(down: Double): Double =
    asin(tanh((0.5 - down) * 2 * PI)) * 180 / PI
