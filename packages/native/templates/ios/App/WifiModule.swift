// angular-lynx:wifi-read
import CoreLocation
// /angular-lynx:wifi-read
import Foundation
import Lynx
import NetworkExtension

// cspell:words BSSID

/// The native module behind the runtime's `LynxWifi`, which calls it as
/// `NativeModules.AngularLynxWifi` (from the background thread, where
/// NativeModules lives). Every method calls back once, with its answer or
/// `{ error, message }`.
///
/// - `currentNetwork` calls back with `{ ssid, bssid }` from
///   `NEHotspotNetwork.fetchCurrent`, or `{ none: true }` off Wi-Fi. iOS
///   gives the network only to an app with the Access Wi-Fi Information
///   entitlement and the person's precise location, which it asks for the
///   first time, with Info.plist's NSLocationWhenInUseUsageDescription
///   (angular.json's `permissions.location`).
/// - `join` applies an `NEHotspotConfiguration` (the Hotspot Configuration
///   entitlement), which has iOS ask the person, and calls back
///   `{ done: true }` once the phone is on the network.
/// - `leave` removes the configuration, which takes the phone off it.
///
/// The generator leaves this file out of an app whose angular.json doesn't
/// set `wifi`, and LynxViewController registers the module by its
/// Objective-C name only when it's there, hence the `@objc` name. Each part
/// is between markers the generator takes out with its switch: the location
/// code (`wifi-read`), which App Store Connect flags without a location
/// usage description, and the joining code (`wifi-join`). A method taken out
/// isn't in `methodLookup`, so the runtime rejects it with `unavailable`.
@objc(AngularLynxWifiModule)
final class WifiModule: NSObject, LynxModule {
  static var name: String { "AngularLynxWifi" }

  static var methodLookup: [String: String] {
    var methods: [String: String] = [:]
    // angular-lynx:wifi-read
    methods["currentNetwork"] = NSStringFromSelector(#selector(currentNetwork(_:)))
    // /angular-lynx:wifi-read
    // angular-lynx:wifi-join
    methods["join"] = NSStringFromSelector(#selector(join(_:callback:)))
    methods["leave"] = NSStringFromSelector(#selector(leave(_:callback:)))
    // /angular-lynx:wifi-join
    return methods
  }

  override init() {
    super.init()
  }

  // Swift can't import an optional initializer as optional, so Lynx's
  // initWithParam: is required here. Registered without a param, the module
  // ignores it.
  init(param: Any) {
    super.init()
  }

  // angular-lynx:wifi-read
  /// Asks for the person's location the first time, as iOS gives the
  /// network's name only then, and reads the network.
  @objc func currentNetwork(_ callback: @escaping LynxCallbackBlock) {
    // CLLocationManager wants the main thread, and Lynx calls modules off it.
    DispatchQueue.main.async {
      LocationAccess.shared.request { problem in
        if let problem {
          callback(["error": "denied", "message": problem])
          return
        }
        NEHotspotNetwork.fetchCurrent { network in
          guard let network, !network.ssid.isEmpty else {
            callback(["none": true])
            return
          }
          callback(["ssid": network.ssid, "bssid": network.bssid])
        }
      }
    }
  }
  // /angular-lynx:wifi-read

  // angular-lynx:wifi-join
  /// Joins `options`: `{ ssid, password?, joinOnce }`. iOS asks the person
  /// before it joins a network the app hasn't joined before.
  @objc func join(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    guard let ssid = options["ssid"] as? String, !ssid.isEmpty else {
      callback(["error": "failed", "message": "The network needs its name."])
      return
    }
    let configuration =
      (options["password"] as? String).map {
        NEHotspotConfiguration(ssid: ssid, passphrase: $0, isWEP: false)
      } ?? NEHotspotConfiguration(ssid: ssid)
    configuration.joinOnce = (options["joinOnce"] as? Bool) ?? false
    NEHotspotConfigurationManager.shared.apply(configuration) { error in
      if let error = error as NSError?, error.domain == NEHotspotConfigurationErrorDomain {
        // Already on it is what the app asked for.
        if error.code == NEHotspotConfigurationError.alreadyAssociated.rawValue {
          callback(["done": true])
          return
        }
        callback(Self.answer(for: error))
        return
      }
      if let error {
        callback(["error": "failed", "message": error.localizedDescription])
        return
      }
      Self.confirmJoined(ssid, callback)
    }
  }

  /// Forgets the configuration `join` applied for `ssid`, which takes the
  /// phone off the network if it's on it. iOS does nothing for one the app
  /// didn't apply.
  @objc func leave(_ ssid: String, callback: @escaping LynxCallbackBlock) {
    NEHotspotConfigurationManager.shared.removeConfiguration(forSSID: ssid)
    callback(["done": true])
  }

  /// Calls back once the phone is on `ssid`. `apply` answers without an
  /// error when the person allowed the network, even when it then isn't in
  /// range (iOS shows "Unable to join" itself), so a module that can read
  /// the network checks: iOS gives an app the network it configured without
  /// asking for the person's location. Without `readCurrentNetwork` the app
  /// has no entitlement to read it, the check is taken out with the rest of
  /// that code, and this trusts `apply`.
  private static func confirmJoined(_ ssid: String, _ callback: @escaping LynxCallbackBlock) {
    let checks: [(String, Int, @escaping LynxCallbackBlock) -> Void] = [
      // angular-lynx:wifi-read
      checkJoined
      // /angular-lynx:wifi-read
    ]
    guard let check = checks.first else {
      callback(["done": true])
      return
    }
    check(ssid, 6, callback)
  }

  // angular-lynx:wifi-read
  /// Reads the network until it's `ssid`, `attemptsLeft` more times, half a
  /// second apart: the phone can take a moment after `apply` to associate.
  private static func checkJoined(
    _ ssid: String, _ attemptsLeft: Int, _ callback: @escaping LynxCallbackBlock
  ) {
    NEHotspotNetwork.fetchCurrent { network in
      if network?.ssid == ssid {
        callback(["done": true])
      } else if attemptsLeft > 0 {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
          checkJoined(ssid, attemptsLeft - 1, callback)
        }
      } else {
        callback([
          "error": "notFound",
          "message":
            "The phone didn't join \(ssid): it may be out of range, or the password may be wrong.",
        ])
      }
    }
  }
  // /angular-lynx:wifi-read

  /// The runtime's error for one of NEHotspotConfigurationManager's.
  private static func answer(for error: NSError) -> [String: Any] {
    switch NEHotspotConfigurationError(rawValue: error.code) {
    case .userDenied:
      return ["error": "canceled", "message": "The person chose not to join the network."]
    case .invalidSSID, .invalidSSIDPrefix, .invalidWPAPassphrase, .invalidWEPPassphrase:
      return ["error": "failed", "message": "iOS refused the network's name or password."]
    case .pending:
      return ["error": "failed", "message": "Another join is still in progress."]
    case .applicationIsNotInForeground:
      return ["error": "failed", "message": "The app can join a network only while it's open."]
    default:
      return ["error": "failed", "message": error.localizedDescription]
    }
  }
  // /angular-lynx:wifi-join
}

// angular-lynx:wifi-read
/// The person's location permission, which iOS asks for once: the first
/// time, `request` shows iOS's prompt and waits for the answer.
private final class LocationAccess: NSObject, CLLocationManagerDelegate {
  static let shared = LocationAccess()

  private let manager = CLLocationManager()
  /// The requests waiting for the person's answer.
  private var waiting: [(String?) -> Void] = []

  override init() {
    super.init()
    manager.delegate = self
  }

  /// Calls `done` with nil once the app may read the network, or with why it
  /// can't. Must be called on the main thread.
  func request(_ done: @escaping (String?) -> Void) {
    if manager.authorizationStatus == .notDetermined {
      waiting.append(done)
      // Once: the delegate answers every waiting request.
      if waiting.count == 1 { manager.requestWhenInUseAuthorization() }
      return
    }
    done(problem())
  }

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    // Also called as the manager is made, before the person answers.
    guard manager.authorizationStatus != .notDetermined else { return }
    let answer = problem()
    let requests = waiting
    waiting = []
    for request in requests { request(answer) }
  }

  /// Why iOS won't give the network's name, or nil when it will.
  private func problem() -> String? {
    switch manager.authorizationStatus {
    case .authorizedWhenInUse, .authorizedAlways:
      // iOS gives the network only with precise location.
      return manager.accuracyAuthorization == .fullAccuracy
        ? nil
        : "Reading the Wi-Fi network needs Precise Location, which is off for this app in Settings."
    case .denied:
      return "The person hasn't let the app use their location, which iOS needs to give the Wi-Fi network's name."
    case .restricted:
      return "Location is restricted on this phone, which iOS needs to give the Wi-Fi network's name."
    default:
      return "The app may not use the person's location."
    }
  }
}
// /angular-lynx:wifi-read
