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
/// `type="email"` and `type="password"` fields also open their keyboard in
/// lowercase, with autocorrect off: an address or a password is taken as
/// typed. XElement sets their keyboard type and secure entry but leaves
/// UIKit's text defaults, which capitalize the first letter of a sentence,
/// so an email keyboard opened shifted and `grace@` became `Grace@`. An
/// app's `ios-auto-correct` still wins. Android's email and password input
/// types don't capitalize.
///
/// `autocapitalize`, with the web's values, chooses how any other field
/// capitalizes (`autocapitalizationType`): `none` or `off`, `sentences` or
/// `on`, `words`, `characters`. Without it, a field keeps UIKit's
/// `.sentences`, so a `username` field, or a password a Show button turns
/// into text, needs `autocapitalize="none"`. In order, a field:
///
/// 1. with the email keyboard or secure entry is in lowercase, whatever
///    `autocapitalize` says, as Safari keeps one;
/// 2. otherwise takes `autocapitalize`, when it's a value the web knows;
/// 3. otherwise (no value, an empty one or an unknown one) keeps `.sentences`.
///
/// Android's `InputUI.kt` reads the same values, and the runtime's
/// `LynxAutocapitalize` lists them. `<textarea>` takes them too
/// (`TextAreaUI.swift`).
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

  /// `ios-auto-correct` as the app set it, or nil when it didn't.
  private var autoCorrect: Bool?

  /// `autocapitalize` as the app set it, or nil for UIKit's default.
  private var requestedCapitalization: UITextAutocapitalizationType?

  /// The capitalization for an `autocapitalize` value, matched as the web
  /// matches its keywords (whatever their case, untrimmed), or nil for no
  /// value, an empty one or one the web doesn't know, which leave UIKit's
  /// default (the runtime warns about an unknown one in development).
  static func capitalization(for value: String?) -> UITextAutocapitalizationType? {
    // Spelled out: a bare `.none` here would be the optional's nil.
    switch value?.lowercased() {
    case "none", "off": UITextAutocapitalizationType.none
    case "sentences", "on": .sentences
    case "words": .words
    case "characters": .allCharacters
    default: nil
    }
  }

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
      ["autocomplete", NSStringFromSelector(#selector(setAutocomplete(_:requestReset:)))],
      ["autocapitalize", NSStringFromSelector(#selector(setAutocapitalize(_:requestReset:)))],
      // XElement's own sets autocorrect at once, so propsDidUpdate couldn't
      // tell an app's choice from UIKit's default.
      ["ios-auto-correct", NSStringFromSelector(#selector(setAutoCorrect(_:requestReset:)))],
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

  /// Applied in propsDidUpdate, once `type` has set the keyboard and secure
  /// entry, whichever order the attributes came in. Removing it gives
  /// UIKit's default back.
  @objc func setAutocapitalize(_ value: Any?, requestReset: Bool) {
    requestedCapitalization = requestReset ? nil : Self.capitalization(for: value as? String)
  }

  /// Applied in propsDidUpdate, once `type` has set the keyboard, whichever
  /// order the attributes came in. Removing it gives UIKit's default back.
  @objc func setAutoCorrect(_ value: Any?, requestReset: Bool) {
    autoCorrect = requestReset ? nil : value as? Bool
  }

  override func propsDidUpdate() {
    super.propsDidUpdate()
    let field = view()
    let asTyped = field.keyboardType == .emailAddress || field.isSecureTextEntry
    // The order in the class's comment: an address or a password as typed,
    // then the app's `autocapitalize`, then UIKit's default.
    let capitalization: UITextAutocapitalizationType =
      asTyped ? .none : requestedCapitalization ?? .sentences
    let correction: UITextAutocorrectionType =
      autoCorrect.map { $0 ? .yes : .no } ?? (asTyped ? .no : .default)
    guard
      capitalization != field.autocapitalizationType
        || correction != field.autocorrectionType
    else { return }
    field.autocapitalizationType = capitalization
    field.autocorrectionType = correction
    // A keyboard reads these as it opens: one already up is told they
    // changed, as when a Show button turns a password into text, or
    // `autocapitalize` changes.
    if field.isFirstResponder { field.reloadInputViews() }
  }
}
