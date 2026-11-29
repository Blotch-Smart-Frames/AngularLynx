import Lynx
import UIKit

/// `NativeModules.Greeter`, which the app's angular.json registers under that
/// name. Lynx calls a module's methods on its own thread, off the main one.
final class GreeterModule: NSObject, LynxModule {
  /// The name Lynx would register the module under without one, which the
  /// `"Greeter"` in angular.json replaces.
  static var name: String { "Greeter" }

  static var methodLookup: [String: String] {
    ["greet": NSStringFromSelector(#selector(greet(_:)))]
  }

  /// What the shell passes as the param: the view controller showing the
  /// app, held weakly, which a module that presents a screen of its own
  /// presents it from.
  private let host: AngularLynxPluginHost?

  override init() {
    host = nil
    super.init()
  }

  // Swift can't import Lynx's optional initWithParam: as optional, so it's
  // required here.
  init(param: Any) {
    host = param as? AngularLynxPluginHost
    super.init()
  }

  /// Answers at once: a method's return value reaches JavaScript as the
  /// call's result.
  @objc func greet(_ name: String) -> String {
    let device = UIDevice.current
    let hosted = host?.viewController.map { " in \(type(of: $0))" } ?? ""
    return "Hello, \(name), from \(device.systemName) \(device.systemVersion)\(hosted)"
  }
}
