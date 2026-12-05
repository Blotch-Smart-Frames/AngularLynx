import AVFoundation
import Foundation
import Lynx
import UIKit

/// The native module behind the runtime's `LynxAudioRecorder`, which calls it
/// as `NativeModules.AngularLynxAudioRecorder` (from the background thread,
/// where NativeModules lives). Android's shell has one of the same name.
///
/// It records AAC into an `.m4a` file in the app's temporary folder with
/// `AVAudioRecorder`, one recording at a time:
///
/// - `permission` calls back `{ permission }`: `granted`, `denied` or
///   `undetermined`, without asking.
/// - `requestPermission` asks, if the person hasn't been asked, and calls back
///   `{ permission }` once they answer.
/// - `start` takes `{ recording, maxDuration? }`, asks first if it needs to,
///   and calls back `{}` once it records, or `{ error, message }`: `denied`,
///   `busy` while another recording is open, or `failed`.
/// - `pause` and `resume` call back `{}`.
/// - `stop` ends the recording and calls back `{ clip }`: `{ uri, name,
///   durationMs, mimeType, size }`. Once it ended by itself, it calls back
///   with that clip.
/// - `cancel` ends it and deletes the file.
/// - `read` takes `{ uri }` and calls back `{ base64 }`, the bytes of a clip
///   this module recorded.
///
/// What the app didn't ask for at that moment arrives as the
/// `angularLynxAudioRecorder` global event, carrying the `recording` id
/// `start` was given: `level` about ten times a second while it records
/// (`{ level, durationMs }`), `paused` when the system paused it (a phone
/// call, Siri, or the app going to the background), and `ended` once it
/// reached `maxDuration` (`{ clip }`) or failed (`{ error, message }`).
///
/// It pauses as the app goes to the background, where iOS suspends an app
/// without a background mode. An app whose angular.json sets
/// `backgroundRecording` has the `audio` mode, which keeps it running while
/// it records, and the generator takes the pause out (the lines between
/// `angular-lynx:foreground-recording` and its close), so the recording
/// goes on there and with the phone locked. iOS shows its recording
/// indicator meanwhile. `backgroundAudio` writes the same mode for the
/// player, but leaves the pause in.
///
/// App Store Connect flags an app whose code uses the microphone without
/// `NSMicrophoneUsageDescription` (ITMS-90683), which the generator writes
/// only for an app whose angular.json sets `permissions.microphone`, so it
/// keeps this file only then, and LynxViewController registers the class by
/// its Objective-C name instead of naming it.
///
/// Everything here, the methods Lynx calls on its JavaScript thread, the
/// meter's timer and the session's notifications, runs on `queue`, so the
/// state needs no lock.
@objc(AngularLynxAudioRecorderModule)
final class AudioRecorderModule: NSObject, LynxContextModule, AVAudioRecorderDelegate {
  static var name: String { "AngularLynxAudioRecorder" }

  static let eventName = "angularLynxAudioRecorder"

  static var methodLookup: [String: String] {
    [
      "permission": NSStringFromSelector(#selector(permission(_:))),
      "requestPermission": NSStringFromSelector(#selector(requestPermission(_:))),
      "start": NSStringFromSelector(#selector(start(_:callback:))),
      "pause": NSStringFromSelector(#selector(pause(_:))),
      "resume": NSStringFromSelector(#selector(resume(_:))),
      "stop": NSStringFromSelector(#selector(stop(_:))),
      "cancel": NSStringFromSelector(#selector(cancel(_:))),
      "read": NSStringFromSelector(#selector(read(_:callback:))),
      "delete": NSStringFromSelector(#selector(delete(_:callback:))),
    ]
  }

  /// How often the meter is read and sent, in seconds.
  private static let levelInterval = 0.1
  /// The quietest level a meter shows, in dBFS: the runtime's 0.
  private static let levelFloor: Float = -60

  private weak var context: LynxContext?
  private let queue = DispatchQueue(label: "dev.angularlynx.audio-recorder")
  private lazy var notifications: OperationQueue = {
    let operations = OperationQueue()
    operations.underlyingQueue = queue
    operations.maxConcurrentOperationCount = 1
    return operations
  }()
  private var observers: [NSObjectProtocol] = []

  private struct Recording {
    let id: Int
    let recorder: AVAudioRecorder
    let url: URL
    let maxDuration: TimeInterval?
    /// How long it recorded before its latest start or resume.
    var recorded: TimeInterval = 0
    /// When it last started or resumed, by the system's uptime (which the
    /// clock being set can't move), or nil while it's paused.
    var since: TimeInterval? = ProcessInfo.processInfo.systemUptime
    /// What the audio session was before this recording, which it puts back.
    let previous: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)

    var elapsed: TimeInterval {
      recorded + (since.map { ProcessInfo.processInfo.systemUptime - $0 } ?? 0)
    }
  }

  private var recording: Recording?
  /// The clip of the recording that ended by itself, for the `stop` after it.
  private var ended: [String: Any]?
  private var timer: DispatchSourceTimer?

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

  deinit {
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    timer?.cancel()
    // The page closed mid-recording: nobody can have the clip, and the next
    // page shouldn't inherit the recording's session.
    if let current = recording {
      current.recorder.stop()
      current.recorder.deleteRecording()
      restore(current.previous)
    }
  }

  // MARK: - Permission

  @objc func permission(_ callback: @escaping LynxCallbackBlock) {
    callback(["permission": Self.currentPermission()])
  }

  @objc func requestPermission(_ callback: @escaping LynxCallbackBlock) {
    Self.ask { _ in callback(["permission": Self.currentPermission()]) }
  }

  private static func currentPermission() -> String {
    if #available(iOS 17.0, *) {
      switch AVAudioApplication.shared.recordPermission {
      case .granted: return "granted"
      case .denied: return "denied"
      default: return "undetermined"
      }
    }
    switch AVAudioSession.sharedInstance().recordPermission {
    case .granted: return "granted"
    case .denied: return "denied"
    default: return "undetermined"
    }
  }

  /// Shows iOS's microphone prompt, with the app's
  /// NSMicrophoneUsageDescription, unless the person has answered it before.
  private static func ask(_ done: @escaping (Bool) -> Void) {
    if #available(iOS 17.0, *) {
      AVAudioApplication.requestRecordPermission(completionHandler: done)
    } else {
      AVAudioSession.sharedInstance().requestRecordPermission(done)
    }
  }

  // MARK: - Recording

  @objc func start(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    Self.ask { [weak self] granted in
      guard let self else { return }
      self.queue.async {
        guard granted else {
          callback(Self.failure("denied", "The person didn't allow the microphone."))
          return
        }
        callback(self.begin(options))
      }
    }
  }

  private func begin(_ options: [String: Any]) -> [String: Any] {
    if recording != nil {
      return Self.failure("busy", "Another recording is still open: stop it first.")
    }
    let id = (options["recording"] as? NSNumber)?.intValue ?? 0
    let maxDuration = (options["maxDuration"] as? NSNumber).map { $0.doubleValue / 1000 }
    let session = AVAudioSession.sharedInstance()
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(
      "recordings", isDirectory: true)
    let name = "recording-\(Int(Date().timeIntervalSince1970 * 1000)).m4a"
    let url = folder.appendingPathComponent(name)
    var previous = (session.category, session.mode, session.categoryOptions)
    do {
      // playAndRecord rather than record, so what the app plays (a
      // recording's playback, a sound) isn't silenced while it records,
      // through the speaker rather than the earpiece.
      try Self.onMain {
        previous = (session.category, session.mode, session.categoryOptions)
        try session.setCategory(
          .playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth])
        try session.setActive(true)
      }
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let recorder = try AVAudioRecorder(
        url: url,
        settings: [
          AVFormatIDKey: kAudioFormatMPEG4AAC,
          AVSampleRateKey: 44_100,
          AVNumberOfChannelsKey: 1,
          // Enough for a voice, at a fraction of music's bit rate.
          AVEncoderBitRateKey: 64_000,
          AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
        ])
      recorder.delegate = self
      recorder.isMeteringEnabled = true
      guard recorder.record() else {
        restore(previous)
        return Self.failure(
          "busy", "The microphone is in use: another app may be recording, or a call is on.")
      }
      recording = Recording(
        id: id, recorder: recorder, url: url, maxDuration: maxDuration, previous: previous)
      ended = nil
      watch()
      startMeter()
      return [:]
    } catch {
      restore(previous)
      return Self.failure("failed", error.localizedDescription)
    }
  }

  @objc func pause(_ callback: @escaping LynxCallbackBlock) {
    queue.async {
      self.pauseRecording()
      callback([:])
    }
  }

  @objc func resume(_ callback: @escaping LynxCallbackBlock) {
    queue.async {
      guard var current = self.recording, current.since == nil else {
        callback([:])
        return
      }
      // The session may have been taken by a call meanwhile.
      Self.onMain { try? AVAudioSession.sharedInstance().setActive(true) }
      guard current.recorder.record() else {
        callback(
          Self.failure(
            "busy", "The microphone is in use: another app may be recording, or a call is on."))
        return
      }
      current.since = ProcessInfo.processInfo.systemUptime
      self.recording = current
      callback([:])
    }
  }

  @objc func stop(_ callback: @escaping LynxCallbackBlock) {
    queue.async {
      if let clip = self.finish() {
        callback(["clip": clip])
      } else if let clip = self.ended {
        callback(["clip": clip])
      } else {
        callback(Self.failure("failed", "Nothing is recording."))
      }
    }
  }

  @objc func cancel(_ callback: @escaping LynxCallbackBlock) {
    queue.async {
      if let current = self.recording {
        self.recording = nil
        // Stopped before the session is let go, which would stop it anyway.
        current.recorder.stop()
        current.recorder.deleteRecording()
        self.release(current)
      }
      self.ended = nil
      callback([:])
    }
  }

  @objc func read(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    queue.async {
      guard let url = Self.ownRecording(options), let data = try? Data(contentsOf: url) else {
        callback(Self.failure("failed", "The recording couldn't be read."))
        return
      }
      callback(["base64": data.base64EncodedString()])
    }
  }

  /// Deletes a stopped recording's file. A file that's already gone, such as
  /// one the system cleared from the temporary folder, counts as deleted.
  @objc func delete(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    queue.async {
      guard let url = Self.ownRecording(options) else {
        callback(Self.failure("failed", "That isn't one of this app's recordings."))
        return
      }
      do {
        try FileManager.default.removeItem(at: url)
      } catch CocoaError.fileNoSuchFile {
        // Gone already, which is what was asked.
      } catch {
        callback(Self.failure("failed", "The recording couldn't be deleted: \(error.localizedDescription)"))
        return
      }
      callback([:])
    }
  }

  // MARK: - Helpers

  private func pauseRecording() {
    guard var current = recording, current.since != nil else { return }
    current.recorder.pause()
    current.recorded = current.elapsed
    current.since = nil
    recording = current
  }

  /// Stops the recording, puts the session back and describes its file.
  private func finish() -> [String: Any]? {
    guard let current = recording else { return nil }
    let durationMs = Int((current.elapsed * 1000).rounded())
    recording = nil
    current.recorder.stop()
    release(current)
    let size =
      (try? FileManager.default.attributesOfItem(atPath: current.url.path)[.size] as? NSNumber)?
      .intValue ?? 0
    return [
      "uri": current.url.absoluteString,
      "name": current.url.lastPathComponent,
      "durationMs": durationMs,
      "mimeType": "audio/mp4",
      "size": size,
    ]
  }

  private func release(_ current: Recording) {
    timer?.cancel()
    timer = nil
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers = []
    restore(current.previous)
  }

  /// Puts the audio session back as the recording found it, and lets the
  /// app that was playing (music, a podcast) carry on. Called once the
  /// recorder has stopped. Deactivating would also stop this app's own
  /// player (AudioPlayerModule), so while that plays, the session stays
  /// active, in the player's `playback` category, whichever category the
  /// recording found: the player may have started during the recording.
  private func restore(
    _ previous: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)
  ) {
    Self.onMain {
      let session = AVAudioSession.sharedInstance()
      if AudioPlayerModule.isPlaying {
        try? session.setCategory(.playback, mode: .default, options: [])
        return
      }
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
      try? session.setCategory(previous.0, mode: previous.1, options: previous.2)
    }
  }

  /// Runs a change to the audio session on the main queue, and waits for it.
  /// The player (AudioPlayerModule) changes the session there, so whether it
  /// plays and what the recorder then does with the session can't
  /// interleave: the recorder can't deactivate it just as the player takes
  /// it, nor keep it for a player that's stopping. Nothing on the main queue
  /// waits for this module's queue, so waiting for it here can't deadlock.
  private static func onMain<T>(_ body: () throws -> T) rethrows -> T {
    if Thread.isMainThread { return try body() }
    return try DispatchQueue.main.sync(execute: body)
  }

  /// The system pausing the recording: a call or Siri taking the session,
  /// or the app going to the background, where it may not record without
  /// `backgroundRecording`.
  private func watch() {
    let center = NotificationCenter.default
    observers = [
      center.addObserver(
        forName: AVAudioSession.interruptionNotification, object: nil, queue: notifications
      ) { [weak self] note in
        let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? NSNumber)
          .flatMap { AVAudioSession.InterruptionType(rawValue: $0.uintValue) }
        if type == .began { self?.systemPaused() }
      }
    ]
    // angular-lynx:foreground-recording
    observers.append(
      center.addObserver(
        forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: notifications
      ) { [weak self] _ in self?.systemPaused() })
    // /angular-lynx:foreground-recording
  }

  private func systemPaused() {
    guard let current = recording, current.since != nil else { return }
    pauseRecording()
    send(["type": "paused", "recording": current.id])
  }

  private func startMeter() {
    let source = DispatchSource.makeTimerSource(queue: queue)
    source.schedule(deadline: .now() + Self.levelInterval, repeating: Self.levelInterval)
    source.setEventHandler { [weak self] in self?.tick() }
    timer = source
    source.resume()
  }

  private func tick() {
    guard let current = recording, current.since != nil else { return }
    let elapsed = current.elapsed
    if let maxDuration = current.maxDuration, elapsed >= maxDuration, let clip = finish() {
      ended = clip
      send(["type": "ended", "recording": current.id, "clip": clip])
      return
    }
    current.recorder.updateMeters()
    let power = current.recorder.averagePower(forChannel: 0)
    let level = max(0, min(1, (power - Self.levelFloor) / -Self.levelFloor))
    send([
      "type": "level", "recording": current.id, "level": level,
      "durationMs": Int((elapsed * 1000).rounded()),
    ])
  }

  // AVAudioRecorder ends a recording itself only when encoding fails, or the
  // disk fills.
  func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: Error?) {
    queue.async {
      guard let current = self.recording, current.recorder === recorder else { return }
      self.recording = nil
      // Nobody can have a clip of it, so its file goes too.
      current.recorder.stop()
      current.recorder.deleteRecording()
      self.release(current)
      self.send(
        [
          "type": "ended", "recording": current.id, "error": "failed",
          "message": error?.localizedDescription ?? "The recording couldn't be encoded.",
        ])
    }
  }

  func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
    guard !flag else { return }
    audioRecorderEncodeErrorDidOccur(recorder, error: nil)
  }

  private func send(_ payload: [String: Any]) {
    context?.sendGlobalEvent(Self.eventName, withParams: [payload])
  }

  /// The file `options["uri"]` names, if it's in this module's recordings
  /// folder. The runtime gives back the uri it was handed, and the module
  /// reads and deletes no other file.
  private static func ownRecording(_ options: [String: Any]) -> URL? {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(
      "recordings", isDirectory: true
    ).standardizedFileURL.path
    guard let text = options["uri"] as? String, let url = URL(string: text), url.isFileURL,
      url.standardizedFileURL.deletingLastPathComponent().path == folder
    else { return nil }
    return url
  }

  private static func failure(_ code: String, _ message: String) -> [String: Any] {
    ["error": code, "message": message]
  }
}
