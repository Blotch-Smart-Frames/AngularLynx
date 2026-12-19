import Lynx
import UIKit
import XElement

/// XElement's `<textarea>`, with the web's `autocapitalize`, which chooses how
/// the keyboard capitalizes (`autocapitalizationType`), as `<input>`'s does:
/// InputUI has the values and what they mean. In order, a textarea:
///
/// 1. with the email keyboard (`type="email"`) is in lowercase, whatever
///    `autocapitalize` says, as an `<input>` is;
/// 2. otherwise takes `autocapitalize`, when it's a value the web knows;
/// 3. otherwise (no value, an empty one or an unknown one) keeps UIKit's
///    `.sentences`.
///
/// Android's `TextAreaUI.kt` reads the same values.
///
/// XElementRegistry registers this class for `textarea`, and everything else
/// is LynxUITextArea's.
final class TextAreaUI: LynxUITextArea {
  /// `autocapitalize` as the app set it, or nil for UIKit's default.
  private var requestedCapitalization: UITextAutocapitalizationType?

  /// The attribute this class adds, which Lynx looks for here first, then in
  /// LynxUITextArea's (see InputUI's).
  @objc static func propSetterLookUp() -> [[String]] {
    [["autocapitalize", NSStringFromSelector(#selector(setAutocapitalize(_:requestReset:)))]]
  }

  /// Applied in propsDidUpdate, once `type` has set the keyboard, whichever
  /// order the attributes came in. Removing it gives UIKit's default back.
  @objc func setAutocapitalize(_ value: Any?, requestReset: Bool) {
    requestedCapitalization =
      requestReset ? nil : InputUI.capitalization(for: value as? String)
  }

  override func propsDidUpdate() {
    super.propsDidUpdate()
    let field = view()
    let capitalization: UITextAutocapitalizationType =
      field.keyboardType == .emailAddress ? .none : requestedCapitalization ?? .sentences
    guard capitalization != field.autocapitalizationType else { return }
    field.autocapitalizationType = capitalization
    // A keyboard reads this as it opens: one already up is told it changed.
    if field.isFirstResponder { field.reloadInputViews() }
  }
}
