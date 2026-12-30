// angular-lynx:map-location
import CoreLocation
// /angular-lynx:map-location
import Lynx
import MapKit
import UIKit

/// `<map-view>`: Apple's map (MapKit), which iOS has in place of the Google
/// one MapUI.kt shows on Android. Both take the same attributes and methods,
/// and send the same events, so what the two companies' maps do on their own
/// that the other doesn't is off here: turning and tilting.
///
/// - `camera`: `{ latitude, longitude, zoom }`, where the map is.
/// - `markers`: `{ id, latitude, longitude, title }` each, and `lines`:
///   `{ coordinates, color, width }` each.
/// - `show-location`: the blue dot, if the person has allowed it. This never
///   asks: LynxGeolocation does.
/// - `color-scheme`: `light` or `dark`. The app's own without it.
/// - `enable-gestures`: whether a finger moves the map.
///
/// It sends `markertap`, `maptap` and `cameraidle`, and answers `moveCamera`
/// and `fitCoordinates`. The runtime's element-events.ts has their details.
/// Android's `error` never comes: MapKit is part of iOS.
///
/// MapKit places its camera only in a map with a size, so what the app asks
/// for before Lynx lays the element out waits (`whenReady`).
///
/// The generator keeps this file only in an app whose angular.json sets
/// `map`. XElementRegistry registers it by its Objective-C name only when it's
/// there, hence the `@objc` name.
@objc(AngularLynxMapView)
final class MapView: LynxUI<MKMapView>, MKMapViewDelegate, UIGestureRecognizerDelegate {
  /// What to do to the map once it has a size.
  private var waiting: [(MKMapView) -> Void] = []

  private var camera: MapCamera?
  /// The last `cameraidle`, and the camera in it.
  private var idleDetail: NSDictionary?
  private var idleCamera: MapCamera?

  private var markers: [String: MapMarker] = [:]
  private var pins: [String: MapPin] = [:]
  private var lines: [MapLine] = []
  private var paths: [MapPath] = []

  /// The attributes, as Lynx finds a Swift element's: an Objective-C one
  /// declares them with LYNX_PROP_SETTER.
  @objc static func propSetterLookUp() -> [[String]] {
    [
      ["camera", NSStringFromSelector(#selector(setCamera(_:requestReset:)))],
      ["markers", NSStringFromSelector(#selector(setMarkers(_:requestReset:)))],
      ["lines", NSStringFromSelector(#selector(setLines(_:requestReset:)))],
      ["color-scheme", NSStringFromSelector(#selector(setColorScheme(_:requestReset:)))],
      ["enable-gestures", NSStringFromSelector(#selector(setEnableGestures(_:requestReset:)))],
      // angular-lynx:map-location
      ["show-location", NSStringFromSelector(#selector(setShowLocation(_:requestReset:)))],
      // /angular-lynx:map-location
    ]
  }

  override func createView() -> MKMapView? {
    let map = MKMapView()
    map.isRotateEnabled = false
    map.isPitchEnabled = false
    map.showsCompass = false
    map.delegate = self
    // MapKit has no event for a tap on the map itself. A double tap zooms, so
    // a tap waits to see that it isn't the first half of one.
    let doubleTap = UITapGestureRecognizer()
    doubleTap.numberOfTapsRequired = 2
    let tap = UITapGestureRecognizer(target: self, action: #selector(mapTapped(_:)))
    tap.require(toFail: doubleTap)
    for recognizer in [doubleTap, tap] {
      recognizer.delegate = self
      recognizer.cancelsTouchesInView = false
      map.addGestureRecognizer(recognizer)
    }
    // Not whenReady, which reads the view this makes.
    waiting = [{ [weak self] in self?.go(to: self?.camera ?? .world, on: $0, animated: false) }]
    return map
  }

  // Lynx passes each value as it is (an `id`), and `NSNull` with
  // `requestReset` when the attribute is removed.

  @objc func setCamera(_ value: Any?, requestReset: Bool) {
    // The same place again, as a component that makes its camera anew on each
    // check gives, leaves the map where the person has moved it.
    guard let next = MapCamera(value), next != camera else { return }
    camera = next
    // Nor does an app that keeps what `cameraidle` told it: the map is there,
    // or its next one would be on its way when this arrives.
    guard next != idleCamera else { return }
    whenReady { [weak self] in self?.go(to: next, on: $0, animated: false) }
  }

  @objc func setMarkers(_ value: Any?, requestReset: Bool) {
    markers = MapData.markers(value)
  }

  @objc func setLines(_ value: Any?, requestReset: Bool) {
    lines = MapData.lines(value)
  }

  @objc func setColorScheme(_ value: Any?, requestReset: Bool) {
    // Unspecified follows the window, which LynxViewController gives the
    // app's own choice (`LynxTheme.setColorScheme()`).
    switch value as? String {
    case "light": view().overrideUserInterfaceStyle = .light
    case "dark": view().overrideUserInterfaceStyle = .dark
    default: view().overrideUserInterfaceStyle = .unspecified
    }
  }

  @objc func setEnableGestures(_ value: Any?, requestReset: Bool) {
    let enabled = requestReset || (value as? NSNumber)?.boolValue != false
    view().isScrollEnabled = enabled
    view().isZoomEnabled = enabled
  }

  // angular-lynx:map-location
  private var showLocation = false
  /// Made with the first `show-location`, to hear the person's answer to the
  /// prompt LynxGeolocation shows.
  private var permission: CLLocationManager?

  @objc func setShowLocation(_ value: Any?, requestReset: Bool) {
    showLocation = !requestReset && (value as? NSNumber)?.boolValue == true
    if showLocation && permission == nil {
      permission = CLLocationManager()
      permission?.delegate = self
    }
    updateLocation()
  }

  /// MapKit is only told to show the location once the person has allowed it,
  /// so it never has a reason to ask.
  private func updateLocation() {
    switch permission?.authorizationStatus {
    case .authorizedWhenInUse, .authorizedAlways: view().showsUserLocation = showLocation
    default: view().showsUserLocation = false
    }
  }
  // /angular-lynx:map-location

  override func propsDidUpdate() {
    super.propsDidUpdate()
    updateMarkers()
    updateLines()
  }

  override func frameDidChange() {
    super.frameDidChange()
    runWaiting()
  }

  private func updateMarkers() {
    // One whose title changed goes too: MapKit reads a marker's title once.
    for (id, pin) in pins where markers[id] == nil || markers[id]?.title != pin.title {
      view().removeAnnotation(pin)
      pins[id] = nil
    }
    for (id, marker) in markers {
      if let pin = pins[id] {
        if pin.at != marker.at { pin.at = marker.at }
      } else {
        let pin = MapPin(marker)
        pins[id] = pin
        view().addAnnotation(pin)
      }
    }
  }

  private func updateLines() {
    guard lines != paths.compactMap(\.line) else { return }
    view().removeOverlays(paths)
    paths = lines.map { line in
      let path = MapPath(coordinates: line.points.map(\.coordinate), count: line.points.count)
      path.line = line
      return path
    }
    view().addOverlays(paths, level: .aboveRoads)
  }

  // Lynx finds an element's methods by the names that class methods starting
  // with `__lynx_ui_method_config__` return: Objective-C's LYNX_UI_METHOD
  // writes one beside each method.
  @objc(__lynx_ui_method_config__moveCamera)
  static func moveCameraName() -> String { "moveCamera" }

  @objc(__lynx_ui_method_config__fitCoordinates)
  static func fitCoordinatesName() -> String { "fitCoordinates" }

  /// Puts `{ latitude, longitude, zoom }` in the middle, at the zoom it has
  /// without one.
  @objc func moveCamera(_ params: [String: Any]?, withResult callback: LynxUIMethodCallbackBlock?) {
    guard MapPoint(params) != nil else {
      callback?(
        Int32(kUIMethodParamInvalid.rawValue), "moveCamera needs a latitude and a longitude.")
      return
    }
    whenReady { [weak self] map in
      guard let self, let camera = MapCamera(params, zoom: self.zoom(of: map)) else { return }
      self.go(to: camera, on: map, animated: params?["smooth"] as? Bool == true)
    }
    callback?(Int32(kUIMethodSuccess.rawValue), nil)
  }

  /// Shows all of `coordinates`, `padding` from the map's edges.
  @objc func fitCoordinates(
    _ params: [String: Any]?, withResult callback: LynxUIMethodCallbackBlock?
  ) {
    let points = MapData.points(params?["coordinates"])
    guard !points.isEmpty else {
      callback?(
        Int32(kUIMethodParamInvalid.rawValue), "fitCoordinates needs coordinates to show.")
      return
    }
    whenReady { [weak self] map in
      let camera = MapCamera(
        fitting: points, width: map.bounds.width, height: map.bounds.height,
        padding: MapData.padding(params?["padding"]))
      guard let self, let camera else { return }
      self.go(to: camera, on: map, animated: params?["smooth"] as? Bool == true)
    }
    callback?(Int32(kUIMethodSuccess.rawValue), nil)
  }

  private func whenReady(_ action: @escaping (MKMapView) -> Void) {
    waiting.append(action)
    runWaiting()
  }

  private func runWaiting() {
    let map = view()
    guard !map.bounds.isEmpty else { return }
    while !waiting.isEmpty { waiting.removeFirst()(map) }
    // The first one, if MapKit was there already and has nothing to say.
    if idleDetail == nil { sendCamera(map) }
  }

  /// The world is as many map points wide, whatever the zoom, and 256 points
  /// at zoom 0.
  private static let mapPointsPerPointAtZero = MKMapSize.world.width / MapData.worldSize

  /// Through a rectangle rather than `setRegion`, which ends the app with an
  /// exception over a span wider than the world, or one that's no number.
  private func go(to camera: MapCamera, on map: MKMapView, animated: Bool) {
    let mapPoints = Self.mapPointsPerPointAtZero / pow(2, camera.zoom)
    let size = MKMapSize(
      width: map.bounds.width * mapPoints, height: map.bounds.height * mapPoints)
    let center = MKMapPoint(camera.center.coordinate)
    let origin = MKMapPoint(x: center.x - size.width / 2, y: center.y - size.height / 2)
    map.setVisibleMapRect(MKMapRect(origin: origin, size: size), animated: animated)
  }

  private func zoom(of map: MKMapView) -> Double {
    log2(Self.mapPointsPerPointAtZero * map.bounds.width / map.visibleMapRect.width)
  }

  func mapView(_ map: MKMapView, regionDidChangeAnimated animated: Bool) {
    // MapKit calls it for a map it hasn't been told where to show, too.
    if waiting.isEmpty && !map.bounds.isEmpty { sendCamera(map) }
  }

  private func sendCamera(_ map: MKMapView) {
    let center = map.centerCoordinate
    // Digits past these are noise from MapKit's own sums.
    let zoom = (zoom(of: map) * 10_000).rounded() / 10_000
    let detail: NSDictionary = [
      "latitude": center.latitude,
      "longitude": center.longitude,
      "zoom": zoom,
      "bounds": Self.bounds(of: map.visibleMapRect),
    ]
    guard detail != idleDetail else { return }
    idleDetail = detail
    idleCamera = MapCamera(
      center: MapPoint(latitude: center.latitude, longitude: center.longitude), zoom: zoom)
    send("cameraidle", detail)
  }

  /// The edges in degrees. A map can show past the 180th meridian, where
  /// `west` is greater than `east`, and past the poles, where there's nothing.
  private static func bounds(of rect: MKMapRect) -> [String: Double] {
    let world = MKMapSize.world
    func longitude(_ x: Double) -> Double {
      let turns = x / world.width
      return (turns - turns.rounded(.down)) * 360 - 180
    }
    let whole = rect.width >= world.width
    return [
      "north": MapData.latitude(max(rect.minY / world.height, 0)),
      "east": whole ? 180 : longitude(rect.maxX),
      "south": MapData.latitude(min(rect.maxY / world.height, 1)),
      "west": whole ? -180 : longitude(rect.minX),
    ]
  }

  func mapView(_ map: MKMapView, viewFor annotation: MKAnnotation) -> MKAnnotationView? {
    // MapKit draws the person's location itself.
    guard annotation is MapPin else { return nil }
    let view =
      map.dequeueReusableAnnotationView(withIdentifier: "marker") as? MKMarkerAnnotationView
      ?? MKMarkerAnnotationView(annotation: annotation, reuseIdentifier: "marker")
    view.annotation = annotation
    // MapKit hides markers that are close together otherwise, which Google's
    // map doesn't.
    view.displayPriority = .required
    return view
  }

  /// A finger's tap, or VoiceOver's double tap: MapKit selects the marker for
  /// both.
  func mapView(_ map: MKMapView, didSelect view: MKAnnotationView) {
    guard let pin = view.annotation as? MapPin else { return }
    // MapKit says nothing about a tap on a marker that's selected already, so
    // none stays so.
    map.deselectAnnotation(pin, animated: false)
    send("markertap", ["id": pin.id])
  }

  func mapView(_ map: MKMapView, rendererFor overlay: MKOverlay) -> MKOverlayRenderer {
    guard let path = overlay as? MapPath, let line = path.line else {
      return MKOverlayRenderer(overlay: overlay)
    }
    let renderer = MKPolylineRenderer(polyline: path)
    renderer.strokeColor =
      line.color.flatMap(LynxColorUtils.convertNSString(toUIColor:)) ?? Self.lineColor
    renderer.lineWidth = line.width
    renderer.lineCap = .round
    renderer.lineJoin = .round
    return renderer
  }

  /// A line's color without one of its own, on both platforms: `#007aff`.
  private static let lineColor = UIColor(red: 0, green: 122 / 255, blue: 1, alpha: 1)

  @objc private func mapTapped(_ recognizer: UITapGestureRecognizer) {
    let map = view()
    let place = map.convert(recognizer.location(in: map), toCoordinateFrom: map)
    guard CLLocationCoordinate2DIsValid(place) else { return }
    send("maptap", ["latitude": place.latitude, "longitude": place.longitude])
  }

  /// A tap on a marker is `markertap`'s.
  func gestureRecognizer(
    _ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch
  ) -> Bool {
    var touched = touch.view
    while let view = touched, view !== recognizer.view {
      if view is MKAnnotationView { return false }
      touched = view.superview
    }
    return true
  }

  /// MapKit has recognizers of its own, for the double tap among others.
  func gestureRecognizer(
    _ recognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool {
    true
  }

  private func send(_ name: String, _ detail: NSDictionary) {
    context?.eventEmitter?.send(
      LynxDetailEvent(name: name, targetSign: sign, detail: detail as? [AnyHashable: Any]))
  }
}

// angular-lynx:map-location
extension MapView: CLLocationManagerDelegate {
  /// The person's answer, and each change of it in Settings.
  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    updateLocation()
  }
}

// /angular-lynx:map-location
/// A marker, as MapKit holds one. MapKit moves it as `coordinate` changes.
final class MapPin: NSObject, MKAnnotation {
  let id: String
  let title: String?
  @objc dynamic private(set) var coordinate: CLLocationCoordinate2D
  var at: MapPoint {
    didSet { coordinate = at.coordinate }
  }

  init(_ marker: MapMarker) {
    id = marker.id
    title = marker.title
    at = marker.at
    coordinate = marker.at.coordinate
  }
}

/// A line, as MapKit holds one, with what its renderer draws it in.
final class MapPath: MKPolyline {
  var line: MapLine?
}

extension MapPoint {
  fileprivate var coordinate: CLLocationCoordinate2D {
    CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
  }
}
