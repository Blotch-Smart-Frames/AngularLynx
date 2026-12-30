import Lynx

/// Tells the runtime that this app has `<map-view>` (MapView), which it asks
/// from the main thread, where Angular makes elements. Without this answer the
/// runtime makes an empty view instead.
///
/// Only an app whose angular.json sets `map` has this file and MapView: the
/// generator leaves them out of every other app. LynxViewController registers
/// the module by its Objective-C name only when it's there, hence the `@objc`
/// name.
@objc(AngularLynxMapModule)
final class MapModule: NSObject, LynxModule {
  static var name: String { "AngularLynxMap" }

  static var methodLookup: [String: String] {
    ["element": NSStringFromSelector(#selector(element))]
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

  @objc func element() -> [String: Any] {
    ["available": true]
  }
}
