import ActivityKit
import Foundation
import Lynx

/// The native module behind the runtime's `LynxLiveActivities`, which calls it
/// as `NativeModules.AngularLynxLiveActivities`. Android's shell has one of the
/// same name.
///
/// - `status(callback)` answers `{ state, prominent }`.
/// - `start({ kind, route?, content }, callback)` answers `{ id }`. `content` is
///   the JSON the runtime made, a `LiveActivityState`.
/// - `update({ id, content }, callback)` answers `{ shown }`.
/// - `end({ id, content?, remove }, callback)`, with `later`, `now` or a time in
///   milliseconds.
/// - `running(callback)` answers `{ activities }`, with an `{ id, kind, route? }`
///   for each that's still shown.
/// - `takeGone(callback)` answers the same with a `reason`, for each that went
///   without the app, once. The `angularLynxLiveActivities` global event says
///   there's one.
///
/// Each calls back once, with `{ error, message? }` when it couldn't.
///
/// The generator leaves this file out of an app whose angular.json lists no
/// `liveActivities`, and LynxViewController registers the module by its
/// Objective-C name only when it's there, hence the `@objc` name.
@objc(AngularLynxLiveActivitiesModule)
final class LiveActivitiesModule: NSObject, LynxModule {
  static var name: String { "AngularLynxLiveActivities" }

  static var methodLookup: [String: String] {
    [
      "status": NSStringFromSelector(#selector(status(_:))),
      "start": NSStringFromSelector(#selector(start(_:callback:))),
      "update": NSStringFromSelector(#selector(update(_:callback:))),
      "end": NSStringFromSelector(#selector(end(_:callback:))),
      "running": NSStringFromSelector(#selector(running(_:))),
      "takeGone": NSStringFromSelector(#selector(takeGone(_:))),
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
    guard #available(iOS 16.2, *) else { return callback(["state": "unavailable"]) }
    let isOn = ActivityAuthorizationInfo().areActivitiesEnabled
    callback(["state": isOn ? "on" : "off", "prominent": isOn])
  }

  @objc func start(_ request: [String: Any], callback: @escaping LynxCallbackBlock) {
    guard #available(iOS 16.2, *) else { return callback(Self.tooOld) }
    Self.answer(callback) { center in
      ["id": try center.start(request)]
    }
  }

  @objc func update(_ request: [String: Any], callback: @escaping LynxCallbackBlock) {
    guard #available(iOS 16.2, *) else { return callback(Self.tooOld) }
    Self.answer(callback) { center in
      ["shown": try await center.update(request)]
    }
  }

  @objc func end(_ request: [String: Any], callback: @escaping LynxCallbackBlock) {
    guard #available(iOS 16.2, *) else { return callback(Self.tooOld) }
    Self.answer(callback) { center in
      try await center.end(request)
      return [:]
    }
  }

  @objc func running(_ callback: @escaping LynxCallbackBlock) {
    guard #available(iOS 16.2, *) else { return callback(Self.tooOld) }
    Self.answer(callback) { center in
      let activities = center.running().map { Self.item($0.id, $0.kind, $0.route) }
      return ["activities": activities]
    }
  }

  @objc func takeGone(_ callback: @escaping LynxCallbackBlock) {
    guard #available(iOS 16.2, *) else { return callback(Self.tooOld) }
    Self.answer(callback) { center in
      let activities = center.takeGone().map { gone in
        Self.item(gone.id, gone.kind, gone.route)
          .merging(["reason": gone.reason.rawValue]) { $1 }
      }
      return ["activities": activities]
    }
  }

  /// iOS before 16.2 has no live activities, or not all of what they take.
  private static let tooOld = ["error": "unavailable"]

  private static func item(_ id: String, _ kind: String, _ route: String?) -> [String: String] {
    var item = ["id": id, "kind": kind]
    item["route"] = route
    return item
  }

  @available(iOS 16.2, *)
  private static func answer(
    _ callback: @escaping LynxCallbackBlock,
    _ work: @escaping @MainActor (LiveActivityCenter) async throws -> [String: Any]
  ) {
    Task { @MainActor in
      do {
        callback(try await work(LiveActivityCenter.shared))
      } catch {
        let failure = LiveActivityFailure(error)
        var answer = ["error": failure.code]
        answer["message"] = failure.message
        callback(answer)
      }
    }
  }
}

/// The app's activities, whichever LynxView started them.
@available(iOS 16.2, *)
@MainActor
final class LiveActivityCenter {
  static let shared = LiveActivityCenter()

  /// The global event that says an activity went. It carries nothing: the
  /// listener answers by asking which.
  private static let event = "angularLynxLiveActivities"

  private var log: LiveActivityLog {
    didSet {
      if log != oldValue { LiveActivityFile.write(log) }
    }
  }
  private var watched: Set<String> = []

  private init() {
    log = LiveActivityFile.read() ?? LiveActivityLog()
    log.keep(
      only: Set(liveActivityKinds.flatMap { $0.shown().map(\.id) }), now: Date())
    for kind in liveActivityKinds {
      for activity in kind.shown() { follow(activity) }
    }
  }

  func start(_ request: [String: Any]) throws -> String {
    guard let kind = liveActivityKinds.first(where: { $0.kind == request["kind"] as? String })
    else { throw LiveActivityFailure(code: "unknown-kind") }
    let activity = try kind.start(
      route: request["route"] as? String, content: request["content"] as? String ?? "")
    follow(activity)
    return activity.id
  }

  func update(_ request: [String: Any]) async throws -> Bool {
    guard let activity = activity(request) else { return false }
    try await activity.update(request["content"] as? String ?? "")
    return true
  }

  func end(_ request: [String: Any]) async throws {
    guard let activity = activity(request) else { return }
    let policy: ActivityUIDismissalPolicy
    switch request["remove"] {
    case let time as Double: policy = .after(Date(timeIntervalSince1970: time / 1000))
    case let name as String where name == "now": policy = .immediate
    default: policy = .default
    }
    let end = try activity.end(request["content"] as? String, policy)
    // Before iOS says it ended, which is the app's doing.
    log.forget(activity.id)
    await end()
  }

  /// The oldest first.
  func running() -> [LiveActivityLog.Entry] {
    let shown = Set(liveActivityKinds.flatMap { $0.shown().map(\.id) })
    return log.shown.filter { shown.contains($0.id) }
  }

  func takeGone() -> [LiveActivityLog.Gone] { log.takeGone() }

  private func activity(_ request: [String: Any]) -> ShownLiveActivity? {
    liveActivityKinds.lazy.flatMap { $0.shown() }.first { $0.id == request["id"] as? String }
  }

  private func follow(_ activity: ShownLiveActivity) {
    log.add(
      LiveActivityLog.Entry(
        id: activity.id, kind: activity.kind, route: activity.route, startedAt: Date()))
    guard watched.insert(activity.id).inserted else { return }
    Task {
      if let reason = await activity.went() { went(activity.id, reason) }
    }
  }

  private func went(_ id: String, _ reason: LiveActivityLog.Reason) {
    watched.remove(id)
    if log.went(id, reason) {
      LinkCenter.shared.lynxView?.sendGlobalEvent(Self.event, withParams: [])
    }
  }
}

/// Where the log is kept while the app isn't running. The backup leaves it out:
/// another phone shows none of these activities.
private enum LiveActivityFile {
  private static let folder = FileManager.default
    .urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("angular-lynx-live-activities", isDirectory: true)
  private static let file = folder.appendingPathComponent("log.json")

  static func read() -> LiveActivityLog? {
    guard let data = try? Data(contentsOf: file) else { return nil }
    return try? JSONDecoder().decode(LiveActivityLog.self, from: data)
  }

  /// Without room for it, the activities still work until the app is closed.
  static func write(_ log: LiveActivityLog) {
    do {
      var folder = folder
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      // It holds for everything in the folder.
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try folder.setResourceValues(values)
      try JSONEncoder().encode(log).write(
        to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    } catch {
      NSLog("AngularLynx: the live activities couldn't be saved")
    }
  }
}

/// One activity that's shown, whatever its kind: iOS has a type for each.
@available(iOS 16.2, *)
struct ShownLiveActivity {
  let id: String
  let kind: String
  let route: String?
  let update: (_ content: String) async throws -> Void
  /// Reads the content, and returns what ends the activity.
  let end: (_ content: String?, _ policy: ActivityUIDismissalPolicy) throws -> () async -> Void
  /// Waits until it goes, and says why.
  let went: () async -> LiveActivityLog.Reason?
}

@available(iOS 16.2, *)
extension LiveActivityKind {
  /// Those the person can see. iOS lists one that has ended too, until it's
  /// off the Lock Screen.
  static func shown() -> [ShownLiveActivity] {
    Activity<Self>.activities.filter { ![.ended, .dismissed].contains($0.activityState) }
      .map(shown)
  }

  static func start(route: String?, content: String) throws -> ShownLiveActivity {
    let attributes = Self(route: route)
    let content = try read(content, attributes)
    return shown(try Activity.request(attributes: attributes, content: content))
  }

  private static func shown(_ activity: Activity<Self>) -> ShownLiveActivity {
    ShownLiveActivity(
      id: activity.id, kind: kind, route: activity.attributes.route,
      update: { await activity.update(try read($0, activity.attributes)) },
      end: { content, policy in
        let last = try content.map { try read($0, activity.attributes) }
        return { await activity.end(last, dismissalPolicy: policy) }
      },
      went: {
        for await state in activity.activityStateUpdates {
          switch state {
          case .ended: return .ended
          case .dismissed: return .dismissed
          default: continue
          }
        }
        return nil
      })
  }

  private static func read(_ content: String, _ attributes: Self) throws
    -> ActivityContent<ContentState>
  {
    let state = try ContentState.read(content)
    // iOS says so of a new activity only, and drops an update without a word.
    let encoder = JSONEncoder()
    let bytes = try encoder.encode(attributes).count + encoder.encode(state).count
    guard bytes <= mostBytes else { throw LiveActivityFailure(code: "too-large") }
    return ActivityContent(state: state, staleDate: nil)
  }
}

/// The most iOS takes, of what an activity keeps and what it shows together.
private let mostBytes = 4096

@available(iOS 16.2, *)
extension LiveActivityFailure {
  fileprivate init(_ error: Error) {
    if let failure = error as? LiveActivityFailure {
      self = failure
      return
    }
    switch error as? ActivityAuthorizationError {
    case .denied: self.init(code: "off")
    case .visibility: self.init(code: "background")
    case .attributesTooLarge: self.init(code: "too-large")
    case .globalMaximumExceeded, .targetMaximumExceeded: self.init(code: "too-many")
    case .unsupported: self.init(code: "unavailable")
    default: self.init(code: "failed", message: error.localizedDescription)
    }
  }
}
