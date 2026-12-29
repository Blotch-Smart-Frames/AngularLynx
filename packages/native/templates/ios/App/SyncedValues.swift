import Foundation

/// What `SyncedValues` uses of iCloud's key-value store, which a test stands
/// in for.
protocol SyncedStore: AnyObject {
  var dictionaryRepresentation: [String: Any] { get }
  func object(forKey key: String) -> Any?
  func set(_ text: String?, forKey key: String)
  func removeObject(forKey key: String)
  @discardableResult func synchronize() -> Bool
}

extension NSUbiquitousKeyValueStore: SyncedStore {}

/// The person's values, in a file on this phone and in iCloud's key-value
/// store, which takes them to their other iPhones. The newest change to a key
/// wins. iCloud can drop a write when another phone changed the key shortly
/// before, so the phone's own copy puts the newer one back.
///
/// **A value never goes to an account it wasn't saved under.** iOS doesn't
/// tell an app whose account the store is, and may change it while the app is
/// closed. So each phone puts a mark of its own in the store, and nothing goes
/// there unless that mark is in it:
///
/// | The store has | What this phone does |
/// | --- | --- |
/// | its mark | Sends and takes in, in the copy it has under that mark |
/// | other phones' values, not its mark | Another account's: sets its copy aside and starts a new one |
/// | nothing | It can't tell: reads and keeps its copy, and sends nothing |
///
/// A copy that was set aside is used again once its mark is back. A mark is
/// never given to the app, and never removed, since a phone without its mark
/// would take its own account for another.
///
/// It isn't safe on two threads at once: `SyncedStorage` has one for the whole
/// app, and a queue. There's no UIKit or Lynx in here, so a Mac runs its tests.
final class SyncedValues {
  /// Why iCloud's store changed, as far as it matters here.
  enum News {
    /// iOS says that somebody else has signed in.
    case newAccount
    /// Apple's own code says that iOS tells this only when the first download
    /// replaced something that was saved before it.
    case firstDownload
    case other
  }

  /// `code` is one of the runtime's `SyncedStorageErrorCode`s.
  struct Failure: Error {
    let code: String
    let message: String

    static let unread = Failure(
      code: "failed", message: "The phone couldn't read the saved values.")
  }

  /// Some of the entries, with how much there is in all.
  struct Reading {
    let entries: [String: String]
    let count: Int
    let bytes: Int
  }

  /// What to keep under `key`, or to drop for nil, if `was` is still there.
  struct Change {
    let key: String
    let was: String?
    let entry: String?
  }

  /// What this phone has for one account.
  private struct Copy: Codable {
    /// The keys of this phone's marks in that account's store, none until the
    /// phone has been in one. It's more than one when a mark came back late.
    var marks: [String] = []
    var entries: [String: String] = [:]

    /// Takes in the store's texts that are newer, and returns the entries
    /// that the store lacks.
    mutating func take(_ texts: [String: String]) -> [(String, String?)] {
      var missing: [(String, String?)] = []
      for (key, theirs) in texts where moment(of: theirs) != nil {
        entries[key] = entries[key].map { newest($0, theirs) } ?? theirs
      }
      for (key, entry) in entries {
        if let theirs = texts[key] {
          if !isSame(newest(theirs, entry), theirs) { missing.append((key, entry)) }
        } else if isForgotten(entry) {
          // Another phone dropped it to make room.
          entries[key] = nil
        } else {
          missing.append((key, entry))
        }
      }
      return missing
    }
  }

  private struct State: Codable {
    var version = SyncedValues.version
    var copy = Copy()
    /// The copies of other accounts, set aside.
    var others: [Copy] = []
  }

  private struct Versioned: Decodable {
    let version: Int
  }

  private static let version = 1

  /// How the key of every phone's mark starts. The runtime refuses such a key
  /// from an app.
  private static let markPrefix = "angular-lynx-phone:"
  private static let markText = #"{"version":1}"#

  /// How every text here starts, in every version, and a mark's too.
  private static let anyText = #"{"version":"#

  /// The longest key every version of iCloud's store takes, in bytes. It ends
  /// the app over a longer one.
  private static let longestKey = 64

  /// The largest whole number JavaScript counts exactly up to.
  private static let lastMoment = 9_007_199_254_740_991

  /// How long a removed key is remembered, as in the runtime's `isForgotten`.
  private static let rememberedFor = 180 * 24 * 60 * 60 * 1000

  private let file: URL
  private let cloud: SyncedStore
  private let makeId: () -> String
  private let tell: ([String]) -> Void

  private var loaded: State?
  /// The marks this phone made since the app started.
  private var marksOfThisRun: Set<String> = []
  /// Whether the account may have changed since then: iOS said so, or the store
  /// lost everything, as it can when somebody signs out.
  private var mayHaveNewAccount = false
  /// What iOS said, until `settle` has gone by it.
  private var news = News.other
  /// What the app has been given or told of.
  private var shown: [String: String]?
  /// The keys of the marks in the store, and this phone's.
  private var marks: Set<String> = []

  /// `tell` gets the keys that changed, but not for a change of the app's own.
  init(
    file: URL, cloud: SyncedStore, makeId: @escaping () -> String = { UUID().uuidString },
    tell: @escaping ([String]) -> Void
  ) {
    self.file = file
    self.cloud = cloud
    self.makeId = makeId
    self.tell = tell
  }

  /// The entries under `keys`, or all of them. The marks count too, since they
  /// take some of the room there is.
  func read(_ keys: [String]?) throws -> Reading {
    let entries = try settle()
    let bytes =
      entries.reduce(0) { $0 + $1.key.utf8.count + $1.value.utf8.count }
      + marks.reduce(0) { $0 + $1.utf8.count + Self.markText.utf8.count }
    return Reading(
      entries: keys.map { keys in entries.filter { keys.contains($0.key) } } ?? entries,
      count: entries.count + marks.count, bytes: bytes)
  }

  /// Makes all of `changes` and returns true, or makes none and returns false
  /// when one of the entries isn't what the caller read any more: another
  /// page, another phone or another account came first.
  func write(_ changes: [Change]) throws -> Bool {
    guard changes.allSatisfy({ $0.key.utf8.count <= Self.longestKey }) else {
      throw Failure(code: "failed", message: "iCloud takes no key this long.")
    }
    var entries = try settle()
    guard changes.allSatisfy({ Self.isSame(entries[$0.key], $0.was) }) else { return false }
    var state = try load()
    if state.copy.marks.isEmpty {
      // The first values in an account that has none.
      state.copy.marks = [newMark()]
      putMark(state.copy.marks[0])
    }
    for change in changes {
      state.copy.entries[change.key] = change.entry
      entries[change.key] = change.entry
    }
    // First, since iCloud's store can drop what it's given.
    try save(state)
    shown = entries
    send(changes.map { ($0.key, $0.entry) })
    return true
  }

  /// Asks iCloud for what's new. Returns whether it gets what this phone
  /// saves, as far as an app can know.
  func sync() throws -> Bool {
    cloud.synchronize()
    try settle()
    return isInStore
  }

  /// iCloud's store has changed.
  func hear(_ news: News) throws {
    switch news {
    case .newAccount:
      mayHaveNewAccount = true
      self.news = news
    case .firstDownload:
      if !mayHaveNewAccount { self.news = news }
    case .other: break
    }
    try settle()
  }

  // MARK: Whose account it is

  /// Finds the copy that belongs to the store's account, takes in what's new
  /// there, and puts back what the store lacks. Everything starts with it:
  /// the store can be another account's from one call to the next. Returns
  /// what the app may see, and tells it what changed.
  @discardableResult
  private func settle() throws -> [String: String] {
    let state = try load()
    let store = cloud.dictionaryRepresentation
    let texts = store.filter { !$0.key.hasPrefix(Self.markPrefix) }
      .mapValues { $0 as? String ?? "" }
    // Not what other code of the app's put there, which it may do in every
    // account, and signed out.
    let isEmpty = !store.values.contains { ($0 as? String)?.hasPrefix(Self.anyText) == true }

    var next = choose(state, store, isEmpty)
    // From here on the copy in use is this account's, unless nothing says
    // whose the store is.
    let missing = isEmpty ? [] : next.copy.take(texts)
    if state.copy.marks != next.copy.marks
      || state.others.map(\.marks) != next.others.map(\.marks)
      || !Self.differing(state.copy.entries, next.copy.entries).isEmpty
    {
      try save(next)
    }
    news = .other
    send(missing)

    marks = Set(store.keys.filter { $0.hasPrefix(Self.markPrefix) }).union(next.copy.marks)
    // A text this version can't read stays in the store, and the runtime says
    // so when the app asks for it.
    let unread = texts.filter { Self.moment(of: $0.value) == nil }
    let entries = next.copy.entries.merging(unread) { _, theirs in theirs }
    let changed = Self.differing(shown ?? state.copy.entries, entries)
    shown = entries
    if !changed.isEmpty { tell(changed) }
    return entries
  }

  /// The state with the copy in use that the table above says, whose mark is
  /// in the store unless that's empty.
  private func choose(_ state: State, _ store: [String: Any], _ isEmpty: Bool) -> State {
    let copies = [state.copy] + state.others
    // The person saved something on a new phone before iCloud's first
    // download, which replaced it. That's their own account, unless one of the
    // copies is older: iOS may do a first download for a new account too.
    let isFirstDownload =
      news == .firstDownload && copies.allSatisfy { marksOfThisRun.isSuperset(of: $0.marks) }
    let isMarked = { (copy: Copy) in copy.marks.contains { store[$0] != nil } }
    let isOurs = { (copy: Copy) in isFirstDownload || isMarked(copy) }

    var next = state
    let ours = copies.filter(isOurs)
    if !ours.isEmpty {
      next.copy = Self.merged(ours)
      next.others = copies.filter { !isOurs($0) && !$0.entries.isEmpty }
    } else if !isEmpty || news == .newAccount {
      next.copy = Copy()
      next.others = copies.filter { !$0.entries.isEmpty }
    } else if !state.copy.marks.isEmpty {
      mayHaveNewAccount = true
    }
    if !isEmpty, !isMarked(next.copy) {
      if next.copy.marks.isEmpty { next.copy.marks = [newMark()] }
      putMark(next.copy.marks[0])
    }
    return next
  }

  /// Whether the store has a mark of the copy in use, and so is the account
  /// its values were saved under.
  private var isInStore: Bool {
    loaded?.copy.marks.contains { cloud.object(forKey: $0) != nil } == true
  }

  /// The one place that gives iCloud a value or takes one out. It looks for
  /// the mark itself, so no caller can send to an account it's unsure of.
  private func send(_ entries: [(String, String?)]) {
    guard isInStore else { return }
    for (key, entry) in entries {
      if let entry { cloud.set(entry, forKey: key) } else { cloud.removeObject(forKey: key) }
    }
  }

  private func newMark() -> String {
    let mark = Self.markPrefix + makeId()
    marksOfThisRun.insert(mark)
    return mark
  }

  /// Before the file has it: if the app ends in between, the phone makes
  /// another mark. The other way round, it would wait for one that never
  /// comes. That's also why it goes to the phone's storage at once.
  private func putMark(_ mark: String) {
    cloud.set(Self.markText, forKey: mark)
    cloud.synchronize()
  }

  // MARK: The texts

  /// Copies whose marks are in one store are one account's.
  private static func merged(_ copies: [Copy]) -> Copy {
    copies.dropFirst().reduce(copies[0]) { all, copy in
      Copy(
        marks: all.marks + copy.marks,
        entries: all.entries.merging(copy.entries, uniquingKeysWith: newest))
    }
  }

  /// Which of two texts under one key to keep: the one that changed last. A
  /// text that can't be read is from a newer version of the app, or damaged,
  /// and neither replaces another nor is replaced.
  ///
  /// Every phone must choose the same one, whichever it had first, or they
  /// would never agree. So two that changed in the same millisecond have an
  /// order too, in which a value comes before its removal.
  ///
  /// Android's `SyncedEntry.newest()` is tested with the same cases.
  static func newest(_ ours: String, _ theirs: String) -> String {
    guard let our = moment(of: ours), let their = moment(of: theirs) else { return ours }
    let isTheirs: Bool
    if our.changed != their.changed {
      isTheirs = their.changed > our.changed
    } else if our.hasValue != their.hasValue {
      isTheirs = their.hasValue
    } else {
      isTheirs = ours.utf16.lexicographicallyPrecedes(theirs.utf16)
    }
    return isTheirs ? theirs : ours
  }

  /// When a text changed, in milliseconds since 1970, and whether it has a
  /// value: one without says that the app removed the key. Nil for a text that
  /// can't be read.
  ///
  /// The runtime writes the parts in this order. The value isn't parsed:
  /// JSONSerialization refuses one with half an emoji, which JavaScript takes.
  private static func moment(of text: String) -> (changed: Int, hasValue: Bool)? {
    let start = #"{"version":1,"changed":"#.utf8
    guard text.utf8.starts(with: start), text.utf8.last == UInt8(ascii: "}") else { return nil }
    let rest = text.utf8.dropFirst(start.count)
    let digits = rest.prefix { (UInt8(ascii: "0")...UInt8(ascii: "9")).contains($0) }
    guard let changed = Int(Substring(digits)), changed <= lastMoment else { return nil }
    let end = rest.dropFirst(digits.count)
    if end.elementsEqual("}".utf8) { return (changed, false) }
    return end.starts(with: #","value":"#.utf8) ? (changed, true) : nil
  }

  private static func isForgotten(_ text: String) -> Bool {
    guard let last = moment(of: text), !last.hasValue else { return false }
    return last.changed < Int(Date().timeIntervalSince1970 * 1000) - rememberedFor
  }

  private static func differing(_ one: [String: String], _ other: [String: String]) -> [String] {
    Set(one.keys).union(other.keys).filter { !isSame(one[$0], other[$0]) }.sorted()
  }

  /// Not `==`, which takes an accented letter for the same however it's
  /// written.
  private static func isSame(_ one: String?, _ other: String?) -> Bool {
    switch (one, other) {
    case (nil, nil): return true
    case let (one?, other?): return one.utf8.elementsEqual(other.utf8)
    default: return false
    }
  }

  // MARK: The file

  private func load() throws -> State {
    if let loaded { return loaded }
    let state = try readFile()
    loaded = state
    return state
  }

  private func readFile() throws -> State {
    let data: Data
    do {
      data = try Data(contentsOf: file)
    } catch CocoaError.fileReadNoSuchFile {
      return State()
    } catch {
      // Such as before the phone is first unlocked. The values are there.
      throw Failure.unread
    }
    let version = (try? JSONDecoder().decode(Versioned.self, from: data))?.version
    if let version, version > Self.version {
      throw Failure(
        code: "unreadable", message: "A newer version of the app saved the values on this phone.")
    }
    if version == Self.version, let state = try? JSONDecoder().decode(State.self, from: data) {
      return state
    }
    // The file is only ever replaced whole, so the storage damaged it. It
    // stays, for whoever can make something of it.
    let damaged = file.appendingPathExtension("damaged")
    try? FileManager.default.removeItem(at: damaged)
    guard (try? FileManager.default.moveItem(at: file, to: damaged)) != nil else {
      throw Failure.unread
    }
    return State()
  }

  /// The phone has it, or this throws and nothing changed.
  private func save(_ state: State) throws {
    do {
      try FileManager.default.createDirectory(
        at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
      try JSONEncoder().encode(state).write(to: file, options: .atomic)
    } catch {
      throw Failure(
        code: "failed", message: "The phone couldn't save the value. Its storage may be full.")
    }
    loaded = state
  }
}
