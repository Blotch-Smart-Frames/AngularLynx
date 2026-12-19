import Lynx
import UIKit
import XElement

/// XElement's `<input>`, with an `autocomplete` attribute that tells iOS what
/// the field holds, with the web's tokens (`textContentType`):
///
/// - `username` and `current-password` (`.username`, `.password`): Password
///   AutoFill offers the saved sign-in over the keyboard, and filling one
///   fills both.
/// - `new-password` (`.newPassword`): iOS offers a strong password, and
///   saves it with the username.
/// - `one-time-code` (`.oneTimeCode`): a code from Messages or Mail is
///   offered over the keyboard.
/// - `email` (`.emailAddress`): the person's own address is offered.
///
/// XElement sets no content type, so iOS guessed from `secureTextEntry`
/// alone: it couldn't pair a username with its password, offer a strong
/// password, or offer a code. `off`, `on`, no attribute and a token iOS has
/// no type for leave the content type unset, as XElement does: iOS has no
/// setting that keeps autofill away. Android's `InputUI.kt` reads the same
/// tokens, and the runtime's `LynxAutocomplete` lists them.
///
/// XElementRegistry registers this class for `input`, and everything else is
/// LynxUIInput's.
final class InputUI: LynxUIInput {
  private static let contentTypes: [String: UITextContentType] = [
    "username": .username,
    "email": .emailAddress,
    "current-password": .password,
    "new-password": .newPassword,
    "one-time-code": .oneTimeCode,
  ]

  /// The ASCII whitespace HTML splits token lists on: TAB, LF, FF, CR and
  /// SPACE. `isWhitespace` would add others, such as a no-break space.
  private static let asciiWhitespace: Set<Unicode.Scalar> = ["\t", "\n", "\u{0C}", "\r", " "]

  /// The content type for an `autocomplete` token list, or nil for none.
  /// It reads the field name as the web does: the last token, whatever its
  /// case, before a trailing `webauthn`. The tokens before it (a
  /// `section-*`, `shipping` or `billing`, `home` or `work`) have nothing to
  /// set, so they're skipped.
  static func contentType(for tokens: String?) -> UITextContentType? {
    guard let tokens else { return nil }
    // Split on scalars, not Characters, which make "\r\n" one.
    var list = tokens.lowercased().unicodeScalars
      .split(whereSeparator: asciiWhitespace.contains)
      .map { String(Substring($0)) }
    if list.last == "webauthn" { list.removeLast() }
    guard let name = list.last else { return nil }
    return contentTypes[name]
  }

  /// The attributes this class adds, as Lynx finds a Swift element's: an
  /// Objective-C one declares them with LYNX_PROP_SETTER. Lynx looks for an
  /// attribute here first, then in LynxUIInput's.
  @objc static func propSetterLookUp() -> [[String]] {
    [
      ["autocomplete", NSStringFromSelector(#selector(setAutocomplete(_:requestReset:)))]
    ]
  }

  /// Lynx passes the value as it is (an `id`), and `NSNull` with
  /// `requestReset` when the attribute is removed.
  @objc func setAutocomplete(_ value: Any?, requestReset: Bool) {
    let contentType = requestReset ? nil : Self.contentType(for: value as? String)
    let field = view()
    guard field.textContentType != contentType else { return }
    field.textContentType = contentType
    // A keyboard reads the content type as it opens: one already up is told
    // it changed, or it keeps the old field's suggestions until refocused.
    if field.isFirstResponder { field.reloadInputViews() }
  }
}
