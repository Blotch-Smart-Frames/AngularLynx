// Written by @blotch/angular-lynx-native from the plugins angular.json's
// `nativePlugins` lists: a generated project gets a new copy on every
// build, so change the plugins rather than this file. In an ejected
// project it is yours, and `nativePlugins` no longer applies.
import Lynx
import UIKit

/// The app's native plugins' modules, elements and services.
enum AngularLynxPlugins {
  static func register(in config: LynxConfig, host: UIViewController) {}

  /// Called once, from AppDelegate, before Lynx starts.
  static func registerServices() {}
}

/// A plugin module's param: the view controller showing the app, for a
/// module that presents a screen of its own. Weak, as Lynx keeps the
/// param as long as the config, which the controller keeps.
final class AngularLynxPluginHost: NSObject {
  weak var viewController: UIViewController?

  init(_ viewController: UIViewController) {
    self.viewController = viewController
  }
}
