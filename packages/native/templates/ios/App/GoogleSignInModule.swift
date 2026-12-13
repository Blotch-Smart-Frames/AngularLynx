import GoogleSignIn
import Lynx
import UIKit

/// The native module behind the runtime's `LynxGoogleSignIn`, which calls it as
/// `NativeModules.AngularLynxGoogleSignIn` (from the background thread, where
/// NativeModules lives).
///
/// `signIn` signs in with Google's own SDK (GoogleSignIn), which opens Google's
/// account page in an `ASWebAuthenticationSession` over the app, and calls
/// back once with the account: its stable ID, the ID token the app's server
/// checks with Google, and the email and name. The SDK reads the clients from
/// Info.plist: `GIDClientID`, the iOS client it signs in as, and
/// `GIDServerClientID`, the web client the ID token is issued for, which is
/// the one Android's Credential Manager asks for too. Google's page sends the
/// person back with the iOS client's reversed ID as a URL scheme, which the
/// generator lists in `CFBundleURLSchemes`: the SDK refuses to sign in without
/// it. `signOut` forgets the account the SDK keeps in the Keychain, and
/// `available` says the module is there.
///
/// The SDK is a Swift package the generator adds only to an app whose
/// angular.json sets `googleSignIn`, and keeps this file only there, as it
/// imports the SDK. LynxViewController registers the module by its
/// Objective-C name only when it's there, hence the `@objc` name.
@objc(AngularLynxGoogleSignInModule)
final class GoogleSignInModule: NSObject, LynxModule {
  static var name: String { "AngularLynxGoogleSignIn" }

  static var methodLookup: [String: String] {
    [
      "available": NSStringFromSelector(#selector(available(_:))),
      "signIn": NSStringFromSelector(#selector(signIn(_:callback:))),
      "signOut": NSStringFromSelector(#selector(signOut(_:))),
    ]
  }

  /// Whether a sign-in is open. The SDK runs one flow at a time, and calls a
  /// second's completion with an error the person never caused, so the
  /// module answers that one itself.
  private var signingIn = false

  override init() {
    super.init()
  }

  // Swift can't import an optional initializer as optional, so Lynx's
  // initWithParam: is required here. Registered without a param, the module
  // ignores it.
  init(param: Any) {
    super.init()
  }

  /// Calls back `{ available: true }`: an app with the module has the SDK and
  /// its clients. Without the module, the runtime's call fails, which it
  /// reads as unavailable.
  @objc func available(_ callback: @escaping LynxCallbackBlock) {
    callback(["available": true])
  }

  /// Signs in with `request`'s `nonce`, which Google puts in the ID token,
  /// and calls back once with `{ user, idToken, email, name?, givenName?,
  /// familyName?, photoUrl? }`, or with `{ error, message }`, where `error`
  /// is `canceled` or `failed`.
  @objc func signIn(_ request: [String: Any], callback: @escaping LynxCallbackBlock) {
    // Lynx calls modules off the main thread, and the sign-in is UI.
    DispatchQueue.main.async {
      self.open(request["nonce"] as? String, callback)
    }
  }

  private func open(_ nonce: String?, _ callback: @escaping LynxCallbackBlock) {
    guard !signingIn else {
      callback(["error": "failed", "message": "A sign-in is already open."])
      return
    }
    guard let presenter = Self.topViewController() else {
      callback(["error": "failed", "message": "The app has no screen to sign in over."])
      return
    }
    signingIn = true
    // The completion comes on the main queue, as does every call here, so
    // signingIn needs no lock.
    GIDSignIn.sharedInstance.signIn(
      withPresenting: presenter, hint: nil, additionalScopes: nil, nonce: nonce
    ) { result, error in
      self.signingIn = false
      callback(Self.answer(result, error))
    }
  }

  private static func answer(_ result: GIDSignInResult?, _ error: Error?) -> [String: Any] {
    if let error {
      // The person closed Google's page, or answered Cancel to iOS's "wants
      // to use google.com to sign in" alert.
      if let error = error as? GIDSignInError, error.code == .canceled {
        return ["error": "canceled", "message": "The sign-in was canceled."]
      }
      // The code goes in the message, so the app's logs can tell a wrong
      // client (Google's page says so and the person closes it, which reads
      // as canceled) from the SDK's own failures, such as -2 for the Keychain.
      return [
        "error": "failed",
        "message": "Google sign-in failed: \(error.localizedDescription) (\((error as NSError).code))",
      ]
    }
    guard let user = result?.user else {
      return ["error": "failed", "message": "Google returned no account."]
    }
    // The runtime reports an answer without them: the server can't check a
    // sign-in without the token, or key an account without the ID.
    var answer: [String: Any] = [:]
    if let id = user.userID {
      answer["user"] = id
    }
    if let token = user.idToken?.tokenString {
      answer["idToken"] = token
    }
    if let profile = user.profile {
      answer["email"] = profile.email
      answer["name"] = profile.name
      if let given = profile.givenName {
        answer["givenName"] = given
      }
      if let family = profile.familyName {
        answer["familyName"] = family
      }
      // At the size Android's Credential Manager gives (96px), which is
      // Google's default for a profile photo.
      if profile.hasImage, let url = profile.imageURL(withDimension: 96) {
        answer["photoUrl"] = url.absoluteString
      }
    }
    return answer
  }

  /// Forgets the signed-in account, so the next sign-in asks which account
  /// to use, and calls back `{}`. It doesn't revoke the app's access, which
  /// the person does in their Google Account.
  @objc func signOut(_ callback: @escaping LynxCallbackBlock) {
    DispatchQueue.main.async {
      GIDSignIn.sharedInstance.signOut()
      callback([:])
    }
  }

  /// The view controller on top of the app's key window, which Google's page
  /// is presented over: the SDK presents from the one it's given, and UIKit
  /// won't present over a controller that's already presenting.
  private static func topViewController() -> UIViewController? {
    let window = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
    var top = window?.rootViewController
    while let presented = top?.presentedViewController {
      top = presented
    }
    return top
  }
}

// Google's Device Policy app, which a managed Google account may have to set
// up first, sends the person back to the app with a link on the iOS client's
// scheme, and only GIDSignIn can resume the sign-in from it. The scene
// delegate hands it each link before LynxLinking (AppDelegate.swift).
// Only a link on that scheme is Google's: GIDSignIn checks a link's path,
// not its scheme, so it would also take one of the app's own links with
// Device Policy's path, which belongs to LynxLinking.
extension GoogleSignInModule: AngularLynxURLHandler {
  static func handleOpenURL(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), scheme == googleScheme else { return false }
    return GIDSignIn.sharedInstance.handle(url)
  }

  /// The iOS client's reversed ID (`com.googleusercontent.apps.<id>`), the
  /// scheme Google returns to the app on, from Info.plist's `GIDClientID`.
  private static let googleScheme: String? =
    (Bundle.main.object(forInfoDictionaryKey: "GIDClientID") as? String)
    .map { $0.split(separator: ".").reversed().joined(separator: ".").lowercased() }
}
