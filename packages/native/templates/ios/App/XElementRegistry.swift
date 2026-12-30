import Lynx
import XElement

/// Registers XElement's elements: `<input>`, `<textarea>`, `<overlay>`,
/// `<svg>`, `<blur-view>`, `<viewpager>`, `<refresh>`, the
/// `<scroll-coordinator>` family, `<webview>` and `<video>`, and the shell's
/// own `<canvas>`, `<apple-sign-in-button>`, `<pay-button>`,
/// `<add-to-wallet-button>` and `<map-view>`. Lynx's core doesn't include
/// them, and a tag nothing is registered for renders nothing.
///
/// Lynx Explorer gets these registrations from XElement's `Behavior` subspec,
/// but that subspec also links Markdown, an element the runtime doesn't
/// support, so the frameworks build leaves it out
/// (scripts/build-lynx-ios-frameworks.sh) and the shell registers the same
/// classes under the same names here, before the first LynxConfig or LynxView
/// exists. `<blur-view>` is XElement's with UIKit's blur materials and glass
/// transitions added (BlurView), and `<input>` XElement's with an
/// `autocomplete` attribute for Password AutoFill and `autocapitalize`
/// (InputUI), which `<textarea>` has too (TextAreaUI). `<canvas>` is the shell's own, for WebGL
/// (AngularLynxWebGL.h), and `<video>` XElement's with frames a canvas can
/// read (AngularLynxVideo.h). `<webview>`'s loader is XElement's, wrapped so its web
/// view doesn't outlive the element (ShellWebViewLoader).
enum XElementRegistry {
  static func register() {
    let elements: [(String, AnyClass)] = [
      ("input", InputUI.self),
      ("textarea", TextAreaUI.self),
      ("overlay", LynxUIOverlay.self),
      ("svg", LynxUISVG.self),
      ("blur-view", BlurView.self),
      ("viewpager", LynxUIViewPager.self),
      ("viewpager-item", LynxUIViewPagerItem.self),
      ("refresh", LynxUIRefresh.self),
      ("refresh-header", LynxUIRefreshHeader.self),
      ("scroll-coordinator", LynxUIScrollCoordinator.self),
      ("scroll-coordinator-header", LynxUIScrollCoordinatorHeader.self),
      ("scroll-coordinator-slot", LynxUIScrollCoordinatorSlot.self),
      ("scroll-coordinator-slot-drag", LynxUIScrollCoordinatorSlotDrag.self),
      ("scroll-coordinator-toolbar", LynxUIScrollCoordinatorToolbar.self),
      ("webview", LynxUIWebView.self),
    ]
    for (name, ui) in elements {
      LynxComponentRegistry.registerUI(ui, withName: name)
    }
    // <video> is XElement's, with frames the canvas contexts can read
    // (AngularLynxVideo.h).
    LynxComponentRegistry.registerUI(
      NSClassFromString("AngularLynxVideo") ?? LynxUIVideo.self, withName: "video")
    // iOS's Sign in with Apple button (AppleSignInButton), which only an app
    // with angular.json's signInWithApple keeps, so by name.
    if let appleSignInButton = NSClassFromString("AngularLynxAppleSignInButton") {
      LynxComponentRegistry.registerUI(appleSignInButton, withName: "apple-sign-in-button")
    }
    // Apple Pay's button (PayButton), which only an app with angular.json's
    // pay keeps, so by name.
    if let payButton = NSClassFromString("AngularLynxPayButton") {
      LynxComponentRegistry.registerUI(payButton, withName: "pay-button")
    }
    // Apple Wallet's button (AddToWalletButton), which only an app with
    // angular.json's walletPasses keeps, so by name.
    if let addToWalletButton = NSClassFromString("AngularLynxAddToWalletButton") {
      LynxComponentRegistry.registerUI(addToWalletButton, withName: "add-to-wallet-button")
    }
    // Apple's map (MapView), which only an app with angular.json's map keeps,
    // so by name.
    if let map = NSClassFromString("AngularLynxMapView") {
      LynxComponentRegistry.registerUI(map, withName: "map-view")
    }
    // The shell's own <canvas> (AngularLynxWebGL.h): Lynx has none.
    if let canvas = NSClassFromString("AngularLynxCanvas") {
      LynxComponentRegistry.registerUI(canvas, withName: "canvas")
    }
    // The elements whose size comes from their content (a text field's
    // text, an overlay's screen, a refresh's header) also measure themselves
    // in layout, through a shadow node.
    let shadowNodes: [(String, AnyClass)] = [
      ("input", LynxUIInputShadowNode.self),
      ("textarea", LynxUITextAreaShadowNode.self),
      ("overlay", LynxUIOverlayShadowNode.self),
      ("refresh", LynxUIRefreshShadowNode.self),
    ]
    for (name, node) in shadowNodes {
      LynxComponentRegistry.registerShadowNode(node, withName: name)
    }
    // <webview> loads through XElement's loader, wrapped so the web view and
    // its WebContent process go with the element (WebViewLoader.swift).
    ShellWebViewLoaderProvider.register()
  }
}
