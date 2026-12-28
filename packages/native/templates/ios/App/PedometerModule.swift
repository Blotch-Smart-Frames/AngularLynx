import CoreMotion
import Foundation
import Lynx

/// The native module behind the runtime's `LynxMotion` counting steps
/// (`steps()`, `stepsBetween()` and the Motion & Fitness permission), which
/// calls it as `NativeModules.AngularLynxPedometer` (from the background
/// thread, where NativeModules lives). Android's shell has one of the same
/// name. The sensors are `MotionModule`'s, which need no permission.
///
/// - `permission` calls back `{ permission }`: `granted`, `denied` or
///   `undetermined`, without asking.
/// - `requestPermission` asks, if the person hasn't been asked, and calls
///   back `{ permission }` once they answer. iOS has no call that only asks:
///   Core Motion asks as the app first reads the pedometer, so this reads the
///   last minute's steps and throws them away.
/// - `availability` calls back `{ steps }`: whether the phone counts steps.
///   The Simulator doesn't.
/// - `startSteps(id)` asks first if it needs to, starts counting for the
///   subscription `id`, and calls back `{ since }`, the time it counts from
///   in milliseconds since the epoch; or `{ error, message }`:
///   `permission-denied`, `unavailable` without a step counter, `failed`.
///   Each new count goes to the runtime as the `angularLynxSteps` global
///   event, `{ id, steps, timestamp }`, and an error that stops it as
///   `{ id, error, message }`.
/// - `stopSteps(id)` stops it, and doesn't call back.
/// - `stepsBetween(start, end)` takes milliseconds since the epoch, asks
///   first if it needs to, and calls back `{ steps }`, from the history
///   `CMPedometer` keeps (the last seven days), or `{ error, message }`.
///
/// `CMPedometer` counts on while the app is suspended: its updates stop
/// then, and arrive as the app comes back, each counted from the start. They
/// can be several at once, one for each count it made meanwhile (four after
/// 31 seconds away, on an iPhone 14 Pro with iOS 27.2.1), so the last has
/// the total, not the first.
///
/// App Review asks about Core Motion's pedometer in an app without
/// `NSMotionUsageDescription`, which the generator writes only for an app
/// whose angular.json sets `permissions.motion`, so it keeps this file only
/// then, and LynxViewController registers the class by its Objective-C name
/// instead of naming it.
@objc(AngularLynxPedometerModule)
final class PedometerModule: NSObject, LynxContextModule {
  static var name: String { "AngularLynxPedometer" }

  static var methodLookup: [String: String] {
    [
      "permission": NSStringFromSelector(#selector(permission(_:))),
      "requestPermission": NSStringFromSelector(#selector(requestPermission(_:))),
      "availability": NSStringFromSelector(#selector(availability(_:))),
      "startSteps": NSStringFromSelector(#selector(startSteps(_:callback:))),
      "stopSteps": NSStringFromSelector(#selector(stopSteps(_:))),
      "stepsBetween": NSStringFromSelector(#selector(stepsBetween(_:end:callback:))),
    ]
  }

  static let event = "angularLynxSteps"

  private weak var context: LynxContext?
  /// Everything below belongs to this queue, and the pedometers' handlers
  /// hop onto it. Lynx calls modules on threads of its own.
  private let queue = DispatchQueue(label: "dev.angularlynx.pedometer")
  /// A pedometer for each subscription: each counts from its own start, and
  /// a `CMPedometer` runs one update at a time.
  private var counting: [Int: CMPedometer] = [:]
  /// The pedometers asking or reading the history, kept until they answer:
  /// Core Motion drops the handler of one that's let go.
  private var querying: Set<CMPedometer> = []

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

  /// The LynxView is going: nothing should go on counting for it.
  func destroy() {
    queue.async {
      self.counting.values.forEach { $0.stopUpdates() }
      self.counting.removeAll()
    }
  }

  @objc func permission(_ callback: @escaping LynxCallbackBlock) {
    callback(["permission": Self.currentPermission()])
  }

  @objc func requestPermission(_ callback: @escaping LynxCallbackBlock) {
    ask { callback(["permission": $0]) }
  }

  @objc func availability(_ callback: @escaping LynxCallbackBlock) {
    callback(["steps": CMPedometer.isStepCountingAvailable()])
  }

  @objc func startSteps(_ id: Double, callback: @escaping LynxCallbackBlock) {
    // The runtime's ids are whole numbers; Int() would end the app on one
    // that isn't, from anything else that calls the module.
    guard let id = Int(exactly: id) else {
      callback(Self.failure("failed", "The subscription's id isn't a whole number."))
      return
    }
    guard CMPedometer.isStepCountingAvailable() else {
      callback(Self.failure("unavailable", Self.noStepCounter))
      return
    }
    ask { permission in
      guard permission == "granted" else {
        callback(Self.failure("permission-denied", Self.refused))
        return
      }
      self.queue.async {
        // The runtime never gives an id twice; another caller that does
        // replaces the count.
        self.counting.removeValue(forKey: id)?.stopUpdates()
        let pedometer = CMPedometer()
        let since = Date()
        self.counting[id] = pedometer
        pedometer.startUpdates(from: since) { [weak self] data, error in
          self?.queue.async { self?.update(id, pedometer, data, error) }
        }
        callback(["since": since.timeIntervalSince1970 * 1000])
      }
    }
  }

  @objc func stopSteps(_ id: Double) {
    guard let id = Int(exactly: id) else { return }
    queue.async { self.counting.removeValue(forKey: id)?.stopUpdates() }
  }

  @objc func stepsBetween(
    _ start: Double, end: Double, callback: @escaping LynxCallbackBlock
  ) {
    guard CMPedometer.isStepCountingAvailable() else {
      callback(Self.failure("unavailable", Self.noStepCounter))
      return
    }
    let from = Date(timeIntervalSince1970: start / 1000)
    let to = Date(timeIntervalSince1970: end / 1000)
    query(from: from, to: to) { data, error in
      if let data {
        callback(["steps": data.numberOfSteps.intValue])
      } else {
        callback(Self.failure(error))
      }
    }
  }

  /// Hands a count, or the error that stopped it, to the runtime, for a
  /// subscription that's still counting with this pedometer. On the queue.
  private func update(_ id: Int, _ pedometer: CMPedometer, _ data: CMPedometerData?, _ error: Error?) {
    guard counting[id] === pedometer else { return }
    if let data {
      send([
        "id": id,
        "steps": data.numberOfSteps.intValue,
        "timestamp": data.endDate.timeIntervalSince1970 * 1000,
      ])
    } else {
      // The person took the permission back in Settings, say: Core Motion
      // sends nothing more.
      pedometer.stopUpdates()
      counting.removeValue(forKey: id)
      send(["id": id].merging(Self.failure(error)) { $1 })
    }
  }

  private func send(_ event: [String: Any]) {
    context?.sendGlobalEvent(Self.event, withParams: [event])
  }

  /// Asks, if the person hasn't been asked, and calls back with the
  /// permission after. A phone without a step counter can't ask: Core
  /// Motion answers at once that it has none, and the person isn't asked.
  private func ask(_ done: @escaping (String) -> Void) {
    guard CMPedometer.authorizationStatus() == .notDetermined,
      CMPedometer.isStepCountingAvailable()
    else {
      done(Self.currentPermission())
      return
    }
    // Core Motion shows its prompt as the app first reads the pedometer, and
    // answers the read once the person has chosen.
    let now = Date()
    query(from: now.addingTimeInterval(-60), to: now) { _, _ in
      done(Self.currentPermission())
    }
  }

  /// Reads the history with a pedometer kept until it answers.
  private func query(
    from: Date, to: Date, _ done: @escaping (CMPedometerData?, Error?) -> Void
  ) {
    queue.async {
      let pedometer = CMPedometer()
      self.querying.insert(pedometer)
      pedometer.queryPedometerData(from: from, to: to) { [weak self] data, error in
        self?.queue.async { self?.querying.remove(pedometer) }
        done(data, error)
      }
    }
  }

  private static func currentPermission() -> String {
    switch CMPedometer.authorizationStatus() {
    case .authorized: return "granted"
    case .notDetermined: return "undetermined"
    // Restricted is a policy on the phone, which the person can't change
    // in the app either.
    case .denied, .restricted: return "denied"
    @unknown default: return "denied"
    }
  }

  private static let noStepCounter = "This phone doesn't count steps."
  private static let refused =
    "The person didn't allow the app to count their steps. Only Settings can change that now."

  private static func failure(_ code: String, _ message: String) -> [String: Any] {
    ["error": code, "message": message]
  }

  /// Core Motion's error as the runtime's codes.
  private static func failure(_ error: Error?) -> [String: Any] {
    let code = (error as NSError?).flatMap { error in
      error.domain == CMErrorDomain ? CMError(rawValue: UInt32(error.code)) : nil
    }
    switch code {
    case CMErrorMotionActivityNotAuthorized, CMErrorNotAuthorized:
      return failure("permission-denied", refused)
    case CMErrorMotionActivityNotAvailable, CMErrorNotAvailable:
      return failure("unavailable", noStepCounter)
    default:
      return failure("failed", error?.localizedDescription ?? "The steps couldn't be counted.")
    }
  }
}
