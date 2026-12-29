import Foundation
import Lynx

/// Tells the runtime that the data a module reads has changed in the app that
/// keeps it: the native half of a service's `changes`, such as
/// `LynxReminders`'. A module with one has `watch`, which takes an id and
/// options, and `unwatch`, which takes the id.
///
/// It names no data of its own, so an app that reads none can keep it.
final class DataWatches {
  /// The global event, which carries `{ module, id }`.
  private static let event = "angularLynxDataChange"

  /// How long to wait for more changes before telling the runtime, in
  /// seconds: the frameworks post several for one edit, and dozens while a
  /// phone syncs.
  private static let settling = 0.3

  private let module: String
  private weak var context: LynxContext?
  /// How to stop each watch, by id. Like `changed`, on the main thread only,
  /// since Lynx calls modules on threads of its own.
  private var stops: [Int: () -> Void] = [:]
  /// The watches with a change the runtime hasn't been told about.
  private var changed: Set<Int> = []

  init(module: String, context: LynxContext? = nil) {
    self.module = module
    self.context = context
  }

  /// Starts a watch on the main thread. `start` takes what to call after each
  /// change, from any thread, and answers with how to stop.
  func add(_ id: Double, _ start: @escaping (@escaping () -> Void) -> () -> Void) {
    // The runtime's ids are whole numbers; Int() would end the app on one
    // that isn't, from anything else that calls the module.
    guard let id = Int(exactly: id) else { return }
    DispatchQueue.main.async { [weak self] in
      self?.stops.removeValue(forKey: id)?()
      self?.stops[id] = start {
        DispatchQueue.main.async { self?.tell(id) }
      }
    }
  }

  /// As `add(_:_:)`, for changes that a framework posts as notifications.
  /// `keeping` lives as long as the watch: EventKit, for one, posts only
  /// while the app has a store.
  func add(_ id: Double, for names: [Notification.Name], keeping: AnyObject? = nil) {
    add(id) { changed in
      let observers = names.map {
        NotificationCenter.default.addObserver(forName: $0, object: nil, queue: nil) { _ in
          changed()
        }
      }
      return {
        withExtendedLifetime(keeping) {
          observers.forEach(NotificationCenter.default.removeObserver)
        }
      }
    }
  }

  func remove(_ id: Double) {
    guard let id = Int(exactly: id) else { return }
    DispatchQueue.main.async {
      self.stops.removeValue(forKey: id)?()
      self.changed.remove(id)
    }
  }

  /// The LynxView is going: nothing should go on watching for it.
  func removeAll() {
    DispatchQueue.main.async {
      self.stops.values.forEach { $0() }
      self.stops.removeAll()
      self.changed.removeAll()
    }
  }

  private func tell(_ id: Int) {
    guard stops[id] != nil, changed.insert(id).inserted else { return }
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.settling) {
      guard self.changed.remove(id) != nil else { return }
      self.context?.sendGlobalEvent(Self.event, withParams: [["module": self.module, "id": id]])
    }
  }
}
