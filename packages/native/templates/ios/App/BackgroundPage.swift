import Lynx
import UIKit

/// Runs the app's page while it's off the screen: Lynx paused its timers when
/// it left, and Angular draws, and runs its effects, from one.
///
/// Two things need it, and can at once: a refresh in the background
/// (BackgroundRefreshModule) and a question from the watch (WatchAppModule). So
/// the page is paused again only once neither does.
///
/// The generator leaves this file out of an app whose angular.json sets
/// neither `backgroundRefresh` nor `watchApp`.
///
/// Everything here belongs to the main thread.
final class BackgroundPage {
  static let shared = BackgroundPage()

  private var uses = 0
  /// The page this resumed.
  private weak var resumed: LynxView?

  private init() {}

  /// The app's page, running until `leave()`, or nil when the app has none.
  func use() -> LynxView? {
    guard let page = LinkCenter.shared.lynxView else { return nil }
    if UIApplication.shared.applicationState == .background, resumed !== page {
      page.onEnterForeground()
      resumed = page
    }
    uses += 1
    return page
  }

  /// Ends one `use()` that gave a page.
  func leave() {
    uses -= 1
    guard uses == 0 else { return }
    // Paused again, as Lynx had it, unless the person opened the app
    // meanwhile.
    if UIApplication.shared.applicationState == .background {
      resumed?.onEnterBackground()
    }
    resumed = nil
  }
}
