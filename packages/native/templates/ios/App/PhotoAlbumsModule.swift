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

  /// The `changeSelection` calls waiting for iOS's screen, which a second one
  /// joins rather than opening another over it. Main thread only.
  private var choosing: [LynxCallbackBlock] = []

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
      self.choosing.append(callback)
      guard self.choosing.count == 1 else { return }
      guard let presenter = Self.topViewController() else {
        self.choosing.removeAll()
        callback(["error": "failed", "message": "There's no screen to choose the photos over."])
        return
      }
      PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: presenter) { _ in
        DispatchQueue.main.async {
          let answering = self.choosing
          self.choosing.removeAll()
          // Read again: the person may have changed it in Settings while the
          // screen was open.
          answering.forEach { $0(["permission": Self.status()]) }
        }
      }
    }
  }

  /// The view controller on top, which the screen opens over.
  private static func topViewController() -> UIViewController? {
    let window = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
    var top = window?.rootViewController
    while let presented = top?.presentedViewController {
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
