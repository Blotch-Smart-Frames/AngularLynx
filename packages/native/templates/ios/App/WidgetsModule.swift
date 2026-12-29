import Foundation
import Lynx
import WidgetKit

/// The native module behind the runtime's `LynxWidgets`, which calls it as
/// `NativeModules.AngularLynxWidgets`. Android's shell has one of the same
/// name.
///
/// WidgetKit draws a widget from an extension: a process of its own, with
/// little memory, that can't run Lynx. So the module keeps what `show` was
/// given in the App Group both can read (WidgetStore), and has iOS draw the
/// widget again, for which it runs the extension (WidgetProvider.swift).
///
/// - `show({ id, view, files }, callback)` saves the view, as the JSON the
///   runtime made of it, with its images as `{ base64, width, height }`.
/// - `clear({ id? }, callback)` deletes what one widget shows, or all of them.
/// - `placed(callback)` answers `{ placed }`, with an `{ id, size }` for each
///   widget on the Home Screen.
///
/// Each calls back once, with `{ error, message? }` when it couldn't.
///
/// The generator leaves this file and the extensions out of an app whose
/// angular.json lists no `widgets`, and LynxViewController registers the
/// module by its Objective-C name only when it's there, hence the `@objc`
/// name.
@objc(AngularLynxWidgetsModule)
final class WidgetsModule: NSObject, LynxModule {
  static var name: String { "AngularLynxWidgets" }

  static var methodLookup: [String: String] {
    [
      "show": NSStringFromSelector(#selector(show(_:callback:))),
      "clear": NSStringFromSelector(#selector(clear(_:callback:))),
      "placed": NSStringFromSelector(#selector(placed(_:))),
    ]
  }

  /// For the images and the files, and one change at a time.
  private static let queue = DispatchQueue(label: "dev.angularlynx.widgets")

  /// The widgets in angular.json, which the generator lists in Info.plist.
  private static let ids =
    Bundle.main.object(forInfoDictionaryKey: "AngularLynxWidgets") as? [String] ?? []

  override init() {
    super.init()
  }

  // Swift can't import an optional initializer as optional, so Lynx's
  // initWithParam: is required here. Registered without a param, the module
  // ignores it.
  init(param: Any) {
    super.init()
  }

  @objc func show(_ request: [String: Any], callback: @escaping LynxCallbackBlock) {
    Self.answer(callback) { store in
      guard let id = request["id"] as? String, Self.ids.contains(id) else {
        return ["error": "unknown-widget"]
      }
      let files = request["files"] as? [[String: Any]] ?? []
      var images: [WidgetStore.Image] = []
      for (index, file) in files.enumerated() {
        // A pool each, so a photo's memory goes before the next is read.
        let image = autoreleasepool { () -> WidgetStore.Image? in
          guard let base64 = file["base64"] as? String, let data = Data(base64Encoded: base64),
            let width = file["width"] as? Double, let height = file["height"] as? Double
          else { return nil }
          return WidgetImage.file(data, boxWidth: width, boxHeight: height)
        }
        guard let image else { return ["error": "invalid-image", "file": index] }
        images.append(image)
      }
      // iOS draws a widget anew only so many times a day, so one that stays
      // the same doesn't take one of them.
      if try store.write(id, view: request["view"] as? String ?? "", images: images) {
        WidgetCenter.shared.reloadTimelines(ofKind: id)
      }
      return [:]
    }
  }

  @objc func clear(_ request: [String: Any], callback: @escaping LynxCallbackBlock) {
    Self.answer(callback) { store in
      var ids = Self.ids
      if let id = request["id"] as? String {
        guard ids.contains(id) else { return ["error": "unknown-widget"] }
        ids = [id]
      }
      for id in ids where try store.clear(id) {
        WidgetCenter.shared.reloadTimelines(ofKind: id)
      }
      return [:]
    }
  }

  @objc func placed(_ callback: @escaping LynxCallbackBlock) {
    WidgetCenter.shared.getCurrentConfigurations { result in
      switch result {
      case .success(let widgets):
        let sizes: [WidgetFamily: String] = [
          .systemSmall: "small", .systemMedium: "medium", .systemLarge: "large",
        ]
        callback([
          "placed": widgets.compactMap { widget -> [String: String]? in
            guard Self.ids.contains(widget.kind), let size = sizes[widget.family] else {
              return nil
            }
            return ["id": widget.kind, "size": size]
          }
        ])
      case .failure:
        callback(["error": "failed", "message": "iOS didn't say which widgets there are."])
      }
    }
  }

  private static func answer(
    _ callback: @escaping LynxCallbackBlock, _ work: @escaping (WidgetStore) throws -> [String: Any]
  ) {
    queue.async {
      guard let store = WidgetStore() else {
        callback([
          "error": "failed",
          "message": "The app isn't signed for its App Group, where its widgets read what they show.",
        ])
        return
      }
      do {
        callback(try work(store))
      } catch {
        // Without the error, which may name what the widget shows.
        callback([
          "error": "failed",
          "message": "The widget couldn't be saved. The phone may be out of space.",
        ])
      }
    }
  }
}

/// The route of the widget whose tap started the app, which the router starts
/// at. SceneDelegate sets it before there's a LynxView, and LynxViewController
/// sends it as the `initialRoute` global prop. A tap while the app is open
/// goes to ShortcutCenter, as a shortcut's route does.
enum WidgetTap {
  static var initialRoute: String?
}
