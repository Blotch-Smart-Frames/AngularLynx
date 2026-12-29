import Lynx
import UIKit
import WatchConnectivity

/// What the app and its watch app send each other goes as JSON, up to this
/// many bytes. The runtime checks what the app sends.
private let mostBytes = 32 * 1024

/// How many messages wait at once, in each direction. The oldest goes when
/// there's one more, so messages nobody reads can't fill the phone.
private let mostWaiting = 200

/// A message in a WatchMessageBox.
struct WatchMessageItem: Codable {
  /// The sender's own id, the same when it sends the message again.
  let id: String
  let json: String
}

/// Messages kept on the phone until they're done with, one file each, so an
/// app that ends doesn't lose them.
///
/// The files can be written and read while the phone is locked, once it has
/// been unlocked after a restart, since the watch may send at any time. They
/// stay out of backups: they'd come back on another phone, long after they
/// were read. Each is written whole and then renamed, so one can't be found
/// half written.
///
/// Safe to use from any thread.
final class WatchMessageBox {
  private let folder: URL
  private let most: Int
  private let lock = NSLock()
  private var last = 0
  /// What the phone had no room for, which is only kept until the app ends.
  private var unwritten: [WatchMessageItem] = []

  init(folder: URL, most: Int) {
    self.folder = folder
    self.most = most
  }

  /// Adds a message, unless one with its id is waiting. Returns how many had
  /// to go to make room.
  func add(_ item: WatchMessageItem) -> Int {
    lock.lock()
    defer { lock.unlock() }
    if unwritten.contains(where: { $0.id == item.id })
      || files().contains(where: { read($0)?.id == item.id })
    {
      return 0
    }
    do {
      try WatchFiles.write(JSONEncoder().encode(item), to: folder.appendingPathComponent(name()))
    } catch {
      NSLog("AngularLynx: a message for the app couldn't be saved: %@", error.localizedDescription)
      unwritten.append(item)
    }
    let written = files()
    let extra = written.count + unwritten.count - most
    guard extra > 0 else { return 0 }
    for file in written.prefix(extra) { try? FileManager.default.removeItem(at: file) }
    unwritten.removeFirst(max(0, extra - written.count))
    return extra
  }

  var isEmpty: Bool {
    lock.lock()
    defer { lock.unlock() }
    return unwritten.isEmpty && files().isEmpty
  }

  /// The messages that wait, oldest first.
  func all() -> [WatchMessageItem] {
    lock.lock()
    defer { lock.unlock() }
    return files().compactMap(read) + unwritten
  }

  /// Deletes the message with this id. Returns whether it's gone.
  func remove(_ id: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    unwritten.removeAll { $0.id == id }
    var isGone = true
    for file in files() where read(file)?.id == id {
      do {
        try FileManager.default.removeItem(at: file)
      } catch {
        isGone = false
      }
    }
    return isGone
  }

  /// A name that sorts by when the message came. Never the sender's id, which
  /// could lead out of the folder.
  private func name() -> String {
    last = max(last + 1, Int(Date().timeIntervalSince1970 * 1000))
    return String(format: "%015ld.json", last)
  }

  private func files() -> [URL] {
    let files = try? FileManager.default.contentsOfDirectory(
      at: folder, includingPropertiesForKeys: nil)
    return (files ?? []).filter { $0.pathExtension == "json" }
      .sorted { $0.lastPathComponent < $1.lastPathComponent }
  }

  private func read(_ file: URL) -> WatchMessageItem? {
    guard let data = try? Data(contentsOf: file) else { return nil }
    return try? JSONDecoder().decode(WatchMessageItem.self, from: data)
  }
}

/// The files the watch's data is kept in.
enum WatchFiles {
  /// In the app's own folder for what it needs and the person doesn't see.
  static let folder = FileManager.default
    .urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("angular-lynx-watch", isDirectory: true)

  static func write(_ data: Data, to file: URL) throws {
    var folder = file.deletingLastPathComponent()
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    // It holds for everything in the folder.
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try folder.setResourceValues(values)
    // atomic writes another file, and gives it this one's name once it's
    // whole.
    try data.write(
      to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
}

/// The session with the watch, behind the runtime's `LynxWatchApp`.
///
/// iOS hands everything to the session's one delegate, which has to be there
/// before the app has launched, so this lives as long as the app and not as a
/// page. What comes waits here until the page reads it.
///
/// The generator leaves this file, and AppDelegate's line that starts it, out
/// of an app whose angular.json doesn't set `watchApp`.
///
/// The delegate's methods come on a thread of the session's own. Everything
/// else belongs to the main thread.
final class WatchApp: NSObject, WCSessionDelegate {
  static let shared = WatchApp()

  /// The global event that says something changed. It carries nothing: the
  /// listener answers by asking what.
  private static let event = "angularLynxWatchApp"

  /// How long the page has to answer the watch. The watch waits meanwhile,
  /// and iOS lets the app run in the background only for a while.
  private static let answerLimit = 10.0

  /// The keys of what's sent, which the watch app reads and writes too.
  private enum Key {
    static let json = "json"
    static let id = "id"
    static let error = "error"
  }

  /// A question from the watch, until it's answered.
  private final class Question {
    let json: String
    let reply: ([String: Any]) -> Void
    var background = UIBackgroundTaskIdentifier.invalid
    var isTaken = false

    init(json: String, reply: @escaping ([String: Any]) -> Void) {
      self.json = json
      self.reply = reply
    }
  }

  /// The messages from the watch the app hasn't read.
  private let unread = WatchMessageBox(
    folder: WatchFiles.folder.appendingPathComponent("unread", isDirectory: true),
    most: mostWaiting)
  /// The messages for the watch iOS gave up on, until it's worth trying again.
  private let unsent = WatchMessageBox(
    folder: WatchFiles.folder.appendingPathComponent("unsent", isDirectory: true),
    most: mostWaiting)
  /// What the watch should show, for a watch that gets the app later.
  private let stateFile = WatchFiles.folder.appendingPathComponent("state.json")

  private var questions: [String: Question] = [:]
  private var lastQuestion = 0
  /// Whether the page has ever asked for the messages.
  private var isRead = false
  private var isWarned = false

  private override init() {
    super.init()
  }

  /// Before the app has launched, as Apple asks: the watch may be why it does.
  /// Shows no prompt.
  func start() {
    guard WCSession.isSupported() else { return }
    WCSession.default.delegate = self
    WCSession.default.activate()
  }

  // MARK: What the module asks

  var status: String {
    guard WCSession.isSupported() else { return "unavailable" }
    let session = WCSession.default
    guard session.activationState == .activated else { return "starting" }
    guard session.isPaired else { return "no-watch" }
    guard session.isWatchAppInstalled else { return "no-app" }
    return session.isReachable ? "reachable" : "out-of-reach"
  }

  /// What the watch app last set, which iOS keeps.
  var stateFromWatch: String? {
    guard WCSession.isSupported() else { return nil }
    return Self.text(WCSession.default.receivedApplicationContext[Key.json], from: "state")
  }

  var hasUnread: Bool { !unread.isEmpty }
  var hasQuestions: Bool { questions.values.contains { !$0.isTaken } }

  /// Why a call can't go on, or nil when it can.
  private func refusal() -> [String: Any]? {
    guard WCSession.isSupported(), WCSession.default.activationState == .activated else {
      return ["error": "unavailable"]
    }
    // A session has one delegate, and iOS doesn't say when it's replaced.
    guard WCSession.default.delegate === self else {
      return [
        "error": "failed",
        "message":
          "Other code in the app has set WCSession's delegate, so nothing from the watch arrives here. Take it out, or leave angular.json's watchApp out and use the session yourself.",
      ]
    }
    return nil
  }

  func setState(_ json: String) -> [String: Any] {
    if let refusal = refusal() { return refusal }
    let data = Data(json.utf8)
    do {
      // First, since the watch may get the app much later.
      try WatchFiles.write(data, to: stateFile)
      if WCSession.default.isPaired, WCSession.default.isWatchAppInstalled {
        try WCSession.default.updateApplicationContext([Key.json: data])
      }
      return [:]
    } catch {
      return Self.failure(error)
    }
  }

  func send(_ json: String) -> [String: Any] {
    if let refusal = refusal() { return refusal }
    guard WCSession.default.isPaired else { return ["error": "no-watch"] }
    guard WCSession.default.isWatchAppInstalled else { return ["error": "no-app"] }
    // It starts with the time, as the watch app's do, so either side can put
    // messages in order.
    let id = "\(Int(Date().timeIntervalSince1970 * 1000))-\(UUID().uuidString)"
    transfer(WatchMessageItem(id: id, json: json))
    return [:]
  }

  /// Queues a message, which iOS sends when it can, also once the app has
  /// ended.
  private func transfer(_ item: WatchMessageItem) {
    let waiting = WCSession.default.outstandingUserInfoTransfers
      .sorted { Self.id(of: $0) < Self.id(of: $1) }
    for transfer in waiting.prefix(max(0, waiting.count + 1 - mostWaiting)) {
      transfer.cancel()
      Self.log("a message for the watch was dropped: \(mostWaiting) were waiting already")
    }
    WCSession.default.transferUserInfo([Key.id: item.id, Key.json: Data(item.json.utf8)])
  }

  private static func id(of transfer: WCSessionUserInfoTransfer) -> String {
    transfer.userInfo[Key.id] as? String ?? ""
  }

  /// Asks the watch app something. `done` is called once.
  func request(_ json: String, done: @escaping ([String: Any]) -> Void) {
    if let refusal = refusal() { return done(refusal) }
    let status = status
    guard status == "reachable" else { return done(["error": status]) }
    // Only the first of the two handlers to be called counts, however late the
    // other comes.
    var isDone = false
    let end = { (answer: [String: Any]) in
      DispatchQueue.main.async {
        guard !isDone else { return }
        isDone = true
        done(answer)
      }
    }
    WCSession.default.sendMessage(
      [Key.json: Data(json.utf8)],
      replyHandler: { reply in
        let json = Self.text(reply[Key.json], from: "answer")
        end(["reply": json.map { "{\"json\":\($0)}" } ?? "{\"error\":\"failed\"}"])
      },
      errorHandler: { error in end(Self.failure(error)) })
  }

  /// The oldest messages, without the ones the page has set aside.
  func messages(without ids: Set<String>) -> [WatchMessageItem] {
    isRead = true
    return Array(unread.all().lazy.filter { !ids.contains($0.id) }.prefix(20))
  }

  /// Deletes a message the app has read.
  func read(_ id: String) -> Bool {
    unread.remove(id)
  }

  /// Hands over the questions the page doesn't have yet.
  func takeQuestions() -> [[String: Any]] {
    questions.filter { !$0.value.isTaken }.map { id, question in
      question.isTaken = true
      return ["id": id, "json": question.json]
    }
  }

  func answer(_ id: String, with json: String?) {
    if let json {
      end(id, [Key.json: Data(json.utf8)])
    } else {
      end(id, [Key.error: "failed"])
    }
  }

  // MARK: Questions from the watch

  private func ask(_ json: String, reply: @escaping ([String: Any]) -> Void) {
    // iOS started the app for it, or the person closed the app: there's no
    // page to answer. Starting Angular would take longer than the watch
    // waits.
    guard let page = BackgroundPage.shared.use() else {
      return reply([Key.error: "not-open"])
    }
    lastQuestion += 1
    let id = String(lastQuestion)
    let question = Question(json: json, reply: reply)
    questions[id] = question
    question.background = UIApplication.shared.beginBackgroundTask {
      [weak self] in self?.end(id, [Key.error: "no-answer"])
    }
    page.sendGlobalEvent(Self.event, withParams: [])
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.answerLimit) { [weak self] in
      self?.end(id, [Key.error: "no-answer"])
    }
  }

  /// Answers the watch. Only the first time for each question: an answer that
  /// comes after its time was up finds it gone.
  private func end(_ id: String, _ answer: [String: Any]) {
    guard let question = questions.removeValue(forKey: id) else { return }
    question.reply(answer)
    BackgroundPage.shared.leave()
    UIApplication.shared.endBackgroundTask(question.background)
  }

  // MARK: WCSessionDelegate

  func session(
    _ session: WCSession, activationDidCompleteWith state: WCSessionActivationState,
    error: Error?
  ) {
    if let error { Self.log("the watch session didn't start: \(error.localizedDescription)") }
    changed()
    // It may be another watch than the last time, which has nothing yet.
    deliver(withState: true)
  }

  func sessionDidBecomeInactive(_ session: WCSession) {
    changed()
  }

  /// The person switched to another watch. iOS ends the app if the session
  /// isn't activated again for it.
  func sessionDidDeactivate(_ session: WCSession) {
    session.activate()
  }

  /// Such as when the watch app was installed, also for a second time.
  func sessionWatchStateDidChange(_ session: WCSession) {
    changed()
    deliver(withState: true)
  }

  func sessionReachabilityDidChange(_ session: WCSession) {
    changed()
    deliver(withState: false)
  }

  func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
    changed()
  }

  /// iOS forgets the message once this returns, so it's saved first.
  func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
    guard let json = Self.text(userInfo[Key.json], from: "message") else { return }
    guard let id = userInfo[Key.id] as? String, !id.isEmpty, id.utf8.count <= 100 else {
      return Self.log("a message from the watch was dropped: its id isn't 1 to 100 bytes of text")
    }
    let dropped = unread.add(WatchMessageItem(id: id, json: json))
    if dropped > 0 {
      Self.log(
        "\(dropped) unread message(s) from the watch dropped: \(mostWaiting) were waiting already")
    }
    changed()
    #if DEBUG
      DispatchQueue.main.asyncAfter(deadline: .now() + Self.answerLimit) { [self] in
        guard !isRead, !isWarned else { return }
        isWarned = true
        Self.log("messages from the watch wait, and the app hasn't called LynxWatchApp.onMessage()")
      }
    #endif
  }

  func session(
    _ session: WCSession, didReceiveMessage message: [String: Any],
    replyHandler: @escaping ([String: Any]) -> Void
  ) {
    guard let json = Self.text(message[Key.json], from: "request") else {
      return replyHandler([Key.error: "failed"])
    }
    DispatchQueue.main.async { self.ask(json, reply: replyHandler) }
  }

  /// Without this, iOS reports a request sent without a reply handler as
  /// received, and the developer hears nothing.
  func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
    Self.log("a request from the watch was dropped: it was sent without a replyHandler")
  }

  /// Also called at the next launch for one that ended while the app wasn't
  /// running.
  func session(
    _ session: WCSession, didFinish transfer: WCSessionUserInfoTransfer, error: Error?
  ) {
    guard let error, let json = Self.text(transfer.userInfo[Key.json], from: "message") else {
      return
    }
    switch (error as? WCError)?.code {
    case .deviceNotPaired, .watchAppNotInstalled, .payloadTooLarge, .payloadUnsupportedTypes:
      Self.log("a message can't get to the watch: \(error.localizedDescription)")
    default:
      // Not sent again at once, or a watch that keeps failing would keep the
      // phone busy. The next change to the session does.
      if unsent.add(WatchMessageItem(id: Self.id(of: transfer), json: json)) > 0 {
        Self.log("a message for the watch was dropped: \(mostWaiting) were waiting already")
      }
    }
  }

  /// Tells the page.
  private func changed() {
    DispatchQueue.main.async {
      LinkCenter.shared.lynxView?.sendGlobalEvent(Self.event, withParams: [])
    }
  }

  /// Gives the watch what it's still to get.
  private func deliver(withState: Bool) {
    DispatchQueue.main.async { [self] in
      guard refusal() == nil, WCSession.default.isPaired, WCSession.default.isWatchAppInstalled
      else { return }
      if withState, let state = try? Data(contentsOf: stateFile) {
        try? WCSession.default.updateApplicationContext([Key.json: state])
      }
      // Queued before it's deleted, so an app that ends in between sends it
      // twice rather than never.
      for item in unsent.all() {
        transfer(item)
        _ = unsent.remove(item.id)
      }
    }
  }

  // MARK: What comes from outside

  /// The JSON in a value from the watch, or nil when it isn't text we take.
  /// The runtime reads it, so whether it's JSON is seen there.
  private static func text(_ value: Any?, from kind: String) -> String? {
    guard let value else { return nil }
    guard let data = value as? Data, data.count <= mostBytes,
      let text = String(data: data, encoding: .utf8)
    else {
      // Never what it holds, which is the person's.
      let size = (value as? Data).map { "\($0.count) bytes" } ?? "not data"
      log("the \(kind) from the watch was dropped: \(size)")
      return nil
    }
    return text
  }

  private static func failure(_ error: Error) -> [String: Any] {
    let code: String
    switch (error as? WCError)?.code {
    case .notReachable: code = "out-of-reach"
    case .deviceNotPaired: code = "no-watch"
    case .watchAppNotInstalled: code = "no-app"
    case .payloadTooLarge: code = "too-large"
    case .messageReplyTimedOut, .messageReplyFailed: code = "no-answer"
    default: return ["error": "failed", "message": error.localizedDescription]
    }
    return ["error": code]
  }

  private static func log(_ message: String) {
    NSLog("AngularLynx: %@", message)
  }
}

/// The native module behind the runtime's `LynxWatchApp`, which calls it as
/// `NativeModules.AngularLynxWatchApp` (from the background thread, where
/// NativeModules lives).
///
/// - `status` calls back with `{ status, state, unread, asked }`: the watch,
///   its latest state as JSON, and whether messages and questions wait.
/// - `setState(json)`, `send(json)` and `request(json)` call back with `{}`,
///   or `{ error, message }`. `request` answers `{ reply }`, the JSON of
///   `{ json }` or `{ error }`.
/// - `messages(without)` calls back with `{ messages }`, the oldest first,
///   without the ones whose ids it's given. Each waits until `read(id)`.
/// - `requests` calls back with `{ requests }`, each once, which `answer(id,
///   json)` or `refuse(id)` ends.
@objc(AngularLynxWatchAppModule)
final class WatchAppModule: NSObject, LynxModule {
  static var name: String { "AngularLynxWatchApp" }

  static var methodLookup: [String: String] {
    [
      "status": NSStringFromSelector(#selector(status(_:))),
      "setState": NSStringFromSelector(#selector(setState(_:callback:))),
      "send": NSStringFromSelector(#selector(send(_:callback:))),
      "request": NSStringFromSelector(#selector(request(_:callback:))),
      "messages": NSStringFromSelector(#selector(messages(_:callback:))),
      "read": NSStringFromSelector(#selector(read(_:callback:))),
      "requests": NSStringFromSelector(#selector(requests(_:))),
      "answer": NSStringFromSelector(#selector(answer(_:json:callback:))),
      "refuse": NSStringFromSelector(#selector(refuse(_:callback:))),
    ]
  }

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
    answer(callback) {
      let watch = WatchApp.shared
      var status: [String: Any] = [
        "status": watch.status, "unread": watch.hasUnread, "asked": watch.hasQuestions,
      ]
      if let state = watch.stateFromWatch { status["state"] = state }
      return status
    }
  }

  @objc func setState(_ json: String, callback: @escaping LynxCallbackBlock) {
    answer(callback) { WatchApp.shared.setState(json) }
  }

  @objc func send(_ json: String, callback: @escaping LynxCallbackBlock) {
    answer(callback) { WatchApp.shared.send(json) }
  }

  @objc func request(_ json: String, callback: @escaping LynxCallbackBlock) {
    DispatchQueue.main.async {
      WatchApp.shared.request(json) { callback($0) }
    }
  }

  @objc func messages(_ without: NSArray, callback: @escaping LynxCallbackBlock) {
    answer(callback) {
      let messages = WatchApp.shared.messages(without: Set(without.compactMap { $0 as? String }))
      return ["messages": messages.map { ["id": $0.id, "json": $0.json] }]
    }
  }

  @objc func read(_ id: String, callback: @escaping LynxCallbackBlock) {
    answer(callback) { WatchApp.shared.read(id) ? [:] : ["error": "failed"] }
  }

  @objc func requests(_ callback: @escaping LynxCallbackBlock) {
    answer(callback) { ["requests": WatchApp.shared.takeQuestions()] }
  }

  @objc func answer(_ id: String, json: String, callback: @escaping LynxCallbackBlock) {
    answer(callback) {
      WatchApp.shared.answer(id, with: json)
      return [:]
    }
  }

  @objc func refuse(_ id: String, callback: @escaping LynxCallbackBlock) {
    answer(callback) {
      WatchApp.shared.answer(id, with: nil)
      return [:]
    }
  }

  private func answer(
    _ callback: @escaping LynxCallbackBlock, with work: @escaping () -> [String: Any]
  ) {
    // Lynx calls modules on its own thread.
    DispatchQueue.main.async { callback(work()) }
  }
}
