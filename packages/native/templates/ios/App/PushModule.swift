import Lynx
import UIKit
import UserNotifications

/// What APNs and iOS hand the app for the runtime's `LynxPushNotifications`:
/// the device token, and the pushes that arrive while the app is in front.
///
/// iOS hands the token only to the app's delegate (AppDelegate's lines
/// between `// angular-lynx:push-notifications` markers), and a push to the
/// notification center's delegate (NotificationTapCenter), so neither can
/// call into the app: they leave what they get here. The runtime takes it
/// when it hears the `angularLynxPush` global event, as notification taps
/// are taken. A tap on a push goes with the notifications' own taps
/// (NotificationTapCenter), so the router handles both alike.
final class PushCenter {
  static let shared = PushCenter()

  /// The global event that says a push or a new token is waiting. It
  /// carries nothing: the listener answers by taking them.
  static let event = "angularLynxPush"

  /// How long `register` waits for APNs, which answers neither way while
  /// the phone can't reach it.
  private static let timeout: TimeInterval = 30

  /// The most pushes kept for a runtime that isn't taking them, so an app
  /// that never listens doesn't keep every one.
  private static let kept = 50

  /// iOS calls the delegates on the main thread, and Lynx calls modules off
  /// it.
  private let lock = NSLock()
  private var token: String?
  /// Whether the token changed since the runtime last took it.
  private var tokenChanged = false
  /// The calls waiting for APNs' answer, and which round they're in, so a
  /// timeout ends only its own.
  private var waiting: [(round: Int, done: (String?, String?) -> Void)] = []
  private var round = 0
  private var messages: [[String: String]] = []

  /// Asks APNs for the device token, and calls `done` with it, or with why
  /// it couldn't. Calls made while one is waiting share its answer.
  func register(_ done: @escaping (_ token: String?, _ error: String?) -> Void) {
    lock.lock()
    let first = waiting.isEmpty
    if first { round += 1 }
    let current = round
    waiting.append((current, done))
    lock.unlock()
    guard first else { return }
    DispatchQueue.main.async {
      UIApplication.shared.registerForRemoteNotifications()
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.timeout) { [weak self] in
      self?.finish(round: current, token: nil, error: "APNs didn't answer: is the phone online?")
    }
  }

  /// Stops APNs from delivering to this install until the app registers
  /// again. The token may come back the same.
  func unregister() {
    lock.lock()
    token = nil
    tokenChanged = false
    lock.unlock()
    DispatchQueue.main.async {
      UIApplication.shared.unregisterForRemoteNotifications()
    }
  }

  /// AppDelegate's didRegisterForRemoteNotificationsWithDeviceToken.
  func registered(_ deviceToken: Data) {
    let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
    lock.lock()
    let changed = token != nil && token != hex
    token = hex
    if changed { tokenChanged = true }
    lock.unlock()
    finish(round: nil, token: hex, error: nil)
    // A token that changed while nobody was registering: the runtime's
    // token signal follows it.
    if changed { Self.tell() }
  }

  /// AppDelegate's didFailToRegisterForRemoteNotificationsWithError.
  func failed(_ error: Error) {
    finish(round: nil, token: nil, error: error.localizedDescription)
  }

  /// A notification that arrives while the app is in front, from
  /// NotificationTapCenter's willPresent: a push waits for the runtime's
  /// `messages`. The app's own notifications aren't pushes.
  func arrived(_ notification: UNNotification) {
    guard notification.request.trigger is UNPushNotificationTrigger else { return }
    let content = notification.request.content
    var message = ["id": notification.request.identifier]
    if !content.title.isEmpty { message["title"] = content.title }
    if !content.body.isEmpty { message["body"] = content.body }
    if let data = Self.data(content.userInfo) { message["data"] = data }
    keep(message)
  }

  /// A push without an alert (`content-available`) that reached the app
  /// while it's in front, from AppDelegate: one with an alert comes through
  /// `arrived` instead.
  func received(_ userInfo: [AnyHashable: Any]) {
    let aps = userInfo["aps"] as? [String: Any]
    guard aps?["alert"] == nil else { return }
    var message = ["id": UUID().uuidString]
    if let data = Self.data(userInfo) { message["data"] = data }
    keep(message)
  }

  /// The tap on a push, as NotificationTapCenter leaves it for the runtime,
  /// or nil for a notification that isn't one.
  static func tap(_ notification: UNNotification) -> [String: String]? {
    guard notification.request.trigger is UNPushNotificationTrigger else { return nil }
    var tap = ["id": notification.request.identifier, "push": "true"]
    if let data = data(notification.request.content.userInfo) { tap["data"] = data }
    return tap
  }

  /// What's waiting for the runtime: the pushes since the last call, oldest
  /// first, and the token when it has changed.
  func take() -> [String: Any] {
    lock.lock()
    defer { lock.unlock() }
    var taken: [String: Any] = ["messages": messages]
    messages = []
    if tokenChanged, let token {
      taken["token"] = token
    }
    tokenChanged = false
    return taken
  }

  private func keep(_ message: [String: String]) {
    lock.lock()
    messages.append(message)
    if messages.count > Self.kept { messages.removeFirst(messages.count - Self.kept) }
    lock.unlock()
    Self.tell()
  }

  /// Calls the waiting registrations: all of them for APNs' answer (`round`
  /// nil), or only a round's for its timeout, if it's still waiting.
  private func finish(round: Int?, token: String?, error: String?) {
    lock.lock()
    let ending = waiting.filter { round == nil || $0.round == round }
    waiting.removeAll { round == nil || $0.round == round }
    lock.unlock()
    for call in ending { call.done(token, error) }
  }

  /// Tells the runtime something is waiting. Before the LynxView exists
  /// there's nobody to tell, and nothing to tell them: the runtime asks for
  /// the token itself.
  private static func tell() {
    DispatchQueue.main.async {
      LinkCenter.shared.lynxView?.sendGlobalEvent(event, withParams: [])
    }
  }

  /// The push's own keys, beside `aps`, as JSON: what the app's server put
  /// in the payload for it, such as a `route`. Nil when it has none.
  private static func data(_ userInfo: [AnyHashable: Any]) -> String? {
    var own: [String: Any] = [:]
    for (key, value) in userInfo {
      if let key = key as? String, key != "aps" { own[key] = value }
    }
    guard !own.isEmpty, JSONSerialization.isValidJSONObject(own),
      let json = try? JSONSerialization.data(withJSONObject: own)
    else { return nil }
    return String(data: json, encoding: .utf8)
  }
}

/// The native module behind the runtime's `LynxPushNotifications`, which
/// calls it as `NativeModules.AngularLynxPush` (from the background thread,
/// where NativeModules lives). Android's shell has one of the same name.
///
/// - `register` asks APNs for the device token and answers `{ token }`, the
///   token in hex. The runtime asks for the notifications permission first,
///   through `AngularLynxNotifications`.
/// - `unregister` stops the pushes until the app registers again, and
///   answers `{}`.
/// - `take` answers `{ messages, token? }`: each push that arrived while the
///   app was in front since the last call, as `{ id, title?, body?, data? }`
///   with its own keys as JSON in `data`, and the token if it has changed.
///
/// `register` answers `{ error, message }` instead when it can't: `failed`.
///
/// The generator leaves this file, and the lines between
/// `// angular-lynx:push-notifications` markers in AppDelegate and the
/// notifications module, out of an app whose angular.json doesn't set
/// `pushNotifications`, with its `aps-environment` entitlement: App Store
/// Connect warns about an app whose code registers for remote notifications
/// without it (ITMS-90078). LynxViewController registers the module by its
/// Objective-C name only when it's there, hence the `@objc` name.
@objc(AngularLynxPushModule)
final class PushModule: NSObject, LynxModule {
  static var name: String { "AngularLynxPush" }

  static var methodLookup: [String: String] {
    [
      "register": NSStringFromSelector(#selector(register(_:))),
      "unregister": NSStringFromSelector(#selector(unregister(_:))),
      "take": NSStringFromSelector(#selector(take(_:))),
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

  @objc func register(_ callback: @escaping LynxCallbackBlock) {
    PushCenter.shared.register { token, error in
      if let token {
        callback(["token": token])
      } else {
        callback(["error": "failed", "message": error ?? "APNs gave no token."])
      }
    }
  }

  @objc func unregister(_ callback: @escaping LynxCallbackBlock) {
    PushCenter.shared.unregister()
    callback([:])
  }

  @objc func take(_ callback: @escaping LynxCallbackBlock) {
    callback(PushCenter.shared.take())
  }
}
