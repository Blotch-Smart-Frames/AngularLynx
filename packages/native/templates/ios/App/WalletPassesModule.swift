import Lynx
import PassKit
import UIKit

/// The native module behind the runtime's `LynxWalletPasses`, which calls it
/// as `NativeModules.AngularLynxWalletPasses` (from the background thread,
/// where NativeModules lives): Apple Wallet.
///
/// `availability` says whether the person can add passes. `add` shows Apple's
/// sheet (`PKAddPassesViewController`) for the `.pkpass` files the app's
/// server signed, and calls back once with `{ result }`, which is `added` or
/// `canceled`, or with `{ error, message }`, where `error` is `unavailable`,
/// `busy`, `invalid` or `failed`.
///
/// Adding a pass needs no entitlement, and neither does asking whether the
/// library has one the app holds (`containsPass`). Reading the app's passes
/// back, or removing one, needs `com.apple.developer.pass-type-identifiers`,
/// so this does neither.
///
/// The generator keeps this file and AddToWalletButton only in an app whose
/// angular.json sets `walletPasses`. LynxViewController registers the module
/// by its Objective-C name only when it's there, hence the `@objc` name.
@objc(AngularLynxWalletPassesModule)
final class WalletPassesModule: NSObject, LynxModule, PKAddPassesViewControllerDelegate,
  UIAdaptivePresentationControllerDelegate
{
  static var name: String { "AngularLynxWalletPasses" }

  static var methodLookup: [String: String] {
    [
      "availability": NSStringFromSelector(#selector(availability(_:))),
      "add": NSStringFromSelector(#selector(add(_:callback:))),
      "button": NSStringFromSelector(#selector(button)),
    ]
  }

  /// The open sheet's passes, and who to tell how it closed. The sheet keeps
  /// its delegate weakly, and Lynx keeps the module, so the module is the
  /// delegate. Main thread only.
  private var open: (passes: [PKPass], callback: LynxCallbackBlock)?

  /// PassKit allows one thread for a library, which is the main one here.
  private lazy var library = PKPassLibrary()

  override init() {
    super.init()
  }

  // Swift can't import an optional initializer as optional, so Lynx's
  // initWithParam: is required here. Registered without a param, the module
  // ignores it.
  init(param: Any) {
    super.init()
  }

  /// Returns `{ available: true }`: the shell registers
  /// `<add-to-wallet-button>` (AddToWalletButton) with this module. The
  /// runtime calls it from Lynx's main thread as it makes the element.
  @objc func button() -> [String: Any] {
    ["available": true]
  }

  /// Calls back `{ takes: "pkpass" }`, the kind of pass Apple Wallet takes,
  /// or `{}` on a device that can't add any. That's canAddPasses()'s to say:
  /// a device can have a pass library and still take no passes.
  @objc func availability(_ callback: @escaping LynxCallbackBlock) {
    callback(PKAddPassesViewController.canAddPasses() ? ["takes": "pkpass"] : [String: String]())
  }

  /// Shows the sheet for `request`'s `files`, each a `.pkpass` in base64.
  @objc func add(_ request: [String: Any], callback: @escaping LynxCallbackBlock) {
    // Lynx calls modules off the main thread, where reading the files can
    // stay.
    var passes: [PKPass] = []
    let files = request["files"] as? [String] ?? []
    // With no pass to look for, finish() would find that all were added.
    guard !files.isEmpty else {
      callback(["error": "invalid", "message": "There's no pass to add."])
      return
    }
    for (index, file) in files.enumerated() {
      do {
        passes.append(try PKPass(data: Data(base64Encoded: file) ?? Data()))
      } catch {
        // A file that isn't a pass, such as a server's error page, or one
        // whose signature or manifest is wrong. PassKit logs more in the
        // phone's console.
        let which = files.count > 1 ? "Pass \(index + 1) of \(files.count)" : "The pass"
        callback([
          "error": "invalid",
          "message":
            "\(which) isn't one Apple Wallet takes: \(error.localizedDescription) (\((error as NSError).code))",
        ])
        return
      }
    }
    DispatchQueue.main.async {
      self.present(passes, callback)
    }
  }

  private func present(_ passes: [PKPass], _ callback: @escaping LynxCallbackBlock) {
    guard open == nil else {
      callback(["error": "busy", "message": "Another pass is still open."])
      return
    }
    guard PKAddPassesViewController.canAddPasses() else {
      callback(["error": "unavailable", "message": "This device can't add passes to Apple Wallet."])
      return
    }
    // UIKit refuses to present over a controller that's still coming or going,
    // and then never calls the sheet's delegate, which would leave this
    // request unanswered and every later one "still open".
    guard let presenter = topViewController(),
      !presenter.isBeingPresented, !presenter.isBeingDismissed
    else {
      callback([
        "error": "failed",
        "message": "There's no screen to show Apple Wallet over, or another is still opening or closing.",
      ])
      return
    }
    guard let sheet = PKAddPassesViewController(passes: passes) else {
      callback(["error": "failed", "message": "Apple Wallet couldn't open for the pass."])
      return
    }
    open = (passes, callback)
    sheet.delegate = self
    presenter.present(sheet, animated: true)
    // Swiping the sheet down may close it without the delegate's answer.
    sheet.presentationController?.delegate = self
  }

  /// The person added the passes, or closed the sheet. Apple doesn't say
  /// which, and leaves it to the app to take the sheet away.
  func addPassesViewControllerDidFinish(_ controller: PKAddPassesViewController) {
    // Answered once the sheet has gone, so the app can present again.
    guard controller.presentingViewController != nil else {
      finish()
      return
    }
    controller.dismiss(animated: true) {
      self.finish()
    }
  }

  // Called once a swipe down has finished closing the sheet.
  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    finish()
  }

  /// Calls back once, however the sheet closed, with what the library says:
  /// it answers for a pass the app holds without an entitlement.
  private func finish() {
    guard let (passes, callback) = open else { return }
    open = nil
    let added = passes.allSatisfy(library.containsPass)
    callback(["result": added ? "added" : "canceled"])
  }

  private func topViewController() -> UIViewController? {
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
