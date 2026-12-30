import Foundation

/// The activities the app has started and not ended, so it can hear of one that
/// went without it, also while it wasn't running. iOS lists only those that are
/// still there.
struct LiveActivityLog: Codable, Equatable {
  struct Entry: Codable, Equatable {
    let id: String
    let kind: String
    let route: String?
    let startedAt: Date
  }

  /// Why one went, as `onGone()` says it.
  enum Reason: String, Codable {
    case dismissed, ended
  }

  struct Gone: Codable, Equatable {
    let id: String
    let kind: String
    let route: String?
    let reason: Reason
  }

  /// How long iOS shows one before it ends it.
  private static let longest: TimeInterval = 8 * 60 * 60
  /// How many wait for an app that never asks.
  private static let mostGone = 50

  /// The oldest first.
  private(set) var shown: [Entry] = []
  private(set) var gone: [Gone] = []

  mutating func add(_ entry: Entry) {
    guard !shown.contains(where: { $0.id == entry.id }) else { return }
    shown.append(entry)
  }

  /// The app ended it, so nobody has to tell the app.
  mutating func forget(_ id: String) {
    shown.removeAll { $0.id == id }
  }

  /// Returns whether it's news: iOS says an activity ended, and then that it
  /// was dismissed, and only the first is why it went.
  mutating func went(_ id: String, _ reason: Reason) -> Bool {
    guard let index = shown.firstIndex(where: { $0.id == id }) else { return false }
    let entry = shown.remove(at: index)
    gone.append(Gone(id: id, kind: entry.kind, route: entry.route, reason: reason))
    gone.removeFirst(max(0, gone.count - Self.mostGone))
    return true
  }

  /// Those that aren't among `ids`, which iOS still has, went while the app
  /// wasn't running. iOS doesn't say why, but it ends one only when its time is
  /// up.
  mutating func keep(only ids: Set<String>, now: Date) {
    for entry in shown where !ids.contains(entry.id) {
      let isOver = now.timeIntervalSince(entry.startedAt) >= Self.longest
      _ = went(entry.id, isOver ? .ended : .dismissed)
    }
  }

  mutating func takeGone() -> [Gone] {
    defer { gone = [] }
    return gone
  }
}
