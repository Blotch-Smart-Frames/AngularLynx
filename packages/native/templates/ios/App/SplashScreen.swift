import UIKit

/// Keeps the launch screen up until the app's first screen is ready.
///
/// iOS takes the launch screen down as soon as the app draws its first
/// frame, which is the empty LynxView: the bundle hasn't run yet, and the
/// app's first screen may have work to finish first, such as a lazy route or
/// a guard. So the shell puts a copy of the launch screen over the LynxView
/// (UILaunchScreen's color and image, from the asset catalog, laid out as iOS
/// lays them out), and fades it out when the runtime says the screen under
/// it is drawn: `ShellModule.hideSplashScreen`, which the runtime's
/// LynxSplashScreen calls after the first frame Angular commits, or when the
/// app's `provideSplashScreen()` says.
///
/// A host the runtime can't reach never asks, so the copy also goes after
/// `timeout`, rather than leave the app behind its logo.
final class SplashScreen {
  static let shared = SplashScreen()

  /// The longest the copy stays up: enough for a slow first screen, short
  /// enough that one that never settles doesn't look like a hung app.
  static let timeout: TimeInterval = 5
  /// The fade, as long as UIKit's own transitions.
  private static let fadeDuration: TimeInterval = 0.25

  private weak var overlay: UIView?

  private init() {}

  /// Puts the copy over everything in `view`, now and until it's hidden.
  func show(over view: UIView) {
    let overlay = UIView(frame: view.bounds)
    overlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    // The same names Info.plist's UILaunchScreen reads, so the two match.
    // Both follow dark mode, as the launch screen does.
    overlay.backgroundColor = UIColor(named: "LaunchBackground") ?? .systemBackground
    // An app without angular.json's splash.image has none: the color alone.
    if let image = UIImage(named: "LaunchImage") {
      let imageView = UIImageView(image: image)
      // At its natural size, centered on the whole screen, as the launch
      // screen draws it (UIImageRespectsSafeAreaInsets is false).
      imageView.center = CGPoint(x: overlay.bounds.midX, y: overlay.bounds.midY)
      imageView.autoresizingMask = [
        .flexibleLeftMargin, .flexibleRightMargin, .flexibleTopMargin, .flexibleBottomMargin,
      ]
      overlay.addSubview(imageView)
    }
    // VoiceOver has nothing to read until the app is there.
    overlay.isAccessibilityElement = false
    view.addSubview(overlay)
    self.overlay = overlay

    DispatchQueue.main.asyncAfter(deadline: .now() + Self.timeout) { [weak self] in
      self?.hide()
    }
  }

  /// Fades the copy out. Main thread only. Once it's gone, does nothing: the
  /// development build loads the app again on every edit, and each load
  /// asks.
  func hide() {
    guard let overlay else { return }
    self.overlay = nil
    // The app's screen is drawn, and shows through from the fade's first
    // frame, so touches go to it from here on. UIKit gives a fading view every
    // touch over it until the fade ends, though its alpha is 0 from the start:
    // without this, the app didn't answer a tap for a quarter of a second
    // after its first screen was there to tap.
    overlay.isUserInteractionEnabled = false
    // Reduce Motion keeps the fade, as UIKit's cross-dissolves do: it moves
    // nothing.
    UIView.animate(
      withDuration: Self.fadeDuration, delay: 0, options: [.curveEaseOut],
      animations: { overlay.alpha = 0 },
      completion: { _ in overlay.removeFromSuperview() })
    // angular-lynx:games
    // Apple asks a game to sign the player in as it starts. From here, as the
    // app's first screen shows: Apple may put its own over it, and this never
    // runs for a refresh in the background, which has no splash screen
    // (GamesModule). Only an app whose angular.json sets games has these
    // lines.
    GameSession.shared.start()
    // /angular-lynx:games
  }
}
