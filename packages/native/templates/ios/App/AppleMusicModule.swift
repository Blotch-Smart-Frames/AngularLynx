import Lynx
import MediaPlayer
import UIKit

/// The native module behind the runtime's `LynxAppleMusic`, which calls it
/// as `NativeModules.AngularLynxAppleMusic` (from the background thread,
/// where NativeModules lives).
///
/// - `permission` answers `{ permission }`: `granted`, `denied` or
///   `undetermined`, without asking.
/// - `requestPermission` asks if the person hasn't answered, and answers
///   `{ permission }`.
/// - `nowPlaying` asks if it needs to, and answers `{ permission, track?,
///   playing, position }`, without a track when nothing is playing or paused.
/// - `recentlyPlayed` takes `{ limit }`, asks if it needs to, and answers
///   `{ permission, tracks }`, the latest first, each a track with
///   `lastPlayed`, in milliseconds since 1970, and `playCount`.
/// - `artwork` takes `{ id, maxDimension, quality }`, and answers
///   `{ permission, base64?, width?, height? }`, a JPEG, without one for a
///   song the phone has none for.
/// - `watch` takes an id and options, and sends the runtime `DataWatches`'
///   event after each change until `unwatch` takes the id. The runtime calls
///   it only once the person has allowed access.
/// A track is `{ id, title, artist?, album?, duration, storeId? }`. `nowPlaying`,
/// `recentlyPlayed` and `artwork` answer `{ error, message }` instead when they can't read.
///
/// The generator leaves this file out of an app whose angular.json doesn't
/// set `permissions.appleMusic`: iOS ends an app that reads the music without
/// NSAppleMusicUsageDescription. LynxViewController registers the module by
/// its Objective-C name only when it's there, hence the `@objc` name. The
/// app's own audio is AudioPlayerModule's.
@objc(AngularLynxAppleMusicModule)
final class AppleMusicModule: NSObject, LynxContextModule {
  static var name: String { "AngularLynxAppleMusic" }

  static var methodLookup: [String: String] {
    [
      "permission": NSStringFromSelector(#selector(permission(_:))),
      "requestPermission": NSStringFromSelector(#selector(requestPermission(_:))),
      "nowPlaying": NSStringFromSelector(#selector(nowPlaying(_:))),
      "recentlyPlayed": NSStringFromSelector(#selector(recentlyPlayed(_:callback:))),
      "artwork": NSStringFromSelector(#selector(artwork(_:callback:))),
      "watch": NSStringFromSelector(#selector(watch(_:options:))),
      "unwatch": NSStringFromSelector(#selector(unwatch(_:))),
    ]
  }

  /// Reading a large library, and making a JPEG, take a while.
  private let queue = DispatchQueue(label: "dev.angularlynx.apple-music", qos: .userInitiated)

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

  private static func status() -> String {
    switch MPMediaLibrary.authorizationStatus() {
    case .authorized: return "granted"
    case .notDetermined: return "undetermined"
    default: return "denied"
    }
  }

  @objc func permission(_ callback: @escaping LynxCallbackBlock) {
    callback(["permission": Self.status()])
  }

  @objc func requestPermission(_ callback: @escaping LynxCallbackBlock) {
    // The prompt shows the first time only: after that iOS answers at once.
    MPMediaLibrary.requestAuthorization { _ in
      callback(["permission": Self.status()])
    }
  }

  @objc func watch(_ id: Double, options: [String: Any]) {
    watches.add(id) { changed in
      let player = MPMusicPlayerController.systemMusicPlayer
      let observers = [
        Notification.Name.MPMusicPlayerControllerNowPlayingItemDidChange,
        .MPMusicPlayerControllerPlaybackStateDidChange,
      ].map {
        NotificationCenter.default.addObserver(forName: $0, object: player, queue: nil) { _ in
          changed()
        }
      }
      // The player posts them only between these two calls, which it counts.
      player.beginGeneratingPlaybackNotifications()
      return {
        player.endGeneratingPlaybackNotifications()
        observers.forEach(NotificationCenter.default.removeObserver)
      }
    }
  }

  @objc func unwatch(_ id: Double) {
    watches.remove(id)
  }

  @objc func nowPlaying(_ callback: @escaping LynxCallbackBlock) {
    // Music players belong to the main thread.
    withAccess(on: .main, callback) {
      let player = MPMusicPlayerController.systemMusicPlayer
      let time = player.currentPlaybackTime
      var answer: [String: Any] = [
        "permission": Self.status(),
        "playing": player.playbackState == .playing,
        // Not a number while a song loads.
        "position": time.isFinite ? max(0, time) : 0,
      ]
      if let item = player.nowPlayingItem, player.playbackState != .stopped {
        answer["track"] = Self.answer(for: item)
      }
      callback(answer)
    }
  }

  @objc func recentlyPlayed(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let limit = (options["limit"] as? NSNumber)?.intValue ?? 25
    withAccess(on: queue, callback) {
      let played = (MPMediaQuery.songs().items ?? [])
        .compactMap { item in item.lastPlayedDate.map { (item: item, date: $0) } }
        .sorted { $0.date > $1.date }
        .prefix(max(0, limit))
        .map { played -> [String: Any] in
          var answer = Self.answer(for: played.item)
          answer["lastPlayed"] = played.date.timeIntervalSince1970 * 1000
          answer["playCount"] = played.item.playCount
          return answer
        }
      callback(["permission": Self.status(), "tracks": Array(played)])
    }
  }

  @objc func artwork(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let id = options["id"] as? String ?? ""
    let side = CGFloat((options["maxDimension"] as? NSNumber)?.doubleValue ?? 600)
    let quality = CGFloat((options["quality"] as? NSNumber)?.doubleValue ?? 0.85)
    withAccess(on: .main, callback) {
      // The song that's playing may not be in the library, where the query
      // looks.
      let playing = MPMusicPlayerController.systemMusicPlayer.nowPlayingItem
      self.queue.async {
        let item =
          playing.flatMap { Self.id(of: $0) == id ? $0 : nil } ?? Self.song(withID: id)
        guard let artwork = item?.artwork,
          let image = artwork.image(at: CGSize(width: side, height: side)),
          let jpeg = ScaledJpeg.answer(for: image, side: side, quality: quality)
        else {
          callback(["permission": Self.status()])
          return
        }
        callback(jpeg.merging(["permission": Self.status()]) { $1 })
      }
    }
  }

  /// Runs `read` on `queue` once the person has allowed access, asking first
  /// if they haven't answered, or calls back with their refusal.
  private func withAccess(
    on queue: DispatchQueue, _ callback: @escaping LynxCallbackBlock, _ read: @escaping () -> Void
  ) {
    MPMediaLibrary.requestAuthorization { status in
      switch status {
      case .authorized:
        queue.async(execute: read)
      case .notDetermined:
        // Still not answered: iOS couldn't ask, which isn't a refusal.
        callback(["error": "failed", "message": "iOS didn't ask the person."])
      default:
        callback([
          "error": "permission-denied",
          "message": "The person didn't allow the app to read their music.",
        ])
      }
    }
  }

  private static func answer(for item: MPMediaItem) -> [String: Any] {
    var answer: [String: Any] = [
      "id": id(of: item),
      "title": item.title ?? "",
      "duration": item.playbackDuration,
    ]
    if let artist = item.artist, !artist.isEmpty { answer["artist"] = artist }
    if let album = item.albumTitle, !album.isEmpty { answer["album"] = album }
    // "0" for a song that isn't in Apple Music's catalog.
    let store = item.playbackStoreID
    if !store.isEmpty, store != "0" { answer["storeId"] = store }
    return answer
  }

  /// A song's id as text: it's a 64-bit number, which JavaScript would round.
  private static func id(of item: MPMediaItem) -> String {
    String(item.persistentID)
  }

  private static func song(withID id: String) -> MPMediaItem? {
    guard let number = UInt64(id) else { return nil }
    let query = MPMediaQuery.songs()
    query.addFilterPredicate(
      MPMediaPropertyPredicate(
        value: NSNumber(value: number), forProperty: MPMediaItemPropertyPersistentID))
    return query.items?.first
  }
}
