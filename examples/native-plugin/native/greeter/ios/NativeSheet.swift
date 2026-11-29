import Lynx
import UIKit

/// `<native-sheet>`: UIKit's own sheet (a UISheetPresentationController at the
/// medium and large detents), showing the element's Lynx children while `open`
/// is true. A swipe down or a tap outside closes it and sends `close`.
///
/// It's a `HostElementUI`, which moves the element's view into the sheet and
/// keeps the children's taps reaching Lynx there.
final class NativeSheet: HostElementUI, UISheetPresentationControllerDelegate {
  private var sheet: UIViewController?
  /// The app's `open`, which can change while the sheet is still animating
  /// away: true then opens it again once it has gone.
  private var open = false
  /// Whether the app's dismissal of the sheet is under way.
  private var dismissing = false

  @objc static func propSetterLookUp() -> [[String]] {
    [["open", NSStringFromSelector(#selector(setOpen(_:requestReset:)))]]
  }

  @objc func setOpen(_ value: Any?, requestReset: Bool) {
    open = requestReset ? false : (value as? Bool ?? false)
    if open, sheet == nil {
      present()
    } else if !open, let sheet, !dismissing {
      dismissing = true
      sheet.dismiss(animated: true) { [weak self] in self?.closed() }
    }
  }

  /// The app removed the element: the sheet goes too, without a `close`, as
  /// the app removed it, and without coming back. On Lynx's removal of the
  /// element from its parent, not on its view leaving the page's, which
  /// `showChildren(in:)` itself does.
  override func willMove(toSuperComponent newSuperUI: LynxUI<UIView>?) {
    super.willMove(toSuperComponent: newSuperUI)
    guard newSuperUI == nil else { return }
    open = false
    if let sheet, !dismissing {
      dismissing = true
      sheet.dismiss(animated: true) { [weak self] in self?.closed() }
    }
  }

  /// Lynx sets `open` while it creates the element, before its view is in a
  /// window to present from: an `open` that starts true presents once it is,
  /// after the window has finished taking it.
  override func viewDidMoveToWindow() {
    guard view().window != nil, open, sheet == nil else { return }
    DispatchQueue.main.async { [weak self] in
      guard let self, self.open, self.sheet == nil else { return }
      self.present()
    }
  }

  private func present() {
    guard var top = view().window?.rootViewController else { return }
    while let presented = top.presentedViewController { top = presented }
    let sheet = UIViewController()
    sheet.view.backgroundColor = .systemBackground
    if let presentation = sheet.sheetPresentationController {
      presentation.detents = [.medium(), .large()]
      presentation.prefersGrabberVisible = true
      presentation.delegate = self
    }
    showChildren(in: sheet.view)
    top.present(sheet, animated: true)
    self.sheet = sheet
  }

  /// Gives the children back to the page once the sheet has gone, however it
  /// closed, and opens it again if the app's `open` went back to true
  /// meanwhile.
  private func closed() {
    guard sheet != nil else { return }
    sheet = nil
    dismissing = false
    returnChildren()
    if open { present() }
  }

  /// A swipe down or a tap outside closed it: the app's `open` is still true,
  /// so it hears of it.
  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    open = false
    closed()
    context?.eventEmitter?.send(LynxDetailEvent(name: "close", targetSign: sign, detail: [:]))
  }
}
