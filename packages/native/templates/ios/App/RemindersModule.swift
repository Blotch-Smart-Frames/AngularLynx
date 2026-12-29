import EventKit
import Lynx
import UIKit

/// The native module behind the runtime's `LynxReminders`, which calls it as
/// `NativeModules.AngularLynxReminders` (from the background thread, where
/// NativeModules lives).
///
/// - `permission` answers `{ permission }`: `granted`, `denied` or
///   `undetermined`, without asking.
/// - `requestPermission` asks if the person hasn't answered, and answers
///   `{ permission }`.
/// - `lists` asks if it needs to, and answers `{ permission, lists }`, each
///   `{ id, title, account?, color? }`.
/// - `reminders` takes `{ includeCompleted, lists? }`, asks if it needs to,
///   and answers `{ permission, reminders }`, each `{ id, listId, title,
///   notes?, due?, allDay, priority, completed }` with `due` in milliseconds
///   since 1970.
/// The last two answer `{ error, message }` instead when they can't read.
/// - `watch` takes an id and options, and sends the runtime `DataWatches`'
///   event after each change until `unwatch` takes the id. The runtime calls
///   it only once the person has allowed access.
///
/// The generator leaves this file out of an app whose angular.json doesn't
/// set `permissions.reminders`: App Store Connect flags an app that links a
/// reminders request without its usage description (ITMS-90683), and iOS ends
/// one that makes it. LynxViewController registers the module by its
/// Objective-C name only when it's there, hence the `@objc` name.
@objc(AngularLynxRemindersModule)
final class RemindersModule: NSObject, LynxContextModule {
  static var name: String { "AngularLynxReminders" }

  static var methodLookup: [String: String] {
    [
      "permission": NSStringFromSelector(#selector(permission(_:))),
      "requestPermission": NSStringFromSelector(#selector(requestPermission(_:))),
      "lists": NSStringFromSelector(#selector(lists(_:))),
      "reminders": NSStringFromSelector(#selector(reminders(_:callback:))),
      "watch": NSStringFromSelector(#selector(watch(_:options:))),
      "unwatch": NSStringFromSelector(#selector(unwatch(_:))),
    ]
  }

  /// The module's work runs here, in order, off the main thread: EventKit
  /// finds the lists synchronously.
  private let queue = DispatchQueue(label: "dev.angularlynx.reminders")

  /// The store the module reads with. Made again once the person allows
  /// access: a store made before can miss the lists.
  private lazy var store = EKEventStore()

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

  /// Whether the app may read the reminders, as the runtime names it.
  private static func status() -> String {
    switch EKEventStore.authorizationStatus(for: .reminder) {
    case .notDetermined: return "undetermined"
    case .denied, .restricted: return "denied"
    // .fullAccess, and .authorized before iOS 17. Reminders have no
    // write-only access.
    default: return "granted"
    }
  }

  @objc func permission(_ callback: @escaping LynxCallbackBlock) {
    callback(["permission": Self.status()])
  }

  @objc func requestPermission(_ callback: @escaping LynxCallbackBlock) {
    queue.async {
      self.ask { _ in callback(["permission": Self.status()]) }
    }
  }

  @objc func watch(_ id: Double, options: [String: Any]) {
    // EventKit posts this for the calendars too, and says no more.
    watches.add(id, for: [.EKEventStoreChanged], keeping: EKEventStore())
  }

  @objc func unwatch(_ id: Double) {
    watches.remove(id)
  }

  @objc func lists(_ callback: @escaping LynxCallbackBlock) {
    withAccess(callback) {
      let lists = self.store.calendars(for: .reminder).map(Self.answer(for:))
      callback(["permission": Self.status(), "lists": lists])
    }
  }

  @objc func reminders(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let wanted = (options["lists"] as? [String]).map(Set.init)
    let includeCompleted = (options["includeCompleted"] as? NSNumber)?.boolValue ?? false
    withAccess(callback) {
      let lists = self.store.calendars(for: .reminder).filter {
        wanted?.contains($0.calendarIdentifier) ?? true
      }
      // EventKit can take an empty array of lists as every list, and here it
      // means none: the person chose none, or deleted the ones they chose.
      guard !lists.isEmpty else {
        callback(["permission": Self.status(), "reminders": [[String: Any]]()])
        return
      }
      let predicate =
        includeCompleted
        ? self.store.predicateForReminders(in: lists)
        : self.store.predicateForIncompleteReminders(
          withDueDateStarting: nil, ending: nil, calendars: lists)
      self.store.fetchReminders(matching: predicate) { found in
        guard let found else {
          callback(["error": "failed", "message": "iOS couldn't read the reminders."])
          return
        }
        callback(["permission": Self.status(), "reminders": found.compactMap(Self.answer(for:))])
      }
    }
  }

  /// Runs `read` on the queue once the person has allowed access, asking
  /// first if they haven't answered, or calls back with their refusal, or
  /// with what stopped iOS from asking.
  private func withAccess(
    _ callback: @escaping LynxCallbackBlock, _ read: @escaping () -> Void
  ) {
    queue.async {
      self.ask { failure in
        let status = Self.status()
        // Still not answered: iOS couldn't ask, which isn't a refusal.
        guard status != "undetermined" else {
          callback(["error": "failed", "message": failure ?? "iOS didn't ask the person."])
          return
        }
        guard status == "granted" else {
          callback([
            "error": "permission-denied",
            "message": "The person didn't allow the app to read their reminders.",
          ])
          return
        }
        read()
      }
    }
  }

  /// Asks if the person hasn't answered, since iOS shows its prompt only
  /// once, then calls `done` on the queue, with iOS's message if asking
  /// failed.
  private func ask(_ done: @escaping (String?) -> Void) {
    guard Self.status() == "undetermined" else {
      done(nil)
      return
    }
    let answered: (Bool, Error?) -> Void = { granted, error in
      self.queue.async {
        self.settle(granted) { done(error?.localizedDescription) }
      }
    }
    if #available(iOS 17.0, *) {
      store.requestFullAccessToReminders(completion: answered)
    } else {
      store.requestAccess(to: .reminder, completion: answered)
    }
  }

  /// iOS can call a request's completion with `granted` before
  /// `authorizationStatus(for:)` says so, as CalendarModule found for events.
  /// So after an allow, this waits (up to 2 seconds) for the status to
  /// change, and makes the store again only then, since a store made before
  /// can miss the lists.
  private func settle(_ granted: Bool, _ done: @escaping () -> Void, tries: Int = 40) {
    if granted && Self.status() == "undetermined" && tries > 0 {
      queue.asyncAfter(deadline: .now() + 0.05) {
        self.settle(granted, done, tries: tries - 1)
      }
      return
    }
    store = EKEventStore()
    done()
  }

  private static func answer(for list: EKCalendar) -> [String: Any] {
    var answer: [String: Any] = ["id": list.calendarIdentifier, "title": list.title]
    // The source is nil for a list whose account is being removed.
    if let account = list.source?.title, !account.isEmpty { answer["account"] = account }
    if let color = list.cgColor.flatMap(hex) { answer["color"] = color }
    return answer
  }

  /// A reminder as the runtime reads it, or nil for one that lost its list
  /// while it was being read.
  private static func answer(for reminder: EKReminder) -> [String: Any]? {
    guard let list = reminder.calendar else { return nil }
    var answer: [String: Any] = [
      "id": reminder.calendarItemIdentifier,
      "listId": list.calendarIdentifier,
      "title": reminder.title ?? "",
      "allDay": false,
      "priority": priority(reminder.priority),
      "completed": reminder.isCompleted,
    ]
    if let notes = reminder.notes, !notes.isEmpty { answer["notes"] = notes }
    if let components = reminder.dueDateComponents, let due = date(from: components) {
      // EventKit leaves the hour out of a reminder due on a day.
      let allDay = components.hour == nil
      answer["due"] = due.timeIntervalSince1970 * 1000
      answer["allDay"] = allDay
    }
    return answer
  }

  /// EventKit gives due dates in the Gregorian calendar, whichever one the
  /// phone shows: read with the phone's own, a Buddhist or Japanese one
  /// would take the year for its own.
  private static func date(from components: DateComponents) -> Date? {
    let calendar = components.calendar ?? Calendar(identifier: .gregorian)
    return calendar.date(from: components)
  }

  /// iCalendar's priorities (RFC 5545, 3.8.1.9), which EventKit uses: 1 to 4
  /// are high, 5 medium, 6 to 9 low, and 0 none.
  private static func priority(_ value: Int) -> String {
    switch value {
    case 1...4: return "high"
    case 5: return "medium"
    case 6...9: return "low"
    default: return "none"
    }
  }

  /// `color` as `#rrggbb`, in sRGB, as CSS reads it, or nil for one that
  /// can't be, such as a pattern.
  private static func hex(_ color: CGColor) -> String? {
    var red: CGFloat = 0
    var green: CGFloat = 0
    var blue: CGFloat = 0
    guard UIColor(cgColor: color).getRed(&red, green: &green, blue: &blue, alpha: nil) else {
      return nil
    }
    // A Display P3 color can fall outside sRGB's 0 to 1.
    let parts = [red, green, blue].map { Int((min(max($0, 0), 1) * 255).rounded()) }
    return String(format: "#%02x%02x%02x", parts[0], parts[1], parts[2])
  }
}
