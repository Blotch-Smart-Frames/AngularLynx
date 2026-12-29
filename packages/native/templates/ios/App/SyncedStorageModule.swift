import Foundation
import Lynx

/// The native module behind the runtime's `LynxSyncedStorage`, which calls it
/// as `NativeModules.AngularLynxSyncedStorage` (from the background thread,
/// where NativeModules lives).
///
/// - `read` takes `{ keys? }`, all of them without it, and answers `{ entries,
///   count, bytes }`: each entry `{ key, synced?, kept? }` with the text in
///   iCloud's store and the one this phone wrote last, and how many keys there
///   are in all and how much they take. A value in iCloud's store that isn't a
///   text, which other code of the app's put there, is an empty one.
/// - `write` takes `{ changes }`, each `{ key, synced?, kept?, entry? }`: the
///   texts that were read, and the one to keep, or none to drop the key. It
///   answers `{ written }`, which is false, with nothing changed, when one of
///   them isn't what was read any more.
/// - `sync` asks iCloud for what's new, and answers `{ differing }`, the keys
///   under which iCloud's store hasn't what this phone wrote last. iCloud
///   doesn't say whether this phone's values got there.
/// - `permission` and `requestPermission` answer `{ permission }`, which is
///   always `granted`: iOS has nothing to ask the person, and doesn't tell an
///   app whether they're signed in to iCloud.
/// `read` and `write` answer `{ error, message }` instead when they can't.
///
/// The global event `angularLynxSyncedStorage` tells every page the `keys`
/// that iCloud changed. Which of the two texts under a key is the newer is for
/// the runtime to say, and it puts this phone's back when iCloud dropped it.
///
/// The generator leaves this file, AppDelegate's lines that start it and the
/// iCloud entitlement out of an app whose angular.json doesn't set
/// `syncedStorage`. LynxViewController registers the module by its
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
    SyncedStorage.shared.answer(callback) { try $0.read(options["keys"] as? [String]) }
  }

  @objc func write(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let changes = options["changes"] as? [[String: Any]] ?? []
    SyncedStorage.shared.answer(callback) { ["written": try $0.write(changes)] }
  }

  @objc func sync(_ callback: @escaping LynxCallbackBlock) {
    SyncedStorage.shared.answer(callback) { ["differing": try $0.sync()] }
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

/// iCloud's key-value store, and beside it what this phone wrote last, in a
/// file. iCloud drops a write when another device changed the key shortly
/// before, even when this phone's change is the newer one, and says so only
/// by sending the other value.
///
/// One for the whole app, whose work runs in order on a queue of its own: a
/// background refresh has a page of its own, which goes on when the person
/// opens the app meanwhile, and each page writes the whole file.
final class SyncedStorage {
  static let shared = SyncedStorage()

  private struct Failure: Error {
    let code: String
    let message: String

    static let unread = Failure(code: "failed", message: "The phone couldn't read the saved values.")
  }

  private static let version = 1

  /// The longest key every version of iCloud's store takes, in bytes. It ends
  /// the app over a longer one.
  private static let longestKey = 64

  private let cloud = NSUbiquitousKeyValueStore.default
  private let queue = DispatchQueue(label: "dev.angularlynx.synced-storage")
  private let pages = NSHashTable<SyncedStorageModule>.weakObjects()

  /// This phone's own texts by key, once they're read from the file.
  private var loaded: [String: String]?

  private init() {}

  /// Called as the app launches: iCloud tells it what changed meanwhile, also
  /// that somebody else has signed in.
  func start() {
    NotificationCenter.default.addObserver(
      forName: NSUbiquitousKeyValueStore.didChangeExternallyNotification, object: cloud, queue: nil
    ) { [self] news in
      let reason = news.userInfo?[NSUbiquitousKeyValueStoreChangeReasonKey] as? Int
      let keys = news.userInfo?[NSUbiquitousKeyValueStoreChangedKeysKey] as? [String] ?? []
      queue.async { self.changed(keys, isNewAccount: reason == NSUbiquitousKeyValueStoreAccountChange) }
    }
    queue.async { self.cloud.synchronize() }
  }

  func add(_ page: SyncedStorageModule) {
    queue.async { self.pages.add(page) }
  }

  /// Answers `callback` once with what `work` makes, on the queue.
  func answer(
    _ callback: @escaping LynxCallbackBlock,
    _ work: @escaping (SyncedStorage) throws -> [String: Any]
  ) {
    queue.async {
      do {
        callback(try work(self))
      } catch let failure as Failure {
        callback(["error": failure.code, "message": failure.message])
      } catch {
        callback(["error": "failed", "message": error.localizedDescription])
      }
    }
  }

  func sync() throws -> [String] {
    cloud.synchronize()
    return try load().filter { !Self.isSame($0.value, cloud.string(forKey: $0.key)) }.map(\.key)
  }

  func read(_ wanted: [String]?) throws -> [String: Any] {
    let kept = try load()
    let synced = cloud.dictionaryRepresentation.mapValues { $0 as? String ?? "" }
    let keys = Set(synced.keys).union(kept.keys)
    let entries = (wanted.map { keys.intersection($0) } ?? keys).map { key -> [String: String] in
      var entry = ["key": key]
      entry["synced"] = synced[key]
      entry["kept"] = kept[key]
      return entry
    }
    let bytes = keys.reduce(0) { sum, key in
      sum + key.utf8.count + max(synced[key]?.utf8.count ?? 0, kept[key]?.utf8.count ?? 0)
    }
    return ["entries": entries, "count": keys.count, "bytes": bytes]
  }

  func write(_ changes: [[String: Any]]) throws -> Bool {
    var kept = try load()
    let synced = cloud.dictionaryRepresentation
    let entries = changes.compactMap { change in
      (change["key"] as? String).map { (key: $0, change: change) }
    }
    for (key, change) in entries {
      guard key.utf8.count <= Self.longestKey else {
        throw Failure(code: "failed", message: "iCloud takes no key this long.")
      }
      guard
        Self.isSame(change["synced"], synced[key].map { $0 as? String ?? "" }),
        Self.isSame(change["kept"], kept[key])
      else { return false }
    }
    for (key, change) in entries { kept[key] = change["entry"] as? String }
    // First, since iCloud's store can drop what it's given.
    try save(kept)
    for (key, change) in entries {
      if let entry = change["entry"] as? String {
        // The runtime takes in another phone's text by writing it back, which
        // is no news to iCloud.
        if !Self.isSame(entry, synced[key] as? String) { cloud.set(entry, forKey: key) }
      } else {
        cloud.removeObject(forKey: key)
      }
    }
    return true
  }

  /// Not `==`, which takes an accented letter for the same however it's
  /// written.
  private static func isSame(_ read: Any?, _ now: String?) -> Bool {
    switch (read as? String, now) {
    case (nil, nil): return true
    case let (read?, now?): return read.utf8.elementsEqual(now.utf8)
    default: return false
    }
  }

  private func changed(_ news: [String], isNewAccount: Bool) {
    var forgotten: [String] = []
    // iOS put the new account's values in place of the others, and this
    // phone's belong to those. But when some of them are still there, iCloud
    // brought them along: the person had no account, and has signed in.
    if isNewAccount, let kept = try? load(),
      !kept.contains(where: { Self.isSame($0.value, cloud.string(forKey: $0.key)) }),
      (try? save([:])) != nil
    {
      forgotten = Array(kept.keys)
    }
    let keys = Array(Set(news).union(forgotten))
    guard !keys.isEmpty else { return }
    for page in pages.allObjects {
      DispatchQueue.main.async { page.hear(keys) }
    }
  }

  /// In a backup too, for a person who isn't signed in to iCloud. On another
  /// phone, whatever changed later still wins.
  private func location() throws -> URL {
    try FileManager.default.url(
      for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
    ).appendingPathComponent("angular-lynx-synced-storage.json")
  }

  private func load() throws -> [String: String] {
    if let loaded { return loaded }
    let file = try location()
    let data: Data
    do {
      data = try Data(contentsOf: file)
    } catch CocoaError.fileReadNoSuchFile {
      loaded = [:]
      return [:]
    } catch {
      // Such as before the phone is first unlocked. The values are there.
      throw Failure.unread
    }
    let saved = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    let version = saved?["version"] as? Int
    if let version, version > Self.version {
      throw Failure(
        code: "unreadable", message: "A newer version of the app saved the values on this phone.")
    }
    if version == Self.version, let entries = saved?["entries"] as? [String: String] {
      loaded = entries
      return entries
    }
    // The file is only ever replaced whole, so the storage damaged it. It
    // stays, for whoever can make something of it.
    let damaged = file.appendingPathExtension("damaged")
    try? FileManager.default.removeItem(at: damaged)
    guard (try? FileManager.default.moveItem(at: file, to: damaged)) != nil else {
      throw Failure.unread
    }
    loaded = [:]
    return [:]
  }

  /// The phone has them, or this throws and nothing changed.
  private func save(_ entries: [String: String]) throws {
    do {
      let saved: [String: Any] = ["version": Self.version, "entries": entries]
      try JSONSerialization.data(withJSONObject: saved).write(to: location(), options: .atomic)
    } catch {
      throw Failure(
        code: "failed", message: "The phone couldn't save the value. Its storage may be full.")
    }
    loaded = entries
  }
}
