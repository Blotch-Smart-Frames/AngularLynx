import Foundation

// What MapView reads from the app's attributes and method calls, and the sum
// that fits places on the map. Android's MapData.kt is the same, so both
// platforms draw the same places at the same size, and its JVM tests check
// the sums.
//
// A list of places often comes from a server. A place that isn't one (no
// number, or off the globe) is left out rather than drawn somewhere else.

/// A place on the globe, in degrees.
struct MapPoint: Equatable {
  let latitude: Double
  let longitude: Double

  init(latitude: Double, longitude: Double) {
    self.latitude = latitude
    self.longitude = longitude
  }

  init?(_ value: Any?) {
    guard let fields = value as? [String: Any],
      let latitude = MapData.number(fields["latitude"]), (-90...90).contains(latitude),
      let longitude = MapData.number(fields["longitude"]), (-180...180).contains(longitude)
    else { return nil }
    self.init(latitude: latitude, longitude: longitude)
  }
}

/// What the map shows: the place in its middle, and how close. At zoom 0 the
/// world is 256 points wide, and each step doubles it, as Google's maps count.
struct MapCamera: Equatable {
  let center: MapPoint
  let zoom: Double

  init(center: MapPoint, zoom: Double) {
    self.center = center
    self.zoom = min(max(zoom, MapData.zooms.lowerBound), MapData.zooms.upperBound)
  }

  /// `zoom` is for a value without one, which has no camera otherwise.
  init?(_ value: Any?, zoom: Double? = nil) {
    guard let center = MapPoint(value),
      let closeness = MapData.number((value as? [String: Any])?["zoom"]) ?? zoom
    else { return nil }
    self.init(center: center, zoom: closeness)
  }

  /// The whole world, where a map without a `camera` starts.
  static let world = MapCamera(center: MapPoint(latitude: 0, longitude: 0), zoom: 0)

  /// The camera that shows every one of `points` in a map of this size, at
  /// least `padding` from its edges, all in points, or nil with none to show.
  ///
  /// Google's `newLatLngBounds` and MapKit's `setVisibleMapRect` would each do
  /// this their own way: how close one place gets, and which way round the
  /// globe two places on either side of the 180th meridian go, would differ.
  init?(fitting points: [MapPoint], width: Double, height: Double, padding: Double) {
    // Across the map, from 0 to 1, the places leave a widest gap. They span
    // what's left, which crosses the 180th meridian if that's the short way.
    let across = points.map { ($0.longitude + 180) / 360 }.sorted()
    let down = points.map(MapData.down)
    guard var start = across.first, let end = across.last,
      let top = down.min(), let bottom = down.max()
    else { return nil }
    var spanAcross = end - start
    for (before, after) in zip(across, across.dropFirst()) where 1 - (after - before) < spanAcross {
      spanAcross = 1 - (after - before)
      start = after
    }
    let zoom = min(
      log2(max(width - 2 * padding, 1) / (MapData.worldSize * spanAcross)),
      log2(max(height - 2 * padding, 1) / (MapData.worldSize * (bottom - top))),
      MapData.closestFit)
    let middle = (start + spanAcross / 2).truncatingRemainder(dividingBy: 1)
    self.init(
      center: MapPoint(
        latitude: MapData.latitude((top + bottom) / 2), longitude: middle * 360 - 180),
      zoom: zoom)
  }
}

struct MapMarker: Equatable {
  let id: String
  let at: MapPoint
  let title: String?
}

/// `color` is CSS's, which Lynx reads, and `width` is in points.
struct MapLine: Equatable {
  let points: [MapPoint]
  let color: String?
  let width: Double
}

enum MapData {
  static let zooms = 0.0...22.0

  /// The closest `fitCoordinates` goes. One place, or a few in one spot, would
  /// otherwise fill the map with a doorstep.
  static let closestFit = 16.0

  /// The world's width in points at zoom 0.
  static let worldSize = 256.0

  private static let lineWidth = 4.0
  private static let lineWidths = 0.5...64.0

  /// How far from the equator a square map of the world reaches.
  private static let edgeLatitude = 85.05112877980659

  /// A finite number. MapKit ends the app over a region that has none. `true`
  /// isn't one, though Foundation holds it as an NSNumber.
  static func number(_ value: Any?) -> Double? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID()
    else { return nil }
    return number.doubleValue.isFinite ? number.doubleValue : nil
  }

  /// `fitCoordinates`' `padding`: none for what isn't a length.
  static func padding(_ value: Any?) -> Double {
    max(number(value) ?? 0, 0)
  }

  static func points(_ value: Any?) -> [MapPoint] {
    (value as? [Any] ?? []).compactMap(MapPoint.init)
  }

  /// The last marker with an id wins, since a tap can only name one.
  static func markers(_ value: Any?) -> [String: MapMarker] {
    var markers = [String: MapMarker]()
    for entry in value as? [Any] ?? [] {
      guard let fields = entry as? [String: Any], let id = fields["id"] as? String,
        let at = MapPoint(fields)
      else { continue }
      let title = (fields["title"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      markers[id] = MapMarker(id: id, at: at, title: title)
    }
    return markers
  }

  static func lines(_ value: Any?) -> [MapLine] {
    (value as? [Any] ?? []).compactMap { entry in
      guard let fields = entry as? [String: Any] else { return nil }
      let points = points(fields["coordinates"])
      guard points.count > 1 else { return nil }
      let width = number(fields["width"]) ?? lineWidth
      return MapLine(
        points: points, color: fields["color"] as? String,
        width: min(max(width, lineWidths.lowerBound), lineWidths.upperBound))
    }
  }

  /// How far down a square map of the world a place is, from 0 to 1.
  static func down(_ point: MapPoint) -> Double {
    let latitude = min(max(point.latitude, -edgeLatitude), edgeLatitude)
    let sine = sin(latitude * .pi / 180)
    return 0.5 - log((1 + sine) / (1 - sine)) / (4 * .pi)
  }

  /// The latitude `down` the map: the other way round.
  static func latitude(_ down: Double) -> Double {
    asin(tanh((0.5 - down) * 2 * .pi)) * 180 / .pi
  }
}
