import HomeKit
import Lynx
import UIKit

/// The native module behind the runtime's `LynxAppleHome`, which calls it as
/// `NativeModules.AngularLynxAppleHome` (from the background thread, where
/// NativeModules lives).
///
/// - `permission` answers `{ permission }`: `granted`, `denied` or
///   `undetermined`, without asking.
/// - `requestPermission` asks if the person hasn't answered, and answers
///   `{ permission }`, still `undetermined` when iOS couldn't ask.
/// - `homes` asks if it needs to, and answers `{ permission, homes }`, each
///   `{ id, name, rooms }`.
/// - `accessories` takes `{ home?, states }`, a home's id and the kinds of
///   state to ask for, asks the person if it needs to, and answers
///   `{ permission, accessories }`, each `{ id, name, homeId, room?,
///   reachable, states }`, and each of those `{ kind, name, value }`.
/// - `watch` takes an id and options, and sends the runtime `DataWatches`'
///   event after each change until `unwatch` takes the id. The runtime calls
///   it only once the person has allowed access.
/// `homes` and `accessories` answer `{ error, message }` instead when they
/// can't read.
///
/// The generator leaves this file out of an app whose angular.json doesn't
/// set `permissions.appleHome`: iOS ends an app that reads the home without
/// NSHomeKitUsageDescription, and App Review asks about HomeKit code an app
/// gives no reason for. LynxViewController registers the module by its
/// Objective-C name only when it's there, hence the `@objc` name.
@objc(AngularLynxAppleHomeModule)
final class AppleHomeModule: NSObject, LynxContextModule {
  static var name: String { "AngularLynxAppleHome" }

  static var methodLookup: [String: String] {
    [
      "permission": NSStringFromSelector(#selector(permission(_:))),
      "requestPermission": NSStringFromSelector(#selector(requestPermission(_:))),
      "homes": NSStringFromSelector(#selector(homes(_:))),
      "accessories": NSStringFromSelector(#selector(accessories(_:callback:))),
      "watch": NSStringFromSelector(#selector(watch(_:options:))),
      "unwatch": NSStringFromSelector(#selector(unwatch(_:))),
    ]
  }

  /// How long the accessories have to answer, in seconds. One that's asleep
  /// or gone can take HomeKit far longer to give up on.
  private static let answerLimit = 10.0

  /// Who hears about changes to the data this module reads.
  private let watches: DataWatches

  // Swift can't import an optional initializer as optional, so all of Lynx's
  // are required here. Registered without a param, the module ignores it.
  override init() {
    watches = DataWatches(module: Self.name)
    super.init()
  }

  init(param: Any) {
    watches = DataWatches(module: Self.name)
    super.init()
  }

  init(lynxContext context: LynxContext) {
    watches = DataWatches(module: Self.name, context: context)
    super.init()
  }

  init(lynxContext context: LynxContext, withParam param: Any) {
    watches = DataWatches(module: Self.name, context: context)
    super.init()
  }

  /// The LynxView is going.
  func destroy() {
    watches.removeAll()
  }

  @objc func permission(_ callback: @escaping LynxCallbackBlock) {
    DispatchQueue.main.async {
      HomeAccess.shared.status { callback(["permission": $0]) }
    }
  }

  @objc func requestPermission(_ callback: @escaping LynxCallbackBlock) {
    DispatchQueue.main.async {
      HomeAccess.shared.request { callback(["permission": $0]) }
    }
  }

  @objc func watch(_ id: Double, options: [String: Any]) {
    watches.add(id) { HomeAccess.shared.observe($0) }
  }

  @objc func unwatch(_ id: Double) {
    watches.remove(id)
  }

  @objc func homes(_ callback: @escaping LynxCallbackBlock) {
    withHomes(callback) { homes in
      callback([
        "permission": "granted",
        "homes": homes.map { home -> [String: Any] in
          [
            "id": home.uniqueIdentifier.uuidString,
            "name": home.name,
            "rooms": home.rooms.map(\.name),
          ]
        },
      ])
    }
  }

  @objc func accessories(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let homeID = options["home"] as? String
    let kinds = Set(options["states"] as? [String] ?? [])
    withHomes(callback) { homes in
      let homes = homes.filter { homeID == nil || $0.uniqueIdentifier.uuidString == homeID }
      let asked = homes.flatMap(\.accessories).filter(\.isReachable)
        .flatMap(\.services).flatMap(\.characteristics)
        .filter { characteristic in
          HomeStateKind.of(characteristic).map { kinds.contains($0.name) } == true
            && characteristic.properties.contains(HMCharacteristicPropertyReadable)
        }
      Self.read(asked) { answered in
        callback([
          "permission": "granted",
          "accessories": homes.flatMap { home in
            home.accessories.map { Self.answer(for: $0, in: home, answered: answered) }
          },
        ])
      }
    }
  }

  /// Runs `read` on the main thread with the person's homes once they've
  /// allowed access, asking first if they haven't answered, or calls back
  /// with their refusal.
  private func withHomes(
    _ callback: @escaping LynxCallbackBlock, _ read: @escaping ([HMHome]) -> Void
  ) {
    DispatchQueue.main.async {
      HomeAccess.shared.request { status in
        switch status {
        case "granted":
          HomeAccess.shared.homes { homes in
            if let homes {
              read(homes)
            } else {
              callback(["error": "failed", "message": "The Home app's data didn't load."])
            }
          }
        case "undetermined":
          // Still not answered, which isn't a refusal.
          callback(["error": "failed", "message": "iOS didn't ask the person."])
        default:
          callback([
            "error": "permission-denied",
            "message": "The person didn't allow the app to read their home.",
          ])
        }
      }
    }
  }

  /// Asks each characteristic for its value now, and calls `done` with the
  /// ones that answered, once all have or `answerLimit` is over. HomeKit
  /// answers on the main thread, where this runs too.
  private static func read(
    _ characteristics: [HMCharacteristic], done: @escaping (Set<UUID>) -> Void
  ) {
    var answered = Set<UUID>()
    var finished = false
    let finish = {
      guard !finished else { return }
      finished = true
      done(answered)
    }
    let group = DispatchGroup()
    for characteristic in characteristics {
      group.enter()
      characteristic.readValue { error in
        if error == nil { answered.insert(characteristic.uniqueIdentifier) }
        group.leave()
      }
    }
    group.notify(queue: .main, execute: finish)
    DispatchQueue.main.asyncAfter(deadline: .now() + answerLimit, execute: finish)
  }

  /// An accessory with the states that `answered`. HomeKit also keeps the
  /// last value of the others, which can be days old, so they're left out.
  private static func answer(
    for accessory: HMAccessory, in home: HMHome, answered: Set<UUID>
  ) -> [String: Any] {
    // Read once, since an accessory can drop off after some of it answered:
    // one the phone can't reach has no states.
    let reachable = accessory.isReachable
    let services = reachable ? accessory.services : []
    var answer: [String: Any] = [
      "id": accessory.uniqueIdentifier.uuidString,
      "name": accessory.name,
      "homeId": home.uniqueIdentifier.uuidString,
      "reachable": reachable,
      "states": services.flatMap { service in
        service.characteristics
          .filter { answered.contains($0.uniqueIdentifier) }
          .compactMap { characteristic -> [String: Any]? in
            guard let kind = HomeStateKind.of(characteristic),
              let value = kind.value(characteristic.value)
            else { return nil }
            return ["kind": kind.name, "name": service.name, "value": value]
          }
      },
    ]
    // HomeKit keeps the ones without a room in one named after the home.
    if let room = accessory.room,
      room.uniqueIdentifier != home.roomForEntireHome().uniqueIdentifier
    {
      answer["room"] = room.name
    }
    return answer
  }
}

/// One of the states `LynxAppleHome` names, and how to read it from the
/// number HomeKit has for it.
private struct HomeStateKind {
  let name: String
  let from: (NSNumber) -> Any?

  func value(_ value: Any?) -> Any? {
    (value as? NSNumber).flatMap(from)
  }

  static func of(_ characteristic: HMCharacteristic) -> HomeStateKind? {
    all[characteristic.characteristicType]
  }

  private static let all: [String: HomeStateKind] = [
    HMCharacteristicTypeCurrentTemperature: number("temperature"),
    HMCharacteristicTypeTargetTemperature: number("targetTemperature"),
    HMCharacteristicTypeCurrentHeatingCooling: name("heating", ["off", "heat", "cool"]),
    HMCharacteristicTypeCurrentRelativeHumidity: number("humidity"),
    HMCharacteristicTypeCurrentLightLevel: number("light"),
    HMCharacteristicTypeAirQuality: name(
      "airQuality", ["unknown", "excellent", "good", "fair", "inferior", "poor"]),
    HMCharacteristicTypeCarbonDioxideLevel: number("carbonDioxide"),
    HMCharacteristicTypeCarbonMonoxideDetected: flag("carbonMonoxide"),
    HMCharacteristicTypeSmokeDetected: flag("smoke"),
    HMCharacteristicTypeLeakDetected: flag("leak"),
    HMCharacteristicTypeMotionDetected: flag("motion"),
    HMCharacteristicTypeOccupancyDetected: flag("occupied"),
    // A contact sensor says 0 while its halves touch, with the door closed.
    HMCharacteristicTypeContactState: flag("open"),
    HMCharacteristicTypeCurrentDoorState: name(
      "door", ["open", "closed", "opening", "closing", "stopped"]),
    HMCharacteristicTypeCurrentLockMechanismState: name(
      "lock", ["unlocked", "locked", "jammed", "unknown"]),
    HMCharacteristicTypeCurrentPosition: number("position"),
    // Lights and outlets have the first, and newer fans, purifiers and
    // heaters the second.
    HMCharacteristicTypePowerState: flag("on"),
    HMCharacteristicTypeActive: flag("on"),
    HMCharacteristicTypeBrightness: number("brightness"),
    HMCharacteristicTypeBatteryLevel: number("battery"),
  ]

  private static func number(_ name: String) -> HomeStateKind {
    HomeStateKind(name: name) { $0.doubleValue.isFinite ? $0.doubleValue : nil }
  }

  private static func flag(_ name: String) -> HomeStateKind {
    HomeStateKind(name: name) { $0.intValue != 0 }
  }

  /// A state HomeKit numbers from 0, in the order of `names`.
  private static func name(_ name: String, _ names: [String]) -> HomeStateKind {
    HomeStateKind(name: name) { names.indices.contains($0.intValue) ? names[$0.intValue] : nil }
  }
}

/// The app's one HMHomeManager. Only on the main thread, where HomeKit calls
/// its delegate.
///
/// iOS asks the person as the first manager is made, and only a manager can
/// say what they answered. So whether they've been asked is kept in the app's
/// own defaults, and `status` makes no manager before.
private final class HomeAccess: NSObject, HMHomeManagerDelegate, HMHomeDelegate,
  HMAccessoryDelegate
{
  static let shared = HomeAccess()

  private static let askedKey = "dev.angularlynx.apple-home.asked"

  /// How long HomeKit has to answer the app, in seconds, not counting the
  /// time the person takes.
  private static let answerLimit = 10.0

  private var manager: HMHomeManager?
  private var loaded = false
  /// Who to call after a change, by an id of their own.
  private var observers: [UUID: () -> Void] = [:]

  /// `granted`, `denied` or `undetermined`, without asking.
  func status(_ done: @escaping (String) -> Void) {
    guard manager != nil || UserDefaults.standard.bool(forKey: Self.askedKey) else {
      done("undetermined")
      return
    }
    request(done)
  }

  /// Asks if the person hasn't answered. `undetermined` when iOS can't.
  func request(_ done: @escaping (String) -> Void) {
    let manager = start()
    wait(until: { manager.authorizationStatus.contains(.determined) }) { determined in
      guard determined else {
        done("undetermined")
        return
      }
      UserDefaults.standard.set(true, forKey: Self.askedKey)
      done(manager.authorizationStatus.contains(.authorized) ? "granted" : "denied")
    }
  }

  /// The person's homes, which HomeKit loads after the manager is made, or
  /// nil when it doesn't.
  func homes(_ done: @escaping ([HMHome]?) -> Void) {
    let manager = start()
    wait(until: { self.loaded }) { done($0 ? manager.homes : nil) }
  }

  /// Calls `changed` after each change to the homes, the accessories or what
  /// an accessory says of itself, until the closure it answers with is called.
  func observe(_ changed: @escaping () -> Void) -> () -> Void {
    let id = UUID()
    observers[id] = changed
    homes { _ in self.follow() }
    return {
      self.observers[id] = nil
      self.follow()
    }
  }

  /// Hears the accessories while something observes them. One that can tell
  /// the phone by itself what changed does so only when asked to.
  private func follow() {
    guard let manager else { return }
    let on = !observers.isEmpty
    for home in manager.homes {
      home.delegate = on ? self : nil
      for accessory in home.accessories {
        accessory.delegate = on ? self : nil
        for characteristic in accessory.services.flatMap(\.characteristics)
        where HomeStateKind.of(characteristic) != nil
          && characteristic.properties.contains(HMCharacteristicPropertySupportsEventNotification)
          && characteristic.isNotificationEnabled != on
        {
          characteristic.enableNotification(on) { _ in }
        }
      }
    }
  }

  /// Something changed. What's new has to be followed too.
  private func changed() {
    guard !observers.isEmpty else { return }
    follow()
    observers.values.forEach { $0() }
  }

  func homeManagerDidUpdateHomes(_ manager: HMHomeManager) {
    if loaded {
      changed()
    } else {
      // The homes loading isn't a change. They can take longer than `observe`
      // waits for them, so what observes is started here too.
      loaded = true
      follow()
    }
  }

  func homeDidUpdateName(_ home: HMHome) { changed() }
  func home(_ home: HMHome, didAdd accessory: HMAccessory) { changed() }
  func home(_ home: HMHome, didRemove accessory: HMAccessory) { changed() }
  func home(_ home: HMHome, didUpdate room: HMRoom, for accessory: HMAccessory) { changed() }
  func home(_ home: HMHome, didAdd room: HMRoom) { changed() }
  func home(_ home: HMHome, didRemove room: HMRoom) { changed() }
  func home(_ home: HMHome, didUpdateNameFor room: HMRoom) { changed() }

  func accessoryDidUpdateName(_ accessory: HMAccessory) { changed() }
  func accessoryDidUpdateServices(_ accessory: HMAccessory) { changed() }
  func accessoryDidUpdateReachability(_ accessory: HMAccessory) { changed() }
  func accessory(_ accessory: HMAccessory, didUpdateNameFor service: HMService) { changed() }
  func accessory(
    _ accessory: HMAccessory, service: HMService,
    didUpdateValueFor characteristic: HMCharacteristic
  ) { changed() }

  private func start() -> HMHomeManager {
    if let manager { return manager }
    let manager = HMHomeManager()
    manager.delegate = self
    self.manager = manager
    return manager
  }

  /// Calls `done` with true once `ready` is, or with false after
  /// `answerLimit`. iOS's prompt makes the app inactive, and that time
  /// doesn't count, so the person can take as long as they like.
  private func wait(
    until ready: @escaping () -> Bool, left: Double = answerLimit, done: @escaping (Bool) -> Void
  ) {
    guard !ready() else {
      done(true)
      return
    }
    guard left > 0 else {
      done(false)
      return
    }
    let step = 0.1
    DispatchQueue.main.asyncAfter(deadline: .now() + step) {
      let asking = UIApplication.shared.applicationState == .inactive
      self.wait(until: ready, left: asking ? left : left - step, done: done)
    }
  }
}
