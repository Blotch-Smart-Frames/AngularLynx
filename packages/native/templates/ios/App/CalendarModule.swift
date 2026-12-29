import EventKit
import EventKitUI
import Lynx
import UIKit

/// The native module behind the runtime's `LynxCalendar`, which calls it as
/// `NativeModules.AngularLynxCalendar` (from the background thread, where
/// NativeModules lives).
///
/// `addEvent` opens the system's event editor, EventKitUI's
/// `EKEventEditViewController`, filled in with the app's event, and calls
/// back once with `{ result: "saved" }` or `{ result: "canceled" }` when the
/// person closes it, or `{ error, message }`. From iOS 17 the editor runs
/// outside the app and writes the event itself, so the app needs no calendar
/// permission and no usage description for it: it never sees the person's
/// calendars. Before iOS 17 the editor needs full calendar access, which
/// this module doesn't ask for, so it answers `unavailable` there.
///
/// With angular.json's `permissions.calendar` or
/// `permissions.calendarWriteOnly`, it reaches the person's calendars too,
/// once they allow it:
/// - `permission` answers `{ permission }`: `full`, `writeOnly`, `denied` or
///   `undetermined`, without asking.
/// - `requestPermission` takes `{ access }` (`full` or `writeOnly`), asks if
///   the person hasn't answered, and answers `{ permission }`.
/// - `events` takes `{ start, end }` in milliseconds, asks for full access
///   if the app doesn't have it, and answers `{ permission, events }`, each
///   `{ id, title, start, end, allDay, location?, notes? }`.
/// - `saveEvent` takes an event as `addEvent` does, asks if it needs to,
///   saves it in the default calendar for new events, and answers
///   `{ permission, id }`.
/// Each answers `{ error, message }` instead when it can't:
/// `permission-denied`, `unavailable` or `failed`.
///
/// That code is between `// angular-lynx:calendar-access` markers, the
/// parts for full access between `calendar-full` ones and for write-only
/// access between `calendar-write-only` ones, which the generator takes out
/// of an app without the permission: App Store Connect flags an app that
/// links a calendar request without its usage description (ITMS-90683), and
/// iOS ends one that makes it. Without them, the runtime finds no method and
/// answers `unavailable` or `unsupported` itself.
///
/// The generator leaves this file out of an app whose angular.json doesn't
/// set `calendar`, and LynxViewController registers the module by its
/// Objective-C name only when it's there, hence the `@objc` name.
@objc(AngularLynxCalendarModule)
final class CalendarModule: NSObject, LynxContextModule, EKEventEditViewDelegate,
  UIAdaptivePresentationControllerDelegate
{
  static var name: String { "AngularLynxCalendar" }

  static var methodLookup: [String: String] {
    var methods = ["addEvent": NSStringFromSelector(#selector(addEvent(_:callback:)))]
    // angular-lynx:calendar-access
    methods["permission"] = NSStringFromSelector(#selector(permission(_:)))
    methods["requestPermission"] = NSStringFromSelector(
      #selector(requestPermission(_:callback:)))
    methods["saveEvent"] = NSStringFromSelector(#selector(saveEvent(_:callback:)))
    // /angular-lynx:calendar-access
    // angular-lynx:calendar-full
    methods["calendars"] = NSStringFromSelector(#selector(calendars(_:)))
    methods["events"] = NSStringFromSelector(#selector(events(_:callback:)))
    methods["watch"] = NSStringFromSelector(#selector(watch(_:options:)))
    methods["unwatch"] = NSStringFromSelector(#selector(unwatch(_:)))
    // /angular-lynx:calendar-full
    return methods
  }

  /// Who to tell how the open editor closed. The editor keeps its delegate
  /// weakly, and Lynx keeps the module, so the module is the delegate.
  private var open: LynxCallbackBlock?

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

  /// Opens the editor with `event`: `{ title, start, end, allDay, location?,
  /// notes? }`, with the times in milliseconds since 1970.
  @objc func addEvent(_ event: [String: Any], callback: @escaping LynxCallbackBlock) {
    // Lynx calls modules off the main thread, and the editor is UI.
    DispatchQueue.main.async {
      self.present(event, callback)
    }
  }

  private func present(_ event: [String: Any], _ callback: @escaping LynxCallbackBlock) {
    guard #available(iOS 17.0, *) else {
      presentWithAccess(event, callback)
      return
    }
    guard open == nil else {
      callback(["error": "failed", "message": "The event editor is already open."])
      return
    }
    guard let presenter = topViewController() else {
      callback(["error": "failed", "message": "There's no screen to open the editor over."])
      return
    }
    // UIKit refuses to present over a controller that's still coming or
    // going, and then never calls the editor's delegate, which would leave
    // this request unanswered and every later one "already open".
    guard !presenter.isBeingPresented, !presenter.isBeingDismissed else {
      callback(["error": "failed", "message": "Another screen is still opening or closing."])
      return
    }
    // A store with no access is all the editor needs from iOS 17: it saves
    // the event in its own process.
    presentEditor(event, in: EKEventStore(), over: presenter, callback)
  }

  /// iOS 15 and 16 open the editor only for an app with full calendar
  /// access, which an app with `permissions.calendar` asks for first.
  private func presentWithAccess(
    _ event: [String: Any], _ callback: @escaping LynxCallbackBlock
  ) {
    var asking = false
    // angular-lynx:calendar-full
    asking = true
    queue.async {
      self.askFull {
        guard Self.status() == "full" else {
          callback([
            "error": "permission-denied",
            "message": "iOS 16 and earlier open the event editor only with full calendar access, which the person didn't allow.",
          ])
          return
        }
        let store = self.store
        DispatchQueue.main.async {
          guard self.open == nil else {
            callback(["error": "failed", "message": "The event editor is already open."])
            return
          }
          guard let presenter = self.topViewController(),
            !presenter.isBeingPresented, !presenter.isBeingDismissed
          else {
            callback(["error": "failed", "message": "There's no screen to open the editor over."])
            return
          }
          self.presentEditor(event, in: store, over: presenter, callback)
        }
      }
    }
    // /angular-lynx:calendar-full
    guard !asking else { return }
    callback([
      "error": "unavailable",
      "message":
        "Adding an event on iOS 16 and earlier needs full calendar access: angular.json's permissions.calendar.",
    ])
  }

  /// Fills the editor in with `event` and opens it over `presenter`.
  private func presentEditor(
    _ event: [String: Any], in store: EKEventStore, over presenter: UIViewController,
    _ callback: @escaping LynxCallbackBlock
  ) {
    guard
      let title = event["title"] as? String,
      let start = (event["start"] as? NSNumber)?.doubleValue,
      let end = (event["end"] as? NSNumber)?.doubleValue
    else {
      callback(["error": "failed", "message": "The event needs a title, a start and an end."])
      return
    }
    let draft = EKEvent(eventStore: store)
    draft.title = title
    Self.fill(draft, from: event, start: start, end: end)

    let editor = EKEventEditViewController()
    editor.eventStore = store
    editor.event = draft
    editor.editViewDelegate = self
    open = callback
    presenter.present(editor, animated: true)
    // Swiping the sheet down closes it without the delegate's answer.
    editor.presentationController?.delegate = self
  }

  /// Sets `draft`'s times, all-day flag, location and notes from what the
  /// runtime sends, with `start` and `end` in milliseconds.
  private static func fill(
    _ draft: EKEvent, from event: [String: Any], start: Double, end: Double
  ) {
    let allDay = (event["allDay"] as? NSNumber)?.boolValue ?? false
    let startDate = Date(timeIntervalSince1970: start / 1000)
    let endDate = Date(timeIntervalSince1970: end / 1000)
    if allDay {
      // Only an all-day event's days count, and the runtime accepts one that
      // ends earlier in its last day than it starts in its first. EventKit
      // won't save an end before the start, so both become their day's
      // start, which is how it keeps an all-day event's days.
      draft.startDate = Calendar.current.startOfDay(for: startDate)
      draft.endDate = Calendar.current.startOfDay(for: endDate)
    } else {
      draft.startDate = startDate
      draft.endDate = endDate
    }
    draft.isAllDay = allDay
    draft.location = event["location"] as? String
    draft.notes = event["notes"] as? String
  }

  func eventEditViewController(
    _ controller: EKEventEditViewController, didCompleteWith action: EKEventEditViewAction
  ) {
    // .deleted can't happen to an event that was never saved; it's a cancel
    // to the app.
    let result = action == .saved ? "saved" : "canceled"
    // Answered once the editor has gone, so `open` keeps a second addEvent()
    // out until UIKit can present again.
    controller.dismiss(animated: true) {
      self.finish(result)
    }
  }

  // Called once a swipe down has finished closing the sheet.
  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    finish("canceled")
  }

  /// Calls back once, however the editor closed.
  private func finish(_ result: String) {
    guard let callback = open else { return }
    open = nil
    callback(["result": result])
  }

  // angular-lynx:calendar-access
  /// The calendar's work runs here, in order, off the main thread: EventKit
  /// reads and saves synchronously.
  private let queue = DispatchQueue(label: "dev.angularlynx.calendar")

  /// The store the module reads and saves with. Made again once the person
  /// allows access: a store made before can miss the calendars.
  private lazy var store = EKEventStore()

  /// What the app may do with the calendars, as the runtime names it.
  private static func status() -> String {
    switch EKEventStore.authorizationStatus(for: .event) {
    case .notDetermined: return "undetermined"
    case .denied, .restricted: return "denied"
    default:
      if #available(iOS 17.0, *) {
        if EKEventStore.authorizationStatus(for: .event) == .writeOnly { return "writeOnly" }
      }
      // .fullAccess, and .authorized before iOS 17.
      return "full"
    }
  }

  @objc func permission(_ callback: @escaping LynxCallbackBlock) {
    callback(["permission": Self.status()])
  }

  /// Asks for `{ access }` (`full` or `writeOnly`) if the person hasn't
  /// answered, and answers with the permission.
  @objc func requestPermission(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let access = options["access"] as? String ?? "full"
    queue.async {
      self.ask(access) { problem in
        callback(problem ?? ["permission": Self.status()])
      }
    }
  }

  /// Saves `event` in the default calendar for new events, asking first if
  /// the app may neither read nor save events.
  @objc func saveEvent(_ event: [String: Any], callback: @escaping LynxCallbackBlock) {
    queue.async {
      // Write-only access, where the app has its usage description, is the
      // least the person can give; ask() asks for full access otherwise.
      self.ask("writeOnly") { problem in
        if let problem {
          callback(problem)
          return
        }
        let permission = Self.status()
        guard permission == "full" || permission == "writeOnly" else {
          callback([
            "error": "permission-denied",
            "message": "The person didn't allow the app to add events to their calendar.",
          ])
          return
        }
        guard let calendar = self.store.defaultCalendarForNewEvents else {
          callback(["error": "failed", "message": "There's no calendar to save the event in."])
          return
        }
        guard let saved = Self.event(from: event, in: self.store) else {
          callback(["error": "failed", "message": "The event needs a title, a start and an end."])
          return
        }
        saved.calendar = calendar
        do {
          try self.store.save(saved, span: .thisEvent, commit: true)
        } catch {
          callback(["error": "failed", "message": error.localizedDescription])
          return
        }
        callback(["permission": permission, "id": saved.eventIdentifier ?? ""])
      }
    }
  }

  /// Asks for `access` when the person can still be asked for it, then calls
  /// `done` on the queue with nil, or with the answer for access the app
  /// can't ask for.
  private func ask(_ access: String, _ done: @escaping ([String: Any]?) -> Void) {
    var asker: ((@escaping () -> Void) -> Void)?
    // angular-lynx:calendar-full
    // An app that reads events asks for full access whatever it's for.
    asker = askFull
    // /angular-lynx:calendar-full
    // angular-lynx:calendar-write-only
    if access == "writeOnly" { asker = askWriteOnly }
    // /angular-lynx:calendar-write-only
    guard let asker else {
      done([
        "error": "unavailable",
        "message": "Full calendar access needs angular.json's permissions.calendar.",
      ])
      return
    }
    asker { done(nil) }
  }

  /// Calls `done` on the queue once the person has answered, and the store
  /// sees what they chose. `before` is the permission when the prompt
  /// showed.
  private func answered(
    from before: String, _ done: @escaping () -> Void
  ) -> (Bool, Error?) -> Void {
    return { granted, _ in
      self.queue.async { self.settle(granted, from: before, done) }
    }
  }

  /// iOS can call a request's completion with `granted` before
  /// `authorizationStatus(for:)` says so: on GitHub's macOS runners the
  /// status still read as before the prompt, and the read after it failed
  /// with `permission-denied` while the person had allowed full access. So
  /// after an allow, this waits (up to 2 seconds) for the status to change,
  /// and makes the store again only then, since a store made before can miss
  /// the calendars.
  private func settle(
    _ granted: Bool, from before: String, _ done: @escaping () -> Void, tries: Int = 40
  ) {
    if granted && Self.status() == before && tries > 0 {
      queue.asyncAfter(deadline: .now() + 0.05) {
        self.settle(granted, from: before, done, tries: tries - 1)
      }
      return
    }
    store = EKEventStore()
    done()
  }

  /// Builds an event from what the runtime sends: `{ title, start, end,
  /// allDay, location?, notes? }`, with the times in milliseconds.
  private static func event(from event: [String: Any], in store: EKEventStore) -> EKEvent? {
    guard
      let title = event["title"] as? String,
      let start = (event["start"] as? NSNumber)?.doubleValue,
      let end = (event["end"] as? NSNumber)?.doubleValue
    else { return nil }
    let saved = EKEvent(eventStore: store)
    saved.title = title
    fill(saved, from: event, start: start, end: end)
    return saved
  }
  // /angular-lynx:calendar-access

  // angular-lynx:calendar-write-only
  private func askWriteOnly(_ done: @escaping () -> Void) {
    // iOS shows its prompt only once; after that the answer stands.
    guard EKEventStore.authorizationStatus(for: .event) == .notDetermined else {
      done()
      return
    }
    if #available(iOS 17.0, *) {
      store.requestWriteOnlyAccessToEvents(completion: answered(from: "undetermined", done))
    } else {
      store.requestAccess(to: .event, completion: answered(from: "undetermined", done))
    }
  }
  // /angular-lynx:calendar-write-only

  // angular-lynx:calendar-full
  private func askFull(_ done: @escaping () -> Void) {
    // iOS 17 asks an app with write-only access again, for full access,
    // once; otherwise it shows its prompt only while the person hasn't
    // answered.
    let status = Self.status()
    guard status == "undetermined" || status == "writeOnly" else {
      done()
      return
    }
    if #available(iOS 17.0, *) {
      store.requestFullAccessToEvents(completion: answered(from: status, done))
    } else {
      store.requestAccess(to: .event, completion: answered(from: status, done))
    }
  }

  /// Runs `read` on the queue once the app has full access, asking for it
  /// first if it needs to, or calls back with the person's refusal.
  private func withFullAccess(
    _ callback: @escaping LynxCallbackBlock, _ read: @escaping () -> Void
  ) {
    queue.async {
      self.askFull {
        guard Self.status() == "full" else {
          callback([
            "error": "permission-denied",
            "message": "The person didn't allow the app to read their calendar.",
          ])
          return
        }
        read()
      }
    }
  }

  /// Sends the runtime `DataWatches`' event after each change to the
  /// calendars, until `unwatch` takes the id.
  @objc func watch(_ id: Double, options: [String: Any]) {
    // EventKit posts this for the reminders too, and says no more.
    watches.add(id, for: [.EKEventStoreChanged], keeping: EKEventStore())
  }

  @objc func unwatch(_ id: Double) {
    watches.remove(id)
  }

  /// Answers `{ permission, calendars }`, each `{ id, title, account?,
  /// color? }`.
  @objc func calendars(_ callback: @escaping LynxCallbackBlock) {
    withFullAccess(callback) {
      let calendars = self.store.calendars(for: .event).map { calendar -> [String: Any] in
        var answer: [String: Any] = ["id": calendar.calendarIdentifier, "title": calendar.title]
        // The source is nil for a calendar whose account is being removed.
        if let account = calendar.source?.title, !account.isEmpty { answer["account"] = account }
        if let color = calendar.cgColor.flatMap(Self.hex) { answer["color"] = color }
        return answer
      }
      callback(["permission": Self.status(), "calendars": calendars])
    }
  }

  /// `color` as `#rrggbb`, in sRGB, as CSS reads it, or nil for one that
  /// can't be, such as a pattern. RemindersModule has its own copy: the
  /// generator can leave either file out.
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

  /// Reads the events between `{ start, end, calendars? }`, asking for full
  /// access first if the app doesn't have it. `calendars` holds the ids of
  /// the ones to read.
  @objc func events(_ range: [String: Any], callback: @escaping LynxCallbackBlock) {
    guard
      let start = (range["start"] as? NSNumber)?.doubleValue,
      let end = (range["end"] as? NSNumber)?.doubleValue
    else {
      callback(["error": "failed", "message": "The range needs a start and an end."])
      return
    }
    let wanted = (range["calendars"] as? [String]).map(Set.init)
    withFullAccess(callback) {
      let chosen = wanted.map { wanted in
        self.store.calendars(for: .event).filter { wanted.contains($0.calendarIdentifier) }
      }
      // EventKit can take an empty array of calendars as every calendar, and
      // here it means none: the person chose none, or removed the ones they
      // chose.
      let events =
        chosen?.isEmpty == true ? [] : self.read(from: start, to: end, in: chosen)
      callback(["permission": Self.status(), "events": events])
    }
  }

  /// Every event between `start` and `end` (milliseconds), each occurrence
  /// of a repeating one, from `calendars`, or from every calendar when it's
  /// nil. EventKit matches only four
  /// years at a time, so a longer range is read in four-year parts; an
  /// event across a part's end is found in both and kept once.
  private func read(
    from start: Double, to end: Double, in calendars: [EKCalendar]?
  ) -> [[String: Any]] {
    let span = 4.0 * 365 * 24 * 60 * 60
    var from = Date(timeIntervalSince1970: start / 1000)
    let until = Date(timeIntervalSince1970: end / 1000)
    var seen = Set<String>()
    var found: [[String: Any]] = []
    repeat {
      let to = min(from.addingTimeInterval(span), until)
      let predicate = store.predicateForEvents(withStart: from, end: to, calendars: calendars)
      for event in store.events(matching: predicate) {
        let id = event.eventIdentifier ?? ""
        guard seen.insert("\(id) \(event.startDate.timeIntervalSince1970)").inserted else {
          continue
        }
        var answer: [String: Any] = [
          "id": id,
          "title": event.title ?? "",
          "start": event.startDate.timeIntervalSince1970 * 1000,
          "end": event.endDate.timeIntervalSince1970 * 1000,
          "allDay": event.isAllDay,
        ]
        if let location = event.location, !location.isEmpty { answer["location"] = location }
        if let notes = event.notes, !notes.isEmpty { answer["notes"] = notes }
        if let calendar = event.calendar { answer["calendarId"] = calendar.calendarIdentifier }
        found.append(answer)
      }
      from = to
    } while from < until
    return found
  }
  // /angular-lynx:calendar-full

  /// The view controller on top, which the editor opens over.
  private func topViewController() -> UIViewController? {
    let window = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
    var top = window?.rootViewController
    while let presented = top?.presentedViewController {
      top = presented
    }
    return top
  }
}
