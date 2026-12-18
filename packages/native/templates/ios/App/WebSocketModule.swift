import Foundation
import Lynx
import Network

/// The sockets behind the runtime's `WebSocket` on Lynx's main thread
/// (network/websocket.ts), which calls this module as
/// `lynx.module("AngularLynxWebSocket")`, through main-thread modules: Lynx
/// has no socket in a release app (issue #1106). Network's `NWConnection`,
/// with its WebSocket protocol.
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
/// Not `URLSessionWebSocketTask`, which this module used until issue #1235:
/// its `cancel(with:reason:)` is the only way it sends a close frame, and it
/// cancels the connection as it writes the frame. Now and then the cancel
/// came first and dropped the frame, so the server saw the connection end
/// with no close (1006) while the app reported a clean one. Here a close()
/// writes its frame after the messages sent before it, in order, and the
/// connection ends only once the server has answered with its own, as on
/// the web and as OkHttp does on Android. The close event has the server's
/// code and reason, as a browser's has.
///
/// The web has no limit on a message's size, so the module lifts
/// Network's, and a send that would queue more than 16 MiB closes the
/// socket without the closing handshake, with an `error` and a `close` of
/// 1006, as OkHttp's limit does on Android and the standard says of a socket
/// whose buffer is full. A handshake the server answers with anything but
/// 101, a redirect among them, fails, as the standard has it, and so does
/// one that hasn't finished in 240 seconds, as Chromium has it. A server that
/// doesn't answer a close in 60 seconds, the time Chromium gives the closing
/// handshake, has the socket end without it, with an `error` and a `close`
/// of 1006.
///
/// URLSession sent the app's cookies for the socket's host and Network
/// doesn't, so the handshake carries them from `HTTPCookieStorage`, which
/// `fetch()`'s URLSession fills, as a browser's does. `"webSocketCookies":
/// false` in angular.json, which the generator writes into Info.plist,
/// leaves them out. Either way, a `Set-Cookie` the handshake answers with
/// isn't stored, as URLSession stored it. Nor does a socket go through the
/// system's HTTP proxy, or come under App Transport Security, which cover
/// URLSession: a `ws:` socket to a remote host connects without an
/// Info.plist exception.
///
/// Only an app whose code names `WebSocket` has it: the generator deletes
/// this file from the others (`webSocket` in @blotch/angular-lynx-native's
/// features.ts), and LynxViewController registers it by name.
@objc(AngularLynxWebSocketModule)
final class WebSocketModule: NSObject, LynxContextModule {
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
  private static let normalClosure = 1000
  /// What a close without a code reports, which no close frame may carry.
  private static let noStatus = 1005
  private static let abnormalClosure = 1006
  /// How long a close() waits for the server's: the 60 seconds Chromium
  /// gives the closing handshake, long enough for a big send to be written
  /// before it on a slow network.
  private static let closeWait: TimeInterval = 60
  /// How long a socket has to connect and finish its opening handshake: the
  /// 240 seconds Chromium gives them, as OkHttp's call timeout does on
  /// Android. Network sets no limit of its own, so without it a server that
  /// never answers the upgrade left the socket connecting for good.
  private static let openWait: TimeInterval = 240
  /// How long a socket whose connection failed waits for its receive to
  /// say how it ended (see changed), before it fails.
  private static let endWait: TimeInterval = 1
  /// How long a page's sockets have to write their close frames once the
  /// page has gone (see destroy).
  private static let goneWait: TimeInterval = 1
  /// Whether a handshake carries the app's cookies for its host:
  /// angular.json's `webSocketCookies`, on by default. The generator writes
  /// the key only when it's false, so a project generated before the option
  /// existed has none, and sends them.
  private static let sendsCookies =
    Bundle.main.object(forInfoDictionaryKey: "AngularLynxWebSocketCookies") as? Bool ?? true

  /// A socket: its connection, whether it has opened, the bytes it has sent
  /// that the connection hasn't written yet, whether a close() has started
  /// the closing handshake, whether its close frame is written, the server's
  /// close when it came first, and whether it has ended, which it reports
  /// once.
  private final class Socket {
    let connection: NWConnection
    var opened = false
    /// The limit on what the socket waits for: connecting and the opening
    /// handshake until it opens, then the server's answer to a close().
    /// Canceled as the socket opens or ends, so an ended socket leaves no
    /// timer waiting; the timer holds the socket weakly either way.
    var deadline: DispatchSourceTimer?
    var queued = 0
    var closing = false
    var closeWritten = false
    var serverClose: ((WebSocketModule) -> Void)?
    var ended = false

    init(connection: NWConnection) {
      self.connection = connection
    }
  }

  private weak var context: LynxContext?
  private var sockets: [Int: Socket] = [:]
  /// Held while a frame goes to its connection too (see send), and a
  /// write's completion takes it: recursive, in case Network reports one
  /// on the thread that wrote it.
  private let lock = NSRecursiveLock()
  /// Every connection's callbacks, one at a time, so a socket's events go
  /// out in the order they happened.
  private let queue = DispatchQueue(label: "dev.angularlynx.websocket")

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

  // The page went: its sockets go with it, each with a close of 1001
  // ("going away") written first if it can be.
  func destroy() {
    lock.lock()
    let open = sockets.values.map { (connection: $0.connection, opened: $0.opened) }
    sockets.values.forEach {
      $0.ended = true
      $0.deadline?.cancel()
      $0.deadline = nil
    }
    sockets.removeAll()
    lock.unlock()
    for (connection, opened) in open {
      // The handler holds its socket, which holds the connection: the page's
      // sockets have ended, so nothing is left for it to report.
      connection.stateUpdateHandler = nil
      guard opened else {
        connection.cancel()
        continue
      }
      sendClose(connection, code: 1001, reason: nil) { _ in connection.cancel() }
      // A server that stops reading leaves the write waiting, with nothing
      // left to wait for it: the connection goes regardless.
      queue.asyncAfter(deadline: .now() + Self.goneWait) { connection.cancel() }
    }
  }

  @objc func connect(_ socketID: Double, url: String, protocols: [String]?) {
    let id = Int(socketID)
    guard let target = URL(string: url), let scheme = target.scheme?.lowercased(),
      scheme == "ws" || scheme == "wss"
    else {
      fail(id, "\(url) is not a valid URL.")
      return
    }
    let options = NWProtocolWebSocket.Options()
    // Any size, as on the web and on Android.
    options.maximumMessageSize = Int.max
    options.autoReplyPing = true
    let names = protocols ?? []
    if !names.isEmpty {
      options.setSubprotocols(names)
    }
    let cookies = Self.sendsCookies ? Self.cookieHeaders(for: target) : []
    if !cookies.isEmpty {
      options.setAdditionalHeaders(cookies)
    }
    let parameters: NWParameters = scheme == "wss" ? .tls : .tcp
    parameters.defaultProtocolStack.applicationProtocols.insert(options, at: 0)
    let connection = NWConnection(to: .url(target), using: parameters)
    let socket = Socket(connection: connection)
    // On the connection's queue, as its state changes are: a socket that has
    // opened by then is left alone (and its open cancels the timer, as its
    // end does). Started before the connection, so the open finds it, and
    // set before the socket is added, under the lock that reads it.
    socket.deadline = after(Self.openWait) { [weak self, weak socket] in
      guard let self, let socket else { return }
      self.lock.lock()
      let opened = socket.opened
      self.lock.unlock()
      guard !opened else { return }
      self.end(id, socket) {
        $0.fail(id, "The opening handshake didn't finish in \(Int(Self.openWait)) seconds.")
      }
    }
    lock.lock()
    sockets[id] = socket
    lock.unlock()
    connection.stateUpdateHandler = { [weak self] state in
      self?.changed(id, socket, state)
    }
    connection.start(queue: queue)
  }

  /// Runs `work` on the sockets' queue once `delay` has passed, within a
  /// second of it. `asyncAfter` lets the system fire as much as a tenth of
  /// the delay late (measured: 264 s for 240), which would put the open and
  /// close limits well past Chromium's. The handler holds the timer until it
  /// is canceled, as it fires or before, which lets it go.
  private func after(_ delay: TimeInterval, _ work: @escaping () -> Void) -> DispatchSourceTimer {
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + delay, leeway: .seconds(1))
    timer.setEventHandler {
      timer.cancel()
      work()
    }
    timer.resume()
    return timer
  }

  /// The cookies the app has for the socket's host, as a `Cookie` header:
  /// stored for its `http:` or `https:` URL, as a browser matches them.
  private static func cookieHeaders(for target: URL) -> [(name: String, value: String)] {
    guard var components = URLComponents(url: target, resolvingAgainstBaseURL: false) else {
      return []
    }
    components.scheme = components.scheme?.lowercased() == "wss" ? "https" : "http"
    guard let httpURL = components.url,
      let cookies = HTTPCookieStorage.shared.cookies(for: httpURL), !cookies.isEmpty
    else { return [] }
    return HTTPCookie.requestHeaderFields(with: cookies).map { (name: $0.key, value: $0.value) }
  }

  @objc func sendText(_ socketID: Double, text: String) {
    send(Int(socketID), Data(text.utf8), opcode: .text)
  }

  @objc func sendBinary(_ socketID: Double, base64: String) {
    send(Int(socketID), Data(base64Encoded: base64) ?? Data(), opcode: .binary)
  }

  /// Queues a message, or fails the socket when the message would take its
  /// queue past maxQueue (see the description).
  private func send(_ id: Int, _ data: Data, opcode: NWProtocolWebSocket.Opcode) {
    lock.lock()
    guard let socket = sockets[id], socket.opened, !socket.closing else {
      lock.unlock()
      return
    }
    let size = data.count
    if socket.queued + size > Self.maxQueue {
      lock.unlock()
      end(id, socket) { $0.fail(id, "The socket's send queue is full: more than 16 MiB waits to be written.") }
      return
    }
    socket.queued += size
    // Written under the lock, as every close frame is: a close can't slip
    // in between the check above and this write, so no message follows the
    // socket's close frame, which RFC 6455 forbids.
    defer { lock.unlock() }
    let metadata = NWProtocolWebSocket.Metadata(opcode: opcode)
    let context = NWConnection.ContentContext(identifier: "message", metadata: [metadata])
    socket.connection.send(
      content: data, contentContext: context, isComplete: true,
      completion: .contentProcessed { [weak self] error in
        guard let self else { return }
        self.lock.lock()
        socket.queued -= size
        self.lock.unlock()
        if let error {
          self.end(id, socket) { $0.fail(id, error.localizedDescription) }
        }
      })
  }

  /// Starts the closing handshake, or before the socket has opened, gives
  /// up on the connection, which the runtime hears as a failure, as the
  /// standard has it.
  @objc func close(_ socketID: Double, code: Double, reason: String) {
    let id = Int(socketID)
    lock.lock()
    guard let socket = sockets[id], !socket.closing else {
      lock.unlock()
      return
    }
    guard socket.opened else {
      lock.unlock()
      end(id, socket) { $0.fail(id, "The connection was closed before it opened.") }
      return
    }
    socket.closing = true
    defer { lock.unlock() }
    // After the messages sent before it, as a send keeps its order. The
    // socket ends when the server's close comes (see receive), or when it
    // doesn't come in time.
    sendClose(
      socket.connection, code: Int(code), reason: reason.isEmpty ? nil : Data(reason.utf8)
    ) { [weak self] error in
      guard let self else { return }
      if let error {
        self.end(id, socket) { $0.fail(id, error.localizedDescription) }
        return
      }
      // A server whose own close crossed this one waits for it: the socket
      // ends now that it's written (see closed).
      self.lock.lock()
      socket.closeWritten = true
      let serverClose = socket.serverClose
      self.lock.unlock()
      if let serverClose {
        self.end(id, socket, serverClose)
      }
    }
    socket.deadline = after(Self.closeWait) { [weak self, weak socket] in
      guard let self, let socket else { return }
      self.end(id, socket) {
        $0.fail(id, "The server didn't answer the close in \(Int(Self.closeWait)) seconds.")
      }
    }
  }

  /// Writes a close frame with `code` and `reason`, then calls `done` once
  /// it's written, or with why it couldn't be.
  private func sendClose(
    _ connection: NWConnection, code: Int, reason: Data?,
    done: @escaping (NWError?) -> Void
  ) {
    let metadata = NWProtocolWebSocket.Metadata(opcode: .close)
    metadata.closeCode = Self.closeCode(code)
    let context = NWConnection.ContentContext(identifier: "close", metadata: [metadata])
    connection.send(
      content: reason, contentContext: context, isComplete: true,
      completion: .contentProcessed(done))
  }

  /// A close code as Network has them: RFC 6455's own, the 3000s that
  /// libraries and frameworks register, or the 4000s an app keeps for
  /// itself.
  private static func closeCode(_ code: Int) -> NWProtocolWebSocket.CloseCode {
    if let defined = NWProtocolWebSocket.CloseCode.Defined(rawValue: UInt16(clamping: code)) {
      return .protocolCode(defined)
    }
    if (3000..<4000).contains(code) {
      return .applicationCode(UInt16(code))
    }
    return .privateCode(UInt16(clamping: code))
  }

  /// A close code's number, whichever kind it is.
  private static func number(_ code: NWProtocolWebSocket.CloseCode) -> Int {
    switch code {
    case .protocolCode(let defined): return Int(defined.rawValue)
    case .applicationCode(let value): return Int(value)
    case .privateCode(let value): return Int(value)
    @unknown default: return abnormalClosure
    }
  }

  // Answered at once, on Lynx's engine thread.
  @objc func bufferedAmount(_ socketID: Double) -> NSNumber {
    lock.lock()
    defer { lock.unlock() }
    return NSNumber(value: sockets[Int(socketID)]?.queued ?? 0)
  }

  /// The connection opened, or failed before or after it did.
  private func changed(_ id: Int, _ socket: Socket, _ state: NWConnection.State) {
    switch state {
    case .ready:
      lock.lock()
      guard sockets[id] === socket, !socket.ended else {
        lock.unlock()
        return
      }
      socket.opened = true
      socket.deadline?.cancel()
      socket.deadline = nil
      lock.unlock()
      let metadata =
        socket.connection.metadata(definition: NWProtocolWebSocket.definition)
        as? NWProtocolWebSocket.Metadata
      // Network's WebSocket negotiates no extensions.
      emit([
        "type": "open", "id": id, "protocol": metadata?.selectedSubprotocol ?? "",
        "extensions": "",
      ])
      receive(id, socket)
    case .failed(let error), .waiting(let error):
      lock.lock()
      let opened = socket.opened
      lock.unlock()
      guard opened else {
        // Network waits for a better network before trying a connection
        // again; a socket fails at once, as a browser's does.
        end(id, socket) { $0.fail(id, error.localizedDescription) }
        return
      }
      // An open socket's receive says how it ended: a server that closes it
      // has the connection fail ("Socket is not connected") as its close
      // frame arrives, and the frame comes to the receive after this does.
      // In case no receive comes, the socket fails a moment later.
      queue.asyncAfter(deadline: .now() + Self.endWait) { [weak self] in
        self?.end(id, socket) { $0.fail(id, error.localizedDescription) }
      }
    default:
      break
    }
  }

  /// Reads one message, sends it on, and waits for the next, until the
  /// closing handshake or the connection ends.
  private func receive(_ id: Int, _ socket: Socket) {
    socket.connection.receiveMessage { [weak self] content, context, _, error in
      guard let self else { return }
      let metadata =
        context?.protocolMetadata(definition: NWProtocolWebSocket.definition)
        as? NWProtocolWebSocket.Metadata
      // A close frame counts even when the connection's error comes with it:
      // the server did close, with its code and reason.
      if let error, metadata?.opcode != .close {
        self.end(id, socket) { $0.fail(id, error.localizedDescription) }
        return
      }
      switch metadata?.opcode {
      case .text?:
        self.emit([
          "type": "message", "id": id, "data": String(decoding: content ?? Data(), as: UTF8.self),
        ])
      case .binary?:
        self.emit([
          "type": "message", "id": id, "binary": true,
          "data": (content ?? Data()).base64EncodedString(),
        ])
      case .close?:
        self.closed(id, socket, metadata!.closeCode, reason: content)
        return
      case nil:
        // No frame: the connection ended without a close frame.
        self.end(id, socket) { $0.fail(id, "The connection closed.") }
        return
      default:
        // Pings and pongs, which Network answers itself.
        break
      }
      self.receive(id, socket)
    }
  }

  /// The server's close: the answer to the app's, or one it started, which
  /// the socket answers with its code, as RFC 6455 has it. Either ends the
  /// socket cleanly, with the server's code and reason, once the socket's
  /// own close frame is written.
  private func closed(
    _ id: Int, _ socket: Socket, _ code: NWProtocolWebSocket.CloseCode, reason: Data?
  ) {
    let number = Self.number(code)
    let report: (WebSocketModule) -> Void = {
      $0.emit([
        "type": "close", "id": id, "code": number,
        "reason": reason.map { String(decoding: $0, as: UTF8.self) } ?? "",
        "wasClean": true,
      ])
    }
    lock.lock()
    let answered = socket.closing
    socket.closing = true
    // The app's close() has started but its frame isn't written yet: the
    // two crossed. Ending now would cancel the connection before the
    // server has the frame it waits for, so close()'s write ends it.
    let waiting = answered && !socket.closeWritten
    // Kept for the socket's other ends too: from here, however it ends, it
    // ends with the server's close (see end).
    socket.serverClose = report
    if !answered {
      // A close without a code is 1005 to the app, which a close frame
      // can't carry, so the answer has a plain 1000. Written under the
      // lock, so no message the app sends from here follows it (see send).
      let reply = number == Self.noStatus ? Self.normalClosure : number
      // The server gets this answer, and the handshake completes (the
      // websocket E2E flow asks the server), but Network fails the
      // connection ("Socket is not connected") as the server's close frame
      // arrives, so the write may never report that it's done: the socket
      // then ends a moment later, with the server's close all the same (see
      // changed and end).
      sendClose(socket.connection, code: reply, reason: nil) { [weak self] _ in
        self?.end(id, socket, report)
      }
    }
    lock.unlock()
    if answered && !waiting {
      end(id, socket, report)
    }
  }

  /// Ends the socket once: lets go of it, cancels its connection, and
  /// reports how it ended, with `report`, or once the server's close has
  /// come, with that, however the socket ends: a failed write, a full
  /// queue or a handshake that didn't finish in time. Network fails the
  /// connection as a server's close frame arrives, so the socket's answer
  /// to it may never be written, and a browser reports the server's close
  /// all the same.
  private func end(
    _ id: Int, _ socket: Socket, _ report: @escaping (WebSocketModule) -> Void
  ) {
    lock.lock()
    guard !socket.ended else {
      lock.unlock()
      return
    }
    socket.ended = true
    // Read with the end claimed, so a close the receive records in the
    // meantime can't be lost to a failure decided before it.
    let report = socket.serverClose ?? report
    if sockets[id] === socket {
      sockets.removeValue(forKey: id)
    }
    // Nothing is left for its timer to do: it goes now, not when it fires.
    socket.deadline?.cancel()
    socket.deadline = nil
    lock.unlock()
    socket.connection.stateUpdateHandler = nil
    socket.connection.cancel()
    report(self)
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
}
