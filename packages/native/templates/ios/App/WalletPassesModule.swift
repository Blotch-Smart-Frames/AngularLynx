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
final class WalletPassesModule: NSObject, LynxModule {
  static var name: String { "AngularLynxWalletPasses" }

  static var methodLookup: [String: String] {
    [
      "availability": NSStringFromSelector(#selector(availability(_:))),
      "add": NSStringFromSelector(#selector(add(_:callback:))),
      "button": NSStringFromSelector(#selector(button)),
    ]
  }

  /// Closes the sheet this page opened last, and answers the page. Main thread
  /// only, as is `ended`.
  private weak var closer: PassSheetCloser?

  /// Whether the page has gone.
  private var ended = false

  override init() {
    super.init()
  }

  // Swift can't import an optional initializer as optional, so Lynx's
  // initWithParam: is required here. Registered without a param, the module
  // ignores it.
  init(param: Any) {
    super.init()
  }

  /// The page has gone, as when the app starts it again. A sheet it left open
  /// stays, with its closer: the person may be about to add their ticket, and
  /// Apple's sheet has all it needs for that. Only the answer is dropped, as
  /// nobody waits for it.
  func destroy() {
    DispatchQueue.main.async {
      self.ended = true
      self.closer?.callback = nil
    }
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
    // The page went while the files were being read.
    guard !ended else { return }
    let screens = presentedScreens()
    // Also one that a page before this one left open.
    guard !screens.contains(where: { $0 is PKAddPassesViewController }) else {
      callback(["error": "busy", "message": "Another pass is still open."])
      return
    }
    guard PKAddPassesViewController.canAddPasses() else {
      callback(["error": "unavailable", "message": "This device can't add passes to Apple Wallet."])
      return
    }
    // UIKit refuses to present over a controller that's still coming or going,
    // and then never calls the sheet's delegate, which would leave this
    // request unanswered.
    guard let presenter = screens.last, !presenter.isBeingPresented, !presenter.isBeingDismissed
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
    let closer = PassSheetCloser(passes: passes, callback: callback)
    closer.attach(to: sheet)
    self.closer = closer
    presenter.present(sheet, animated: true)
    // Swiping the sheet down may close it without the delegate's answer.
    sheet.presentationController?.delegate = closer
  }

  /// The app's first screen, and those presented over it, the top one last.
  private func presentedScreens() -> [UIViewController] {
    let window = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
    var screens: [UIViewController] = []
    var next = window?.rootViewController
    while let screen = next {
      screens.append(screen)
      next = screen.presentedViewController
    }
    return screens
  }
}

/// Takes Apple's sheet away once the person is done with it, which Apple
/// leaves to the sheet's delegate, and then says how it went.
///
/// The sheet keeps its delegate weakly, so something else must keep it. The
/// module can't be the delegate: it ends with its page, and the page can start
/// again behind the sheet, whose buttons would then have nobody to close it.
/// So the sheet itself keeps this, for as long as the sheet is there.
private final class PassSheetCloser: NSObject, PKAddPassesViewControllerDelegate,
  UIAdaptivePresentationControllerDelegate
{
  private static var key: UInt8 = 0

  private let passes: [PKPass]

  /// Who to tell how the sheet closed, or nil once they've been told, or their
  /// page has gone.
  var callback: LynxCallbackBlock?

  init(passes: [PKPass], callback: @escaping LynxCallbackBlock) {
    self.passes = passes
    self.callback = callback
  }

  func attach(to sheet: PKAddPassesViewController) {
    sheet.delegate = self
    objc_setAssociatedObject(sheet, &Self.key, self, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
  }

  /// The person added the passes, or closed the sheet. Apple doesn't say
  /// which.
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

  /// Answers once, however the sheet closed, with what the library says: it
  /// answers for a pass the app holds without an entitlement.
  private func finish() {
    guard let callback else { return }
    self.callback = nil
    // PassKit allows one thread for a library, which is the main one here.
    let library = PKPassLibrary()
    let added = passes.allSatisfy(library.containsPass)
    callback(["result": added ? "added" : "canceled"])
  }
}
