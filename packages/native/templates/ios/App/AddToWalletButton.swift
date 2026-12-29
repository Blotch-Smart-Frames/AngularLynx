import Lynx
import PassKit
import UIKit

/// `<add-to-wallet-button>`: Apple's "Add to Apple Wallet" button
/// (`PKAddPassButton`), which Apple requires apps to use: it draws the logo
/// and the words in the system's language. The app hears `bindtap` to call
/// `LynxWalletPasses.add()`, once for each press:
/// - A touch is Lynx's, as on any element, and the button shows its own
///   highlight meanwhile.
/// - VoiceOver and Switch Control press the button itself
///   (PressableAddPassButton), which sends the `tap`.
///
/// `button-style` is `black`, or `black-outline` for a dark background.
///
/// The generator keeps this file only in an app whose angular.json sets
/// `walletPasses`, with WalletPassesModule, whose `button` method tells the
/// runtime the element is here. XElementRegistry registers it by its
/// Objective-C name only when it is, hence the `@objc` name.
@objc(AngularLynxAddToWalletButton)
final class AddToWalletButton: LynxUI<UIView> {
  private weak var button: PressableAddPassButton?

  /// The attribute, as Lynx finds a Swift element's: an Objective-C one
  /// declares it with LYNX_PROP_SETTER.
  @objc static func propSetterLookUp() -> [[String]] {
    [["button-style", NSStringFromSelector(#selector(setButtonStyle(_:requestReset:)))]]
  }

  override func createView() -> UIView? {
    let container = UIView()
    let button = PressableAddPassButton(addPassButtonStyle: .black)
    button.press = { [weak self] in self?.sendTap() ?? false }
    // Lynx sizes the container; the button follows it.
    button.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    button.frame = container.bounds
    container.addSubview(button)
    self.button = button
    return container
  }

  /// Lynx passes the value as it is (an `id`), and `NSNull` with
  /// `requestReset` when the attribute is removed.
  @objc func setButtonStyle(_ value: Any?, requestReset: Bool) {
    button?.addPassButtonStyle =
      !requestReset && value as? String == "black-outline" ? .blackOutline : .black
  }

  /// Sends the element the `tap` a touch in its middle would. Returns whether
  /// there was a page to send it to.
  private func sendTap() -> Bool {
    guard let context, let emitter = context.eventEmitter else { return false }
    let container = view()
    let middle = CGPoint(x: container.bounds.midX, y: container.bounds.midY)
    emitter.dispatchTouchEvent(
      LynxTouchEvent(
        name: LynxEventTap,
        targetTag: sign,
        clientPoint: container.convert(middle, to: nil),
        pagePoint: container.convert(middle, to: context.rootView),
        viewPoint: middle))
    return true
  }
}

/// Apple's button, which answers a press from VoiceOver or Switch Control.
///
/// UIKit asks a view to act on such a press, and touches it only if it says it
/// hasn't. Apple doesn't say which its button does, and if it acts, with
/// nothing listening to it but Lynx, the app hears nothing. So this one always
/// acts, and there's no touch for Lynx to send a second `tap` for.
private final class PressableAddPassButton: PKAddPassButton {
  /// Returns whether it acted on the press.
  var press: (() -> Bool)?

  override func accessibilityActivate() -> Bool {
    press?() ?? super.accessibilityActivate()
  }
}
