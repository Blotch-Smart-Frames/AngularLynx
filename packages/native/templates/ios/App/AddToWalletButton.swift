import Lynx
import PassKit
import UIKit
import XElement

/// `<add-to-wallet-button>`: Apple's "Add to Apple Wallet" button
/// (`PKAddPassButton`), which Apple requires apps to use: it draws the logo
/// and the words in the system's language. The app hears `bindtap` to call
/// `LynxWalletPasses.add()`, once for each press.
///
/// The element listens to Apple's button and sends the `tap` itself, for a
/// touch as for VoiceOver and Switch Control. Lynx hears a touch through a tap
/// recognizer on the page, and a `UIButton` lets no recognizer around it have
/// a single tap, so Lynx's never fires here. A recognizer that does take the
/// touch, as Lynx's does for a long press, cancels the button's
/// (`cancelsTouchesInView`), and Lynx sends the `tap`: one press never sends
/// two.
///
/// It's Apple's black one: Google has no other, and an option only one platform
/// follows would do nothing on the other.
///
/// The generator keeps this file only in an app whose angular.json sets
/// `walletPasses`, with WalletPassesModule, whose `button` method tells the
/// runtime the element is here. XElementRegistry registers it by its
/// Objective-C name only when it is, hence the `@objc` name.
@objc(AngularLynxAddToWalletButton)
final class AddToWalletButton: LynxUI<UIView> {
  override func createView() -> UIView? {
    let container = UIView()
    let button = PressableAddPassButton(addPassButtonStyle: .black)
    button.addAction(UIAction { [weak self] _ in self?.sendTap() }, for: .primaryActionTriggered)
    // Lynx sizes the container; the button follows it.
    button.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    button.frame = container.bounds
    container.addSubview(button)
    return container
  }

  /// Sends the element the `tap` a touch in its middle would.
  private func sendTap() {
    let container = view()
    let middle = CGPoint(x: container.bounds.midX, y: container.bounds.midY)
    guard takesTouch(at: middle), let context, let emitter = context.eventEmitter else { return }
    emitter.dispatchTouchEvent(
      LynxTouchEvent(
        name: LynxEventTap,
        targetTag: sign,
        clientPoint: container.convert(middle, to: nil),
        pagePoint: container.convert(middle, to: context.rootView),
        viewPoint: middle))
  }

  /// Whether Lynx would give the element a touch at `point`: it's on the
  /// screen, and neither it nor an element around it has
  /// `user-interaction-enabled` off. Only Lynx knows of that attribute. UIKit
  /// gives Apple's button the touch all the same, and VoiceOver presses it.
  private func takesTouch(at point: CGPoint) -> Bool {
    var next: LynxEventTarget? = self
    while let element = next {
      // What's shown apart from the page gets its touches without asking the
      // elements around it, and `<overlay>` always says that it takes none.
      if element is LynxUIOverlay || (element as? HostElementUI)?.isShowingChildrenElsewhere == true {
        return true
      }
      next = element.parent()
      // Lynx asks an element with the point as its parent has it.
      let around = (next as? LynxUI<UIView>)?.view()
      guard element.shouldHitTest(view().convert(point, to: around), with: nil) else { return false }
    }
    return true
  }
}

/// Apple's button, which answers a press from VoiceOver or Switch Control.
///
/// UIKit asks a view to act on such a press, and touches it only if it says it
/// hasn't. Apple doesn't say which its button does, so this one always acts,
/// as it does for a touch, and no touch follows.
private final class PressableAddPassButton: PKAddPassButton {
  override func accessibilityActivate() -> Bool {
    sendActions(for: .primaryActionTriggered)
    return true
  }
}
