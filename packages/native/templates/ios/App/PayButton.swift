import Lynx
import PassKit
import UIKit
import XElement

/// `<pay-button>`: Apple Pay's own button (`PKPaymentButton`), which Apple
/// requires apps to use: it draws the logo and the title in the system's
/// language. The app hears `bindtap` to call `LynxPay.pay()`, once for each
/// press.
///
/// The element listens to Apple's button and sends the `tap` itself. Lynx
/// hears a touch through a tap recognizer on the page, and a `UIButton` keeps
/// a tap on it from any recognizer around it, so Lynx's never fires here. If
/// a recognizer does take the touch, as Lynx's does for a long press, UIKit
/// cancels the button's: one press never sends two.
///
/// - `type`: `plain` (the logo alone), or `buy`, `book`, `checkout`, `donate`,
///   `order` or `subscribe`, for the words beside it.
/// - `button-style`: `black` or `white`.
/// - `corner-radius`: in points.
///
/// PassKit sets a button's type and style only when it makes it, so a change
/// to either makes a new one, at the end of the update (propsDidUpdate).
///
/// The generator keeps this file only in an app whose angular.json sets `pay`,
/// with PayModule, whose `button` method tells the runtime the element is
/// here. XElementRegistry registers it by its Objective-C name only when it
/// is, hence the `@objc` name.
@objc(AngularLynxPayButton)
final class PayButton: LynxUI<UIView> {
  private var type: PKPaymentButtonType = .plain
  private var style: PKPaymentButtonStyle = .black
  private var cornerRadius: CGFloat?
  /// The button needs making again: a new element, or a new type or style.
  private var stale = true
  private var button: PressableButton?

  /// The attributes, as Lynx finds a Swift element's: an Objective-C one
  /// declares them with LYNX_PROP_SETTER.
  @objc static func propSetterLookUp() -> [[String]] {
    [
      ["type", NSStringFromSelector(#selector(setType(_:requestReset:)))],
      ["button-style", NSStringFromSelector(#selector(setButtonStyle(_:requestReset:)))],
      ["corner-radius", NSStringFromSelector(#selector(setCornerRadius(_:requestReset:)))],
    ]
  }

  override func createView() -> UIView? {
    UIView()
  }

  /// Lynx passes the value as it is (an `id`), and `NSNull` with
  /// `requestReset` when the attribute is removed.
  @objc func setType(_ value: Any?, requestReset: Bool) {
    let type: PKPaymentButtonType
    switch requestReset ? nil : value as? String {
    case "buy": type = .buy
    case "book": type = .book
    case "checkout": type = .checkout
    case "donate": type = .donate
    case "order": type = .order
    case "subscribe": type = .subscribe
    default: type = .plain
    }
    if type != self.type {
      self.type = type
      stale = true
    }
  }

  @objc func setButtonStyle(_ value: Any?, requestReset: Bool) {
    let style: PKPaymentButtonStyle = !requestReset && value as? String == "white" ? .white : .black
    if style != self.style {
      self.style = style
      stale = true
    }
  }

  @objc func setCornerRadius(_ value: Any?, requestReset: Bool) {
    let radius = requestReset ? nil : (value as? NSNumber).map { CGFloat($0.doubleValue) }
      ?? (value as? String).flatMap(Double.init).map { CGFloat($0) }
    cornerRadius = radius
    if let radius {
      button?.cornerRadius = radius
    } else if button != nil {
      // PassKit has no way back to the button's own radius once one is set,
      // so a removed `corner-radius` makes a new button.
      stale = true
    }
  }

  override func propsDidUpdate() {
    super.propsDidUpdate()
    guard stale else { return }
    let container = view()
    stale = false
    button?.removeFromSuperview()
    let button = PressableButton(paymentButtonType: type, paymentButtonStyle: style)
    button.addAction(UIAction { [weak self] _ in self?.sendTap() }, for: .primaryActionTriggered)
    if let cornerRadius {
      button.cornerRadius = cornerRadius
    }
    button.frame = container.bounds
    // Lynx sizes the container; the button follows it.
    button.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    container.addSubview(button)
    self.button = button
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
private final class PressableButton: PKPaymentButton {
  override func accessibilityActivate() -> Bool {
    sendActions(for: .primaryActionTriggered)
    return true
  }
}
