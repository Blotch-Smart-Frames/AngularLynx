import Foundation
import Lynx

/// The native module behind the runtime's `LynxSyncedStorage`, which calls it
/// as `NativeModules.AngularLynxSyncedStorage` (from the background thread,
/// where NativeModules lives).
///
/// - `read` takes `{ keys? }`, all of them without it, and answers `{ entries,
///   count, bytes }`: each entry `{ key, entry }` with the text that's kept,
///   and how many keys there are in all and how much they take. A value in
///   iCloud's store that isn't a text, which other code of the app's put
///   there, is an empty one.
/// - `write` takes `{ changes }`, each `{ key, was?, entry? }`: the text that
///   was read, and the one to keep, or none to drop the key. It answers
///   `{ written }`, which is false, with nothing changed, when one of them
///   isn't what was read any more.
/// - `sync` asks iCloud for what's new, and answers `{ sends }`: whether
///   iCloud gets what this phone saves, as far as an app can know. The runtime
///   says `unknown` either way, since iCloud never says that it has a value.
/// - `permission` and `requestPermission` answer `{ permission }`, which is
///   always `granted`: iOS has nothing to ask the person, and doesn't tell an
///   app whether they're signed in to iCloud.
/// `read`, `write` and `sync` answer `{ error, message }` instead when they
/// can't.
///
/// The global event `angularLynxSyncedStorage` tells every page the `keys`
/// that changed, once this phone has the new values. `SyncedValues` decides
/// which those are, and whose.
///
/// The generator leaves this file, SyncedValues.swift, AppDelegate's lines
/// that start it and the iCloud entitlement out of an app whose angular.json
/// doesn't set `syncedStorage`. LynxViewController registers the module by its
/// Objective-C name only when it's there, hence the `@objc` name.
@objc(AngularLynxSyncedStorageModule)
final class SyncedStorageModule: NSObject, LynxContextModule {
  static var name: String { "AngularLynxSyncedStorage" }

  static var methodLookup: [String: String] {
    [
      "read": NSStringFromSelector(#selector(read(_:callback:))),
      "write": NSStringFromSelector(#selector(write(_:callback:))),
      "sync": NSStringFromSelector(#selector(sync(_:))),
      "permission": NSStringFromSelector(#selector(permission(_:))),
      "requestPermission": NSStringFromSelector(#selector(requestPermission(_:))),
    ]
  }

  private weak var context: LynxContext?

  // Swift can't import an optional initializer as optional, so all of Lynx's
  // are required here. Registered without a param, the module ignores it.
  override init() {
    super.init()
  }

  init(param: Any) {
    super.init()
  }

  init(lynxContext context: LynxContext) {
    self.context = context
    super.init()
    SyncedStorage.shared.add(self)
  }

  init(lynxContext context: LynxContext, withParam param: Any) {
    self.context = context
    super.init()
    SyncedStorage.shared.add(self)
  }

  @objc func read(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    SyncedStorage.shared.answer(callback) { values in
      let reading = try values.read(options["keys"] as? [String])
      return [
        "entries": reading.entries.map { ["key": $0.key, "entry": $0.value] },
        "count": reading.count,
        "bytes": reading.bytes,
      ]
    }
  }

  @objc func write(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let changes = (options["changes"] as? [[String: Any]] ?? []).compactMap { change in
      (change["key"] as? String).map {
        SyncedValues.Change(
          key: $0, was: change["was"] as? String, entry: change["entry"] as? String)
      }
    }
    SyncedStorage.shared.answer(callback) { ["written": try $0.write(changes)] }
  }

  @objc func sync(_ callback: @escaping LynxCallbackBlock) {
    SyncedStorage.shared.answer(callback) { ["sends": try $0.sync()] }
  }

  @objc func permission(_ callback: @escaping LynxCallbackBlock) {
    callback(["permission": "granted"])
  }

  @objc func requestPermission(_ callback: @escaping LynxCallbackBlock) {
    callback(["permission": "granted"])
  }

  func hear(_ keys: [String]) {
    context?.sendGlobalEvent("angularLynxSyncedStorage", withParams: [["keys": keys]])
  }
}

/// Here and not beside the protocol, whose file has to compile on Linux.
extension NSUbiquitousKeyValueStore: SyncedStore {}

/// The app's one `SyncedValues`, whose work runs in order on a queue of its
/// own: a background refresh has a page of its own, which goes on when the
/// person opens the app meanwhile, and each page writes the whole file.
final class SyncedStorage {
  static let shared = SyncedStorage()

  private let queue = DispatchQueue(label: "dev.angularlynx.synced-storage")
  private let pages = NSHashTable<SyncedStorageModule>.weakObjects()

  /// In a backup too, for a person who isn't signed in to iCloud. On another
  /// phone, whatever changed later still wins.
  private lazy var values = SyncedValues(
    file: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("angular-lynx-synced-storage.json"),
    cloud: NSUbiquitousKeyValueStore.default,
    tell: { [weak self] in self?.tell($0) })

  private init() {}

  /// Called as the app launches: iCloud tells it what changed meanwhile, also
  /// that somebody else has signed in.
  func start() {
    NotificationCenter.default.addObserver(
      forName: NSUbiquitousKeyValueStore.didChangeExternallyNotification,
      object: NSUbiquitousKeyValueStore.default, queue: nil
    ) { [self] notification in
      let reason = notification.userInfo?[NSUbiquitousKeyValueStoreChangeReasonKey] as? Int
      let news: SyncedValues.News
      if reason == NSUbiquitousKeyValueStoreAccountChange {
        news = .newAccount
      } else if reason == NSUbiquitousKeyValueStoreInitialSyncChange {
        news = .firstDownload
      } else {
        news = .other
      }
      // Without the file, it goes by the news once it can read it.
      queue.async { try? self.values.hear(news) }
    }
    queue.async { _ = try? self.values.sync() }
  }

  func add(_ page: SyncedStorageModule) {
    queue.async { self.pages.add(page) }
  }

  /// Answers `callback` once with what `work` makes, on the queue.
  func answer(
    _ callback: @escaping LynxCallbackBlock,
    _ work: @escaping (SyncedValues) throws -> [String: Any]
  ) {
    queue.async {
      do {
        callback(try work(self.values))
      } catch let failure as SyncedValues.Failure {
        callback(["error": failure.code, "message": failure.message])
      } catch {
        callback(["error": "failed", "message": error.localizedDescription])
      }
    }
  }

  private func tell(_ keys: [String]) {
    for page in pages.allObjects {
      DispatchQueue.main.async { page.hear(keys) }
    }
  }
}
