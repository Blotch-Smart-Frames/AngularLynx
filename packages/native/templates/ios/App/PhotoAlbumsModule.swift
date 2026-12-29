import Lynx
import Photos
import PhotosUI
import UIKit

// PhotoKit's name for what a computer synced.
// cspell:words typei

/// The native module behind the runtime's `LynxPhotoAlbums`, which calls it
/// as `NativeModules.AngularLynxPhotoAlbums` (from the background thread,
/// where NativeModules lives).
///
/// - `permission` answers `{ permission }`: `granted`, `limited`, `denied` or
///   `undetermined`, without asking.
/// - `requestPermission` asks if the person hasn't answered, and answers
///   `{ permission }`.
/// - `changeSelection` opens iOS's own screen for choosing which photos the
///   app may read, for a person who chose some of them (`limited`), and
///   answers `{ permission }` once they're done. Any other permission it
///   answers at once.
/// - `albums` asks if it needs to, and answers `{ permission, albums }`, each
///   `{ id, title, kind, count }`.
/// - `photos` takes `{ limit, skip, album? }`, asks if it needs to, and
///   answers `{ permission, photos }`, newest first, each `{ id, taken?,
///   width, height, favorite, screenshot }` with `taken` in milliseconds
///   since 1970.
/// - `load` takes `{ id, maxDimension, quality }`, and answers
///   `{ permission, base64, width, height }`, a JPEG.
/// Those three answer `{ error, message }` instead when they can't read, and
/// `changeSelection` when it can't open the screen.
/// - `watch` takes an id and options, and sends the runtime `DataWatches`'
///   event after each change until `unwatch` takes the id. The runtime calls
///   it only once the person has allowed access.
///
/// The generator leaves this file out of an app whose angular.json doesn't
/// set `permissions.photos`: iOS ends an app that asks to read the library
/// without NSPhotoLibraryUsageDescription. LynxViewController registers the
/// module by its Objective-C name only when it's there, hence the `@objc`
/// name. Saving to the library is PhotoLibraryModule's, which asks for
/// add-only access.
@objc(AngularLynxPhotoAlbumsModule)
final class PhotoAlbumsModule: NSObject, LynxContextModule {
  static var name: String { "AngularLynxPhotoAlbums" }

  static var methodLookup: [String: String] {
    [
      "permission": NSStringFromSelector(#selector(permission(_:))),
      "requestPermission": NSStringFromSelector(#selector(requestPermission(_:))),
      "changeSelection": NSStringFromSelector(#selector(changeSelection(_:))),
      "albums": NSStringFromSelector(#selector(albums(_:))),
      "photos": NSStringFromSelector(#selector(photos(_:callback:))),
      "load": NSStringFromSelector(#selector(load(_:callback:))),
      "watch": NSStringFromSelector(#selector(watch(_:options:))),
      "unwatch": NSStringFromSelector(#selector(unwatch(_:))),
    ]
  }

  /// The module's work runs here, off the main thread: PhotoKit's fetches
  /// block, and so does making a JPEG.
  private let queue = DispatchQueue(label: "dev.angularlynx.photo-albums", qos: .userInitiated)

  /// Who hears about changes to the data this module reads.
  private let watches: DataWatches

  /// The `changeSelection` calls waiting for iOS's screen. Main thread only.
  private let choosing = SelectionCalls {
    DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: $0)
  }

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

  /// `status` as the runtime names it.
  private static func name(of status: PHAuthorizationStatus) -> String {
    switch status {
    case .authorized: return "granted"
    case .limited: return "limited"
    case .notDetermined: return "undetermined"
    default: return "denied"
    }
  }

  private static func status() -> String {
    name(of: PHPhotoLibrary.authorizationStatus(for: .readWrite))
  }

  @objc func permission(_ callback: @escaping LynxCallbackBlock) {
    callback(["permission": Self.status()])
  }

  @objc func requestPermission(_ callback: @escaping LynxCallbackBlock) {
    // The prompt shows the first time only: after that iOS answers at once.
    PHPhotoLibrary.requestAuthorization(for: .readWrite) {
      callback(["permission": Self.name(of: $0)])
    }
  }

  @objc func changeSelection(_ callback: @escaping LynxCallbackBlock) {
    let permission = Self.status()
    guard permission == "limited" else {
      callback(["permission": permission])
      return
    }
    DispatchQueue.main.async {
      let waiting = self.choosing.wait({ callback(["permission": Self.status()]) }) { done in
        // UIKit refuses to present over a controller that's still coming or
        // going.
        guard let presenter = Self.topViewController(),
          !presenter.isBeingPresented, !presenter.isBeingDismissed
        else { return nil }
        PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: presenter) { _ in
          DispatchQueue.main.async(execute: done)
        }
        return Self.look(over: presenter)
      }
      if !waiting {
        callback([
          "error": "failed",
          "message": "There's no screen to choose the photos over, or it's still opening or closing.",
        ])
      }
    }
  }

  /// How to look for the screen iOS shows over `presenter`, which it gives no
  /// other hold of.
  private static func look(over presenter: UIViewController) -> () -> SelectionCalls.Screen {
    weak var screen: UIViewController?
    var seen = false
    let look = { [weak presenter] () -> SelectionCalls.Screen in
      if !seen, let shown = presenter?.presentedViewController, !shown.isBeingDismissed {
        screen = shown
        seen = true
      }
      guard seen else { return .opening }
      guard let screen, isPresented(screen) else { return .gone }
      return .open
    }
    // At once, so a screen of the app's own that opens later isn't taken for
    // it.
    _ = look()
    return look
  }

  /// Whether `controller` is on a window, also while it's closing.
  private static func isPresented(_ controller: UIViewController) -> Bool {
    windows().contains { window in
      guard let root = window.rootViewController else { return false }
      return sequence(first: root, next: \.presentedViewController).contains { $0 === controller }
    }
  }

  private static func windows() -> [UIWindow] {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
  }

  /// The view controller on top, which the screen opens over.
  private static func topViewController() -> UIViewController? {
    var top = windows().first(where: \.isKeyWindow)?.rootViewController
    while let presented = top?.presentedViewController, !presented.isBeingDismissed {
      top = presented
    }
    return top
  }

  @objc func watch(_ id: Double, options: [String: Any]) {
    watches.add(id) { changed in
      let observer = PhotoLibraryObserver(changed)
      PHPhotoLibrary.shared().register(observer)
      return { PHPhotoLibrary.shared().unregisterChangeObserver(observer) }
    }
  }

  @objc func unwatch(_ id: Double) {
    watches.remove(id)
  }

  @objc func albums(_ callback: @escaping LynxCallbackBlock) {
    withAccess(callback) { permission in
      var albums: [[String: Any]] = []
      let add = { (type: PHAssetCollectionType, subtype: PHAssetCollectionSubtype, kind: String) in
        PHAssetCollection.fetchAssetCollections(with: type, subtype: subtype, options: nil)
          .enumerateObjects { album, _, _ in
            albums.append([
              "id": album.localIdentifier,
              "title": album.localizedTitle ?? "",
              "kind": kind,
              "count": PHAsset.fetchAssets(in: album, options: Self.onlyPhotos()).count,
            ])
          }
      }
      add(.smartAlbum, .smartAlbumUserLibrary, "recents")
      add(.smartAlbum, .smartAlbumFavorites, "favorites")
      add(.album, .albumRegular, "album")
      // Albums a computer synced to the phone.
      add(.album, .albumSyncedAlbum, "album")
      add(.album, .albumCloudShared, "shared")
      callback(["permission": permission, "albums": albums])
    }
  }

  @objc func photos(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let skip = (options["skip"] as? NSNumber)?.intValue ?? 0
    let limit = (options["limit"] as? NSNumber)?.intValue ?? 100
    let id = options["album"] as? String
    withAccess(callback) { permission in
      let newest = Self.onlyPhotos()
      newest.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
      // PhotoKit reads up to here and no further. A sum too large for an Int
      // would end the app.
      let (end, overflow) = skip.addingReportingOverflow(limit)
      newest.fetchLimit = overflow ? 0 : end
      let found: PHFetchResult<PHAsset>
      if let id {
        guard
          let album = PHAssetCollection.fetchAssetCollections(
            withLocalIdentifiers: [id], options: nil
          ).firstObject
        else {
          callback(["permission": permission, "photos": [[String: Any]]()])
          return
        }
        found = PHAsset.fetchAssets(in: album, options: newest)
      } else {
        found = PHAsset.fetchAssets(with: newest)
      }
      let last = overflow ? found.count : min(end, found.count)
      let photos = skip < last ? (skip..<last).map { Self.answer(for: found.object(at: $0)) } : []
      callback(["permission": permission, "photos": photos])
    }
  }

  @objc func load(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    let id = options["id"] as? String ?? ""
    let side = CGFloat((options["maxDimension"] as? NSNumber)?.doubleValue ?? 2048)
    let quality = CGFloat((options["quality"] as? NSNumber)?.doubleValue ?? 0.85)
    withAccess(callback) { permission in
      // Without this, PhotoKit finds only the library's own photos, not a
      // shared album's or one a computer synced.
      let anywhere = PHFetchOptions()
      anywhere.includeAssetSourceTypes = [.typeUserLibrary, .typeCloudShared, .typeiTunesSynced]
      guard let photo = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: anywhere).firstObject
      else {
        callback(["error": "not-found", "message": "The photo isn't in the library anymore."])
        return
      }
      let request = PHImageRequestOptions()
      // One answer, sharp, rather than a blurred one first.
      request.deliveryMode = .highQualityFormat
      request.resizeMode = .exact
      // Downloads a photo that's only in iCloud.
      request.isNetworkAccessAllowed = true
      PHImageManager.default().requestImage(
        for: photo, targetSize: CGSize(width: side, height: side), contentMode: .aspectFit,
        options: request
      ) { image, info in
        // PhotoKit answers on the main thread.
        self.queue.async {
          guard let image, let jpeg = ScaledJpeg.answer(for: image, side: side, quality: quality) else {
            let error = info?[PHImageErrorKey] as? Error
            callback([
              "error": "failed",
              "message": error?.localizedDescription ?? "iOS couldn't read the photo.",
            ])
            return
          }
          callback(jpeg.merging(["permission": permission]) { $1 })
        }
      }
    }
  }

  /// Runs `read` on the queue once the person has allowed access, asking
  /// first if they haven't answered, or calls back with their refusal.
  private func withAccess(
    _ callback: @escaping LynxCallbackBlock, _ read: @escaping (String) -> Void
  ) {
    PHPhotoLibrary.requestAuthorization(for: .readWrite) { status in
      self.queue.async {
        switch status {
        case .authorized, .limited:
          read(Self.name(of: status))
        case .notDetermined:
          // Still not answered: iOS couldn't ask, which isn't a refusal.
          callback(["error": "failed", "message": "iOS didn't ask the person."])
        default:
          callback([
            "error": "permission-denied",
            "message": "The person didn't allow the app to read their photos.",
          ])
        }
      }
    }
  }

  /// Leaves the videos out.
  private static func onlyPhotos() -> PHFetchOptions {
    let options = PHFetchOptions()
    options.predicate = NSPredicate(
      format: "mediaType == %d", PHAssetMediaType.image.rawValue)
    return options
  }

  private static func answer(for photo: PHAsset) -> [String: Any] {
    var answer: [String: Any] = [
      "id": photo.localIdentifier,
      "width": photo.pixelWidth,
      "height": photo.pixelHeight,
      "favorite": photo.isFavorite,
      "screenshot": photo.mediaSubtypes.contains(.photoScreenshot),
    ]
    if let taken = photo.creationDate { answer["taken"] = taken.timeIntervalSince1970 * 1000 }
    return answer
  }
}

/// The `changeSelection` calls waiting for the person to be done with iOS's
/// screen, which calls made while it's open share.
///
/// Apple says iOS calls back once the person has finished choosing, and
/// nothing of a screen that goes another way, such as with the controller
/// it's over. The calls waiting for it would then never be answered, nor
/// would any later one that joined them. So while some wait, this looks for
/// the screen itself, once a second, and answers them when it's gone.
///
/// It knows nothing of UIKit, so photo-albums-module.test.ts can run it on a
/// Mac. Main thread only.
final class SelectionCalls {
  /// `opening` is a screen that hasn't been seen yet.
  enum Screen { case opening, open, gone }

  private var waiting: [() -> Void] = []
  private var look: () -> Screen = { .gone }
  /// Which screen the calls wait for, so an earlier one that calls back late
  /// doesn't answer them.
  private var current = 0
  private let inASecond: (@escaping () -> Void) -> Void

  init(inASecond: @escaping (@escaping () -> Void) -> Void) {
    self.inASecond = inASecond
  }

  /// Calls `answer` once the person is done with the screen: the one that's
  /// there, or one that `open` opens. `open` gets what to call when iOS says
  /// they're done, and gives how to look for the screen, or nil if it can't
  /// open one. Then this is false, and `answer` isn't called.
  func wait(
    _ answer: @escaping () -> Void, open: (_ done: @escaping () -> Void) -> (() -> Screen)?
  ) -> Bool {
    if !waiting.isEmpty {
      if look() != .gone {
        waiting.append(answer)
        return true
      }
      answerAll()
    }
    current += 1
    let screen = current
    waiting = [answer]
    guard let look = open({ [weak self] in self?.done(with: screen) }) else {
      waiting = []
      return false
    }
    self.look = look
    watch(screen, missed: false)
    return true
  }

  private func done(with screen: Int) {
    if screen == current { answerAll() }
  }

  /// Looks again and again until the calls are answered. The screen has to be
  /// missed twice in a row: iOS can take a moment to show it, and to call
  /// back after it has gone, once it has kept what the person chose.
  private func watch(_ screen: Int, missed: Bool) {
    inASecond { [weak self] in
      guard let self, screen == self.current, !self.waiting.isEmpty else { return }
      let missing = self.look() != .open
      if missing && missed {
        self.answerAll()
      } else {
        self.watch(screen, missed: missing)
      }
    }
  }

  private func answerAll() {
    let answering = waiting
    waiting = []
    answering.forEach { $0() }
  }
}

/// PhotoKit tells an object rather than a closure.
private final class PhotoLibraryObserver: NSObject, PHPhotoLibraryChangeObserver {
  private let changed: () -> Void

  init(_ changed: @escaping () -> Void) {
    self.changed = changed
  }

  func photoLibraryDidChange(_ change: PHChange) {
    changed()
  }
}
