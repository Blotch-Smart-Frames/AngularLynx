import Lynx
import UIKit
import XElement

/// Whether Lynx would give `element` a touch at `point`, in its own view: it's
/// on the screen, and neither it nor an element around it has
/// `user-interaction-enabled` off. Only Lynx knows of that attribute. UIKit
/// gives a native button in the element the touch all the same, and VoiceOver
/// presses it, so an element that sends its own `tap` asks this first.
///
/// `<pay-button>` and `<add-to-wallet-button>` ask it, so the generator keeps
/// this file only in an app whose angular.json sets `pay` or `walletPasses`.
func takesTouch(_ element: LynxUI<UIView>, at point: CGPoint) -> Bool {
  let view = element.view()
  var next: LynxEventTarget? = element
  while let target = next {
    // What's shown apart from the page gets its touches without asking the
    // elements around it, and `<overlay>` always says that it takes none.
    if target is LynxUIOverlay || (target as? HostElementUI)?.isShowingChildrenElsewhere == true {
      return true
    }
    next = target.parent()
    // Lynx asks an element with the point as its parent has it.
    let around = (next as? LynxUI<UIView>)?.view()
    guard target.shouldHitTest(view.convert(point, to: around), with: nil) else { return false }
  }
  return true
}
