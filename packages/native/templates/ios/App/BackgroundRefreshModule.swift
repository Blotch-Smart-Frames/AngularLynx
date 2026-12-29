import BackgroundTasks
import Lynx
import UIKit

/// Runs the app when iOS lets it refresh in the background: the task behind
/// the runtime's `provideBackgroundRefresh()`.
///
/// iOS hands the task to an app that's suspended, or starts one that isn't
/// running, without a scene. So a refresh runs in the LynxView the app has,
/// or in a headless one, which goes when the refresh ends.
///
/// The generator leaves this file, the `fetch` background mode, the task's
/// identifier and AppDelegate's line that registers it out of an app whose
/// angular.json doesn't set `backgroundRefresh`: App Review asks what a
/// background mode is for.
///
/// Everything here belongs to the main thread.
final class BackgroundRefresh {
  static let shared = BackgroundRefresh()

  /// The global event that says a refresh is waiting. It carries nothing: the
  /// listener answers by taking it.
  private static let event = "angularLynxBackgroundRefresh"

  /// How many minutes the app asked to leave between refreshes, and when the
  /// next is due. Kept in UserDefaults, since iOS asks for each refresh to be
  /// requested by itself, also when nobody has opened the app since.
  private static let minutesKey = "dev.angularlynx.background-refresh.minutes"
  private static let dueKey = "dev.angularlynx.background-refresh.due"

  /// The one identifier the generator writes.
  private let identifier =
    (Bundle.main.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String])?
    .first

  /// A refresh iOS has asked for, until it ends.
  private final class Run {
    let id: Int
    let task: BGTask
    /// The app's own LynxView, which Lynx had paused.
    weak var resumed: LynxView?
    /// The app without a screen, when it wasn't running.
    var headless: LynxViewController?
    var isTaken = false

    init(id: Int, task: BGTask) {
      self.id = id
      self.task = task
    }
  }

  private var run: Run?
  private var lastId = 0

  /// Where iOS is asked for a refresh, and told to drop one. Both wait for
  /// another process, so not on the main thread, and one at a time, so a
  /// request can't reach iOS after the `stop()` that followed it.
  private let requests = DispatchQueue(
    label: "dev.angularlynx.background-refresh", qos: .utility)

  private init() {}

  /// Tells iOS what to call. It has to be known before the app finishes
  /// launching, since the refresh may be why it launches, and only once: iOS
  /// ends an app that registers an identifier again.
  func register() {
    guard let identifier else { return }
    BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) {
      [weak self] task in
      self?.begin(task)
    }
    // Asked for again at each launch, as it was: iOS refuses a request while
    // the person has background refreshes off, and doesn't tell the app when
    // they turn them on.
    let minutes = UserDefaults.standard.double(forKey: Self.minutesKey)
    if minutes > 0 { request(every: minutes) }
  }

  var status: String {
    UIApplication.shared.backgroundRefreshStatus == .available ? "available" : "denied"
  }

  func start(every minutes: Double) {
    let defaults = UserDefaults.standard
    if defaults.double(forKey: Self.minutesKey) != minutes {
      defaults.set(minutes, forKey: Self.minutesKey)
      defaults.removeObject(forKey: Self.dueKey)
    }
    request(every: minutes)
  }

  func stop() {
    UserDefaults.standard.removeObject(forKey: Self.minutesKey)
    UserDefaults.standard.removeObject(forKey: Self.dueKey)
    if let identifier {
      requests.async { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier) }
    }
  }

  /// Hands the waiting refresh to whoever asks first.
  func take() -> Int? {
    guard let run, !run.isTaken else { return nil }
    run.isTaken = true
    return run.id
  }

  /// Ends the refresh, and lets iOS suspend the app.
  func finish(_ id: Int, succeeded: Bool) {
    guard let run, run.id == id else { return }
    self.run = nil
    // Paused again, as Lynx had it, unless the person opened the app
    // meanwhile.
    if UIApplication.shared.applicationState == .background {
      run.resumed?.onEnterBackground()
    }
    run.headless = nil
    run.task.setTaskCompleted(success: succeeded)
  }

  /// Asks iOS for the next refresh, once it's due. A request replaces the one
  /// before, so an app that asks at every start keeps the time it had, also
  /// one that has passed: iOS often runs a refresh long after it's due.
  private func request(every minutes: Double) {
    guard let identifier else { return }
    let defaults = UserDefaults.standard
    let due =
      defaults.object(forKey: Self.dueKey) as? Date ?? Date(timeIntervalSinceNow: minutes * 60)
    defaults.set(due, forKey: Self.dueKey)
    requests.async {
      let request = BGAppRefreshTaskRequest(identifier: identifier)
      request.earliestBeginDate = due
      do {
        try BGTaskScheduler.shared.submit(request)
      } catch {
        // The Simulator has no background refreshes, and a phone refuses one
        // while the person has them off (`status` says so).
        NSLog("AngularLynx: iOS refused the background refresh: %@", error.localizedDescription)
      }
    }
  }

  private func begin(_ task: BGTask) {
    let minutes = UserDefaults.standard.double(forKey: Self.minutesKey)
    // The app turned them off as iOS was handing this one over.
    guard minutes > 0 else {
      task.setTaskCompleted(success: true)
      return
    }
    // iOS runs one at a time. Should it ever start another, the first is over.
    if let run { finish(run.id, succeeded: false) }
    // The next one first, so an app that's ended during this one has it. Its
    // wait starts now.
    UserDefaults.standard.removeObject(forKey: Self.dueKey)
    request(every: minutes)

    lastId += 1
    let id = lastId
    let run = Run(id: id, task: task)
    self.run = run
    task.expirationHandler = { [weak self] in
      DispatchQueue.main.async { self?.finish(id, succeeded: false) }
    }
    if let lynxView = LinkCenter.shared.lynxView {
      // Lynx paused the app's timers when it left the screen, and Angular
      // draws, and runs its effects, from one.
      if UIApplication.shared.applicationState == .background {
        lynxView.onEnterForeground()
        run.resumed = lynxView
      }
      lynxView.sendGlobalEvent(Self.event, withParams: [])
    } else {
      // The runtime takes the refresh as it starts.
      let controller = LynxViewController()
      controller.isHeadless = true
      run.headless = controller
      controller.loadViewIfNeeded()
    }
  }
}

/// The native module behind the runtime's `LynxBackgroundRefresh` and
/// `provideBackgroundRefresh()`, which call it as
/// `NativeModules.AngularLynxBackgroundRefresh` (from the background thread,
/// where NativeModules lives).
///
/// - `status` calls back with `{ status }`: `available` or `denied`.
/// - `start(minutes)` turns the refreshes on, and `stop` off. Both answer as
///   `status` does.
/// - `take` calls back with `{ id }` of the refresh that's waiting, or `{}`.
/// - `finish(id, succeeded)` ends it.
@objc(AngularLynxBackgroundRefreshModule)
final class BackgroundRefreshModule: NSObject, LynxModule {
  static var name: String { "AngularLynxBackgroundRefresh" }

  static var methodLookup: [String: String] {
    [
      "status": NSStringFromSelector(#selector(status(_:))),
      "start": NSStringFromSelector(#selector(start(_:callback:))),
      "stop": NSStringFromSelector(#selector(stop(_:))),
      "take": NSStringFromSelector(#selector(take(_:))),
      "finish": NSStringFromSelector(#selector(finish(_:succeeded:callback:))),
    ]
  }

  /// The refresh this page took. Main thread only.
  private var taken: Int?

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
    answer(callback) {}
  }

  @objc func start(_ minutes: Double, callback: @escaping LynxCallbackBlock) {
    answer(callback) { BackgroundRefresh.shared.start(every: minutes) }
  }

  @objc func stop(_ callback: @escaping LynxCallbackBlock) {
    answer(callback) { BackgroundRefresh.shared.stop() }
  }

  @objc func take(_ callback: @escaping LynxCallbackBlock) {
    DispatchQueue.main.async {
      guard let id = BackgroundRefresh.shared.take() else { return callback([String: Any]()) }
      self.taken = id
      callback(["id": id])
    }
  }

  @objc func finish(_ id: Double, succeeded: Bool, callback: @escaping LynxCallbackBlock) {
    DispatchQueue.main.async {
      callback([String: Any]())
      // The runtime's ids are whole numbers; Int() would end the app on one
      // that isn't, from anything else that calls the module.
      guard let id = Int(exactly: id) else { return }
      // Not when a later one was taken since, after this one's time ran out:
      // that one is still this page's to end.
      if self.taken == id { self.taken = nil }
      BackgroundRefresh.shared.finish(id, succeeded: succeeded)
    }
  }

  /// The page is going, such as in a reload, so nothing will end the refresh
  /// it took.
  @objc func destroy() {
    DispatchQueue.main.async { [self] in
      if let taken { BackgroundRefresh.shared.finish(taken, succeeded: false) }
    }
  }

  private func answer(_ callback: @escaping LynxCallbackBlock, after work: @escaping () -> Void) {
    // Lynx calls modules on its own thread.
    DispatchQueue.main.async {
      work()
      callback(["status": BackgroundRefresh.shared.status])
    }
  }
}
