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
/// Its own background, border and box shadow go with it. Lynx draws them in
/// layers beside its view's layer rather than in it, so they're moved along
/// with the view, and kept lined up with it while it's in the container.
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

  /// Moves the element's view, with its children, its background, border
  /// and box shadow, to the top left of `container`, and dispatches their
  /// touches from there.
  func showChildren(in container: UIView) {
    let view = view()
    let outer = Self.outermostView(of: self)
    container.addSubview(outer)
    if outer !== view {
      Self.fill(outer)
    }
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
      Self.outermostView(of: self).removeFromSuperview()
    }
    keepDrawnLayersWithView()
    // Back to the frame Lynx's layout gives the element, and its layers with
    // it.
    frameDidChange()
  }

  /// Puts the element's view back in `parent`'s, in the order of `parent`'s
  /// children, as Lynx keeps their views: below the next sibling whose view
  /// is there, or else above the one before it. Not at the element's index
  /// among the children, which counts siblings shown elsewhere too, and the
  /// parent's views that aren't an element's, such as a scroll view's
  /// indicators. Below the sibling's background and above its border, as
  /// Lynx's `insertChild` orders their layers, so that neither draws over the
  /// other where it didn't before.
  private func returnView(to parent: LynxUI<UIView>) {
    let container = parent.view()
    let outer = Self.outermostView(of: self)
    let siblings = parent.children.compactMap { $0 as? LynxUI<UIView> }
    let index = siblings.firstIndex { $0 === self } ?? siblings.count
    let attached = { (sibling: LynxUI<UIView>) in
      Self.outermostView(of: sibling).superview === container
    }
    if let sibling = siblings[(min(index + 1, siblings.count))...].first(where: attached) {
      container.insertSubview(outer, belowSubview: Self.outermostView(of: sibling))
      container.layer.insertSublayer(outer.layer, below: Self.bottomLayer(of: sibling))
    } else if let sibling = siblings[..<index].last(where: attached) {
      container.insertSubview(outer, aboveSubview: Self.outermostView(of: sibling))
      container.layer.insertSublayer(outer.layer, above: Self.topLayer(of: sibling))
    } else {
      container.addSubview(outer)
    }
    if outer !== view() {
      Self.fill(outer)
    }
  }

  /// The view that holds `ui`'s view and its layers in its parent's: the view
  /// Lynx wraps them in for an opacity drawn as a group or a mask
  /// (`LynxBackgroundManager`'s `opacityView`, with its background and border
  /// layers inside it), or else the view itself.
  private static func outermostView(of ui: LynxUI<UIView>) -> UIView {
    let view = ui.view()
    // `opacityView` is declared nonnull, but Lynx makes it only when it needs
    // one, so it's read as optional.
    guard let wrapper = ui.backgroundManager?.opacityView as UIView?,
      view.superview === wrapper
    else { return view }
    return wrapper
  }

  /// `ui`'s lowest layer in its parent's: its background's, below its view's.
  private static func bottomLayer(of ui: LynxUI<UIView>) -> CALayer {
    let outer = outermostView(of: ui)
    let bottom = ui.bottomLayer()
    return bottom.superlayer === outer.layer.superlayer ? bottom : outer.layer
  }

  /// `ui`'s highest layer in its parent's: its border's when it draws over its
  /// view's.
  private static func topLayer(of ui: LynxUI<UIView>) -> CALayer {
    let outer = outermostView(of: ui)
    let top = ui.topLayer()
    return top.superlayer === outer.layer.superlayer ? top : outer.layer
  }

  /// Sizes the view Lynx wraps an element in for its opacity to the one it's
  /// in, as Lynx does when it makes it.
  private static func fill(_ wrapper: UIView) {
    guard let superview = wrapper.superview else { return }
    wrapper.frame = CGRect(origin: .zero, size: superview.bounds.size)
  }

  /// Keeps the layers Lynx draws the element's background, border and box
  /// shadow in (the shadows inside the background's, the outline inside the
  /// border's) beside its view's layer, and lined up with it.
  ///
  /// `LynxBackgroundManager` puts them in the view's superlayer, beside the
  /// view's layer rather than in it, and adds them again only when it next
  /// makes one, so moving the view alone leaves them on the page. They go in
  /// the order Lynx's `insertChild` gives them: the background below the
  /// view, and the border above it, or, when the element's `overflow` isn't
  /// hidden, below it and above the background. Lynx gives them the view's
  /// frame, which in the container is the element's place on the page.
  private func keepDrawnLayersWithView() {
    guard let manager = backgroundManager else { return }
    let layer = view().layer
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    if let superlayer = layer.superlayer {
      let hidden = overflow == OVERFLOW_HIDDEN_VAL
      let border = manager.borderLayer
      if let border, border.superlayer !== superlayer {
        if hidden {
          superlayer.insertSublayer(border, above: layer)
        } else {
          superlayer.insertSublayer(border, below: layer)
        }
      }
      if let background = manager.backgroundLayer, background.superlayer !== superlayer {
        if !hidden, let border {
          superlayer.insertSublayer(background, below: border)
        } else {
          superlayer.insertSublayer(background, below: layer)
        }
      }
    }
    let drawn: [CALayer?] = [manager.backgroundLayer, manager.borderLayer, manager.maskLayer]
    for drawn in drawn.compactMap({ $0 }) {
      Self.align(drawn, with: layer)
    }
  }

  /// Moves `drawn` onto `layer`, keeping its size and transform, as Lynx gives
  /// the two the same frame. Through `position`, which a transform leaves
  /// alone, from each one's own anchor point.
  private static func align(_ drawn: CALayer, with layer: CALayer) {
    let left = layer.position.x - layer.bounds.width * layer.anchorPoint.x
    let top = layer.position.y - layer.bounds.height * layer.anchorPoint.y
    drawn.position = CGPoint(
      x: left + drawn.bounds.width * drawn.anchorPoint.x,
      y: top + drawn.bounds.height * drawn.anchorPoint.y)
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
  /// container's top left, with its layers. Through `center`, which a
  /// transform leaves alone.
  private func pinToContainer() {
    let view = view()
    view.center = CGPoint(
      x: view.bounds.width * view.layer.anchorPoint.x,
      y: view.bounds.height * view.layer.anchorPoint.y)
    keepDrawnLayersWithView()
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
