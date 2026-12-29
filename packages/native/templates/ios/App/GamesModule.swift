import GameKit
import Lynx
import UIKit

/// Who's signed in to Game Center: iOS's side of the runtime's `LynxGames`.
///
/// Apple signs the player in through one handler, which an app sets once and
/// GameKit keeps calling, so this outlives the page: after the development
/// build's reload, the new page finds the player where the old one left them.
///
/// Everything here belongs to the main thread.
final class GameSession {
  static let shared = GameSession()

  /// The global event that says someone signed in or out. It carries nothing:
  /// the runtime answers by asking for the state.
  private static let event = "angularLynxGames"

  /// How long iOS gets to say who's playing, at the start and after its
  /// sign-in screen closes. It doesn't promise to call the handler for someone
  /// who closes the screen, and a game must not wait for it for ever. A later
  /// call still counts.
  private static let patience: TimeInterval = 10

  /// How often, and how many times, to try to show Apple's sign-in screen
  /// while something else is in its way.
  private static let interval: TimeInterval = 0.5
  private static let tries = 60

  enum Status: String {
    case starting
    case signedIn = "signed-in"
    case signedOut = "signed-out"
  }

  private struct Player: Equatable {
    let id: String
    /// Whether the ID is the player's for good, and so for the app to know.
    let isLasting: Bool
    let name: String
  }

  private var status = Status.starting
  private var player: Player?
  /// Counts the changes of player. The runtime sends the number it knows with
  /// each call, so a score meant for one player can't be sent as another's.
  private var number = 0
  /// How much of each achievement the player has, in percent by its ID, once
  /// it's been read. Read again when the app comes back, since they may have
  /// played on another device.
  private var progress: [String: Double]?

  private var isStarted = false
  /// Apple's sign-in screen, until it's shown.
  private var offered: UIViewController?
  private var triesLeft = 0
  /// Apple's screen while it's up, and just after it has closed.
  private var asking: UIViewController?
  private var waiting: [() -> Void] = []

  private init() {}

  /// Signs the player in, as Apple asks a game to do when it starts. Once:
  /// GameKit keeps the handler.
  func start() {
    guard !isStarted else { return }
    isStarted = true
    // The player can change in Settings while the app is away.
    for name in [
      NSNotification.Name.GKPlayerAuthenticationDidChangeNotificationName,
      UIApplication.didBecomeActiveNotification,
    ] {
      NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) {
        [weak self] _ in
        self?.progress = nil
        self?.update()
      }
    }
    GKLocalPlayer.local.authenticateHandler = { [weak self] screen, error in
      DispatchQueue.main.async { self?.heard(screen, error) }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.patience) { [weak self] in
      guard let self, self.status == .starting else { return }
      self.settle()
    }
  }

  /// What the runtime reads: `{ status, session, player? }`.
  var state: [String: Any] {
    var state: [String: Any] = ["status": status.rawValue, "session": number]
    if let player {
      state["player"] = player.isLasting ? ["id": player.id, "name": player.name] : ["name": player.name]
    }
    return state
  }

  /// Whether the player the runtime knows as `session` is still the one
  /// signed in.
  func isCurrent(_ session: Any?) -> Bool {
    update()
    return player != nil && (session as? Int) == number
  }

  /// Hands `done` whether the player already has at least `percent` of an
  /// achievement. Apple doesn't say whether reporting less takes progress
  /// away, and someone who starts over on a second device has less there.
  func hasReached(_ percent: Double, of id: String, _ done: @escaping (Result<Bool, Error>) -> Void) {
    if let progress { return done(.success((progress[id] ?? 0) >= percent)) }
    let asked = number
    GKAchievement.loadAchievements { achievements, error in
      DispatchQueue.main.async {
        if let error { return done(.failure(error)) }
        let read = Dictionary(
          (achievements ?? []).map { ($0.identifier, $0.percentComplete) },
          uniquingKeysWith: { max($0, $1) })
        if asked == self.number { self.progress = read }
        done(.success((read[id] ?? 0) >= percent))
      }
    }
  }

  /// Notes what was reported for the player `session` stands for.
  func reached(_ percent: Double, of id: String, _ session: Any?) {
    guard isCurrent(session), let before = progress else { return }
    progress?[id] = max(before[id] ?? 0, percent)
  }

  /// Shows Apple's sign-in screen if iOS has offered one that hasn't been
  /// shown, and calls `done` once the person is signed in or has chosen not to
  /// be.
  func signIn(_ done: @escaping () -> Void) {
    start()
    update()
    waiting.append(done)
    if player != nil {
      finishWaiting()
    } else if offered != nil {
      showOffered()
    } else if asking == nil, status != .starting {
      // iOS shows its screen when it chooses to, and has nothing to show now.
      finishWaiting()
    }
  }

  private func heard(_ screen: UIViewController?, _ error: Error?) {
    #if DEBUG
      if let error {
        // The code alone: a log mustn't name the player, and Apple doesn't say
        // what its descriptions have in them.
        let error = error as NSError
        NSLog(
          "AngularLynx: Game Center has nobody signed in (%@ %ld)", error.domain, error.code)
      }
    #endif
    offered = screen
    if screen == nil {
      settle()
    } else {
      // Nobody is signed in while iOS asks, and the game goes on meanwhile.
      update(settles: true)
      showOffered()
    }
  }

  private func settle() {
    asking = nil
    update(settles: true)
    finishWaiting()
  }

  private func finishWaiting() {
    let done = waiting
    waiting = []
    for call in done { call() }
  }

  /// Reads the player from GameKit, and tells the runtime when they changed.
  /// Until iOS has said who's playing, only `settles` takes nobody for an
  /// answer.
  private func update(settles: Bool = false) {
    let local = GKLocalPlayer.local
    let current =
      local.isAuthenticated
      ? Player(
        id: local.gamePlayerID, isLasting: local.scopedIDsArePersistent(), name: local.alias)
      : nil
    let next: Status =
      current != nil ? .signedIn : settles || status != .starting ? .signedOut : .starting
    guard next != status || current != player else { return }
    if current?.id != player?.id {
      number += 1
      progress = nil
    }
    status = next
    player = current
    // Before the LynxView exists there's nobody to tell, and the runtime reads
    // the state as it starts.
    LinkCenter.shared.lynxView?.sendGlobalEvent(Self.event, withParams: [])
  }

  private func showOffered() {
    let isTrying = triesLeft > 0
    triesLeft = Self.tries
    if !isTrying { tryToShow() }
  }

  /// UIKit shows nothing, and says nothing, when another screen is up or on
  /// its way in or out. So this looks whether Apple's screen is there, and
  /// comes back if not.
  private func tryToShow() {
    guard let screen = offered else {
      triesLeft = 0
      return
    }
    if screen.presentingViewController == nil {
      Self.freePresenter()?.present(screen, animated: true)
    }
    if screen.presentingViewController != nil {
      offered = nil
      triesLeft = 0
      asking = screen
      waitForClose(screen)
      return
    }
    triesLeft -= 1
    guard triesLeft > 0 else {
      // Still offered, for signIn().
      finishWaiting()
      return
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.interval) { [weak self] in
      self?.tryToShow()
    }
  }

  /// Settles a while after Apple's screen has closed, if the handler hasn't.
  private func waitForClose(_ screen: UIViewController) {
    let isOpen = screen.presentingViewController != nil
    DispatchQueue.main.asyncAfter(deadline: .now() + (isOpen ? Self.interval : Self.patience)) {
      [weak self] in
      guard let self, self.asking === screen else { return }
      if isOpen { self.waitForClose(screen) } else { self.settle() }
    }
  }

  /// The app's view controller, when nothing is over it and the app is in
  /// front.
  static func freePresenter() -> UIViewController? {
    let root = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .filter { $0.activationState == .foregroundActive }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)?
      .rootViewController
    return root?.presentedViewController == nil ? root : nil
  }
}

/// The app's names for its achievements and leaderboards, with the IDs they
/// have in App Store Connect: angular.json's `games`, which the generator
/// writes into Info.plist.
private enum GameCatalog {
  private static let games =
    Bundle.main.object(forInfoDictionaryKey: "AngularLynxGames") as? [String: [String: [String: Any]]]

  static func achievement(_ name: Any?) -> (id: String, steps: Int?)? {
    guard let entry = entry("achievements", name), let id = entry["id"] as? String else {
      return nil
    }
    return (id, entry["steps"] as? Int)
  }

  static func leaderboard(_ name: Any?) -> (id: String, isTime: Bool)? {
    guard let entry = entry("leaderboards", name), let id = entry["id"] as? String else {
      return nil
    }
    return (id, entry["score"] as? String == "time")
  }

  private static func entry(_ kind: String, _ name: Any?) -> [String: Any]? {
    (name as? String).flatMap { games?[kind]?[$0] }
  }
}

/// The native module behind the runtime's `LynxGames`, which calls it as
/// `NativeModules.AngularLynxGames` (from the background thread, where
/// NativeModules lives). Android's shell has one of the same name.
///
/// - `state()` answers `{ status, session, player? }`: `starting`,
///   `signed-in` or `signed-out`, a number that changes with the player, and
///   the player's `{ id?, name }`.
/// - `signIn()` answers the same, once the person has signed in or chosen not
///   to.
/// - `achieve({ session, name, steps? })` reports an achievement, whole
///   without `steps`.
/// - `submit({ session, name, score })` sends a score, a time in
///   milliseconds.
/// - `best({ session, name })` answers `{ value, rank }`, or `{}` for a player
///   without a score.
/// - `showAchievements({ session })` and `showLeaderboard({ session, name? })`
///   open Game Center, and answer as it opens.
///
/// Each of the last five answers `{ error: "signed-out" }` unless the player
/// `session` stands for is the one signed in. A call that fails answers
/// `{ error, message }`, `error` being `signed-out`, `unknown-id`, `network` or
/// `failed`. The module sends the `angularLynxGames` global event when the
/// state changes.
///
/// The generator leaves this file out of an app whose angular.json doesn't set
/// `games`, and LynxViewController registers the module by its Objective-C name
/// only when it's there, hence the `@objc` name.
@objc(AngularLynxGamesModule)
final class GamesModule: NSObject, LynxModule {
  static var name: String { "AngularLynxGames" }

  static var methodLookup: [String: String] {
    [
      "state": NSStringFromSelector(#selector(state(_:))),
      "signIn": NSStringFromSelector(#selector(signIn(_:))),
      "achieve": NSStringFromSelector(#selector(achieve(_:callback:))),
      "submit": NSStringFromSelector(#selector(submit(_:callback:))),
      "best": NSStringFromSelector(#selector(best(_:callback:))),
      "showAchievements": NSStringFromSelector(#selector(showAchievements(_:callback:))),
      "showLeaderboard": NSStringFromSelector(#selector(showLeaderboard(_:callback:))),
    ]
  }

  /// Whether the page that made the module has gone, as in a reload. Main
  /// thread only.
  private var isGone = false

  override init() {
    super.init()
  }

  // Swift can't import an optional initializer as optional, so Lynx's
  // initWithParam: is required here. Registered without a param, the module
  // ignores it.
  init(param: Any) {
    super.init()
  }

  @objc func destroy() {
    DispatchQueue.main.async { [self] in isGone = true }
  }

  @objc func state(_ callback: @escaping LynxCallbackBlock) {
    let reply = answering(callback)
    DispatchQueue.main.async { reply(GameSession.shared.state) }
  }

  @objc func signIn(_ callback: @escaping LynxCallbackBlock) {
    let reply = answering(callback)
    DispatchQueue.main.async {
      GameSession.shared.signIn { reply(GameSession.shared.state) }
    }
  }

  @objc func achieve(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let reply = answering(callback)
    DispatchQueue.main.async {
      guard let achievement = GameCatalog.achievement(options["name"]) else {
        return reply(Self.unknown("achievement"))
      }
      guard GameSession.shared.isCurrent(options["session"]) else { return reply(Self.signedOut) }
      var percent = 100.0
      if options["steps"] != nil {
        guard let total = achievement.steps else {
          return reply(Self.failed("This achievement has no `steps` in angular.json."))
        }
        guard let steps = Self.whole(options["steps"]) else {
          return reply(Self.failed("The steps have to be a whole number from 0."))
        }
        // The least Google's library takes, so nothing to report on either.
        guard steps > 0 else { return reply([:]) }
        if steps < total { percent = Double(steps) / Double(total) * 100 }
      }
      if percent == 100 {
        return Self.report(percent, of: achievement.id, for: options["session"], reply)
      }
      GameSession.shared.hasReached(percent, of: achievement.id) { answer in
        // Someone else may have signed in while Apple answered.
        guard GameSession.shared.isCurrent(options["session"]) else {
          return reply(Self.signedOut)
        }
        switch answer {
        case .failure(let error): reply(Self.failure(error))
        case .success(true): reply([:])
        case .success(false):
          Self.report(percent, of: achievement.id, for: options["session"], reply)
        }
      }
    }
  }

  private static func report(
    _ percent: Double, of id: String, for session: Any?, _ reply: @escaping ([String: Any]) -> Void
  ) {
    let report = GKAchievement(identifier: id)
    report.percentComplete = percent
    report.showsCompletionBanner = true
    GKAchievement.report([report]) { error in
      if let error { return reply(failure(error)) }
      DispatchQueue.main.async { GameSession.shared.reached(percent, of: id, session) }
      reply([:])
    }
  }

  @objc func submit(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let reply = answering(callback)
    DispatchQueue.main.async {
      guard let leaderboard = GameCatalog.leaderboard(options["name"]) else {
        return reply(Self.unknown("leaderboard"))
      }
      guard GameSession.shared.isCurrent(options["session"]) else { return reply(Self.signedOut) }
      guard let score = Self.whole(options["score"]) else {
        return reply(Self.failed("A score has to be a whole number from 0."))
      }
      GKLeaderboard.submitScore(
        // Game Center's finest time is a hundredth of a second.
        leaderboard.isTime ? score / 10 : score, context: 0, player: GKLocalPlayer.local,
        leaderboardIDs: [leaderboard.id]
      ) { error in reply(error.map(Self.failure) ?? [:]) }
    }
  }

  @objc func best(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let reply = answering(callback)
    DispatchQueue.main.async {
      guard let leaderboard = GameCatalog.leaderboard(options["name"]) else {
        return reply(Self.unknown("leaderboard"))
      }
      guard GameSession.shared.isCurrent(options["session"]) else { return reply(Self.signedOut) }
      GKLeaderboard.loadLeaderboards(IDs: [leaderboard.id]) { boards, error in
        if let error { return reply(Self.failure(error)) }
        guard let board = boards?.first else { return reply(Self.unknown("leaderboard")) }
        // The player's own entry comes with any range, and there's no asking
        // for none.
        board.loadEntries(
          for: .global, timeScope: .allTime, range: NSRange(location: 1, length: 1)
        ) { entry, _, _, error in
          DispatchQueue.main.async {
            // Someone else may have signed in while Apple answered.
            guard GameSession.shared.isCurrent(options["session"]) else {
              return reply(Self.signedOut)
            }
            if let error { return reply(Self.failure(error)) }
            guard let entry else { return reply([:]) }
            reply([
              "value": leaderboard.isTime ? entry.score * 10 : entry.score, "rank": entry.rank,
            ])
          }
        }
      }
    }
  }

  @objc func showAchievements(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let reply = answering(callback)
    DispatchQueue.main.async {
      guard GameSession.shared.isCurrent(options["session"]) else { return reply(Self.signedOut) }
      if #available(iOS 18.0, *) {
        GKAccessPoint.shared.trigger(state: .achievements) {}
        reply([:])
      } else {
        reply(Self.present(GKGameCenterViewController(state: .achievements)))
      }
    }
  }

  @objc func showLeaderboard(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let reply = answering(callback)
    DispatchQueue.main.async {
      let leaderboard = GameCatalog.leaderboard(options["name"])
      if options["name"] is String, leaderboard == nil {
        return reply(Self.unknown("leaderboard"))
      }
      guard GameSession.shared.isCurrent(options["session"]) else { return reply(Self.signedOut) }
      if #available(iOS 18.0, *) {
        if let leaderboard {
          GKAccessPoint.shared.trigger(
            leaderboardID: leaderboard.id, playerScope: .global, timeScope: .allTime) {}
        } else {
          GKAccessPoint.shared.trigger(state: .leaderboards) {}
        }
        reply([:])
      } else {
        reply(
          Self.present(
            leaderboard.map {
              GKGameCenterViewController(
                leaderboardID: $0.id, playerScope: .global, timeScope: .allTime)
            } ?? GKGameCenterViewController(state: .leaderboards)))
      }
    }
  }

  /// Opens Game Center before iOS 18, whose access point can't open one
  /// leaderboard.
  private static func present(_ screen: GKGameCenterViewController) -> [String: Any] {
    guard let presenter = GameSession.freePresenter() else {
      return failed("Another screen is open over the app.")
    }
    screen.gameCenterDelegate = GameCenterCloser.shared
    presenter.present(screen, animated: true)
    return [:]
  }

  /// Answers on the main thread, and only the page that asked: a reload takes
  /// it away while GameKit is still answering.
  private func answering(_ callback: @escaping LynxCallbackBlock) -> ([String: Any]) -> Void {
    { [weak self] answer in
      DispatchQueue.main.async {
        guard let self, !self.isGone else { return }
        callback(answer)
      }
    }
  }

  /// A whole number from 0, which JavaScript sends as a Double.
  private static func whole(_ value: Any?) -> Int? {
    (value as? Double).flatMap { Int(exactly: $0) }.flatMap { $0 >= 0 ? $0 : nil }
  }

  private static let signedOut: [String: Any] = [
    "error": "signed-out",
    "message": "Nobody is signed in to Game Center, or the player changed meanwhile.",
  ]

  private static func unknown(_ kind: String) -> [String: Any] {
    ["error": "unknown-id", "message": "Game Center has no such \(kind) for this app."]
  }

  private static func failed(_ message: String) -> [String: Any] {
    ["error": "failed", "message": message]
  }

  /// The answer for a GameKit error, with the code the runtime knows it by.
  private static func failure(_ error: Error) -> [String: Any] {
    var code = "failed"
    if let error = error as? GKError {
      switch error.code {
      case .notAuthenticated: code = "signed-out"
      case .communicationsFailure, .connectionTimeout: code = "network"
      // The shell checks the numbers itself, so it's the ID GameKit means.
      case .invalidParameter: code = "unknown-id"
      default: break
      }
    } else if error is URLError {
      code = "network"
    }
    return ["error": code, "message": reason(error)]
  }

  /// What went wrong, with the code Apple documents, for the app.
  private static func reason(_ error: Error) -> String {
    let error = error as NSError
    return "\(error.localizedDescription) (\(error.domain) \(error.code))"
  }
}

/// Closes Game Center when the person is done with it, which it leaves to the
/// app before iOS 18.
private final class GameCenterCloser: NSObject, GKGameCenterControllerDelegate {
  static let shared = GameCenterCloser()

  func gameCenterViewControllerDidFinish(_ screen: GKGameCenterViewController) {
    screen.dismiss(animated: true)
  }
}
