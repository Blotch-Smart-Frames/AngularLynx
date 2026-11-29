import Lynx
import UIKit

/// A native element that shows its Lynx children in a view outside the
/// LynxView, such as a system sheet's, a popover's or a dialog's, and keeps
/// them interactive there.
///
/// Lynx hit-tests a touch from the LynxView it belongs to, against the frames
/// of the elements inside it, so a child whose view is moved out of the
/// LynxView still draws but never gets a tap, a touch or a gesture.
/// `showChildren(in:)` moves the element's own view, with every view Lynx put
/// in it, so the elements' views stay where Lynx's tree expects them relative
/// to each other, and gives it an event handler of its own rooted at the
/// element, as Lynx's `<overlay>` does for the window it shows in. Touches in
/// the container then reach the element's children as they would in the
/// LynxView: their `bindtap`, `bindtouchmove` and the rest.
///
/// A plugin's element subclasses it rather than `LynxUI<UIView>`, lays itself
/// out with CSS like any element (the width and height it has there are the
/// ones it keeps in the container), and calls `showChildren(in:)` when its
/// container appears and `returnChildren()` once it has gone.
class HostElementUI: LynxUI<UIView> {
  /// Dispatches touches in the element's view while it's shown elsewhere.
  /// Only then: in the LynxView, the LynxView's own handler does, and two
  /// would send each event twice.
  private var eventHandler: LynxEventHandler?
  /// The gesture arena index `eventHandler` was given, to give it back.
  private var arenaIndex = -1

  /// Whether the element's view is in a container of the element's, rather
  /// than in the LynxView.
  var isShowingChildrenElsewhere: Bool { eventHandler != nil }

  /// The element's view is one that finds the touch's target for
  /// `eventHandler`, so it isn't for a subclass to change.
  final override func createView() -> UIView? {
    let view = HostedView()
    view.host = self
    return view
  }

  /// Has `eventHandler` find the element a touch at `point` lands on. Lynx's
  /// handler hit-tests while UIKit does, from its root view's
  /// `hitTest(_:with:)` (a LynxView's, or the container `<overlay>` shows in),
  /// and dispatches the touch's taps and moves to the element it found.
  fileprivate func findTouchTarget(at point: CGPoint, with event: UIEvent?) {
    eventHandler?.hitTest(point, with: event)
  }

  /// Moves the element's view, with its children, to the top left of
  /// `container`, and dispatches their touches from there.
  func showChildren(in container: UIView) {
    let view = view()
    container.addSubview(view)
    if eventHandler == nil, let context, let emitter = context.eventEmitter {
      let handler = LynxEventHandler(rootView: view, withRootUI: self)
      handler.updateUiOwner(context.uiOwner, eventEmitter: emitter)
      arenaIndex = Self.join(handler, toArenaOf: context.eventHandler)
      eventHandler = handler
    }
    pinToContainer()
  }

  /// Puts the element's view back in the LynxView, where Lynx put it, and
  /// leaves its touches to the LynxView again.
  func returnChildren() {
    guard let handler = eventHandler else { return }
    handler.removeEventGestures()
    if arenaIndex >= 0 {
      handler.removeGestureArenaManager(arenaIndex)
    }
    eventHandler = nil
    arenaIndex = -1
    if let parent {
      returnView(to: parent)
    } else {
      view().removeFromSuperview()
    }
    // Back to the frame Lynx's layout gives the element.
    frameDidChange()
  }

  /// Puts the element's view back in `parent`'s, in the order of `parent`'s
  /// children, as Lynx keeps their views: below the next sibling whose view
  /// is there, or else above the one before it. Not at the element's index
  /// among the children, which counts siblings shown elsewhere too, and the
  /// parent's views that aren't an element's, such as a scroll view's
  /// indicators.
  private func returnView(to parent: LynxUI<UIView>) {
    let container = parent.view()
    let siblings = parent.children.compactMap { ($0 as? LynxUI<UIView>)?.view() }
    let index = siblings.firstIndex { $0 === view() } ?? siblings.count
    let attached = { (sibling: UIView) in sibling.superview === container }
    if let sibling = siblings[(min(index + 1, siblings.count))...].first(where: attached) {
      container.insertSubview(view(), belowSubview: sibling)
    } else if let sibling = siblings[..<index].last(where: attached) {
      container.insertSubview(view(), aboveSubview: sibling)
    } else {
      container.addSubview(view())
    }
  }

  /// The element's view moved into a window or out of one, UIKit's
  /// `didMoveToWindow()`. For a subclass that presents from the view's
  /// window, as a sheet does: Lynx sets an element's props while it creates
  /// it, before its view is in a window to present from.
  func viewDidMoveToWindow() {}

  override func frameDidChange() {
    super.frameDidChange()
    if isShowingChildrenElsewhere {
      pinToContainer()
    }
  }

  /// Puts `handler`'s touches in the gesture arena of the page's handler,
  /// where the runtime's gestures (`LynxGestureDetector`) run, and returns
  /// its index there. The arena's class isn't in Lynx's public headers, so
  /// Swift doesn't see the two members that take it, and they're called
  /// through the Objective-C runtime.
  private static func join(
    _ handler: LynxEventHandler, toArenaOf page: LynxEventHandler?
  ) -> Int {
    let selector = NSSelectorFromString("setGestureArenaManagerAndGetIndex:")
    guard let page, handler.responds(to: selector),
      let arena = page.value(forKey: "gestureArenaManager") as AnyObject?
    else { return -1 }
    typealias Join = @convention(c) (AnyObject, Selector, AnyObject) -> Int
    let join = unsafeBitCast(handler.method(for: selector), to: Join.self)
    return join(handler, selector, arena)
  }

  /// Lynx sets the view's frame to the element's place on the page, which
  /// means nothing in the container: it keeps its size and moves to the
  /// container's top left. Through `center`, which a transform leaves alone.
  private func pinToContainer() {
    let view = view()
    view.center = CGPoint(
      x: view.bounds.width * view.layer.anchorPoint.x,
      y: view.bounds.height * view.layer.anchorPoint.y)
  }
}

/// A `HostElementUI`'s view, which has the element's event handler hit-test
/// with UIKit while the element shows its children elsewhere.
private final class HostedView: UIView {
  weak var host: HostElementUI?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    host?.viewDidMoveToWindow()
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    guard let view = super.hitTest(point, with: event) else { return nil }
    host?.findTouchTarget(at: point, with: event)
    return view
  }
}
