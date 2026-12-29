import Lynx
import PassKit
import UIKit

/// `<pay-button>`: Apple Pay's own button (`PKPaymentButton`), which Apple
/// requires apps to use: it draws the logo and the title in the system's
/// language. The app taps it to call `LynxPay.pay()`: Lynx's `bindtap` reaches
/// the element as on any other, and the button shows its own highlight while
/// it's pressed.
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
  private var button: PKPaymentButton?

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
    let button = PKPaymentButton(paymentButtonType: type, paymentButtonStyle: style)
    if let cornerRadius {
      button.cornerRadius = cornerRadius
    }
    button.frame = container.bounds
    // Lynx sizes the container; the button follows it.
    button.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    container.addSubview(button)
    self.button = button
  }
}
