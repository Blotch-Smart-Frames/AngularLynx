import CoreLocation
import Foundation
import Lynx

/// The native module behind the runtime's `LynxGeolocation`, which calls it
/// as `NativeModules.AngularLynxGeolocation` (from the background thread,
/// where NativeModules lives): where the phone is, once or as it moves,
/// while the app is in use, with Core Location.
///
/// Only an app whose angular.json sets `permissions.location` has this file.
/// App Store Connect flags an app whose code uses Core Location without
/// `NSLocationWhenInUseUsageDescription` (ITMS-90683), which the generator
/// writes only then, so it leaves the file out otherwise, and the shell
/// registers the class by its Objective-C name instead of naming it.
///
/// Every method calls back once, with its result or `{ error, message }`.
/// What the app didn't ask for at that moment arrives as the
/// `angularLynxGeolocation` global event, an object with a `type`: the
/// `state` changing, a watch's `position`s and a `watchStopped`, each with
/// the `watch` id its `startWatch` was given.
///
/// A CLLocationManager calls its delegate on the run loop of the thread it
/// was made on, so every manager is made on the main thread, and everything
/// here (the methods Lynx calls on its JavaScript thread and the delegate's
/// callbacks alike) runs there, and the state needs no lock. Only
/// `locationServicesEnabled()`, which iOS warns may block the main thread,
/// is read on another queue (see `withServices`).
@objc(AngularLynxGeolocationModule)
final class GeolocationModule: NSObject, LynxContextModule, CLLocationManagerDelegate {
  static var name: String { "AngularLynxGeolocation" }

  static var methodLookup: [String: String] {
    [
      "getState": NSStringFromSelector(#selector(getState(_:))),
      "requestPermission": NSStringFromSelector(#selector(requestPermission(_:))),
      "getCurrentPosition": NSStringFromSelector(#selector(getCurrentPosition(_:callback:))),
      "startWatch": NSStringFromSelector(#selector(startWatch(_:callback:))),
      "stopWatch": NSStringFromSelector(#selector(stopWatch(_:callback:))),
    ]
  }

  private static let eventName = "angularLynxGeolocation"

  /// A one-off request for the position: its own manager, so its accuracy
  /// doesn't change a watch's, the oldest fix that answers it, and the
  /// deadline that answers `timeout`.
  private final class Request {
    let manager: CLLocationManager
    let callback: LynxCallbackBlock
    let oldest: Date
    var deadline: DispatchWorkItem?

    init(manager: CLLocationManager, callback: @escaping LynxCallbackBlock, oldest: Date) {
      self.manager = manager
      self.callback = callback
      self.oldest = oldest
    }
  }

  /// A watch's manager, its distance filter, and the last fix it sent.
  private final class Watch {
    let manager: CLLocationManager
    let distance: CLLocationDistance
    var last: CLLocation?

    init(manager: CLLocationManager, distance: CLLocationDistance) {
      self.manager = manager
      self.distance = distance
    }
  }

  private weak var context: LynxContext?

  /// Where `withServices` reads whether Location is on (see there).
  private let servicesQueue = DispatchQueue(
    label: "dev.angularlynx.geolocation.services", qos: .userInitiated)

  /// Reads and asks for the app's authorization. Making it shows nothing:
  /// only `requestWhenInUseAuthorization()` shows iOS's prompt. Made on the
  /// main thread on first use, since it calls its delegate there.
  private var authorization: CLLocationManager?
  private var destroyed = false

  /// Calls that wait for the person to answer the prompt.
  private var permissionWaiters: [() -> Void] = []

  /// The one-off requests running, by their manager.
  private var requests: [ObjectIdentifier: Request] = [:]

  /// The watches running, by the id the runtime gave them, and each one's
  /// manager's id back to it.
  private var watches: [Int: Watch] = [:]
  private var watchIDs: [ObjectIdentifier: Int] = [:]

  /// The state the app last heard, so a `state` event goes out only when it
  /// changes.
  private var reportedState: String?

  override init() {
    super.init()
  }

  // Swift can't import an optional initializer as optional, so Lynx's
  // initWithParam: and initWithLynxContext:WithParam: are required here.
  init(param: Any) {
    super.init()
  }

  init(lynxContext context: LynxContext) {
    self.context = context
    super.init()
  }

  init(lynxContext context: LynxContext, withParam param: Any) {
    self.context = context
    super.init()
  }

  /// Stops every request and watch, since Core Location would otherwise keep
  /// finding the phone for a page that's gone. The calls still waiting
  /// aren't answered: there's no page left to answer.
  func destroy() {
    DispatchQueue.main.async {
      self.destroyed = true
      self.permissionWaiters.removeAll()
      for request in self.requests.values {
        request.deadline?.cancel()
        request.manager.stopUpdatingLocation()
        request.manager.delegate = nil
      }
      self.requests.removeAll()
      for watch in self.watches.values {
        watch.manager.stopUpdatingLocation()
        watch.manager.delegate = nil
      }
      self.watches.removeAll()
      self.watchIDs.removeAll()
      self.authorization?.delegate = nil
      self.authorization = nil
    }
  }

  // MARK: - Methods

  /// `{ state }`, without asking the person.
  @objc func getState(_ callback: @escaping LynxCallbackBlock) {
    withServices { on in
      callback(["state": self.state(servicesOn: on)])
    }
  }

  /// `{ state }` once the person has answered iOS's prompt, which this shows
  /// if they haven't been asked. With Location off for the whole phone it
  /// answers `off` at once: iOS shows no prompt then, and the authorization
  /// would never change.
  @objc func requestPermission(_ callback: @escaping LynxCallbackBlock) {
    withServices { on in
      guard on else {
        callback(["state": self.state(servicesOn: false)])
        return
      }
      self.whenAnswered {
        callback(["state": self.state(servicesOn: true)])
      }
    }
  }

  /// Finds the phone once: `options.accuracy` (`precise` or `approximate`),
  /// `options.timeout` in milliseconds, and `options.maximumAge`, the oldest
  /// position already known that answers at once. Calls back `{ position }`.
  @objc func getCurrentPosition(_ options: [String: Any]?, callback: @escaping LynxCallbackBlock)
  {
    let precise = (options?["accuracy"] as? String) != "approximate"
    let timeout = (options?["timeout"] as? NSNumber)?.doubleValue ?? 10_000
    let maximumAge = (options?["maximumAge"] as? NSNumber)?.doubleValue ?? 0
    whenPermitted(callback) {
      if maximumAge > 0, let known = self.authorization?.location,
        known.horizontalAccuracy >= 0,
        -known.timestamp.timeIntervalSinceNow * 1000 <= maximumAge
      {
        callback(["position": Self.position(known)])
        return
      }
      let manager = self.makeManager(precise: precise)
      // A fix from before the request, which Core Location hands over first
      // when it has one, answers only within maximumAge: 0, as the web's
      // default, asks for a fix found afresh.
      let request = Request(
        manager: manager, callback: callback,
        oldest: Date(timeIntervalSinceNow: -maximumAge / 1000))
      let key = ObjectIdentifier(manager)
      self.requests[key] = request
      // finish() does nothing for a request that has answered already.
      let deadline = DispatchWorkItem {
        self.finish(key, ["error": "timeout", "message": "No position came in time."])
      }
      request.deadline = deadline
      DispatchQueue.main.asyncAfter(deadline: .now() + timeout / 1000, execute: deadline)
      // Updates rather than requestLocation(), which answers once, possibly
      // with a fix older than maximumAge allows: finish() stops them at the
      // first fresh one.
      manager.startUpdatingLocation()
    }
  }

  /// Starts watch `options.watch`: a position each time the phone moves
  /// `options.distanceFilter` meters, at `options.accuracy`. Calls back `{}`
  /// once it's started; the positions arrive as `position` events.
  @objc func startWatch(_ options: [String: Any]?, callback: @escaping LynxCallbackBlock) {
    let id = (options?["watch"] as? NSNumber)?.intValue ?? 0
    let precise = (options?["accuracy"] as? String) != "approximate"
    let distance = (options?["distanceFilter"] as? NSNumber)?.doubleValue ?? 0
    whenPermitted(callback) {
      let manager = self.makeManager(precise: precise)
      // Every fix, filtered by distance from the last one sent in
      // didUpdateLocations: Core Location's own filter measures from the
      // last fix it delivered, which includes the ones the module dropped,
      // so the two together could withhold a move past the filter.
      manager.distanceFilter = kCLDistanceFilterNone
      // A watch runs while the app is in use only: the app has no
      // background location mode, so iOS pauses it in the background.
      manager.pausesLocationUpdatesAutomatically = false
      self.watches[id] = Watch(manager: manager, distance: distance)
      self.watchIDs[ObjectIdentifier(manager)] = id
      manager.startUpdatingLocation()
      callback([:])
    }
  }

  @objc func stopWatch(_ id: Double, callback: @escaping LynxCallbackBlock) {
    DispatchQueue.main.async {
      self.endWatch(Int(id))
      callback([:])
    }
  }

  // MARK: - CLLocationManagerDelegate

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    guard manager === authorization, !destroyed else { return }
    // It's called once as the manager is made, too, before anyone answered.
    if manager.authorizationStatus != .notDetermined {
      let waiting = permissionWaiters
      permissionWaiters.removeAll()
      waiting.forEach { $0() }
    }
    // The watches running now: one started after the services read below
    // began started with the newer answer, so this one mustn't end it.
    let running = Array(watches.keys)
    withServices { on in
      let state = self.state(servicesOn: on)
      // The watches can't go on once the app may not find the phone,
      // including when an Allow Once grant expires and iOS goes back to
      // not determined. The runtime asks again if the app starts another.
      if state == "denied" || state == "off" || state == "unknown" {
        for id in running where self.watches[id] != nil {
          self.endWatch(id)
          self.send([
            "type": "watchStopped", "watch": id, "error": state == "off" ? "off" : "denied",
            "message": Self.message(for: state),
          ])
        }
      }
      guard state != self.reportedState else { return }
      self.reportedState = state
      self.send(["type": "state", "state": state])
    }
  }

  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    let key = ObjectIdentifier(manager)
    // A location without a horizontal accuracy isn't valid.
    let valid = locations.filter { $0.horizontalAccuracy >= 0 }
    if let request = requests[key] {
      guard let fresh = valid.last(where: { $0.timestamp >= request.oldest }) else { return }
      finish(key, ["position": Self.position(fresh)])
    } else if let id = watchIDs[key], let watch = watches[id] {
      for location in valid {
        // The watch's distance filter, from the last fix sent, as on Android
        // and the web (Core Location's own is off: see startWatch).
        if watch.distance > 0, let last = watch.last,
          location.distance(from: last) < watch.distance
        {
          continue
        }
        watch.last = location
        send(["type": "position", "watch": id, "position": Self.position(location)])
      }
    }
  }

  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    let key = ObjectIdentifier(manager)
    let code = (error as? CLError)?.code
    if requests[key] != nil {
      // locationUnknown is for now: Core Location keeps trying until the
      // deadline.
      if code == .locationUnknown { return }
      if code == .denied {
        finish(key, ["error": "denied", "message": Self.message(for: "denied")])
      } else {
        finish(key, ["error": "failed", "message": "No position: \(error.localizedDescription)"])
      }
    } else if let id = watchIDs[key] {
      // locationUnknown is for now: Core Location keeps trying. A refusal
      // also changes the authorization, which ends every watch, so only
      // what's left ends this one.
      guard code != .locationUnknown, code != .denied else { return }
      endWatch(id)
      send([
        "type": "watchStopped", "watch": id, "error": "failed",
        "message": "The location failed: \(error.localizedDescription)",
      ])
    }
  }

  // MARK: - Helpers

  /// The runtime's name for the app's authorization, with Location turned
  /// off for the whole phone first: iOS then reports every app as denied.
  private func state(servicesOn: Bool) -> String {
    guard let manager = authorization else { return "unknown" }
    switch manager.authorizationStatus {
    case .notDetermined: return servicesOn ? "unknown" : "off"
    case .denied: return servicesOn ? "denied" : "off"
    case .restricted: return "denied"
    case .authorizedWhenInUse, .authorizedAlways:
      if !servicesOn { return "off" }
      return manager.accuracyAuthorization == .fullAccuracy ? "precise" : "approximate"
    @unknown default: return "denied"
    }
  }

  /// Runs `body` on the main thread with whether Location is on for the
  /// phone, read on `servicesQueue`: iOS warns that reading it on the main
  /// thread can block the UI. Makes the authorization manager first.
  ///
  /// The queue is serial, so the reads happen in the order they're asked
  /// for, and each hands its answer to the main queue after the one before:
  /// a body never runs with an answer older than one a body already used,
  /// which could send `off`, and end the watches, after Location came back
  /// on.
  private func withServices(_ body: @escaping (Bool) -> Void) {
    DispatchQueue.main.async {
      self.makeAuthorization()
      self.servicesQueue.async {
        let on = CLLocationManager.locationServicesEnabled()
        DispatchQueue.main.async {
          guard !self.destroyed else { return }
          body(on)
        }
      }
    }
  }

  private func makeAuthorization() {
    guard authorization == nil, !destroyed else { return }
    let manager = CLLocationManager()
    manager.delegate = self
    authorization = manager
  }

  /// Runs `body` once the person has answered the prompt, showing it if
  /// they haven't been asked. Must be called on the main thread.
  private func whenAnswered(_ body: @escaping () -> Void) {
    makeAuthorization()
    guard let manager = authorization else { return }
    guard manager.authorizationStatus == .notDetermined else {
      body()
      return
    }
    permissionWaiters.append(body)
    if permissionWaiters.count == 1 {
      manager.requestWhenInUseAuthorization()
    }
  }

  /// Runs `action` on the main thread once the app may find the phone,
  /// asking first if the person hasn't been asked. Otherwise `callback`
  /// answers why not.
  private func whenPermitted(
    _ callback: @escaping LynxCallbackBlock, _ action: @escaping () -> Void
  ) {
    withServices { on in
      guard on else {
        callback(["error": "off", "message": Self.message(for: "off")])
        return
      }
      self.whenAnswered {
        switch self.state(servicesOn: true) {
        case "precise", "approximate": action()
        default: callback(["error": "denied", "message": Self.message(for: "denied")])
        }
      }
    }
  }

  private func makeManager(precise: Bool) -> CLLocationManager {
    let manager = CLLocationManager()
    manager.delegate = self
    // Reduced accuracy is a few kilometers, from Wi-Fi and cell towers,
    // which is quicker and cheaper than GPS.
    manager.desiredAccuracy = precise ? kCLLocationAccuracyBest : kCLLocationAccuracyReduced
    return manager
  }

  /// Answers a one-off request, once, and lets its manager go.
  private func finish(_ key: ObjectIdentifier, _ result: [String: Any]) {
    guard let request = requests.removeValue(forKey: key) else { return }
    request.deadline?.cancel()
    request.manager.stopUpdatingLocation()
    request.manager.delegate = nil
    request.callback(result)
  }

  private func endWatch(_ id: Int) {
    guard let manager = watches.removeValue(forKey: id)?.manager else { return }
    watchIDs.removeValue(forKey: ObjectIdentifier(manager))
    manager.stopUpdatingLocation()
    manager.delegate = nil
  }

  private func send(_ payload: [String: Any]) {
    guard !destroyed else { return }
    context?.sendGlobalEvent(Self.eventName, withParams: [payload])
  }

  private static func message(for code: String) -> String {
    code == "off"
      ? "Location is turned off for the phone."
      : "The app isn't allowed to find the phone."
  }

  /// A location as the runtime reads it. What iOS doesn't know (a negative
  /// accuracy, course or speed) is left out, and the runtime reads it as
  /// null.
  private static func position(_ location: CLLocation) -> [String: Any] {
    var position: [String: Any] = [
      "latitude": location.coordinate.latitude,
      "longitude": location.coordinate.longitude,
      "accuracy": location.horizontalAccuracy,
      "timestamp": (location.timestamp.timeIntervalSince1970 * 1000).rounded(),
    ]
    // Above the WGS 84 ellipsoid, as the web and Android give it:
    // `altitude` is above sea level.
    // Core Location's altitude is invalid when its accuracy isn't positive.
    if location.verticalAccuracy > 0 {
      position["altitude"] = location.ellipsoidalAltitude
      position["altitudeAccuracy"] = location.verticalAccuracy
    }
    if location.course >= 0 { position["heading"] = location.course }
    if location.speed >= 0 { position["speed"] = location.speed }
    return position
  }
}
