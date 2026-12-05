import AVFoundation
import Foundation
import Lynx
import MediaPlayer
import UIKit

/// The native module behind the runtime's `LynxAudioPlayer`, which calls it as
/// `NativeModules.AngularLynxAudioPlayer` (from the background thread, where
/// NativeModules lives). Android's shell has one of the same name.
///
/// It plays one track at a time with `AVPlayer`, shows it in
/// `MPNowPlayingInfoCenter` (the lock screen and Control Center) and answers
/// `MPRemoteCommandCenter`'s commands (those, and headphones', a watch's and
/// CarPlay's buttons):
///
/// - `load` takes `{ track, url, title, artist?, album?, artwork?, duration? }`
///   (`track` is the runtime's id for it) and calls back `{ status }` once
///   it's ready to play, or `{ error, message }`: `network`,
///   `unsupported-format`, `aborted` when a newer load or a stop replaced it,
///   or `failed`.
/// - `play`, `pause` and `seek` (`{ position }`, in seconds) call back
///   `{ status }`; `play` with nothing loaded calls back `failed`.
/// - `stop` lets go of the track, takes it off the lock screen and calls back
///   `{}`.
/// - `setRemoteCommands` takes `{ commands }`, the commands the app takes
///   itself (`play`, `pause`, `next`, `previous`, `seek`). Those go to the
///   app; the rest act here. `next` and `previous` show only while taken.
///
/// A status is `{ track, seq, state, position, duration }`: `state` is
/// `loading`, `playing`, `paused` or `ended`, the times are in seconds (0
/// while unknown), and `seq` only grows, so the runtime can tell the newest
/// when an answer and an event cross. What the app didn't ask for at that
/// moment arrives as the `angularLynxAudioPlayer` global event: `status`
/// whenever the state changes and about four times a second while it plays
/// (once a second in the background), `error` (`{ track, error, message }`)
/// when it can't play on, and `remote` (`{ command, position }`) for a
/// command the app takes.
///
/// It plays in the `playback` category, so the silent switch doesn't mute it.
/// It plays on in the background and with the phone locked only in an app
/// whose angular.json sets `backgroundAudio`, for which the generator writes
/// `UIBackgroundModes`' `audio` and Info.plist's `AngularLynxBackgroundAudio`.
/// The mode alone doesn't say: `backgroundRecording` writes it too, for the
/// recorder. Without `backgroundAudio`, iOS would
/// suspend the app a moment after it leaves the screen, so the module pauses
/// it first and says so. Playing needs no permission, so every app has this
/// module, which LynxViewController registers.
///
/// Everything here runs on the main queue: AVPlayer's notifications,
/// MPRemoteCommandCenter's handlers and the methods, which Lynx calls on its
/// JavaScript thread, so the state needs no lock.
@objc(AngularLynxAudioPlayerModule)
final class AudioPlayerModule: NSObject, LynxContextModule {
  static var name: String { "AngularLynxAudioPlayer" }

  static let eventName = "angularLynxAudioPlayer"

  static var methodLookup: [String: String] {
    [
      "load": NSStringFromSelector(#selector(load(_:callback:))),
      "play": NSStringFromSelector(#selector(play(_:))),
      "pause": NSStringFromSelector(#selector(pause(_:))),
      "seek": NSStringFromSelector(#selector(seek(_:callback:))),
      "stop": NSStringFromSelector(#selector(stop(_:))),
      "setRemoteCommands": NSStringFromSelector(#selector(setRemoteCommands(_:callback:))),
    ]
  }

  /// Whether a track plays through the shared audio session, which the audio
  /// recorder (AudioRecorderModule) checks before it lets go of the session:
  /// deactivating it would stop the player. Read from the recorder's queue,
  /// so behind a lock.
  static var isPlaying: Bool {
    playingLock.lock()
    defer { playingLock.unlock() }
    return playing
  }
  private static let playingLock = NSLock()
  private static var playing = false
  private static func setPlaying(_ value: Bool) {
    playingLock.lock()
    playing = value
    playingLock.unlock()
  }

  /// Whether the app plays in the background (angular.json's
  /// `backgroundAudio`). Not `UIBackgroundModes`' `audio`, which an app that
  /// only records in the background (`backgroundRecording`) has too.
  private static let playsInBackground =
    (Bundle.main.object(forInfoDictionaryKey: "AngularLynxBackgroundAudio") as? Bool) == true

  private weak var context: LynxContext?

  private var player: AVPlayer?
  /// The runtime's id for the loaded track, and what it said of it.
  private var trackId = 0
  private var info: [String: Any] = [:]
  /// The load that waits for its track to be ready.
  private var pendingLoad: LynxCallbackBlock?
  /// The count statuses carry.
  private var seq = 0
  /// Whether the track played to its end, until it plays or seeks again.
  private var ended = false
  /// Whether the app wants it playing: what a phone call's end resumes.
  private var wantsToPlay = false
  /// Whether it was playing when a call or another app took the session.
  private var interrupted = false
  /// The state the last status said, so a change is sent at once.
  private var lastState = ""
  /// Whether the lock screen shows a track and the session is this module's:
  /// what release() lets go of. Not whether an item is loaded: a load that
  /// fails has already taken the item out.
  private var showsTrack = false
  /// Which load put a track on the lock screen last, of every module's: the
  /// lock screen, Now Playing and the session are the app's, not a page's,
  /// so a module lets go of them only while they're still its own, not once
  /// a page that replaced it has loaded a track. A count rather than the
  /// module's identity, which a new module can take over once this one is
  /// freed. Read and written on the main queue only.
  private static var lockScreenOwner = 0
  private static var loads = 0
  /// This module's latest load's number in that count.
  private var ownLoad = 0
  /// Whether the track failed, after which no status is sent: the runtime's
  /// `error` state stays until a new load.
  private var hasFailed = false

  private var itemObservations: [NSKeyValueObservation] = []
  private var playerObservation: NSKeyValueObservation?
  private var timeObserver: Any?
  private var observers: [NSObjectProtocol] = []

  /// The commands the app takes itself, and the targets this module added
  /// to MPRemoteCommandCenter.
  private var taken: Set<String> = []
  private var commandTargets: [(MPRemoteCommand, Any)] = []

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
    // The page closed: nobody can control the track now. What's let go here
    // is main-thread UI state, so it's let go there, without self.
    let player = player
    let targets = commandTargets
    let timeObserver = timeObserver
    let showsTrack = showsTrack
    let ownLoad = ownLoad
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    DispatchQueue.main.async {
      if let timeObserver { player?.removeTimeObserver(timeObserver) }
      player?.pause()
      player?.replaceCurrentItem(with: nil)
      for (command, target) in targets { command.removeTarget(target) }
      // Not when a page that replaced this one has loaded a track since.
      if showsTrack && Self.lockScreenOwner == ownLoad {
        Self.lockScreenOwner = 0
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        Self.setPlaying(false)
        // As stop() does, so the music another app paused for the track
        // carries on.
        Self.deactivateSession()
      }
    }
  }

  // MARK: - Methods

  @objc func load(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    DispatchQueue.main.async {
      self.pendingLoad?(Self.failure("aborted", "A newer load replaced the track before it was ready."))
      self.pendingLoad = nil
      // The session and the lock screen stay: the next track of a playlist
      // replaces this one, and letting the session go between them would let
      // the music another app paused for it start again.
      self.clearTrack()
      guard let text = options["url"] as? String, let url = Self.resolve(text) else {
        // The runtime has moved on to this track, so the one before goes
        // from the lock screen too, as a stop() takes it.
        self.release()
        callback(Self.failure("failed", "The track's url isn't a URL."))
        return
      }
      self.trackId = (options["track"] as? NSNumber)?.intValue ?? 0
      self.info = options
      self.ended = false
      self.wantsToPlay = false
      self.lastState = ""
      self.pendingLoad = callback
      let item = AVPlayerItem(url: url)
      let player = self.player ?? AVPlayer()
      if self.player == nil {
        self.player = player
        self.watchPlayer(player)
      }
      self.watch(item)
      player.replaceCurrentItem(with: item)
      Self.loads += 1
      self.ownLoad = Self.loads
      Self.lockScreenOwner = self.ownLoad
      self.showTrack()
      self.showsTrack = true
      self.takeCommands()
    }
  }

  @objc func play(_ callback: @escaping LynxCallbackBlock) {
    DispatchQueue.main.async {
      guard let player = self.player, let item = player.currentItem else {
        callback(Self.failure("failed", "Nothing is loaded to play."))
        return
      }
      if item.status == .failed {
        callback(Self.failure(item.error))
        return
      }
      do {
        try self.startPlaying()
      } catch is TrackFailed {
        callback(Self.failure(item.error))
        return
      } catch is InBackground {
        callback(
          Self.failure(
            "failed",
            "The app is in the background, where it plays only with angular.json's backgroundAudio."
          ))
        return
      } catch {
        callback(
          Self.failure(
            "failed", "The audio session couldn't start: \(error.localizedDescription)"))
        return
      }
      callback(self.answer())
    }
  }

  @objc func pause(_ callback: @escaping LynxCallbackBlock) {
    DispatchQueue.main.async {
      self.pausePlayback()
      callback(self.answer())
    }
  }

  @objc func seek(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    DispatchQueue.main.async {
      guard let player = self.player, player.currentItem != nil else {
        callback([:])
        return
      }
      self.moveTo((options["position"] as? NSNumber)?.doubleValue ?? 0) { current in
        callback(current ? self.answer() : [:])
      }
    }
  }

  @objc func stop(_ callback: @escaping LynxCallbackBlock) {
    DispatchQueue.main.async {
      self.pendingLoad?(Self.failure("aborted", "A stop came before the track was ready."))
      self.pendingLoad = nil
      self.release()
      callback([:])
    }
  }

  @objc func setRemoteCommands(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    DispatchQueue.main.async {
      self.taken = Set((options["commands"] as? [String]) ?? [])
      if self.player?.currentItem != nil { self.takeCommands() }
      callback([:])
    }
  }

  // MARK: - Playback

  /// Plays from where it is, or from the start once it ended, in the
  /// playback category.
  private func startPlaying() throws {
    guard let player else { return }
    // A failed track doesn't play again until a new load, whichever asks:
    // the app, the lock screen's Play, or a call's end.
    if hasFailed { throw TrackFailed() }
    // iOS suspends an app without the audio background mode a moment after
    // it leaves the screen, so a track started there would be cut off: the
    // app's play() and the lock screen's Play wait for it to come back.
    if !Self.playsInBackground && UIApplication.shared.applicationState == .background {
      throw InBackground()
    }
    try activateSession()
    wantsToPlay = true
    if ended {
      ended = false
      player.seek(to: .zero)
    }
    player.play()
    updatePlaying()
  }

  /// Seeks, then calls `done` with whether the seek finished on the track
  /// that's still loaded: a load that replaced it, or a newer seek, cancels
  /// it, and its status would describe the next track.
  private func moveTo(_ seconds: Double, then done: @escaping (Bool) -> Void) {
    guard let player, let item = player.currentItem else { return done(false) }
    let duration = Self.seconds(item.duration)
    let target = max(0, duration > 0 ? min(seconds, duration) : seconds)
    ended = false
    player.seek(
      to: CMTime(seconds: target, preferredTimescale: 600), toleranceBefore: .zero,
      toleranceAfter: .zero
    ) { [weak self] finished in
      DispatchQueue.main.async {
        guard let self, finished, item === self.player?.currentItem else { return done(false) }
        self.showPosition()
        done(true)
      }
    }
  }

  /// The `playback` category, which the silent switch doesn't mute and which
  /// plays on in the background when Info.plist allows. While the recorder
  /// records, the session is in its `playAndRecord`, which plays too, and is
  /// left so: changing the category would stop the recording.
  private func activateSession() throws {
    let session = AVAudioSession.sharedInstance()
    if session.category != .playAndRecord {
      try session.setCategory(.playback, mode: .default, options: [])
    }
    try session.setActive(true)
  }

  /// Lets go of the track and its lock screen, and of the session, so the
  /// music another app paused for it can carry on. Not while the recorder
  /// records: deactivating would stop it.
  private func release() {
    clearTrack()
    guard showsTrack else { return }
    showsTrack = false
    releaseCommands()
    guard Self.lockScreenOwner == ownLoad else { return }
    Self.lockScreenOwner = 0
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    Self.deactivateSession()
  }

  /// Lets go of the session, except while the recorder records in it.
  private static func deactivateSession() {
    let session = AVAudioSession.sharedInstance()
    if session.category != .playAndRecord {
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
    }
  }

  /// Pauses as the app, the lock screen or the system asks: nothing resumes
  /// it by itself afterwards, not even the end of a call that interrupted it.
  private func pausePlayback() {
    wantsToPlay = false
    interrupted = false
    player?.pause()
    updatePlaying()
  }

  /// Lets go of the loaded track, if any, and of what watches it.
  private func clearTrack() {
    for observation in itemObservations { observation.invalidate() }
    itemObservations = []
    player?.pause()
    player?.replaceCurrentItem(with: nil)
    wantsToPlay = false
    interrupted = false
    ended = false
    hasFailed = false
    updatePlaying()
  }

  /// What the recorder reads: whether the player wants the session, playing
  /// or waiting for data to play.
  private func updatePlaying() {
    // The flag is the app's: only the page whose track the lock screen
    // shows (or any, while none does) sets it.
    guard ownsLockScreen || Self.lockScreenOwner == 0 else { return }
    Self.setPlaying(wantsToPlay && player?.currentItem != nil)
  }

  /// Whether the lock screen, Now Playing and the session are this page's
  /// (see lockScreenOwner).
  private var ownsLockScreen: Bool { ownLoad != 0 && Self.lockScreenOwner == ownLoad }

  // MARK: - Watching the player

  private func watchPlayer(_ player: AVPlayer) {
    playerObservation = player.observe(\.timeControlStatus, options: [.new]) {
      [weak self] _, _ in
      DispatchQueue.main.async { self?.playerChanged() }
    }
    observeTime()
    let center = NotificationCenter.default
    observers = [
      center.addObserver(
        forName: .AVPlayerItemDidPlayToEndTime, object: nil, queue: .main
      ) { [weak self] note in
        guard let self, (note.object as? AVPlayerItem) === self.player?.currentItem else { return }
        self.ended = true
        self.wantsToPlay = false
        self.updatePlaying()
        self.sendStatus()
      },
      center.addObserver(
        forName: .AVPlayerItemFailedToPlayToEndTime, object: nil, queue: .main
      ) { [weak self] note in
        guard let self, (note.object as? AVPlayerItem) === self.player?.currentItem else { return }
        let error = note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
        self.failed(error)
      },
      center.addObserver(
        forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
      ) { [weak self] note in self?.interruption(note) },
      center.addObserver(
        forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
      ) { [weak self] note in
        // Headphones unplugged: pause rather than carry on out loud, and
        // during a call, don't resume out loud when it ends either.
        let reason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? NSNumber)
          .flatMap { AVAudioSession.RouteChangeReason(rawValue: $0.uintValue) }
        guard let self, reason == .oldDeviceUnavailable, self.wantsToPlay || self.interrupted
        else { return }
        self.pausePlayback()
        self.sendStatus()
      },
      center.addObserver(
        forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
      ) { [weak self] _ in self?.enteredBackground() },
      center.addObserver(
        forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
      ) { [weak self] _ in self?.observeTime() },
    ]
  }

  private func watch(_ item: AVPlayerItem) {
    itemObservations = [
      item.observe(\.status, options: [.new]) { [weak self] item, _ in
        DispatchQueue.main.async { self?.itemChanged(item) }
      },
      item.observe(\.duration, options: [.new]) { [weak self] item, _ in
        DispatchQueue.main.async {
          guard let self, item === self.player?.currentItem else { return }
          self.showPosition()
        }
      },
    ]
  }

  private func itemChanged(_ item: AVPlayerItem) {
    guard item === player?.currentItem else { return }
    switch item.status {
    case .readyToPlay:
      showPosition()
      if let load = pendingLoad {
        pendingLoad = nil
        load(["status": status()])
      }
    case .failed:
      failed(item.error)
    default:
      break
    }
  }

  private func playerChanged() {
    updatePlaying()
    showPosition()
    sendStatus(onlyIfChanged: true)
  }

  /// The track couldn't load, or play on.
  private func failed(_ error: Error?) {
    wantsToPlay = false
    hasFailed = true
    updatePlaying()
    let failure = Self.failure(error)
    if let load = pendingLoad {
      pendingLoad = nil
      load(failure)
      return
    }
    var event = failure
    event["type"] = "error"
    event["track"] = trackId
    send(event)
  }

  /// A call, Siri or another app's audio took the session, which paused the
  /// player; once it's back, carry on if it was playing and iOS says to.
  private func interruption(_ note: Notification) {
    let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? NSNumber)
      .flatMap { AVAudioSession.InterruptionType(rawValue: $0.uintValue) }
    if type == .began {
      interrupted = wantsToPlay
      wantsToPlay = false
      updatePlaying()
      sendStatus()
      return
    }
    let options = (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? NSNumber)
      .map { AVAudioSession.InterruptionOptions(rawValue: $0.uintValue) }
    if interrupted, options?.contains(.shouldResume) == true {
      try? startPlaying()
    }
    interrupted = false
  }

  /// Without the audio background mode, iOS suspends the app a moment after
  /// it leaves the screen, which would cut the track off mid-word: pause it
  /// first, and say so. With it, the statuses slow to once a second.
  private func enteredBackground() {
    if Self.playsInBackground {
      observeTime()
      return
    }
    // An interrupted track counts too: it would resume off screen when the
    // call ends.
    guard wantsToPlay || interrupted else { return }
    pausePlayback()
    sendStatus()
  }

  /// The periodic status, about four times a second on the screen and once
  /// a second in the background, where nobody sees a progress bar move.
  private func observeTime() {
    guard let player else { return }
    if let timeObserver { player.removeTimeObserver(timeObserver) }
    let background = UIApplication.shared.applicationState == .background
    timeObserver = player.addPeriodicTimeObserver(
      forInterval: CMTime(seconds: background ? 1 : 0.25, preferredTimescale: 600), queue: .main
    ) { [weak self] _ in
      guard let self, self.player?.timeControlStatus == .playing else { return }
      self.sendStatus()
    }
  }

  // MARK: - Status

  private var state: String {
    guard let player, let item = player.currentItem else { return "paused" }
    let duration = Self.seconds(item.duration)
    if ended || (duration > 0 && player.timeControlStatus == .paused
      && Self.seconds(item.currentTime()) >= duration)
    {
      return "ended"
    }
    switch player.timeControlStatus {
    case .playing: return "playing"
    case .waitingToPlayAtSpecifiedRate: return "loading"
    default: return item.status == .readyToPlay ? "paused" : "loading"
    }
  }

  private func status() -> [String: Any] {
    seq += 1
    let item = player?.currentItem
    let state = state
    lastState = state
    return [
      "track": trackId,
      "seq": seq,
      "state": state,
      "position": Self.seconds(item?.currentTime() ?? .zero),
      "duration": item.map { Self.seconds($0.duration) } ?? 0,
    ]
  }

  /// What play, pause and seek answer: the status, except once the track
  /// failed (see hasFailed) or with nothing loaded.
  private func answer() -> [String: Any] {
    hasFailed || player?.currentItem == nil ? [:] : ["status": status()]
  }

  private func sendStatus(onlyIfChanged: Bool = false) {
    guard player?.currentItem != nil, pendingLoad == nil, !hasFailed else { return }
    if onlyIfChanged && state == lastState { return }
    var event = status()
    event["type"] = "status"
    send(event)
  }

  private func send(_ payload: [String: Any]) {
    context?.sendGlobalEvent(Self.eventName, withParams: [payload])
  }

  // MARK: - The lock screen

  /// The track's title, artist and artwork in MPNowPlayingInfoCenter, which
  /// the lock screen and Control Center show once it plays.
  private func showTrack() {
    var nowPlaying: [String: Any] = [
      MPMediaItemPropertyTitle: info["title"] as? String ?? "",
      MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
      MPNowPlayingInfoPropertyElapsedPlaybackTime: 0,
      MPNowPlayingInfoPropertyPlaybackRate: 0,
    ]
    if let artist = info["artist"] as? String { nowPlaying[MPMediaItemPropertyArtist] = artist }
    if let album = info["album"] as? String { nowPlaying[MPMediaItemPropertyAlbumTitle] = album }
    if let duration = (info["duration"] as? NSNumber)?.doubleValue {
      nowPlaying[MPMediaItemPropertyPlaybackDuration] = duration
    }
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nowPlaying
    if let text = info["artwork"] as? String, let url = Self.resolve(text) {
      loadArtwork(url, for: trackId)
    }
  }

  /// The position, duration and rate, from which iOS moves the lock screen's
  /// slider on by itself.
  private func showPosition() {
    guard let player, let item = player.currentItem,
      var nowPlaying = MPNowPlayingInfoCenter.default().nowPlayingInfo
    else { return }
    let duration = Self.seconds(item.duration)
    if duration > 0 { nowPlaying[MPMediaItemPropertyPlaybackDuration] = duration }
    nowPlaying[MPNowPlayingInfoPropertyElapsedPlaybackTime] = Self.seconds(item.currentTime())
    nowPlaying[MPNowPlayingInfoPropertyPlaybackRate] =
      player.timeControlStatus == .playing ? 1.0 : 0.0
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nowPlaying
  }

  private func loadArtwork(_ url: URL, for track: Int) {
    URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
      guard let data, let image = UIImage(data: data) else { return }
      DispatchQueue.main.async {
        guard let self, self.trackId == track, self.player?.currentItem != nil,
          var nowPlaying = MPNowPlayingInfoCenter.default().nowPlayingInfo
        else { return }
        nowPlaying[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: image.size) {
          _ in image
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nowPlaying
      }
    }.resume()
  }

  /// Answers MPRemoteCommandCenter's commands while a track is loaded: those
  /// the app takes go to it, and the rest act here. Next and previous are on
  /// only while the app takes them, so the lock screen shows them only then.
  private func takeCommands() {
    releaseCommands()
    let center = MPRemoteCommandCenter.shared()
    let commands: [(MPRemoteCommand, String)] = [
      (center.playCommand, "play"),
      (center.pauseCommand, "pause"),
      (center.togglePlayPauseCommand, "toggle"),
      (center.changePlaybackPositionCommand, "seek"),
      (center.nextTrackCommand, "next"),
      (center.previousTrackCommand, "previous"),
    ]
    for (command, name) in commands {
      if (name == "next" || name == "previous") && !taken.contains(name) {
        command.isEnabled = false
        continue
      }
      command.isEnabled = true
      let target = command.addTarget { [weak self] event in
        guard let self else { return .commandFailed }
        return self.remote(name, event)
      }
      commandTargets.append((command, target))
    }
  }

  private func releaseCommands() {
    // The commands are the app's too: a page that no longer owns the lock
    // screen takes its own targets off them, and leaves them as the page
    // that does set them.
    let owns = ownsLockScreen
    for (command, target) in commandTargets {
      command.removeTarget(target)
      if owns { command.isEnabled = false }
    }
    commandTargets = []
  }

  private func remote(_ name: String, _ event: MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus {
    guard let player, player.currentItem != nil else { return .noActionableNowPlayingItem }
    // Headphones' one button: play or pause, by what it's doing now.
    let command =
      name == "toggle" ? (player.timeControlStatus == .paused ? "play" : "pause") : name
    let position =
      (event as? MPChangePlaybackPositionCommandEvent)?.positionTime
      ?? Self.seconds(player.currentTime())
    if taken.contains(command) {
      send(["type": "remote", "command": command, "position": position])
      return .success
    }
    switch command {
    case "play":
      guard (try? startPlaying()) != nil else { return .commandFailed }
    case "pause":
      pausePlayback()
    case "seek":
      moveTo(position) { [weak self] current in
        if current { self?.sendStatus() }
      }
    default:
      return .commandFailed
    }
    return .success
  }

  // MARK: - Helpers

  /// The track's URL: the dev server's copy in the development build, a file
  /// the app bundles (`/static/media/x.mp3`), or the URL as it is (`https:`,
  /// or `file://`, such as a recording's).
  private static func resolve(_ text: String) -> URL? {
    if let remote = DevServer.shared.remoteURL(for: text) { return remote }
    if let file = BundleResourceFetcher.shared.localFile(for: text) { return file }
    guard let url = URL(string: text), url.scheme != nil else { return nil }
    return url
  }

  private static func seconds(_ time: CMTime) -> Double {
    let value = CMTimeGetSeconds(time)
    return value.isFinite && value > 0 ? value : 0
  }

  /// What startPlaying throws for a track it won't start in the background.
  private struct InBackground: Error {}

  /// What startPlaying throws for a track that failed (see hasFailed).
  private struct TrackFailed: Error {}

  private static func failure(_ code: String, _ message: String) -> [String: Any] {
    ["error": code, "message": message]
  }

  /// What went wrong, by the kind of error: the network (anywhere in the
  /// chain of underlying errors, where AVFoundation wraps it), a format it
  /// can't play, or anything else.
  private static func failure(_ error: Error?) -> [String: Any] {
    let message = error?.localizedDescription ?? "The track couldn't be played."
    var next = error as NSError?
    while let current = next {
      if current.domain == NSURLErrorDomain {
        return failure("network", message)
      }
      if current.domain == AVFoundationErrorDomain {
        switch AVError.Code(rawValue: current.code) {
        case .serverIncorrectlyConfigured, .noLongerPlayable, .contentIsUnavailable:
          return failure("network", message)
        case .fileFormatNotRecognized, .decoderNotFound, .failedToParse, .decodeFailed:
          return failure("unsupported-format", message)
        default:
          break
        }
      }
      next = current.userInfo[NSUnderlyingErrorKey] as? NSError
    }
    return failure("failed", message)
  }
}
