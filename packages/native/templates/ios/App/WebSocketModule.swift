import Foundation
import Lynx

/// The sockets behind the runtime's `WebSocket` on Lynx's main thread
/// (network/websocket.ts), which calls this module as
/// `lynx.module("AngularLynxWebSocket")`, through main-thread modules: Lynx
/// has no socket in a release app (issue #1106). `URLSessionWebSocketTask`'s.
///
/// Each method takes the socket's id, which the runtime numbers: `connect`,
/// `sendText`, `sendBinary` (base64, as Lynx's bridge carries no binary),
/// `close` and `bufferedAmount`, which answers at once with the bytes sent
/// and not yet written. What a socket does on its own comes back as one
/// global event, `angularLynxWebSocket`, with a `type` (`open`, `message`,
/// `error` or `close`) and the id. It's not `LynxWebSocketModule` and its
/// `websocket…` events, which the debug build's live reload socket
/// (DevWebSocketModule) uses: @lynx-js/websocket tells its sockets apart only
/// by an id it numbers from 1 too.
///
/// The web has no limits these tasks have by default, so the module lifts
/// or matches them: a received message may be of any size, where a task
/// fails one over 1 MB (`maximumMessageSize`), and a send that would queue
/// more than 16 MiB closes the socket without the closing handshake, with an
/// `error` and a `close` of 1006, as OkHttp's limit does on Android and the
/// standard says of a socket whose buffer is full.
///
/// As the standard has it, a handshake the server answers with a redirect
/// fails rather than follow it, and a close() starts the closing handshake
/// only once the messages sent before it have reached the server.
/// `cancel(with:reason:)` drops a message the task hasn't written yet, even
/// one whose `send` has completed, so a close() after a send first sends a
/// ping: its pong comes back only after the server has read every frame
/// before it, as RFC 6455 has every server answer a ping. A ping that
/// fails, or a pong that hasn't come in 60 seconds, ends the socket without
/// the closing handshake, with an `error` and a `close` of 1006, rather than
/// a clean close that would say the messages arrived, or a socket left
/// closing for good.
///
/// Only an app whose code names `WebSocket` has it: the generator deletes
/// this file from the others (`webSocket` in @blotch/angular-lynx-native's
/// features.ts), and LynxViewController registers it by name.
@objc(AngularLynxWebSocketModule)
final class WebSocketModule: NSObject, LynxContextModule, URLSessionWebSocketDelegate {
  static var name: String { "AngularLynxWebSocket" }

  static var methodLookup: [String: String] {
    [
      "connect": NSStringFromSelector(#selector(connect(_:url:protocols:))),
      "sendText": NSStringFromSelector(#selector(sendText(_:text:))),
      "sendBinary": NSStringFromSelector(#selector(sendBinary(_:base64:))),
      "close": NSStringFromSelector(#selector(close(_:code:reason:))),
      "bufferedAmount": NSStringFromSelector(#selector(bufferedAmount(_:))),
    ]
  }

  private static let eventName = "angularLynxWebSocket"
  /// OkHttp's limit on what one socket queues, which Android has too.
  private static let maxQueue = 16 * 1024 * 1024
  private static let abnormalClosure = 1006
  /// How long a close() waits for its pong: the 60 seconds Chromium gives
  /// a closing handshake, long enough for a big send on a slow network.
  private static let pongWait: TimeInterval = 60

  /// Whether a close()'s wait for its pong has ended, by the pong or by
  /// pongWait running out, so only the first of them acts.
  private final class PongWait {
    private let lock = NSLock()
    private var ended = false

    /// Ends the wait, and says whether it was still going.
    func end() -> Bool {
      lock.lock()
      defer { lock.unlock() }
      guard !ended else { return false }
      ended = true
      return true
    }
  }

  /// A socket: its task, whether it has opened, the bytes it has sent that
  /// the task hasn't written yet, and whether it has sent a message since
  /// it opened.
  private final class Socket {
    let task: URLSessionWebSocketTask
    var opened = false
    var queued = 0
    var sent = false

    init(task: URLSessionWebSocketTask) {
      self.task = task
    }
  }

  private weak var context: LynxContext?
  private var sockets: [Int: Socket] = [:]
  private let lock = NSLock()
  private lazy var session = URLSession(
    configuration: .default, delegate: self, delegateQueue: nil)

  override init() {
    super.init()
  }

  // Swift can't import an optional initializer as optional, so Lynx's
  // initWithParam: and initWithLynxContext:WithParam: are required here.
  init(param: Any) {
    super.init()
  }

  init(lynxContext context: LynxContext) {
    self.context = context
    super.init()
  }

  init(lynxContext context: LynxContext, withParam param: Any) {
    self.context = context
    super.init()
  }

  // The page went: its sockets go with it.
  func destroy() {
    lock.lock()
    let open = sockets.values.map(\.task)
    sockets.removeAll()
    lock.unlock()
    open.forEach { $0.cancel(with: .goingAway, reason: nil) }
    session.invalidateAndCancel()
  }

  @objc func connect(_ socketID: Double, url: String, protocols: [String]?) {
    let id = Int(socketID)
    guard let target = URL(string: url) else {
      fail(id, "\(url) is not a valid URL.")
      return
    }
    // With an empty list, URLSession still sends an empty
    // Sec-WebSocket-Protocol header, which servers reject.
    let names = protocols ?? []
    let task =
      names.isEmpty
      ? session.webSocketTask(with: target)
      : session.webSocketTask(with: target, protocols: names)
    // Any size, as on the web and on Android: the default fails a message
    // over 1 MB.
    task.maximumMessageSize = Int.max
    task.taskDescription = String(id)
    lock.lock()
    sockets[id] = Socket(task: task)
    lock.unlock()
    task.resume()
    receive(task, id: id)
  }

  @objc func sendText(_ socketID: Double, text: String) {
    send(Int(socketID), .string(text), size: text.utf8.count)
  }

  @objc func sendBinary(_ socketID: Double, base64: String) {
    let data = Data(base64Encoded: base64) ?? Data()
    send(Int(socketID), .data(data), size: data.count)
  }

  /// Queues a message, or fails the socket when the message would take its
  /// queue past maxQueue (see the description).
  private func send(_ id: Int, _ message: URLSessionWebSocketTask.Message, size: Int) {
    lock.lock()
    guard let socket = sockets[id] else {
      lock.unlock()
      return
    }
    if socket.queued + size > Self.maxQueue {
      sockets.removeValue(forKey: id)
      lock.unlock()
      socket.task.cancel()
      fail(id, "The socket's send queue is full: more than 16 MiB waits to be written.")
      return
    }
    socket.queued += size
    socket.sent = true
    lock.unlock()
    // A failed send ends the task, which the delegate reports.
    socket.task.send(message) { [weak self] _ in
      guard let self else { return }
      self.lock.lock()
      socket.queued -= size
      self.lock.unlock()
    }
  }

  /// Starts the closing handshake, or before the socket has opened, gives
  /// up on the connection, which the runtime hears as a failure, as the
  /// standard has it.
  @objc func close(_ socketID: Double, code: Double, reason: String) {
    let id = Int(socketID)
    lock.lock()
    guard let socket = sockets[id] else {
      lock.unlock()
      return
    }
    if !socket.opened {
      sockets.removeValue(forKey: id)
      lock.unlock()
      socket.task.cancel()
      fail(id, "The connection was closed before it opened.")
      return
    }
    // An imported NS_ENUM takes any raw value, so the 3000 to 4999 an app
    // uses reach the server too.
    let closeCode = URLSessionWebSocketTask.CloseCode(rawValue: Int(code)) ?? .normalClosure
    let closeReason = reason.isEmpty ? nil : reason.data(using: .utf8)
    let sent = socket.sent
    lock.unlock()
    guard sent else {
      socket.task.cancel(with: closeCode, reason: closeReason)
      return
    }
    // See the description: the pong starts the closing handshake; a failed
    // ping, or no pong in time, ends the task, which the delegate reports as
    // a failure.
    let wait = PongWait()
    socket.task.sendPing { error in
      guard wait.end() else { return }
      if error == nil {
        socket.task.cancel(with: closeCode, reason: closeReason)
      } else {
        socket.task.cancel()
      }
    }
    DispatchQueue.global().asyncAfter(deadline: .now() + Self.pongWait) {
      if wait.end() { socket.task.cancel() }
    }
  }

  // Answered at once, on Lynx's engine thread.
  @objc func bufferedAmount(_ socketID: Double) -> NSNumber {
    lock.lock()
    defer { lock.unlock() }
    return NSNumber(value: sockets[Int(socketID)]?.queued ?? 0)
  }

  private func socket(for task: URLSessionTask) -> (Int, Socket)? {
    guard let id = task.taskDescription.flatMap(Int.init) else { return nil }
    lock.lock()
    defer { lock.unlock() }
    guard let socket = sockets[id], socket.task === task else { return nil }
    return (id, socket)
  }

  /// Lets go of the socket, if `task` is still its task.
  private func remove(_ task: URLSessionTask) -> Int? {
    guard let id = task.taskDescription.flatMap(Int.init) else { return nil }
    lock.lock()
    defer { lock.unlock() }
    guard sockets[id]?.task === task else { return nil }
    sockets.removeValue(forKey: id)
    return id
  }

  /// Reads one message, sends it on, and waits for the next, for as long as
  /// the socket is open.
  private func receive(_ task: URLSessionWebSocketTask, id: Int) {
    task.receive { [weak self] result in
      guard let self, self.socket(for: task) != nil else { return }
      switch result {
      case .success(.string(let text)):
        self.emit(["type": "message", "id": id, "data": text])
      case .success(.data(let data)):
        self.emit([
          "type": "message", "id": id, "binary": true, "data": data.base64EncodedString(),
        ])
      case .success:
        break
      case .failure:
        // The delegate reports why the socket ended.
        return
      }
      self.receive(task, id: id)
    }
  }

  /// A socket that ended without the closing handshake: `error`, then
  /// `close` with 1006.
  private func fail(_ id: Int, _ message: String) {
    emit(["type": "error", "id": id, "message": message])
    emit([
      "type": "close", "id": id, "code": Self.abnormalClosure, "reason": "", "wasClean": false,
    ])
  }

  private func emit(_ payload: [String: Any]) {
    context?.sendGlobalEvent(Self.eventName, withParams: [payload])
  }

  /// Refuses a redirect, so the handshake fails as the standard has it,
  /// rather than open a socket on wherever the redirect leads.
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didOpenWithProtocol protocolName: String?
  ) {
    guard let (id, socket) = self.socket(for: webSocketTask) else { return }
    lock.lock()
    socket.opened = true
    lock.unlock()
    // URLSessionWebSocketTask negotiates no extensions.
    emit(["type": "open", "id": id, "protocol": protocolName ?? "", "extensions": ""])
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?
  ) {
    guard let id = remove(webSocketTask) else { return }
    emit([
      "type": "close", "id": id, "code": closeCode.rawValue,
      "reason": reason.flatMap { String(data: $0, encoding: .utf8) } ?? "",
      "wasClean": true,
    ])
  }

  /// The connection failed or dropped, such as while iOS suspended the app:
  /// the task ends without the closing handshake.
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let id = remove(task) else { return }
    fail(id, error?.localizedDescription ?? "The connection closed.")
  }
}
