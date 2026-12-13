import Lynx
import UIKit
import UserNotifications

/// The notifications from `LynxNotifications` the person has tapped and the
/// app hasn't taken yet, and how iOS shows them while the app is in front.
///
/// A tap may launch the app, and iOS hands it to the notification center's
/// delegate before the LynxView exists, so this can't call into the app: it
/// leaves the tap here, and the runtime's `LynxNotifications` takes it when
/// it's ready, at startup and again each time it hears the
/// `angularLynxNotificationTap` global event, as shortcuts are taken
/// (ShortcutCenter). AppDelegate installs it as it launches, since iOS hands
/// a tap that launched the app only to a delegate set by then.
final class NotificationTapCenter: NSObject, UNUserNotificationCenterDelegate {
  static let shared = NotificationTapCenter()

  /// The global event that says a tap is waiting. It carries nothing: the
  /// listener answers by taking them.
  static let event = "angularLynxNotificationTap"

  /// iOS calls the delegate on the main thread, and Lynx calls modules off it.
  private let lock = NSLock()
  private var waiting: [[String: String]] = []

  /// Makes this the notification center's delegate. Called by AppDelegate
  /// before the app finishes launching.
  func install() {
    UNUserNotificationCenter.current().delegate = self
  }

  /// Shows a notification that arrives while the app is in front as it
  /// would show with the app closed, as Android does. iOS would otherwise
  /// show nothing.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    // angular-lynx:push-notifications
    // A push that arrives while the app is in front: LynxPushNotifications'
    // messages hear it too (PushModule).
    PushCenter.shared.arrived(notification)
    // /angular-lynx:push-notifications
    completionHandler([.banner, .list, .sound, .badge])
  }

  /// The person tapped a notification: one of the app's own, which carries
  /// NotificationsModule.ownKey, waits for the runtime. A swipe that clears
  /// it isn't a tap, and comes here only for a category that asks for it.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    defer { completionHandler() }
    guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
    let request = response.notification.request
    // angular-lynx:push-notifications
    // A tap on a push waits with the app's own, so the router handles it
    // alike, and LynxPushNotifications' taps hand it over (PushModule).
    if let tap = PushCenter.tap(response.notification) {
      leave(tap)
      return
    }
    // /angular-lynx:push-notifications
    let info = request.content.userInfo
    guard info[NotificationsModule.ownKey] as? Bool == true else { return }
    var tap = ["id": request.identifier]
    if let route = info[NotificationsModule.routeKey] as? String {
      tap["route"] = route
    }
    if let data = info[NotificationsModule.dataKey] as? String {
      tap["data"] = data
    }
    leave(tap)
  }

  /// Leaves a tap for the runtime, and tells it one is waiting.
  private func leave(_ tap: [String: String]) {
    lock.lock()
    waiting.append(tap)
    lock.unlock()
    // Before the LynxView exists there's nobody to tell, and the runtime
    // takes the waiting taps as it starts anyway.
    LinkCenter.shared.lynxView?.sendGlobalEvent(Self.event, withParams: [])
  }

  /// The waiting taps, oldest first, which stop waiting.
  func take() -> [[String: String]] {
    lock.lock()
    defer { lock.unlock() }
    let taken = waiting
    waiting = []
    return taken
  }
}

/// The native module behind the runtime's `LynxNotifications`, which calls it
/// as `NativeModules.AngularLynxNotifications` (from the background thread,
/// where NativeModules lives). Android's shell has one of the same name.
///
/// - `permission` answers `{ permission }` without asking: `granted` (with
///   provisional and ephemeral authorization too, which let the app post),
///   `denied` or `undetermined`.
/// - `requestPermission` asks for alerts, sounds and the badge while the
///   person hasn't answered, and answers `{ permission }`.
/// - `schedule` takes `{ id, title, body?, route?, data?, at }`, with `at` in
///   milliseconds since 1970, or `hour` and `minute` in place of `at` for one
///   every day at that time; asks first while the person hasn't answered;
///   puts it in place of any with its id; and answers `{ permission }`.
///   `channel` is Android's, and iOS has none.
/// - `cancel` takes `{ id }`, takes the notification off whether it's
///   waiting or shown, and answers `{}`.
/// - `setBadgeCount` takes `{ count }`, sets the app icon's badge (0 clears
///   it), and answers `{}`.
/// - `take` answers `{ taps }`: each of the app's notifications the person
///   tapped since the last call, as `{ id, route?, data? }`.
///
/// Each answers `{ error, message }` instead when it can't:
/// `permission-denied` or `failed`.
///
/// The generator leaves this file, and AppDelegate's lines between
/// `// angular-lynx:notifications` markers, out of an app whose angular.json
/// doesn't set `permissions.notifications`, and LynxViewController registers
/// the module by its Objective-C name only when it's there, hence the `@objc`
/// name.
@objc(AngularLynxNotificationsModule)
final class NotificationsModule: NSObject, LynxModule {
  static var name: String { "AngularLynxNotifications" }

  static var methodLookup: [String: String] {
    [
      "permission": NSStringFromSelector(#selector(permission(_:))),
      "requestPermission": NSStringFromSelector(#selector(requestPermission(_:))),
      "schedule": NSStringFromSelector(#selector(schedule(_:callback:))),
      "cancel": NSStringFromSelector(#selector(cancel(_:callback:))),
      "setBadgeCount": NSStringFromSelector(#selector(setBadgeCount(_:callback:))),
      "take": NSStringFromSelector(#selector(take(_:))),
    ]
  }

  /// What marks a notification as this module's in its `userInfo`, and what
  /// it carries for the runtime's `taps`.
  static let ownKey = "angularLynxNotification"
  static let routeKey = "angularLynxNotificationRoute"
  static let dataKey = "angularLynxNotificationData"

  override init() {
    super.init()
  }

  // Swift can't import an optional initializer as optional, so Lynx's
  // initWithParam: is required here. Registered without a param, the module
  // ignores it.
  init(param: Any) {
    super.init()
  }

  @objc func permission(_ callback: @escaping LynxCallbackBlock) {
    Self.status { callback(["permission": $0]) }
  }

  @objc func requestPermission(_ callback: @escaping LynxCallbackBlock) {
    Self.askIfUndetermined { callback(["permission": $0]) }
  }

  @objc func schedule(_ notification: [String: Any], callback: @escaping LynxCallbackBlock) {
    // The runtime checks these first, so a failure here is a bug.
    guard let id = notification["id"] as? String, !id.isEmpty,
      let title = notification["title"] as? String, !title.isEmpty
    else {
      callback(["error": "failed", "message": "A notification needs an id and a title."])
      return
    }
    Self.askIfUndetermined { permission in
      guard permission == "granted" else {
        callback([
          "error": "permission-denied",
          "message": "The person didn't allow the app to post notifications.",
        ])
        return
      }
      let content = UNMutableNotificationContent()
      content.title = title
      if let body = notification["body"] as? String {
        content.body = body
      }
      content.sound = .default
      var info: [String: Any] = [Self.ownKey: true]
      if let route = notification["route"] as? String {
        info[Self.routeKey] = route
      }
      if let data = notification["data"] as? String {
        info[Self.dataKey] = data
      }
      content.userInfo = info
      let request = UNNotificationRequest(
        identifier: id, content: content, trigger: Self.trigger(notification))
      let center = UNUserNotificationCenter.current()
      // The one it replaces may be on screen: the person sees the new one in
      // its place. A waiting one is replaced by the request's identifier.
      center.removeDeliveredNotifications(withIdentifiers: [id])
      center.add(request) { error in
        if let error {
          callback(["error": "failed", "message": error.localizedDescription])
        } else {
          callback(["permission": permission])
        }
      }
    }
  }

  @objc func cancel(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    if let id = options["id"] as? String {
      let center = UNUserNotificationCenter.current()
      center.removePendingNotificationRequests(withIdentifiers: [id])
      center.removeDeliveredNotifications(withIdentifiers: [id])
    }
    callback([:])
  }

  @objc func setBadgeCount(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let count = max((options["count"] as? NSNumber)?.intValue ?? 0, 0)
    if #available(iOS 16.0, *) {
      UNUserNotificationCenter.current().setBadgeCount(count) { error in
        if let error {
          callback(["error": "failed", "message": error.localizedDescription])
        } else {
          callback([:])
        }
      }
    } else {
      // UIKit's, on the main thread, before iOS 16.
      DispatchQueue.main.async {
        UIApplication.shared.applicationIconBadgeNumber = count
        callback([:])
      }
    }
  }

  @objc func take(_ callback: @escaping LynxCallbackBlock) {
    callback(["taps": NotificationTapCenter.shared.take()])
  }

  /// When the notification goes off: every day at `hour`:`minute`, at the
  /// time `at` names, or nil, which iOS reads as now, for a time that has
  /// come. A time is given to iOS as the seconds until it, which a change to
  /// the clock or the time zone can't move.
  private static func trigger(_ notification: [String: Any]) -> UNNotificationTrigger? {
    if let hour = (notification["hour"] as? NSNumber)?.intValue {
      var components = DateComponents()
      components.hour = hour
      components.minute = (notification["minute"] as? NSNumber)?.intValue ?? 0
      return UNCalendarNotificationTrigger(dateMatching: components, repeats: true)
    }
    guard let at = (notification["at"] as? NSNumber)?.doubleValue else { return nil }
    let seconds = at / 1000 - Date().timeIntervalSince1970
    return seconds > 0
      ? UNTimeIntervalNotificationTrigger(timeInterval: seconds, repeats: false) : nil
  }

  /// The permission, as LynxNotifications names it.
  private static func status(_ done: @escaping (String) -> Void) {
    UNUserNotificationCenter.current().getNotificationSettings { settings in
      switch settings.authorizationStatus {
      case .authorized, .provisional, .ephemeral:
        done("granted")
      case .notDetermined:
        done("undetermined")
      case .denied:
        done("denied")
      @unknown default:
        done("denied")
      }
    }
  }

  /// The permission, after asking for it if the person hasn't answered. iOS
  /// asks only once: after that, only Settings changes it.
  private static func askIfUndetermined(_ done: @escaping (String) -> Void) {
    status { permission in
      guard permission == "undetermined" else {
        done(permission)
        return
      }
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) {
        _, _ in
        status(done)
      }
    }
  }
}
