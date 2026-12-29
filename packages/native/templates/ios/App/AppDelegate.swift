import Lynx
import SDWebImage
import SDWebImageWebPCoder
import UIKit

/// Starts the Lynx engine once per process, before any LynxView exists.
///
/// Lynx's global config carries the template provider that LynxView falls back
/// to; the per-view fetchers in LynxViewController handle everything else.
@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    // Lynx's frameworks are built for release, where Lynx logs at INFO: a
    // line for every touch move, hit test, flush, layout, event listener and
    // main-thread module call, each written with a synchronous NSLog on the
    // thread that logged it. Mostly that's the engine thread, where Angular,
    // layout and Lynx's animator share each frame, and during a touch the
    // UI thread. A release app keeps Lynx's warnings and errors, which carry
    // the app's JavaScript errors; the Debug configuration that
    // `ng serve --platform ios` builds keeps every line for debugging.
    // First, so the lines Lynx logs while it starts are left out too.
    #if !DEBUG
      SetMinimumLoggingLevel(.warning)
    #endif
    // Before Lynx starts, so its first lookups find them.
    AngularLynxPlugins.registerServices()
    XElementRegistry.register()
    // angular-lynx:notifications
    // Before launching ends, since iOS hands a tap on a notification that
    // launched the app only to a delegate set by then (NotificationsModule).
    // Only an app whose angular.json sets permissions.notifications has
    // these lines.
    NotificationTapCenter.shared.install()
    // /angular-lynx:notifications
    // angular-lynx:background-refresh
    // Before launching ends, as iOS requires: a refresh may be why the app
    // launches (BackgroundRefreshModule). Only an app whose angular.json sets
    // backgroundRefresh has these lines.
    BackgroundRefresh.shared.register()
    // /angular-lynx:background-refresh
    // angular-lynx:synced-storage
    // As the app launches, so it hears what iCloud changed meanwhile, also
    // that somebody else has signed in (SyncedStorageModule). Only an app
    // whose angular.json sets syncedStorage has these lines.
    SyncedStorage.shared.start()
    // /angular-lynx:synced-storage
    // angular-lynx:watch-app
    // Before launching ends: what the watch sent may be why the app launches
    // (WatchAppModule). Only an app whose angular.json sets watchApp has these
    // lines.
    WatchApp.shared.start()
    // /angular-lynx:watch-app
    // Before any LynxView, so its first transition already asks for 120 fps.
    AnimationFrameRate.install()
    let config = LynxConfig(provider: BundleResourceFetcher.shared)
    LynxEnv.sharedInstance().prepareConfig(config)
    // Before any LynxView, so the first screen is drawn in the app's own fonts.
    BundledFonts.register(from: BundleResourceFetcher.root)
    // LynxService's image service decodes through SDWebImage, which only
    // understands WebP once the coder is registered. rspeedy emits WebP for
    // some image imports.
    SDImageCodersManager.shared.addCoder(SDImageWebPCoder.shared)
    return true
  }

  // angular-lynx:push-notifications
  // The device token APNs gave the app, or why it couldn't, once
  // PushModule has called registerForRemoteNotifications(). iOS hands them
  // only to the app's delegate. Only an app whose angular.json sets
  // pushNotifications has these lines and the module.
  func application(
    _ application: UIApplication,
    didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
  ) {
    PushCenter.shared.registered(deviceToken)
  }

  func application(
    _ application: UIApplication,
    didFailToRegisterForRemoteNotificationsWithError error: Error
  ) {
    PushCenter.shared.failed(error)
  }

  // A push without an alert (content-available) while the app is in front.
  // One with an alert comes to NotificationTapCenter instead. Without the
  // remote-notification background mode, iOS doesn't wake the app for one
  // in the background.
  func application(
    _ application: UIApplication,
    didReceiveRemoteNotification userInfo: [AnyHashable: Any],
    fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    PushCenter.shared.received(userInfo)
    completionHandler(.newData)
  }
  // /angular-lynx:push-notifications

  // Lynx leaves it to the host app to report memory pressure. Critical
  // pressure runs a full collection of each LynxView's main-thread
  // JavaScript heap and empties Lynx's text layout cache.
  func applicationDidReceiveMemoryWarning(_ application: UIApplication) {
    LynxEnv.sharedInstance().trimMemory(.critical)
  }

  // Apps built with the iOS 27 SDK must use the scene lifecycle.
  func application(
    _ application: UIApplication,
    configurationForConnecting connectingSceneSession: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    let configuration = UISceneConfiguration(
      name: "Default", sessionRole: connectingSceneSession.role)
    configuration.delegateClass = SceneDelegate.self
    return configuration
  }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene, willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene else { return }
    // A link that started the app: one with one of the app's schemes, or a
    // Universal Link (an https link to one of angular.json's appLinkDomains),
    // which comes as a web browsing activity. It comes only here, not to
    // scene(_:openURLContexts:) or scene(_:continue:) too, and before the
    // LynxView exists, so it goes out with the first global props
    // (LinkCenter).
    // The Share Extension's link isn't one: the share waits in the App Group,
    // and the runtime's LynxShareTarget takes it as it starts.
    // angular-lynx:route-taps
    // Nor is a widget's or a Live Activity's: its route goes to the router
    // alone.
    ShortcutCenter.shared.initialRoute =
      connectionOptions.urlContexts.lazy.compactMap { WidgetLink.route(of: $0.url) }.first
    // /angular-lynx:route-taps
    LinkCenter.shared.initialURL =
      (connectionOptions.urlContexts.lazy.map(\.url).first { !Self.isShellLink($0) }
      ?? connectionOptions.userActivities.lazy.compactMap(Self.universalLink).first)?
      .absoluteString
    // A ShellWindow, so a drag that moves the app's content asks for 120
    // fps, as an animation does (TouchFrameRate in AnimationFrameRate.swift).
    let window = ShellWindow(windowScene: windowScene)
    let controller = LynxViewController()
    window.rootViewController = controller
    window.makeKeyAndVisible()
    self.window = window
    // The phone switching between light and dark while the app is open.
    // Heard from the scene rather than the controller, whose traits follow
    // the app's own choice while it has one (LynxViewController's
    // applyColorScheme), so they don't change with the phone's then.
    // Before iOS 17, windowScene(_:didUpdate:...) below does.
    if #available(iOS 17.0, *) {
      windowScene.registerForTraitChanges([UITraitUserInterfaceStyle.self]) {
        [weak controller] (_: UIWindowScene, _: UITraitCollection) in
        controller?.phoneAppearanceDidChange()
      }
    }
  }

  @available(iOS, deprecated: 17.0, message: "registerForTraitChanges in scene(_:willConnectTo:options:) replaces it")
  func windowScene(
    _ windowScene: UIWindowScene, didUpdate previousCoordinateSpace: UICoordinateSpace,
    interfaceOrientation previousInterfaceOrientation: UIInterfaceOrientation,
    traitCollection previousTraitCollection: UITraitCollection
  ) {
    if #unavailable(iOS 17.0),
      windowScene.traitCollection.hasDifferentColorAppearance(comparedTo: previousTraitCollection)
    {
      (window?.rootViewController as? LynxViewController)?.phoneAppearanceDidChange()
    }
  }

  // A link with one of the app's schemes while the app is open, in front or
  // in the background: the runtime's LynxLinking takes it, and the router
  // navigates to it, unless a module claims it first (Google's Device Policy
  // app returning to a sign-in).
  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    for context in URLContexts {
      // angular-lynx:route-taps
      if WidgetLink.isOne(context.url) {
        if let route = WidgetLink.route(of: context.url) {
          ShortcutCenter.shared.open(route: route)
        }
        continue
      }
      // /angular-lynx:route-taps
      if Self.isShareLink(context.url) {
        Self.shareArrived()
      } else if !Self.urlHandlers.contains(where: { $0.handleOpenURL(context.url) }) {
        LinkCenter.shared.open(context.url)
      }
    }
  }

  /// The modules that take some of the app's links before LynxLinking does,
  /// looked up by name because the generator deletes a module the app
  /// doesn't use: GoogleSignInModule, only in an app with angular.json's
  /// googleSignIn, resumes a sign-in that Google's Device Policy app sends
  /// back to (GoogleSignIn's `handle(_:)`).
  private static let urlHandlers: [AngularLynxURLHandler.Type] =
    ["AngularLynxGoogleSignInModule"].compactMap {
      NSClassFromString($0) as? AngularLynxURLHandler.Type
    }

  // The Share Extension may not have managed to open the app, which then
  // comes to the front later, by hand: whatever was shared meanwhile is
  // waiting.
  func sceneWillEnterForeground(_ scene: UIScene) {
    if Self.shareScheme != nil {
      Self.shareArrived()
    }
  }

  /// The scheme the app's Share Extension opens it with once it has left a
  /// share in the App Group (Info.plist's `AngularLynxShareScheme`, which
  /// only an app with angular.json's `shareTarget` has).
  private static let shareScheme =
    (Bundle.main.object(forInfoDictionaryKey: "AngularLynxShareScheme") as? String)?.lowercased()

  private static func isShareLink(_ url: URL) -> Bool {
    shareScheme != nil && url.scheme?.lowercased() == shareScheme
  }

  /// A link from one of the app's own extensions, which isn't a link the app
  /// opens: LynxLinking and the router's deep links don't hear of it.
  private static func isShellLink(_ url: URL) -> Bool {
    // angular-lynx:route-taps
    if WidgetLink.isOne(url) { return true }
    // /angular-lynx:route-taps
    return isShareLink(url)
  }

  /// Tells the runtime's LynxShareTarget a share is waiting: it takes it
  /// from ShareTargetModule. Before the LynxView exists there's nobody to
  /// tell, and the runtime takes the waiting shares as it starts anyway.
  private static func shareArrived() {
    LinkCenter.shared.lynxView?.sendGlobalEvent("angularLynxShare", withParams: [])
  }

  // A Universal Link while the app is open: the same as a link with one of
  // its schemes.
  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    if let url = Self.universalLink(userActivity) {
      LinkCenter.shared.open(url)
    }
  }

  /// The https link a Universal Link's activity carries. iOS hands the app
  /// one for a link to a domain in its Associated Domains entitlement, once
  /// that domain's apple-app-site-association names the app.
  private static func universalLink(_ activity: NSUserActivity) -> URL? {
    activity.activityType == NSUserActivityTypeBrowsingWeb ? activity.webpageURL : nil
  }

  // Out of sight, a collection's pause can't show, and the memory it frees
  // makes the app less likely to be ended while it's in the background.
  func sceneDidEnterBackground(_ scene: UIScene) {
    LynxEnv.sharedInstance().trimMemory(.moderate)
  }
}

/// A module that takes the app's links it knows before LynxLinking does.
/// `handleOpenURL` answers whether it took the link, which then goes no
/// further.
protocol AngularLynxURLHandler {
  static func handleOpenURL(_ url: URL) -> Bool
}
