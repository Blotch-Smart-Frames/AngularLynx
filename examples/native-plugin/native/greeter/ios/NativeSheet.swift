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

  @objc static func propSetterLookUp() -> [[String]] {
    [["open", NSStringFromSelector(#selector(setOpen(_:requestReset:)))]]
  }

  @objc func setOpen(_ value: Any?, requestReset: Bool) {
    let open = requestReset ? false : (value as? Bool ?? false)
    if open, sheet == nil {
      present()
    } else if !open, let sheet {
      sheet.dismiss(animated: true) { [weak self] in self?.closed() }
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
  /// closed.
  private func closed() {
    guard sheet != nil else { return }
    sheet = nil
    returnChildren()
  }

  /// A swipe down or a tap outside closed it: the app's `open` is still true,
  /// so it hears of it.
  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    closed()
    context?.eventEmitter?.send(LynxDetailEvent(name: "close", targetSign: sign, detail: [:]))
  }
}
