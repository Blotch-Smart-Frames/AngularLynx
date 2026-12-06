import AdSupport
import AppTrackingTransparency
import Lynx
import UIKit

/// The native module behind the runtime's `LynxTracking`, which calls it as
/// `NativeModules.AngularLynxTracking` (from the background thread, where
/// NativeModules lives).
///
/// `status` calls back with `{ status }`, App Tracking Transparency's answer
/// for the app: `authorized`, `denied`, `restricted` or `notDetermined`.
/// `request` shows ATT's prompt, with Info.plist's
/// NSUserTrackingUsageDescription (angular.json's `permissions.tracking`),
/// and calls back with the answer. iOS shows the prompt once per install:
/// after that, and when the person has turned off "Allow Apps to Request to
/// Track", it answers at once without showing anything. `advertisingId`
/// calls back with `{ id }`, the IDFA, once the person has allowed tracking,
/// and with `{}` otherwise.
///
/// The generator leaves this file out of an app whose angular.json doesn't
/// set `permissions.tracking`, since iOS ends an app that asks without the
/// usage description, and App Review asks about ATT code an app gives no
/// reason for. LynxViewController registers the module by its Objective-C
/// name only when it's there, hence the `@objc` name.
@objc(AngularLynxTrackingModule)
final class TrackingModule: NSObject, LynxModule {
  static var name: String { "AngularLynxTracking" }

  static var methodLookup: [String: String] {
    [
      "status": NSStringFromSelector(#selector(status(_:))),
      "request": NSStringFromSelector(#selector(request(_:))),
      "advertisingId": NSStringFromSelector(#selector(advertisingId(_:))),
    ]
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

  @objc func status(_ callback: @escaping LynxCallbackBlock) {
    callback(["status": Self.name(of: ATTrackingManager.trackingAuthorizationStatus)])
  }

  /// The advertising ID (IDFA), only while the person allows tracking:
  /// until then iOS gives every app zeros, which identify no one, so they
  /// call back as no ID. Uppercase, as iOS writes a UUID and attribution
  /// services expect the IDFA.
  @objc func advertisingId(_ callback: @escaping LynxCallbackBlock) {
    let id = ASIdentifierManager.shared().advertisingIdentifier
    guard ATTrackingManager.trackingAuthorizationStatus == .authorized,
      id != Self.zeros
    else {
      callback([String: Any]())
      return
    }
    callback(["id": id.uuidString])
  }

  /// The ID iOS gives an app the person hasn't allowed to track.
  private static let zeros = UUID(uuid: (0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0))

  // Lynx calls modules off the main thread, and the application's state and
  // the prompt belong to the main actor.
  @objc func request(_ callback: @escaping LynxCallbackBlock) {
    Task { @MainActor in
      Self.ask { status in callback(["status": Self.name(of: status)]) }
    }
  }

  /// Asks for the person's answer once the app is active, and asks again
  /// when iOS answers notDetermined because the app stopped being active
  /// before the prompt could show, as when another system alert
  /// (notifications, location) took the screen first: iOS then shows
  /// nothing, and shows the prompt when asked again once the app is back.
  /// `authorized`, `denied` and `restricted` are the person's or the phone's
  /// answer.
  ///
  /// The app may already be active again by the time the completion handler
  /// reaches the main actor, so a notDetermined then asks once more at once.
  /// Only one such retry, since an app that stays active and still gets
  /// notDetermined would otherwise ask forever.
  @MainActor private static func ask(
    retriesWhileActive: Int = 1,
    _ done: @escaping (ATTrackingManager.AuthorizationStatus) -> Void
  ) {
    whenActive {
      ATTrackingManager.requestTrackingAuthorization { status in
        // The completion handler runs on a queue of iOS's choosing, and the
        // application's state belongs to the main actor.
        Task { @MainActor in
          if status != .notDetermined {
            done(status)
          } else if UIApplication.shared.applicationState != .active {
            ask(retriesWhileActive: retriesWhileActive, done)
          } else if retriesWhileActive > 0 {
            ask(retriesWhileActive: retriesWhileActive - 1, done)
          } else {
            done(status)
          }
        }
      }
    }
  }

  /// Runs `body` now if the app is active, or the next time it becomes
  /// active. ATT shows its prompt only to an active app: asked from an app
  /// still launching, or behind another alert, it answers notDetermined at
  /// once and shows nothing.
  @MainActor private static func whenActive(_ body: @escaping () -> Void) {
    if UIApplication.shared.applicationState == .active {
      body()
      return
    }
    var observer: NSObjectProtocol?
    observer = NotificationCenter.default.addObserver(
      forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
    ) { _ in
      if let observer { NotificationCenter.default.removeObserver(observer) }
      observer = nil
      body()
    }
  }

  /// The runtime's name for ATT's status. A status a newer iOS adds counts
  /// as `denied`, so the app doesn't track on an answer it can't read.
  private static func name(of status: ATTrackingManager.AuthorizationStatus) -> String {
    switch status {
    case .authorized: return "authorized"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "notDetermined"
    @unknown default: return "denied"
    }
  }
}
