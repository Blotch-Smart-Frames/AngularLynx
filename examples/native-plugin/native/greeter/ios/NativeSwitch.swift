import Lynx
import UIKit

/// `<native-switch>`: UIKit's own UISwitch, which the app's angular.json
/// registers under that tag. `checked` sets it, and a flip sends `change`
/// with `{ checked }`. It's on in the plugin's own color, from its asset
/// catalog (Greeter.xcassets), which is compiled with the app's.
final class NativeSwitch: LynxUI<UISwitch> {
  /// The attributes, as Lynx finds a Swift element's: an Objective-C one
  /// declares them with LYNX_PROP_SETTER.
  @objc static func propSetterLookUp() -> [[String]] {
    [["checked", NSStringFromSelector(#selector(setChecked(_:requestReset:)))]]
  }

  override func createView() -> UISwitch? {
    let control = UISwitch()
    control.onTintColor = UIColor(named: "GreeterAccent")
    control.addTarget(self, action: #selector(flipped), for: .valueChanged)
    return control
  }

  /// Lynx passes the value as it is, and `requestReset` when the attribute
  /// is removed. Setting `isOn` sends no `.valueChanged`, so the app's own
  /// change doesn't come back to it as an event.
  @objc func setChecked(_ value: Any?, requestReset: Bool) {
    view().isOn = requestReset ? false : (value as? Bool ?? false)
  }

  @objc private func flipped() {
    let checked = view().isOn
    context?.eventEmitter?.send(
      LynxDetailEvent(name: "change", targetSign: sign, detail: ["checked": checked]))
  }
}
