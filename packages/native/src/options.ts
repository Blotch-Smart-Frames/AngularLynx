import {
  HEALTH_CONNECT_PERMISSIONS,
  type HealthData,
  PERMISSION_MAP,
} from './permissions.ts';

/**
 * The app identity and native settings a project declares in angular.json, as
 * options of the `@blotch/angular-lynx-build:application` builder.
 *
 * The options are flat on purpose. Angular merges a `configurations` entry
 * into the base options one key deep, so a nested `app: { id }` override in a
 * "staging" configuration would drop every other `app` field. With flat keys,
 * `"staging": { "appId": "com.example.app.staging" }` changes only the ID.
 * The `ios` and `android` objects are still replaced as a whole when a
 * configuration sets them.
 */
export type NativeAppOptions = {
  /** The name under the icon. Defaults to the project name. */
  readonly appName?: string;
  /** iOS bundle ID and Android applicationId, e.g. `com.example.myapp`. */
  readonly appId?: string;
  /** The user-facing version (CFBundleShortVersionString / versionName). */
  readonly version?: string;
  /** The store build number (CFBundleVersion / versionCode). */
  readonly buildNumber?: number;
  readonly orientation?: Orientation;
  /**
   * Whether the page fills the screen, under the status bar and the home
   * indicator, with CSS `env(safe-area-inset-*)` carrying the insets, as
   * Safari does for a page with `viewport-fit=cover`. Defaults to true; false
   * lays the page out inside the safe area, with `env()` at 0.
   */
  readonly edgeToEdge?: boolean;
  /**
   * Whether the app's text follows the phone's text size: iOS's Dynamic Type
   * and Android's font size. The page's root font size grows by the user's
   * scale, so every size in `rem` grows with it (a size in `px` doesn't), and
   * `LynxAccessibilitySettings.textScale()` reads it. On by default; `false`
   * keeps the text at its default size, and `{ "max": 1.6 }` stops it
   * growing past 1.6 times that, for a layout that can't take more.
   */
  readonly textScaling?: boolean | TextScaling;
  /** Each permission the app uses, with the reason shown to the user. */
  readonly permissions?: PermissionOptions;
  /**
   * Whether the app lets the person pick documents and save files with the
   * runtime's `LynxFilePicker`: `UIDocumentPickerViewController` on iOS, and
   * the system's document picker and save screen on Android. Neither needs a
   * permission. Off by default, which leaves the native module out of both
   * apps.
   */
  readonly filePicker?: boolean;
  /**
   * Whether the iOS Files app lists the app's Documents folder, under On My
   * iPhone (Info.plist's `UIFileSharingEnabled` and
   * `LSSupportsOpeningDocumentsInPlace`), so the person can save a file
   * there with `LynxFilePicker.save()` and pick it again later. Off by
   * default. Android has no equivalent: its document picker already shows
   * Downloads.
   */
  readonly fileSharing?: boolean;
  /**
   * Whether the app's `WebSocket` handshakes carry the cookies the app has
   * for the socket's host, the ones its `fetch()` stored, as a browser's
   * do: from `HTTPCookieStorage` on iOS, and the shell's cookie store on
   * Android, where a handshake also stores a `Set-Cookie` it's answered
   * with. On by default; `false` leaves them out, for an app that sends its
   * credentials itself, such as a token in the socket's first message (not
   * a long-lived one in the URL, which servers log).
   */
  readonly webSocketCookies?: boolean;
  /**
   * Whether the app asks for a rating in the app with the runtime's
   * `LynxStoreReview`: StoreKit's review prompt on iOS, and Google Play's
   * In-App Review API on Android. Off by default, which leaves the native
   * module out of both apps, and Play's review library out of the Android
   * one.
   */
  readonly storeReview?: boolean;
  /**
   * Whether the app adds events to the person's calendar with the runtime's
   * `LynxCalendar`, through the system's own event editor: EventKitUI's on
   * iOS 17 and later, and the calendar app's on Android. Neither needs a
   * calendar permission. Off by default, which leaves the native module out
   * of both apps.
   *
   * With `permissions.calendar` too, the app can also read the person's
   * events and save events without the editor (`LynxCalendar.events()` and
   * `saveEvent()`), and with `permissions.calendarWriteOnly`, only save
   * them.
   */
  readonly calendar?: boolean;
  /**
   * Whether the app offers passes for the phone's wallet with the runtime's
   * `LynxWalletPasses` and `<add-to-wallet-button>`: Apple Wallet's through
   * PassKit on iOS, and Google Wallet's through Google Play services on
   * Android. Off by default, which leaves the native module and button out
   * of both apps, and Google's libraries out of the Android one. Neither
   * platform needs a permission or an entitlement for it.
   */
  readonly walletPasses?: boolean;
  /**
   * How the app's notifications look and are sorted (see
   * {@link NotificationsOptions}), for an app that posts them with the
   * runtime's `LynxNotifications`, which `permissions.notifications` turns
   * on.
   */
  readonly notifications?: NotificationsOptions;
  /**
   * Whether the app receives push notifications with the runtime's
   * `LynxPushNotifications`: Apple's Push Notification service (APNs) on iOS,
   * and Firebase Cloud Messaging (FCM) on Android. `true`, or an object
   * that sets each platform (see {@link PushNotificationsOptions}). Needs
   * `permissions.notifications`, whose prompt it asks with and whose taps
   * it routes.
   *
   * Off by default, which leaves the push module, the `aps-environment`
   * entitlement and Firebase out of both apps. That matters on iOS: App
   * Store Connect warns about an app whose code registers for remote
   * notifications without the entitlement (ITMS-90078), and a free Personal
   * Team can't sign it.
   */
  readonly pushNotifications?: boolean | PushNotificationsOptions;
  /**
   * Whether the app offers Sign in with Apple's native sheet with the
   * runtime's `LynxAppleSignIn` (`ASAuthorizationAppleIDProvider`). iOS only:
   * Android has no native sheet, and signs in with Apple's web flow through
   * `LynxWebAuthSession`. Off by default, which leaves the native module and
   * the `com.apple.developer.applesignin` entitlement out of the app: a free
   * Personal Team can't sign that entitlement.
   */
  readonly signInWithApple?: boolean;
  /**
   * Turns on native Sign in with Google with the runtime's
   * `LynxGoogleSignIn`: Google's GoogleSignIn SDK on iOS, and Credential
   * Manager's Sign in with Google on Android. Names the OAuth clients the app
   * signs in with (see {@link GoogleSignInOptions}).
   *
   * Off by default, which leaves the sign-in module, Google's SDK and its
   * Swift packages out of the iOS app, and Credential Manager and Google's
   * ID library out of the Android one.
   */
  readonly googleSignIn?: GoogleSignInOptions | false;
  /**
   * Whether the app shows maps with the runtime's `<map-view>`: Apple's
   * (MapKit) on iOS, which needs nothing else, and Google's (the Maps SDK for
   * Android) on Android, which needs an API key: `true` for iOS alone, or an
   * object that has the key or names it (see {@link MapOptions}).
   *
   * Off by default, which leaves the map element out of both apps, and
   * Google's Maps library and the key out of the Android one. Google Pay's
   * library asks for the Maps library too, so an app with `pay` has it still.
   */
  readonly map?: boolean | MapOptions;
  /**
   * Whether the app sells digital goods and subscriptions with the
   * runtime's `LynxPurchases`: StoreKit 2 on iOS, and Google Play's Billing
   * Library on Android. `true`, or an object (see
   * {@link InAppPurchasesOptions}) that names a StoreKit configuration file
   * for testing on iOS without App Store Connect.
   *
   * Off by default, which leaves the purchases module out of both apps, and
   * Play's Billing Library, with the BILLING permission it declares, out of
   * the Android one: Play asks an app that declares it to sell through
   * Play.
   */
  readonly inAppPurchases?: boolean | InAppPurchasesOptions;
  /**
   * Turns on paying for physical goods and services with the runtime's
   * `LynxPay` and `<pay-button>`: Apple Pay on iOS, and Google Pay on
   * Android. Says who is paid, and how each wallet encrypts the card for
   * the provider that charges it (see {@link PayOptions}).
   *
   * Off by default, which leaves the native module and button out of both
   * apps, the `com.apple.developer.in-app-payments` entitlement out of the
   * iOS one, and Google Pay's library out of the Android one.
   */
  readonly pay?: PayOptions | false;
  /**
   * Turns on the phone's game service with the runtime's `LynxGames`: Game
   * Center on iOS, and Play Games Services on Android. An object of the app's
   * achievements and leaderboards, and what Android needs to know the game by
   * (see {@link GamesOptions}). `true` is enough to sign in on iOS alone.
   *
   * Off by default, which leaves the games module out of both apps, the
   * `com.apple.developer.game-center` entitlement out of the iOS one (a free
   * Personal Team can't sign it), and Google's games library out of the
   * Android one, which would sign the person in as the app starts.
   */
  readonly games?: boolean | GamesOptions;
  /**
   * Puts the app in other apps' share sheets for the types it lists, e.g.
   * `{ "mimeTypes": ["text/plain", "text/uri-list", "image/*"] }`, so the
   * runtime's `LynxShareTarget` receives what the person shares to it: an
   * `ACTION_SEND` intent filter on Android, and a Share Extension on iOS,
   * which hands the share to the app through an App Group. Off by default,
   * which leaves the native module, the extension and the App Groups
   * entitlement out of both apps: a free Personal Team can't sign App
   * Groups.
   */
  readonly shareTarget?: ShareTargetOptions | false;
  /**
   * Whether the app reads the phone's Wi-Fi network and joins others with
   * the runtime's `LynxWifi` (see {@link WifiOptions}). Off by default, which
   * leaves the native module, its entitlements and its manifest permissions
   * out of both apps.
   */
  readonly wifi?: WifiOptions;
  /**
   * Whether the app reads the phone's motion sensors and compass, and hears
   * it shaken, with the runtime's `LynxMotion`: Core Motion and
   * `CLLocationManager`'s heading on iOS, and `SensorManager` on Android.
   * None of them needs a permission. Off by default, which leaves the native
   * module out of both apps. With `permissions.motion` too, `LynxMotion`
   * also counts steps.
   */
  readonly motion?: boolean;
  /**
   * Whether `LynxAudioPlayer` plays on with the app in the background and the
   * phone locked: iOS's `audio` background mode (Info.plist's
   * `UIBackgroundModes`), and on Android a Media3 `MediaSessionService` of
   * the `mediaPlayback` foreground service type, with `FOREGROUND_SERVICE`,
   * `FOREGROUND_SERVICE_MEDIA_PLAYBACK` and `WAKE_LOCK`, whose notification
   * holds the controls. Off by default: the player still plays while the
   * app is on the screen, and pauses when it leaves. App Review rejects an
   * app with the `audio` mode that plays nothing in the background
   * (guideline 2.5.4), and Google Play asks what the foreground service is
   * for, so it's only for an app that's listened to with the screen off.
   */
  readonly backgroundAudio?: boolean;
  /**
   * Whether `LynxGeolocation.watchPosition({ background: true })` goes on
   * finding the phone with the app in the background and the phone locked,
   * as a run or a delivery is followed: iOS's `location` background mode
   * (Info.plist's `UIBackgroundModes`), and on Android a foreground service
   * of the `location` type, with `FOREGROUND_SERVICE` and
   * `FOREGROUND_SERVICE_LOCATION`, whose notification shows while the watch
   * runs. Needs `permissions.location`, and only the "while using the app"
   * permission it asks for: a watch the app starts on the screen carries on
   * when it leaves. Off by default. App Review rejects an app with the
   * `location` mode that has no use for it (guideline 2.5.4), and Google
   * Play asks what the foreground service is for.
   */
  readonly backgroundLocation?: boolean;
  /**
   * Whether `LynxAudioRecorder` goes on recording with the app in the
   * background and the phone locked, as a meeting or a long voice memo is
   * recorded: iOS's `audio` background mode (Info.plist's
   * `UIBackgroundModes`), and on Android a foreground service of the
   * `microphone` type, with `FOREGROUND_SERVICE` and
   * `FOREGROUND_SERVICE_MICROPHONE`, whose notification shows while it
   * records. Needs `permissions.microphone`. Off by default, which pauses a
   * recording as the app leaves the screen. App Review rejects an app with
   * the `audio` mode that has no use for it (guideline 2.5.4), and Google
   * Play asks what the foreground service is for.
   */
  readonly backgroundRecording?: boolean;
  /**
   * Whether the phone may run the app now and then while nobody has it open,
   * for the function the runtime's `provideBackgroundRefresh()` gives, once
   * `LynxBackgroundRefresh.start()` has turned it on: iOS's `fetch`
   * background mode (Info.plist's `UIBackgroundModes`) with a
   * `BGAppRefreshTask`, and on Android a `JobScheduler` job with
   * `RECEIVE_BOOT_COMPLETED`, which keeps it after a restart. The person
   * sees no prompt. Off by default, which leaves the native code out of both
   * apps.
   */
  readonly backgroundRefresh?: boolean;
  /**
   * Whether the app keeps values that follow the person to their other
   * phones, with the runtime's `LynxSyncedStorage`: in iCloud's key-value
   * store on iOS, with its entitlement
   * (`com.apple.developer.ubiquity-kvstore-identifier`), which takes a paid
   * Apple team, and on Android in the app's own folder in the person's
   * Google Drive, with Google's authorization library. Google finds the app
   * by an Android OAuth client in the developer's Google Cloud project. Off
   * by default, which leaves the native code out of both apps.
   */
  readonly syncedStorage?: boolean;
  /**
   * Whether the app talks to its own watch app with the runtime's
   * `LynxWatchApp`: through WatchConnectivity on iOS, and through the Wear OS
   * Data Layer on Android, with Google's library, which asks for no
   * permission. The watch app is the developer's own, in Swift or Kotlin:
   * {@link WatchAppOptions} builds it with the phone app, and `true` leaves
   * building it to the developer. Off by default, which leaves the native code
   * out of both apps.
   *
   * Not `watch`, which is the builder's own option for building again as
   * files change.
   */
  readonly watchApp?: boolean | WatchAppOptions;
  /**
   * Whether the iOS app reads the weather with Apple's WeatherKit framework,
   * for the runtime's `LynxWeather`: its module, and the
   * `com.apple.developer.weatherkit` entitlement, for which WeatherKit has to
   * be turned on for the App ID, in a paid Apple Developer account. Off by
   * default, which leaves both out. The Android app has no native code for it
   * either way: it asks Apple's web API, with the token the app gives
   * `provideWeatherToken()`.
   */
  readonly weather?: boolean;
  /** Custom URL schemes that open the app, e.g. `["myapp"]`. */
  readonly deepLinkSchemes?: readonly string[];
  /**
   * The app's own websites, whose https links open the app rather than the
   * browser, e.g. `["example.com", "*.example.com"]`: Universal Links on iOS
   * (the Associated Domains entitlement) and App Links on Android (a
   * verified intent filter). Each site has to serve the file that names the
   * app, which the build writes beside the app (see `writeSiteFiles`).
   */
  readonly appLinkDomains?: readonly string[];
  /**
   * The app's own websites whose saved sign-ins the app shares, e.g.
   * `["example.com"]`: the password manager can offer the site's saved
   * passwords in the app, and one saved in the app on the site. On iOS a
   * `webcredentials:` Associated Domain, which iOS also needs before it
   * saves a sign-in made in the app; on Android the manifest's
   * `asset_statements`, granting each site `get_login_creds`. Each site has
   * to serve the file that names the app,
   * which the build writes beside the app (see `writeSiteFiles`). Host names
   * only, no `*.`: Android doesn't share a site's sign-ins with its
   * subdomains.
   */
  readonly webCredentialDomains?: readonly string[];
  /**
   * Other apps' URL schemes `LynxLinking.canOpenURL()` can ask about, e.g.
   * `["whatsapp", "instagram"]`. iOS answers only for the schemes in
   * Info.plist's LSApplicationQueriesSchemes, and Android 11 and later only
   * for the apps the manifest's `<queries>` asks about. `http`, `https`,
   * `mailto`, `tel` and `sms` are always there.
   */
  readonly canOpenURLSchemes?: readonly string[];
  /**
   * The internet domains the app connects to that track the person, e.g.
   * `["ads.example.com"]`, for an app with `permissions.tracking`. The iOS
   * app's privacy manifest then declares that it tracks (`NSPrivacyTracking`)
   * and lists them (`NSPrivacyTrackingDomains`), which Apple requires
   * together. On iOS 17 and later, every request to a listed domain fails
   * until the person allows tracking. Without it, the manifest declares no
   * tracking, even with `permissions.tracking`. Android has nothing like it.
   */
  readonly trackingDomains?: readonly string[];
  /**
   * Things the app does that the phone offers outside it (see
   * {@link AppShortcut}): on iOS through Siri, Spotlight and the Shortcuts
   * app, and on Android in the menu a long press on the app's icon opens.
   * The app hears each one through the runtime's `LynxShortcuts`.
   */
  readonly shortcuts?: readonly AppShortcut[];
  /**
   * The app's Home Screen widgets (see {@link WidgetOptions}), which it fills
   * with the runtime's `LynxWidgets`: WidgetKit widgets on iOS, in an app
   * extension the build adds, and app widgets on Android. Neither phone runs
   * the app's code in a widget, so a widget shows what the app last gave it.
   *
   * Without any, neither app has the extension, the receivers or the module.
   * On iOS the app and its extensions share an App Group, which a free
   * Personal Team can't sign.
   */
  readonly widgets?: readonly WidgetOptions[];
  /**
   * The kinds of live activity the app starts with the runtime's
   * `LynxLiveActivities` (see {@link LiveActivityOptions}): Live Activities on
   * iOS 16.2 and later, in an app extension the build adds, and Live Updates
   * on Android 16, which are ordinary notifications before it. On Android they
   * need `permissions.notifications`.
   *
   * Without any, neither app has the extension, the receiver or the module.
   */
  readonly liveActivities?: readonly LiveActivityOptions[];
  /**
   * A 1024×1024 PNG without transparency, relative to the project root. iOS
   * uses it as it is. Android gets it resized for each screen density, round
   * for the launchers that want a round icon, and as an adaptive icon (see
   * {@link AndroidOptions.adaptiveIcon}).
   */
  readonly icon?: string;
  /**
   * What the phone shows from the tap on the app's icon until the app's
   * first screen is drawn (see {@link SplashOptions}).
   */
  readonly splash?: SplashOptions;
  /**
   * The app's native plugins: each a folder, relative to the project root, of
   * the Swift and Kotlin it adds to the generated projects, and the modules
   * and elements to register from them (see plugins.ts).
   */
  readonly nativePlugins?: readonly NativePluginOptions[];
  readonly ios?: IosOptions;
  readonly android?: AndroidOptions;
};

/**
 * angular.json's `watchApp` for an app whose watch app is built with it.
 */
export type WatchAppOptions = {
  /**
   * The watch app's folder, relative to the project root: `native/watch`. The
   * Apple Watch app's Swift is in its `ios` folder, and the Wear OS app's
   * Kotlin, manifest and resources are in its `android` folder.
   */
  readonly path: string;
  readonly android?: WatchAppAndroidOptions;
};

/** `watchApp`'s options for the Wear OS app. */
export type WatchAppAndroidOptions = {
  /**
   * The Wear OS app's version code. Google Play takes the two apps apart, and
   * a code only once, so it can't be one the phone app has had. The default is
   * `buildNumber` with 1,000,000,000 added.
   */
  readonly buildNumber?: number;
  /**
   * The Maven coordinates the Wear OS app needs besides Compose for Wear OS
   * and the Data Layer's library: `androidx.wear:wear-ongoing:1.1.0`.
   */
  readonly dependencies?: readonly string[];
};

/**
 * One of angular.json's `nativePlugins`: a folder of the app's own Swift and
 * Kotlin, and what each platform registers from it. In angular.json, beside
 * the app's other options, as Angular's `assets` and `fileReplacements` take
 * objects: the builder's schema checks it and editors complete it, and
 * `configurations` override it as they do any option.
 *
 * Each platform's keys are those of Lynx Autolink's `lynx.lib.json`
 * (`platforms.ios.sourceDir`, `platforms.android.packageName` and
 * `sourceDir`), so the same keys mean the same things, plus `modules` and
 * `elements`, which name the classes to register: Autolink finds them from
 * markers in the sources (`@LynxNativeModule`, `@LynxElement`), which Swift
 * can't carry. A plugin isn't an Autolink library, so it has no
 * `lynx.lib.json` of its own: its sources are compiled into the app, with no
 * `build.gradle` or podspec, which Lynx's Autolink tools require of a folder
 * with one. So on Android its Maven libraries are listed here too
 * (`dependencies`, `repositories`), and the app depends on them.
 */
export type NativePluginOptions = {
  /** The plugin's folder, relative to the project root: `native/greeter`. */
  readonly path: string;
  readonly ios?: NativePluginPlatform & {
    /**
     * The Swift packages the plugin's Swift uses, which the app's target
     * links: each a Git repository's https `url`, the one release `version`
     * the app builds with, and the libraries it links (`products`), as the
     * package's Package.swift names them.
     */
    readonly packages?: readonly {
      readonly url: string;
      readonly version: string;
      readonly products: readonly string[];
    }[];
    /**
     * The Lynx services the plugin adds, from the protocol Lynx looks each
     * up by, such as `LynxServiceTrailProtocol`, to the Swift class that
     * implements it. They're registered when the app starts, before Lynx
     * does anything; the image, log and HTTP services the app has from Lynx
     * can't be replaced.
     */
    readonly services?: Readonly<Record<string, string>>;
  };
  readonly android?: NativePluginPlatform & {
    /**
     * The Java package the plugin's classes are in, as Autolink's
     * `packageName`. A class named without one is in this package.
     */
    readonly packageName?: string;
    /**
     * The plugin's Android resources (`values/`, `values-night/`,
     * `drawable/`, `font/`, …), relative to the plugin's folder, as a
     * module's `src/main/res` is laid out. Defaults to `res` in the source
     * folder when that folder is there. Autolink has no key for it: an
     * Autolink library is a Gradle module with resources of its own.
     */
    readonly resDir?: string;
    /**
     * The Maven libraries the plugin's sources use, which the app depends
     * on, as Gradle's `group:artifact:version` at one version:
     * `com.squareup.retrofit2:retrofit:2.11.0`. When a plugin brings any, the shell's
     * own Lynx, Fresco, OkHttp, SoLoader and Media3 stay at their versions,
     * and a library that needs another fails the build.
     */
    readonly dependencies?: readonly string[];
    /**
     * The Maven repositories, as https URLs, the dependencies come from when
     * Google's and Maven Central, which the shell has, don't have them:
     * `https://maven.example.com/releases`.
     */
    readonly repositories?: readonly string[];
    /**
     * The Lynx services the plugin adds, from the interface Lynx looks each
     * up by (a name in `com.lynx.tasm.service`, such as `ILynxTrailService`,
     * or a fully qualified one) to the class that implements it: a Kotlin
     * `object` or a class with a no-argument constructor, fully qualified or
     * in `packageName`. They're registered when the app starts, after the
     * shell's own image, log and HTTP services, which a plugin can't
     * replace.
     */
    readonly services?: Readonly<Record<string, string>>;
  };
};

/** One platform's half of a native plugin. */
export type NativePluginPlatform = {
  /**
   * The folder of source files, relative to the plugin's folder, copied into
   * the generated project: Swift on iOS, Kotlin and Java on Android. Defaults
   * to `ios` or `android`, as Autolink's does, when that folder is there.
   */
  readonly sourceDir?: string;
  /**
   * Each native module, as the name the app's code calls it by
   * (`getNativeModule('<name>')`) to its class.
   */
  readonly modules?: Readonly<Record<string, string>>;
  /**
   * Each native element, as the tag templates use (with a hyphen, as a
   * custom element's) to its `LynxUI` class.
   */
  readonly elements?: Readonly<Record<string, string>>;
};

/**
 * The launch screen: an image centered on a color, from the tap on the app's
 * icon until the app hides it (the runtime's `provideSplashScreen()`), or
 * until Angular first draws, without that.
 *
 * iOS shows it as the launch screen (`UILaunchScreen`), and the shell keeps a
 * copy of it over the app until then. Android shows it as the splash screen,
 * through AndroidX's `core-splashscreen`, which gives Android 7 to 11 the
 * same splash as 12 and later.
 */
export type SplashOptions = {
  /**
   * A PNG with transparency, relative to the project root, drawn centered.
   * Without one, iOS shows the color alone, and Android the launcher icon,
   * as Android 12 does by default.
   */
  readonly image?: string;
  /**
   * The image's width on screen, in points and dp; its height follows from
   * its shape. Needed with `image`. Give the PNG at least three times this
   * many pixels across, for the sharpest iPhones.
   *
   * Android shows a splash image inside a circle 192 dp across, so an image
   * whose corners reach past it is drawn smaller there, with a build warning.
   */
  readonly imageWidth?: number;
  /**
   * The color behind the image, which the shells also paint behind the app
   * (`#RRGGBB` or `#RGB`). Defaults to white, and on Android, to black in
   * dark mode.
   */
  readonly backgroundColor?: string;
  /** The image and the color in dark mode. Each defaults to the light one. */
  readonly dark?: {
    readonly image?: string;
    readonly backgroundColor?: string;
  };
};

/** The splash's image and color in one appearance, light or dark. */
export type SplashAppearance = {
  readonly image?: string;
  /** Undefined keeps the shell's own color. */
  readonly backgroundColor?: string;
};

/** {@link SplashOptions} checked, with the dark values filled in. */
export type ResolvedSplash = {
  /** Set when either appearance has an image. */
  readonly imageWidth?: number;
  readonly light: SplashAppearance;
  readonly dark: SplashAppearance;
};

export type Orientation = 'portrait' | 'landscape' | 'all';

/**
 * One thing the app does, which the person can ask for without opening the
 * app first.
 *
 * iOS makes it an App Shortcut (an App Intent the shell declares): Siri runs
 * it when it hears one of its `phrases`, and it's listed in Spotlight and in
 * the Shortcuts app, where it can go on the Action button or in an
 * automation. Android lists it in the menu a long press on the app's icon
 * opens. Either way the app comes to the front, the router goes to `route`
 * when there is one, and `LynxShortcuts` calls the handlers the app
 * registered for `id`.
 */
export type AppShortcut = {
  /**
   * What the app's code knows the shortcut by: `LynxShortcuts.on(id, …)`.
   * Letters, digits, hyphens and underscores, starting with a letter. Keep
   * it once the app is released: the shortcuts people saved are stored
   * under it.
   */
  readonly id: string;
  /** The name the phone lists it under, such as "Refresh". */
  readonly title: string;
  /**
   * What the person says to Siri. Each one names the app with `{appName}`,
   * which Siri requires: `"Refresh {appName}"`. Defaults to the title and the
   * app's name, `"<title> in {appName}"`. iOS only.
   */
  readonly phrases?: readonly string[];
  /**
   * The path the router navigates to when the shortcut runs, such as
   * `/photos`. Without one, the app stays where it is.
   */
  readonly route?: string;
  /**
   * The SF Symbol iOS draws beside it, such as `arrow.clockwise`. iOS only.
   */
  readonly symbol?: string;
};

/** An {@link AppShortcut} with its default phrase. */
export type ResolvedShortcut = {
  readonly id: string;
  readonly title: string;
  /** Each holds {@link APP_NAME_PLACEHOLDER} once or more. */
  readonly phrases: readonly string[];
  readonly route?: string;
  readonly symbol?: string;
};

/**
 * How large a widget is: `small` is a square, `medium` as tall and twice as
 * wide, and `large` as wide as that and twice as tall. On Android, 2 × 2,
 * 4 × 2 and 4 × 4 cells of the Home Screen, which are taller than wide.
 */
export type WidgetSize = 'small' | 'medium' | 'large';

/** The sizes, from the smallest. */
export const WIDGET_SIZES: readonly WidgetSize[] = ['small', 'medium', 'large'];

/** One of the app's Home Screen widgets. */
export type WidgetOptions = {
  /**
   * What the app's code knows the widget by: `LynxWidgets.show(id, …)`.
   * Letters, digits, hyphens and underscores, starting with a letter. Keep it
   * once the app is released: the phone keeps the widgets people have placed
   * under it.
   */
  readonly id: string;
  /**
   * The widget's name in the phone's list of widgets, such as "Today's walk",
   * and on the widget until the app fills it.
   */
  readonly name: string;
  /** What the phone's list of widgets says under the name. */
  readonly description?: string;
  /**
   * The sizes the person can choose. iOS lists each, and Android adds the
   * widget at the first and lets the person stretch it to the others.
   */
  readonly sizes: readonly WidgetSize[];
  /**
   * Whether the widget still shows what's in it while the phone is locked.
   * Off by default, since anyone holding the phone could read it.
   *
   * iOS hides a whole app extension or nothing, so the widgets with it and
   * those without are in an extension each. Changing it after a release
   * moves the widget to the other one, which can remove it from people's
   * Home Screens.
   */
  readonly showWhenLocked?: boolean;
};

/** A {@link WidgetOptions}, checked, with its default. */
export type ResolvedWidget = {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly sizes: readonly WidgetSize[];
  readonly showWhenLocked: boolean;
};

/** One of the app's kinds of live activity, such as a timer or a delivery. */
export type LiveActivityOptions = {
  /**
   * What the app's code starts it by: `LynxLiveActivities.start(kind, …)`.
   * Letters, digits, hyphens and underscores, starting with a letter.
   */
  readonly kind: string;
  /**
   * A folder of Swift that draws it on iOS, relative to the project root, with
   * a `<Kind>Activity` widget in it, such as `DeliveryActivity` for
   * `delivery`, and a `<Kind>Values.swift` when it shows `values`. Without
   * one, iOS shows a plain look with the app's icon. Android draws them all
   * itself.
   */
  readonly swift?: string;
  /**
   * The `id` of the one of `notifications.channels` it's in on Android, where
   * the person can turn it off by itself. The first by default.
   */
  readonly channel?: string;
};

/** A {@link LiveActivityOptions}, checked. */
export type ResolvedLiveActivity = {
  readonly kind: string;
  /** What Swift's types are named after: `order-status` is `OrderStatus`. */
  readonly name: string;
  readonly swift?: string;
  readonly channel?: string;
};

/** Where a shortcut's phrase names the app. */
export const APP_NAME_PLACEHOLDER = '{appName}';

export type Permission =
  | 'camera'
  | 'microphone'
  | 'location'
  | 'locationAlways'
  | 'photos'
  | 'savePhotos'
  | 'contacts'
  | 'calendar'
  | 'calendarWriteOnly'
  | 'reminders'
  | 'appleMusic'
  | 'nowPlaying'
  | 'health'
  | 'appleHome'
  | 'notifications'
  | 'localNetwork'
  | 'biometrics'
  | 'bluetooth'
  | 'tracking'
  | 'nfc'
  | 'motion'
  | 'stepHistory';

/**
 * A permission's reason, or its reason with `required`. Google Play and the
 * App Store offer an app to devices without the hardware its permissions
 * need, such as a tablet without a camera or an iPad without NFC, unless
 * the permission is `required`: then they hide the app from them. Only the
 * permissions that need hardware take it, and `motion`'s only changes Google
 * Play, since the App Store has no requirement for a step counter. The App
 * Store doesn't accept an update that adds a requirement.
 */
export type PermissionOption =
  | string
  | { readonly reason: string; readonly required?: boolean };

/**
 * `permissions.health` with what the app reads, which Android needs: Health
 * Connect has a permission for each kind of data, the app declares each one
 * in its manifest, and Google Play has it justify each one it declares. So
 * the app names them, rather than getting them all. iOS has one entitlement
 * for all of them, and its reason alone.
 */
export type HealthOptions = {
  /** Why the app reads the data: iOS's sheet shows it, and Android's screen. */
  readonly reason: string;
  /**
   * What the app reads on Android, by the names `LynxHealth` takes. Without
   * it, the Android app has no health module, and `LynxHealth` is
   * `unsupported` there. Android has no `activityRings`, `standTime` or
   * `timeInDaylight`, so those declare nothing. iOS doesn't need it.
   */
  readonly data?: readonly HealthData[];
  /**
   * Whether the Android app asks to read data from more than 30 days before
   * the person first allowed it to read any. Off by default, and a read that
   * starts earlier is then refused. iOS reads it without asking.
   */
  readonly history?: boolean;
  /**
   * Whether the Android app asks to read while it's in the background, as
   * `provideBackgroundRefresh()` does. Off by default. iOS reads there
   * without asking, while the phone is unlocked.
   */
  readonly background?: boolean;
};

/**
 * `permissions.photos` with more than its reason. The reason alone gives the
 * iPhone app `LynxPhotoAlbums`, and `android` gives it to the Android app
 * too. It's apart from the reason because of what it declares there: Google
 * Play reviews every app that asks to read the photos, and only takes one
 * whose main purpose needs them (its Photo and Video Permissions policy).
 */
export type PhotosOptions = Exclude<PermissionOption, string> & {
  readonly android?: boolean;
};

/**
 * `permissions.reminders` with where Android reads them from. Android has no
 * reminders of the system's own, as iOS has, so its app reads Google Tasks,
 * which takes Google's library and a Google Cloud project of the
 * developer's. An app turns that on by name, rather than getting it with the
 * reason it gives for iOS.
 */
export type RemindersOptions = {
  /** Why the app reads the reminders, which iOS shows as it asks. */
  readonly reason: string;
  /**
   * Whether the Android app reads the person's Google Tasks. Off by default,
   * and `LynxReminders` is `unsupported` on Android without it. iOS reads
   * Apple's Reminders either way.
   */
  readonly googleTasks?: boolean;
};

/**
 * {@link NativeAppOptions.permissions}: each permission's reason (see
 * {@link PermissionOption}), `photos` with whether Android reads them too
 * (see {@link PhotosOptions}), `health` with what the app reads (see
 * {@link HealthOptions}), `reminders` with where Android reads them from (see
 * {@link RemindersOptions}), and `preciseLocation`'s reasons for asking iOS
 * for the precise location once (`LynxGeolocation.requestPermission({
 * precise })`). That's one reason, or one for each purpose the app asks for
 * it, by a key of the app's choosing, since iOS shows the reason for the
 * moment the app asks.
 */
export type PermissionOptions = Partial<
  Record<
    Exclude<Permission, 'photos' | 'health' | 'reminders'>,
    PermissionOption
  >
> & {
  readonly photos?: string | PhotosOptions;
  readonly health?: string | HealthOptions;
  readonly reminders?: string | RemindersOptions;
  readonly preciseLocation?: string | Readonly<Record<string, string>>;
};

/**
 * The purpose key `preciseLocation`'s one reason is written under, which
 * `requestPermission({ precise: true })` asks with. GeolocationModule.swift
 * names it too.
 */
export const DEFAULT_PRECISE_LOCATION_PURPOSE = 'default';

/**
 * How the `.ipa` is signed, as Xcode's export methods name it:
 * `app-store-connect` for App Store Connect and TestFlight, and
 * `release-testing` (ad hoc) for the iPhones registered to the team, which
 * install it from Finder or Apple Configurator.
 */
export type IosExportMethod = 'app-store-connect' | 'release-testing';

export const IOS_EXPORT_METHODS: readonly IosExportMethod[] = [
  'app-store-connect',
  'release-testing',
];

export type IosOptions = {
  /**
   * iOS's own launch screen, over the shared `splash`: each value it sets
   * replaces the shared one, dark mode's too.
   */
  readonly splash?: SplashOptions;
  /**
   * The Apple Developer team that signs the app. On its own, it signs the
   * development builds `--run --device <iPhone>` installs, with the Apple ID
   * signed in to Xcode; a free Apple ID's Personal Team works for those.
   */
  readonly teamId?: string;
  /**
   * Builds an `.ipa` signed this way. Defaults to `app-store-connect` once
   * `signing` is set; without `signing`, the Apple ID signed in to Xcode
   * signs it.
   */
  readonly export?: IosExportMethod;
  /**
   * Headless signing with an App Store Connect API key. Each field names the
   * environment variable that holds the value, so no secret is ever written
   * to angular.json.
   */
  readonly signing?: {
    readonly keyIdEnv?: string;
    readonly issuerIdEnv?: string;
    readonly keyPathEnv?: string;
  };
};

export type AndroidOptions = {
  /**
   * Android's own splash screen, over the shared `splash`: each value it
   * sets replaces the shared one, dark mode's too. For Android's splash
   * conventions, such as the app's icon on its brand color, where iOS's
   * launch screen looks like the app's first screen.
   */
  readonly splash?: SplashOptions;
  /**
   * The upload key for Google Play. The `*Env` fields name environment
   * variables, so no secret is ever written to angular.json. A release
   * build signed with it holds only the ARM ABIs, which pass Play's 16 KB
   * page-size check; the Android shell template's README says why.
   */
  readonly signing?: {
    readonly storeFileEnv?: string;
    readonly storePasswordEnv?: string;
    readonly keyAlias?: string;
    readonly keyPasswordEnv?: string;
  };
  /**
   * The two layers of the adaptive icon Android 8 and later show. The
   * launcher masks it to its own shape and moves the layers apart as the
   * icon is touched. Without it, the adaptive icon is `icon` alone, as the
   * background layer, scaled so the masked shape shows all of it.
   */
  readonly adaptiveIcon?: AdaptiveIcon;
};

export type AdaptiveIcon = {
  /**
   * A 1024×1024 PNG with transparency, relative to the project root. The
   * launcher's mask crops its edges: keep what matters inside the middle 66
   * of its 108 dp, about 626 px of the 1024.
   */
  readonly foreground?: string;
  /** A color (`#RRGGBB` or `#RGB`), or a 1024×1024 PNG like `foreground`. */
  readonly background?: string;
};

/**
 * {@link NativeAppOptions.wifi}: which of `LynxWifi`'s parts the app uses.
 * Each adds an iOS capability, which a free Personal Team can't sign, so the
 * app asks only for the parts it calls.
 */
export type WifiOptions = {
  /**
   * `join()` and `leave()`: the Hotspot Configuration entitlement
   * (`NEHotspotConfigurationManager`) on iOS, and `CHANGE_WIFI_STATE` and
   * `CHANGE_NETWORK_STATE` on Android.
   */
  readonly join?: boolean;
  /**
   * `currentNetwork()`: the Access Wi-Fi Information entitlement
   * (`NEHotspotNetwork`) on iOS, and `ACCESS_WIFI_STATE` on Android. Both
   * platforms also need the person's location to give the network's name,
   * so it needs `permissions.location`, whose reason iOS shows.
   */
  readonly readCurrentNetwork?: boolean;
};

/** {@link NativeAppOptions.wifi} with its defaults applied. */
export type ResolvedWifi = {
  readonly join: boolean;
  readonly readCurrentNetwork: boolean;
};

/** {@link NativeAppOptions.textScaling} as an object. */
export type TextScaling = {
  /**
   * The largest scale the app's text takes, such as 1.6: at a larger text
   * size it stays 1.6 times its default size. At least 1. Without it, the
   * text follows the phone's largest sizes (about 3.1 on iOS, 2 on Android).
   */
  readonly max?: number;
};

/** {@link NativeAppOptions.textScaling} with its default applied. */
export type ResolvedTextScaling = {
  readonly enabled: boolean;
  /** The cap, or undefined for none. */
  readonly max?: number;
};

/** angular.json's `shareTarget`. */
export type ShareTargetOptions = {
  /**
   * The MIME types the app receives, such as `text/plain` for text,
   * `text/uri-list` for links, `image/*` for photos or `application/pdf`.
   */
  readonly mimeTypes: readonly string[];
};

/**
 * APNs' environment, which iOS's `aps-environment` entitlement names: the
 * sandbox for apps signed for development, and production for the App Store,
 * TestFlight and ad hoc builds. Xcode writes `production` into an archive it
 * exports for distribution whatever the file says, so `development` suits
 * both.
 */
export type ApnsEnvironment = 'development' | 'production';

/** angular.json's `pushNotifications` as an object. */
export type PushNotificationsOptions = {
  readonly ios?: {
    /** Defaults to `development`. */
    readonly environment?: ApnsEnvironment;
  };
  readonly android?: {
    /**
     * The `google-services.json` the Firebase console gives for the app's
     * Android package, relative to the project root. Defaults to
     * `google-services.json` at the root. Only Android builds read it, so an
     * app built for iOS alone needs none.
     */
    readonly googleServicesFile?: string;
  };
};

/** {@link PushNotificationsOptions}, checked, with its defaults. */
export type ResolvedPushNotifications = {
  readonly ios: { readonly environment: ApnsEnvironment };
  readonly android: { readonly googleServicesFile: string };
};

/** Where Android looks for Firebase's file when angular.json names none. */
export const DEFAULT_GOOGLE_SERVICES_FILE = 'google-services.json';

const APNS_ENVIRONMENTS: readonly ApnsEnvironment[] = [
  'development',
  'production',
];

/**
 * angular.json's `map`: where the Android app's Google Maps API key is. One of
 * the two, and only an Android build reads it.
 *
 * Google wants a billing account on the key's project (its usage and billing
 * page says what it charges for), and the key is in the `.apk`, where anyone
 * can read it. Restrict it to the app (its package name and signing
 * certificate) and to the Maps SDK for Android, or others can spend with it.
 */
export type MapOptions = {
  readonly androidApiKey?: string;
  /** The environment variable that has it, to keep it out of the repository. */
  readonly androidApiKeyEnv?: string;
};

/** angular.json's `googleSignIn`: the Google Cloud OAuth clients. */
export type GoogleSignInOptions = {
  /**
   * The ID of the project's Web application OAuth client
   * (`….apps.googleusercontent.com`). The ID token is issued for it on both
   * platforms (it's the token's `aud`), so the app's server checks tokens
   * against this one ID. Credential Manager needs it to sign in at all.
   */
  readonly webClientId?: string;
  /**
   * The ID of the project's iOS OAuth client, made for the app's bundle ID
   * (`appId`). Only iOS builds need it: the iOS app signs in as this client,
   * and opens Google's page with its reversed ID as a URL scheme.
   */
  readonly iosClientId?: string;
};

/** {@link GoogleSignInOptions}, checked. */
export type ResolvedGoogleSignIn = {
  readonly webClientId: string;
  /** Checked when the iOS project is generated, which is the only one to need it. */
  readonly iosClientId?: string;
};

/** angular.json's `inAppPurchases` as an object. */
export type InAppPurchasesOptions = {
  /**
   * A StoreKit configuration file (`.storekit`), relative to the project
   * root, which Xcode makes in File > New > File > StoreKit Configuration
   * File. The iOS project's scheme runs with it, so the app sells its
   * products, at its prices, without App Store Connect, when it's run from
   * Xcode (or once Xcode has run it on that simulator). Builds for the App
   * Store ignore it.
   */
  readonly storeKitConfig?: string;
};

/** {@link InAppPurchasesOptions}, checked. */
export type ResolvedInAppPurchases = {
  readonly storeKitConfig?: string;
};

/**
 * The card networks both Apple Pay and Google Pay take, by the names
 * angular.json and `LynxPay` use.
 */
export const PAY_NETWORKS = [
  'amex',
  'discover',
  'interac',
  'jcb',
  'mastercard',
  'visa',
] as const;

/** One of {@link PAY_NETWORKS}. */
export type PayNetwork = (typeof PAY_NETWORKS)[number];

/** The networks an app takes unless it says: the ones every provider does. */
const DEFAULT_PAY_NETWORKS: readonly PayNetwork[] = [
  'amex',
  'mastercard',
  'visa',
];

/** Google Pay's two environments: fake cards, or real ones. */
export type PayEnvironment = 'test' | 'production';

const PAY_ENVIRONMENTS: readonly PayEnvironment[] = ['test', 'production'];

/**
 * angular.json's `pay`. It's here rather than in the call because iOS signs
 * the merchant ID into the app, and because the payment sheet, the button
 * and the check for a card must all be given the same settings.
 */
export type PayOptions = {
  /**
   * Who the person pays, as both sheets show it. The app's name unless set.
   */
  readonly merchantName?: string;
  /**
   * The two-letter code (ISO 3166-1) of the country the payment is
   * processed in, such as `GB`: where the business's account with its
   * payment provider is, not where the person is.
   */
  readonly country?: string;
  /**
   * The card networks the app's payment provider takes. `amex`,
   * `mastercard` and `visa` unless set.
   */
  readonly networks?: readonly PayNetwork[];
  /** Apple Pay's settings. Only iOS builds need them. */
  readonly ios?: {
    /**
     * The merchant ID made in Apple's developer account, such as
     * `merchant.com.example.shop`. The entitlement names it, which a free
     * Personal Team can't sign.
     */
    readonly merchantId?: string;
  };
  /** Google Pay's settings. Only Android builds need them. */
  readonly android?: {
    /**
     * `test` shows the real sheet and gives a token no provider can charge,
     * and `production` takes real cards, once Google has approved the app.
     * There's no default: an app released with the wrong one would take no
     * money, or real money.
     */
    readonly environment?: PayEnvironment;
    /**
     * How Google encrypts the card, as Google Pay's
     * `tokenizationSpecification.parameters`, copied from the payment
     * provider's Google Pay page: `gateway` and what it needs beside it
     * (usually `gatewayMerchantId`), or `publicKey` for a business that
     * decrypts cards itself.
     */
    readonly tokenization?: Readonly<Record<string, string>>;
  };
};

/** {@link PayOptions}, checked. */
export type ResolvedPay = {
  readonly merchantName: string;
  readonly country: string;
  readonly networks: readonly PayNetwork[];
  /** Checked for being there when the iOS project is generated. */
  readonly ios?: { readonly merchantId: string };
  /** Checked for being there when the Android project is generated. */
  readonly android?: {
    readonly environment: PayEnvironment;
    readonly tokenization: Readonly<Record<string, string>>;
  };
};

/**
 * angular.json's `games` as an object. The keys of `achievements` and
 * `leaderboards` are the app's own names for them, which `LynxGames` takes,
 * so the app's code has neither store's IDs in it.
 */
export type GamesOptions = {
  readonly android?: {
    /**
     * The number Play Console shows as the project ID on the game's Play
     * Games Services configuration page. Only Android builds need it. A
     * string, since a number this long could lose its last digits.
     */
    readonly projectId?: string;
  };
  readonly achievements?: Readonly<Record<string, GameAchievementOptions>>;
  readonly leaderboards?: Readonly<Record<string, GameLeaderboardOptions>>;
};

/** An achievement's IDs, of which a build needs its own platform's. */
export type GameAchievementOptions = {
  /** The achievement ID chosen in App Store Connect. */
  readonly ios?: string;
  /** The ID Play Console gave the achievement. */
  readonly android?: string;
  /**
   * How many steps earn it, for one earned bit by bit: from 2 to 10,000, and
   * the same number as Play Console has for it. Leave it out for one that's
   * earned at once.
   */
  readonly steps?: number;
};

/** A leaderboard's IDs, of which a build needs its own platform's. */
export type GameLeaderboardOptions = {
  /** The leaderboard ID chosen in App Store Connect. */
  readonly ios?: string;
  /** The ID Play Console gave the leaderboard. */
  readonly android?: string;
  /**
   * What the scores are: a `number`, by default, or a `time` in
   * milliseconds, which the shells send as each store wants it.
   */
  readonly score?: GameScoreKind;
};

export type GameScoreKind = 'number' | 'time';

/** {@link GamesOptions}, checked, with every part there. */
export type ResolvedGames = {
  readonly projectId?: string;
  readonly achievements: Readonly<Record<string, GameAchievementOptions>>;
  readonly leaderboards: Readonly<Record<string, GameLeaderboardOptions>>;
};

/** The `games` one platform's app has in it: that store's IDs alone. */
export type PlatformGames = {
  readonly achievements: Readonly<
    Record<string, { readonly id: string; readonly steps?: number }>
  >;
  readonly leaderboards: Readonly<
    Record<string, { readonly id: string; readonly score: GameScoreKind }>
  >;
};

/** {@link ShareTargetOptions}, checked, with each type in lowercase once. */
export type ResolvedShareTarget = {
  readonly mimeTypes: readonly string[];
};

/**
 * angular.json's `notifications`: what the app's notifications look like and
 * how Android sorts them. Needs `permissions.notifications`, which puts the
 * native module behind `LynxNotifications` in the app.
 */
export type NotificationsOptions = {
  /**
   * The icon Android shows in the status bar and on each notification: a
   * PNG, relative to the project root, of a white shape on transparency,
   * since Android draws only its shape, about 96×96 pixels. Without one,
   * the app shows a bell. iOS shows the app's own icon.
   */
  readonly androidIcon?: string;
  /**
   * Android's notification channels, which the person can turn off or
   * quieten one by one in Settings, and which every notification is posted
   * to. `LynxNotifications.schedule()`'s `channel` names one; a
   * notification without one goes to the first. Without any, the app has
   * one channel, `default`, named "Notifications". iOS has no channels.
   */
  readonly channels?: readonly NotificationChannelOptions[];
};

/**
 * How much a channel's notifications interrupt, as Android names its
 * importance levels: `high` makes a sound and shows over what's on screen,
 * `default` makes a sound, `low` shows without one, and `min` only in the
 * shade, folded away.
 */
export type NotificationImportance = 'min' | 'low' | 'default' | 'high';

/** One of {@link NotificationsOptions.channels}. */
export type NotificationChannelOptions = {
  /**
   * What `LynxNotifications.schedule()`'s `channel` names it by: letters,
   * digits, hyphens and underscores, starting with a letter. Keep it once the
   * app is released: Android keeps what the person chose for each channel
   * by it.
   */
  readonly id: string;
  /** What Settings lists the channel as, such as "Reminders". */
  readonly name: string;
  /** Defaults to `default`. */
  readonly importance?: NotificationImportance;
  /** What Settings says under the name. */
  readonly description?: string;
};

/** A {@link NotificationChannelOptions}, checked, with its default importance. */
export type ResolvedNotificationChannel = {
  readonly id: string;
  readonly name: string;
  readonly importance: NotificationImportance;
  readonly description?: string;
};

/** {@link NotificationsOptions}, checked, with its default channel. */
export type ResolvedNotifications = {
  readonly androidIcon?: string;
  /** At least one: the first is where a notification without a channel goes. */
  readonly channels: readonly ResolvedNotificationChannel[];
};

/** The channel an app has when angular.json lists none. */
export const DEFAULT_NOTIFICATION_CHANNEL: ResolvedNotificationChannel = {
  id: 'default',
  name: 'Notifications',
  importance: 'default',
};

const NOTIFICATION_IMPORTANCE_LEVELS: readonly NotificationImportance[] = [
  'min',
  'low',
  'default',
  'high',
];

/** {@link NativeAppOptions} with every default applied and every value checked. */
export type ResolvedApp = {
  readonly name: string;
  readonly id: string;
  readonly version: string;
  readonly buildNumber: number;
  readonly orientation: Orientation;
  readonly edgeToEdge: boolean;
  readonly textScaling: ResolvedTextScaling;
  readonly permissions: Partial<Record<Permission, string>>;
  /**
   * The permissions set `required: true`, whose hardware Google Play and
   * the App Store require of a device before they offer the app.
   */
  readonly requiredHardware: readonly Permission[];
  /**
   * The Health Connect permissions `permissions.health` declares on Android.
   * None leaves Android's health module out.
   */
  readonly healthConnectPermissions: readonly string[];
  /**
   * Whether the Android app reads the phone's photos too
   * (`permissions.photos.android`).
   */
  readonly photosOnAndroid: boolean;
  /**
   * {@link RemindersOptions.googleTasks}: whether the Android app has the
   * reminders module and Google's library.
   */
  readonly googleTasks: boolean;
  /**
   * `permissions.preciseLocation`'s reasons by their purpose key (its one
   * reason under {@link DEFAULT_PRECISE_LOCATION_PURPOSE}), which iOS's
   * `NSLocationTemporaryUsageDescriptionDictionary` holds, or undefined
   * without it.
   */
  readonly preciseLocation: Readonly<Record<string, string>> | undefined;
  readonly filePicker: boolean;
  readonly fileSharing: boolean;
  readonly webSocketCookies: boolean;
  readonly storeReview: boolean;
  readonly calendar: boolean;
  readonly walletPasses: boolean;
  /**
   * {@link NativeAppOptions.notifications}, or undefined in an app without
   * `permissions.notifications`, which has no notifications module.
   */
  readonly notifications: ResolvedNotifications | undefined;
  /**
   * {@link NativeAppOptions.pushNotifications}, or undefined when it's off,
   * which leaves the push module out of both apps.
   */
  readonly pushNotifications: ResolvedPushNotifications | undefined;
  readonly signInWithApple: boolean;
  /**
   * {@link NativeAppOptions.googleSignIn}, or undefined when it's off, which
   * leaves Google's sign-in out of both apps.
   */
  readonly googleSignIn: ResolvedGoogleSignIn | undefined;
  /**
   * {@link NativeAppOptions.map}, or undefined when it's off, which leaves the
   * map element out of both apps.
   */
  readonly map: MapOptions | undefined;
  /**
   * {@link NativeAppOptions.inAppPurchases}, or undefined when it's off,
   * which leaves the purchases module out of both apps.
   */
  readonly inAppPurchases: ResolvedInAppPurchases | undefined;
  /**
   * {@link NativeAppOptions.pay}, or undefined when it's off, which leaves
   * the payment module and button out of both apps.
   */
  readonly pay: ResolvedPay | undefined;
  /**
   * {@link NativeAppOptions.games}, or undefined when it's off, which leaves
   * the games module out of both apps. {@link iosGames} and
   * {@link androidGames} check it has what each needs.
   */
  readonly games: ResolvedGames | undefined;
  /** {@link NativeAppOptions.shareTarget}, or undefined when it's off. */
  readonly shareTarget: ResolvedShareTarget | undefined;
  readonly wifi: ResolvedWifi;
  readonly motion: boolean;
  readonly backgroundAudio: boolean;
  readonly backgroundLocation: boolean;
  readonly backgroundRecording: boolean;
  readonly backgroundRefresh: boolean;
  readonly syncedStorage: boolean;
  readonly watchApp: boolean | WatchAppOptions;
  readonly weather: boolean;
  readonly deepLinkSchemes: readonly string[];
  /** {@link NativeAppOptions.appLinkDomains} in lowercase, each once. */
  readonly appLinkDomains: readonly string[];
  /** {@link NativeAppOptions.webCredentialDomains} in lowercase, each once. */
  readonly webCredentialDomains: readonly string[];
  /**
   * {@link NativeAppOptions.canOpenURLSchemes} after
   * {@link ALWAYS_QUERIED_SCHEMES}, in lowercase, each once.
   */
  readonly canOpenURLSchemes: readonly string[];
  /** {@link NativeAppOptions.trackingDomains} in lowercase, each once. */
  readonly trackingDomains: readonly string[];
  readonly shortcuts: readonly ResolvedShortcut[];
  readonly widgets: readonly ResolvedWidget[];
  readonly liveActivities: readonly ResolvedLiveActivity[];
  readonly icon?: string;
  /**
   * Each platform's splash: the shared `splash` with the platform's own
   * (`ios.splash`, `android.splash`) over it.
   */
  readonly splash: {
    readonly ios: ResolvedSplash;
    readonly android: ResolvedSplash;
  };
  /** `MyApp`: the iOS product (and so .app/.ipa) name. */
  readonly productName: string;
  /**
   * {@link NativeAppOptions.nativePlugins}, as listed: compact() would drop
   * a platform given as `{}`, which takes its source folder by the default,
   * where one left out adds nothing.
   */
  readonly nativePlugins: readonly NativePluginOptions[];
  /** `my-app`: the base name of Android artifacts. */
  readonly artifactName: string;
  readonly ios: IosOptions;
  readonly android: AndroidOptions;
};

export class NativeConfigError extends Error {}

/**
 * Letters and digits in dot-separated segments that each start with a letter:
 * the intersection of what iOS (no underscores) and Android (no hyphens)
 * accept, so one ID works on both.
 */
const APP_ID = /^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)+$/;
/** Up to three period-separated integers, as App Store Connect requires. */
const VERSION = /^\d+(\.\d+){0,2}$/;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*$/;
/**
 * The scheme a tap on an iOS widget has (`WidgetLink` in the shell's
 * WidgetLink.swift). It's the widget's own, so Info.plist never lists it.
 */
export const WIDGET_SCHEME = 'angularlynx-widget';
/**
 * A host name of two labels or more, optionally after `*.` for its
 * subdomains, as both the `applinks:` entitlement and an intent filter's
 * `android:host` take it. No scheme, port or path: iOS takes a port only in
 * its developer mode, and the site's file chooses the paths.
 */
const APP_LINK_DOMAIN =
  /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])?$/;
/**
 * A host name, as {@link APP_LINK_DOMAIN} without the `*.` it allows, for
 * the options whose domains are each one site. Apple's documentation for
 * NSPrivacyTrackingDomains lists domains and says nothing of wildcards, and
 * Android's Digital Asset Links share a site's sign-ins with that host alone.
 */
const HOST_NAME =
  /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])?$/;
/**
 * The colors both CSS and Android resources read the same way. Android also
 * takes `#ARGB` and `#AARRGGBB`, but CSS reads 4 and 8 digits with the alpha
 * last, and an adaptive icon's background should be opaque anyway.
 */
export const ICON_BACKGROUND_COLOR = /^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/;
/** Google Play's maximum versionCode. */
export const MAX_BUILD_NUMBER = 2_100_000_000;
/**
 * The schemes `LynxLinking.canOpenURL()` can always ask about: the web, mail,
 * the phone and messages, which most apps link to.
 */
export const ALWAYS_QUERIED_SCHEMES: readonly string[] = [
  'http',
  'https',
  'mailto',
  'tel',
  'sms',
];
/** The most schemes iOS reads from LSApplicationQueriesSchemes. */
const MAX_QUERIED_SCHEMES = 50;
const SHORTCUT_ID = /^[A-Za-z][A-Za-z0-9_-]*$/;
/** SF Symbols are named in dot-separated words: `arrow.clockwise`. */
const SF_SYMBOL = /^[A-Za-z0-9]+(\.[A-Za-z0-9]+)*$/;
/**
 * The most App Shortcuts iOS takes from one app. Android's launchers show
 * about four, the first ones listed.
 */
const MAX_SHORTCUTS = 10;
/** The most widgets SwiftUI's WidgetBundle takes in one list. */
const MAX_WIDGETS = 10;
/**
 * Whether the text has a line break or another control character, which
 * neither a Swift string literal nor an Android string resource takes as it
 * is. Checked by code point: a regular expression for them would hold the
 * control characters themselves.
 */
const hasControlCharacter = (text: string): boolean =>
  [...text].some((character) => {
    const code = character.codePointAt(0)!;
    return code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029;
  });
const PERMISSIONS: readonly Permission[] = [
  'camera',
  'microphone',
  'location',
  'locationAlways',
  'photos',
  'savePhotos',
  'contacts',
  'calendar',
  'calendarWriteOnly',
  'reminders',
  'appleMusic',
  'nowPlaying',
  'health',
  'appleHome',
  'notifications',
  'localNetwork',
  'biometrics',
  'bluetooth',
  'tracking',
  'nfc',
  'motion',
  'stepHistory',
];

/** The permissions that need hardware, which `required` applies to. */
const HARDWARE_PERMISSIONS = PERMISSIONS.filter(
  (permission) => PERMISSION_MAP[permission].androidFeatures,
);

/** A `nativePlugins` entry, for messages. */
const PLUGIN_EXAMPLE =
  '{ "path": "native/greeter", "ios": { "modules": { "Greeter": "GreeterModule" } } }';

/**
 * Applies defaults and validates the options, so the generators never see a
 * value that would produce a project Xcode or Gradle rejects later with a
 * less helpful message.
 */
export const resolveAppOptions = (
  rawOptions: NativeAppOptions,
  defaults: { readonly projectName: string; readonly packageVersion?: string },
): ResolvedApp => {
  const options = (compact(rawOptions) ?? {}) as NativeAppOptions;
  const name = (options.appName ?? defaults.projectName).trim();
  if (!name) {
    throw new NativeConfigError('appName must not be empty.');
  }

  const id =
    options.appId ?? `com.example.${toIdSegment(defaults.projectName)}`;
  if (!APP_ID.test(id)) {
    throw new NativeConfigError(
      `appId "${id}" is not valid. Use letters and digits in at least two dot-separated parts, each starting with a letter (e.g. com.example.myapp). iOS rejects underscores and Android rejects hyphens.`,
    );
  }

  const packageVersion =
    defaults.packageVersion && VERSION.test(defaults.packageVersion)
      ? defaults.packageVersion
      : undefined;
  // `ng new` sets 0.0.0, which App Store Connect rejects.
  const version =
    options.version ??
    (packageVersion && packageVersion !== '0.0.0' ? packageVersion : '1.0.0');
  if (!VERSION.test(version)) {
    throw new NativeConfigError(
      `version "${version}" is not valid. Use up to three period-separated numbers, e.g. 1.2.0.`,
    );
  }

  const buildNumber = options.buildNumber ?? 1;
  checkBuildNumber('buildNumber', buildNumber);

  const {
    preciseLocation: rawPreciseLocation,
    health: rawHealth,
    reminders: rawReminders,
    ...otherPermissions
  } = options.permissions ?? {};
  // Read from the options as given: compact() drops an empty object, so a
  // `data` or a `googleTasks` of `{}` would read as left out rather than be
  // rejected.
  const healthConnectPermissions = resolveHealthConnect(
    rawOptions.permissions?.health,
  );
  const googleTasks = resolveGoogleTasks(rawOptions.permissions?.reminders);
  // Their reasons are checked with the others'.
  const rawPermissions: Record<string, PermissionOption | undefined> = {
    ...otherPermissions,
    ...(rawHealth !== undefined && {
      health: isObject(rawHealth) ? rawHealth.reason : rawHealth,
    }),
    ...(rawReminders !== undefined && {
      reminders: isObject(rawReminders) ? rawReminders.reason : rawReminders,
    }),
  };
  const permissions: Partial<Record<Permission, string>> = {};
  const requiredHardware: Permission[] = [];
  for (const [name, option] of Object.entries(rawPermissions)) {
    if (!PERMISSIONS.includes(name as Permission)) {
      throw new NativeConfigError(
        `Unknown permission "${name}". Supported: ${[...PERMISSIONS, 'preciseLocation'].join(', ')}.`,
      );
    }
    const permission = name as Permission;
    const { reason, required } = isObject(option)
      ? option
      : { reason: option, required: false };
    if (typeof reason !== 'string' || !reason.trim()) {
      throw new NativeConfigError(
        `permissions.${permission} needs the reason shown to the user, e.g. "Scan receipts".`,
      );
    }
    // Checked as the switches are: the manifest would require the hardware
    // for any truthy value, so a string such as "false" would quietly hide
    // the app from devices without it.
    if (required !== undefined && typeof required !== 'boolean') {
      // Names only the stores the requirement reaches: `motion` has no App
      // Store capability, so its `required` changes Google Play alone.
      const stores = PERMISSION_MAP[permission].iosCapabilities
        ? 'Google Play and the App Store'
        : 'Google Play';
      throw new NativeConfigError(
        `permissions.${permission}.required ${JSON.stringify(required)} is not valid. Use true to offer the app on ${stores} only to devices with the hardware it needs, or false.`,
      );
    }
    if (required && !PERMISSION_MAP[permission].androidFeatures) {
      throw new NativeConfigError(
        `permissions.${permission} can't be required: it needs no hardware for Google Play or the App Store to look for. Only ${HARDWARE_PERMISSIONS.join(', ')} take "required".`,
      );
    }
    permissions[permission] = reason;
    if (required) requiredHardware.push(permission);
  }

  // From the options as given: compact() drops an empty object, so an
  // `android` of `{}` would read as left out rather than be rejected.
  const photosOnAndroid = resolvePhotosOnAndroid(
    rawOptions.permissions?.photos,
  );

  // Checked here because the generators keep the module, or the Info.plist
  // keys, for any truthy value, so a string such as "false" would quietly
  // ship them.
  // The switches are read from the options as given: compact() drops an
  // empty object, which would then pass as false rather than be rejected.
  const filePicker = resolveSwitch(
    'filePicker',
    rawOptions.filePicker,
    'to let the person pick and save files with LynxFilePicker',
  );
  const fileSharing = resolveSwitch(
    'fileSharing',
    rawOptions.fileSharing,
    "to list the app's Documents folder in the iOS Files app",
  );
  // On unless set to false, as a browser's handshake carries the cookies.
  const webSocketCookies =
    rawOptions.webSocketCookies === undefined ||
    resolveSwitch(
      'webSocketCookies',
      rawOptions.webSocketCookies,
      "to send the app's cookies with its WebSocket handshakes, as by default",
    );

  // Checked here because the generators keep the module for any truthy
  // value, so a string such as "false" would quietly ship it. Read from the
  // options as given: compact() drops an empty object, which would then
  // pass as false rather than be rejected.
  const storeReview = rawOptions.storeReview ?? false;
  if (typeof storeReview !== 'boolean') {
    throw new NativeConfigError(
      `storeReview ${JSON.stringify(storeReview)} is not valid. Use true to ask for ratings in the app with LynxStoreReview, or false.`,
    );
  }

  // Checked for the same reason as filePicker.
  const calendar = resolveSwitch(
    'calendar',
    rawOptions.calendar,
    'to add events to the calendar with LynxCalendar',
  );
  // As for calendar.
  const walletPasses = resolveSwitch(
    'walletPasses',
    rawOptions.walletPasses,
    "to offer passes for the phone's wallet with LynxWalletPasses",
  );

  // An entitlement too, so a string such as "false" would also make a
  // Personal Team's signing fail.
  const signInWithApple = resolveSwitch(
    'signInWithApple',
    rawOptions.signInWithApple,
    "to offer Sign in with Apple's native sheet with LynxAppleSignIn",
  );

  // Read from the options as given: compact() drops an empty object, which
  // would then read as off rather than be rejected for its missing client.
  const googleSignIn = resolveGoogleSignIn(rawOptions.googleSignIn);

  // As for inAppPurchases, below.
  const map = resolveMap(rawOptions.map);

  // Read from the options as given, as pushNotifications: compact() drops
  // an empty object, which turns purchases on.
  const inAppPurchases = resolveInAppPurchases(rawOptions.inAppPurchases);

  // As googleSignIn: an empty object is a mistake to report, not off.
  const pay = resolvePay(rawOptions.pay, name);

  // Read from the options as given, for the same reason: `{}`, or an empty
  // `achievements`, would read as left out.
  const games = resolveGames(rawOptions.games);

  const wifi = resolveWifi(options.wifi, permissions);
  // As for calendar.
  const motion = resolveSwitch(
    'motion',
    rawOptions.motion,
    'to read the motion sensors and compass with LynxMotion',
  );
  // As for calendar: a string such as "false" would otherwise turn on a
  // background mode App Review asks about.
  const backgroundAudio = resolveSwitch(
    'backgroundAudio',
    rawOptions.backgroundAudio,
    "to play LynxAudioPlayer's tracks on in the background and with the phone locked",
  );
  // As for backgroundAudio.
  const backgroundLocation = resolveSwitch(
    'backgroundLocation',
    rawOptions.backgroundLocation,
    "to follow the phone with LynxGeolocation's watches in the background",
  );
  // Both find the phone through LynxGeolocation, whose module only
  // `permissions.location` keeps. iOS needs its reason too: it shows the
  // "while using the app" prompt before any Always one, and lists no Always
  // choice without NSLocationWhenInUseUsageDescription.
  if (backgroundLocation && !permissions.location) {
    throw new NativeConfigError(
      'backgroundLocation needs permissions.location too: a watch that goes on in the background is a LynxGeolocation watch, which asks for the location while the app is in use. Add the reason iOS shows, e.g. "permissions": { "location": "Follows your run on the map" }.',
    );
  }
  // As for backgroundAudio.
  const backgroundRecording = resolveSwitch(
    'backgroundRecording',
    rawOptions.backgroundRecording,
    'to go on recording with LynxAudioRecorder in the background and with the phone locked',
  );
  // The recordings are LynxAudioRecorder's, whose module only
  // `permissions.microphone` keeps.
  if (backgroundRecording && !permissions.microphone) {
    throw new NativeConfigError(
      'backgroundRecording needs permissions.microphone too: the recording that goes on in the background is a LynxAudioRecorder recording, which asks for the microphone. Add the reason iOS shows, e.g. "permissions": { "microphone": "Records your meetings" }.',
    );
  }
  // As for backgroundAudio.
  const backgroundRefresh = resolveSwitch(
    'backgroundRefresh',
    rawOptions.backgroundRefresh,
    'to run provideBackgroundRefresh() now and then in the background',
  );
  // As for backgroundAudio.
  const syncedStorage = resolveSwitch(
    'syncedStorage',
    rawOptions.syncedStorage,
    'to keep values that follow the person to their other phones with LynxSyncedStorage',
  );
  const watchApp = resolveWatchApp(rawOptions.watchApp);
  // An entitlement too, as signInWithApple is.
  const weather = resolveSwitch(
    'weather',
    rawOptions.weather,
    "to read the weather with LynxWeather, through Apple's WeatherKit on iOS",
  );
  // The calendar's permissions are for LynxCalendar's module, which only
  // `calendar` keeps: without it they'd ship a usage description, and on
  // Android a permission, that no code uses, which App Review asks about.
  for (const permission of ['calendar', 'calendarWriteOnly'] as const) {
    if (permissions[permission] && !calendar) {
      throw new NativeConfigError(
        `permissions.${permission} needs "calendar": true too: LynxCalendar's module, which reads and saves the events, is only in an app that turns it on.`,
      );
    }
  }
  // The step counter is LynxMotion's, whose module and registration only
  // `motion` keeps: without it the permission would ship a usage
  // description, and on Android a permission, that no code uses.
  if (permissions.motion && !motion) {
    throw new NativeConfigError(
      'permissions.motion needs "motion": true too: LynxMotion counts the steps, and its native module is only in an app that turns it on.',
    );
  }
  // The history is read by the step counter's module, which only
  // `permissions.motion` keeps, and iOS reads it with Motion & Fitness,
  // whose reason that is.
  if (permissions.stepHistory && !permissions.motion) {
    throw new NativeConfigError(
      'permissions.stepHistory needs permissions.motion too: LynxMotion.stepsBetween() reads the history through the step counter, and iOS asks for Motion & Fitness with that reason. Add it, e.g. "permissions": { "motion": "Counts your steps on a walk", "stepHistory": "Shows the steps you took today" }.',
    );
  }
  // From the compacted options: Angular CLI fills each property of the
  // object the schema declares, as undefined when it isn't set.
  const notifications = resolveNotifications(
    options.notifications,
    permissions,
  );
  // Read from the options as given: compact() drops an empty object, which
  // turns push on with its defaults.
  const pushNotifications = resolvePushNotifications(
    rawOptions.pushNotifications,
    permissions,
  );
  const preciseLocation = resolvePreciseLocation(
    rawPreciseLocation,
    permissions,
  );
  if (permissions.locationAlways && !permissions.location) {
    throw new NativeConfigError(
      'permissions.locationAlways needs permissions.location too: iOS asks for the location while the app is in use before it offers "Always", with that reason. Add it, e.g. "permissions": { "location": "Shows the shops near you", "locationAlways": "Tells you when you reach a shop" }.',
    );
  }

  const deepLinkSchemes = options.deepLinkSchemes ?? [];
  for (const scheme of deepLinkSchemes) {
    if (!SCHEME.test(scheme)) {
      throw new NativeConfigError(
        `deepLinkSchemes entry "${scheme}" is not a valid URL scheme.`,
      );
    }
  }

  // Host names are case-insensitive, so "Example.com" and "example.com" are
  // one.
  const appLinkDomains = [
    ...new Set(
      (options.appLinkDomains ?? []).map((domain) => domain.toLowerCase()),
    ),
  ];
  for (const domain of appLinkDomains) {
    if (!APP_LINK_DOMAIN.test(domain)) {
      throw new NativeConfigError(
        `appLinkDomains entry "${domain}" is not a domain. Give the host name alone, without https:// or a path, e.g. "example.com", or "*.example.com" for its subdomains.`,
      );
    }
  }

  // Host names are case-insensitive, as for appLinkDomains.
  const webCredentialDomains = [
    ...new Set(
      (options.webCredentialDomains ?? []).map((domain) =>
        domain.toLowerCase(),
      ),
    ),
  ];
  for (const domain of webCredentialDomains) {
    if (!HOST_NAME.test(domain)) {
      throw new NativeConfigError(
        `webCredentialDomains entry "${domain}" is not a domain. Give the host name alone, without https://, a path or "*.", e.g. "example.com": a password is shared with one site, not its subdomains.`,
      );
    }
  }

  // Host names are case-insensitive, as for appLinkDomains.
  const trackingDomains = [
    ...new Set(
      (options.trackingDomains ?? []).map((domain) => domain.toLowerCase()),
    ),
  ];
  for (const domain of trackingDomains) {
    if (!HOST_NAME.test(domain)) {
      throw new NativeConfigError(
        `trackingDomains entry "${domain}" is not a domain. Give the host name alone, without https://, a path or "*.", e.g. "ads.example.com".`,
      );
    }
  }
  // A manifest that declares tracking is for an app that asks to track: on
  // iOS 17 and later, requests to these domains fail until the person
  // allows tracking, which only App Tracking Transparency's prompt asks, and
  // only an app with NSUserTrackingUsageDescription can show it.
  if (trackingDomains.length > 0 && !permissions.tracking) {
    throw new NativeConfigError(
      'trackingDomains needs permissions.tracking too: iOS blocks requests to these domains until the person allows tracking, which the app asks with LynxTracking. Add the reason iOS shows, e.g. "permissions": { "tracking": "Shows you ads that match your interests" }.',
    );
  }

  const userQueriedSchemes = options.canOpenURLSchemes ?? [];
  for (const scheme of userQueriedSchemes) {
    if (!SCHEME.test(scheme)) {
      throw new NativeConfigError(
        `canOpenURLSchemes entry "${scheme}" is not a valid URL scheme. Give the scheme alone, without "://", e.g. "whatsapp".`,
      );
    }
  }
  // Schemes are case-insensitive, so "WhatsApp" and "whatsapp" are one.
  const canOpenURLSchemes = [
    ...new Set(
      [...ALWAYS_QUERIED_SCHEMES, ...userQueriedSchemes].map((scheme) =>
        scheme.toLowerCase(),
      ),
    ),
  ];
  if (canOpenURLSchemes.length > MAX_QUERIED_SCHEMES) {
    throw new NativeConfigError(
      `canOpenURLSchemes lists ${canOpenURLSchemes.length} schemes with the ${ALWAYS_QUERIED_SCHEMES.length} always there (${ALWAYS_QUERIED_SCHEMES.join(', ')}). iOS reads no more than ${MAX_QUERIED_SCHEMES}.`,
    );
  }

  const textScaling = resolveTextScaling(options.textScaling);
  const shortcuts = resolveShortcuts(options.shortcuts ?? []);
  // Read from the options as given: compact() drops an empty object, so a
  // `widgets` or a `showWhenLocked` of `{}` would read as left out.
  const widgets = resolveWidgets(rawOptions.widgets);
  const liveActivities = resolveLiveActivities(rawOptions.liveActivities);
  // The scheme of a widget's tap stays the widget's own.
  const widgetScheme = deepLinkSchemes.find(
    (scheme) => scheme.toLowerCase() === WIDGET_SCHEME,
  );
  if (
    (widgets.length > 0 || liveActivities.length > 0) &&
    widgetScheme !== undefined
  ) {
    throw new NativeConfigError(
      `deepLinkSchemes can't have "${widgetScheme}" in an app with ${widgets.length > 0 ? 'widgets' : 'live activities'}: iOS opens the app with it when the person taps one, and only that may use it. Choose another scheme.`,
    );
  }

  const android = options.android ?? {};
  if (android.adaptiveIcon) {
    const { foreground, background } = android.adaptiveIcon;
    if (!foreground || !background) {
      throw new NativeConfigError(
        'android.adaptiveIcon needs both a foreground (a PNG) and a background (a color like "#111111", or a PNG).',
      );
    }
    if (
      !ICON_BACKGROUND_COLOR.test(background) &&
      !background.toLowerCase().endsWith('.png')
    ) {
      throw new NativeConfigError(
        `android.adaptiveIcon.background "${background}" is neither a color (#RRGGBB or #RGB) nor a PNG file.`,
      );
    }
    // Android 7, and launchers that ignore adaptive icons, still show the
    // flat icon made from \`icon\`.
    if (!options.icon) {
      throw new NativeConfigError(
        'android.adaptiveIcon needs icon too: Android 7 shows the flat icon made from it.',
      );
    }
  }

  const exportMethod = options.ios?.export;
  if (
    exportMethod !== undefined &&
    !IOS_EXPORT_METHODS.includes(exportMethod)
  ) {
    throw new NativeConfigError(
      `ios.export "${exportMethod}" is not valid. Use ${IOS_EXPORT_METHODS.join(' or ')}.`,
    );
  }

  // Only the list's shape here: each entry is read when the project is
  // generated (readNativePlugins), which has the project root to find its
  // folder in. Read from the options as given: compact() drops an empty
  // object, which would then pass as no plugins rather than be rejected, and
  // an empty platform, which isn't the same as none.
  const nativePlugins: unknown = rawOptions.nativePlugins ?? [];
  if (!Array.isArray(nativePlugins)) {
    throw new NativeConfigError(
      `nativePlugins must list the app's plugins, e.g. [${PLUGIN_EXAMPLE}].`,
    );
  }
  for (const entry of nativePlugins as unknown[]) {
    // The folder alone was the entry while each plugin had a file of its own
    // describing it. Angular's schema check stops one first in ng build, but
    // not a caller of the builder's API.
    if (typeof entry === 'string') {
      throw new NativeConfigError(
        `nativePlugins entry "${entry}" is a folder alone. Give each plugin as an object with its folder as path and what it registers on each platform, e.g. ${PLUGIN_EXAMPLE}.`,
      );
    }
    if (
      typeof entry !== 'object' ||
      entry === null ||
      Array.isArray(entry) ||
      typeof (entry as { path?: unknown }).path !== 'string' ||
      !(entry as { path: string }).path
    ) {
      throw new NativeConfigError(
        `nativePlugins must give each plugin as an object with its folder, relative to the project root, as path, e.g. ${PLUGIN_EXAMPLE}.`,
      );
    }
  }

  const productName = name.replace(/[^A-Za-z0-9]/g, '') || 'App';
  const artifactName =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'app';

  return {
    name,
    id,
    version,
    buildNumber,
    orientation: options.orientation ?? 'portrait',
    edgeToEdge: options.edgeToEdge ?? true,
    textScaling,
    permissions,
    requiredHardware,
    healthConnectPermissions,
    photosOnAndroid,
    googleTasks,
    preciseLocation,
    filePicker,
    fileSharing,
    webSocketCookies,
    storeReview,
    calendar,
    walletPasses,
    notifications,
    pushNotifications,
    signInWithApple,
    googleSignIn,
    map,
    inAppPurchases,
    pay,
    games,
    shareTarget: resolveShareTarget(options.shareTarget),
    wifi,
    motion,
    backgroundAudio,
    backgroundLocation,
    backgroundRecording,
    backgroundRefresh,
    syncedStorage,
    watchApp,
    weather,
    deepLinkSchemes,
    appLinkDomains,
    webCredentialDomains,
    canOpenURLSchemes,
    trackingDomains,
    shortcuts,
    widgets,
    liveActivities,
    icon: options.icon,
    splash: resolvePlatformSplashes(
      options.splash ?? {},
      options.ios?.splash,
      android.splash,
    ),
    productName,
    nativePlugins: nativePlugins as readonly NativePluginOptions[],
    artifactName,
    ios: options.ios ?? {},
    android,
  };
};

/**
 * A MIME type, or a wildcard for its subtype (`image/*`) or for everything
 * (`*\/*`), as Android's intent filters take them.
 */
const SHARE_MIME_TYPE =
  /^(?:\*\/\*|[a-z0-9][a-z0-9!#$&^_.+-]*\/(?:\*|[a-z0-9][a-z0-9!#$&^_.+-]*))$/;

/**
 * Checks `shareTarget`: an object with at least one MIME type, each in
 * lowercase once (MIME types are case-insensitive, and Android's intent
 * filters match them case-sensitively in lowercase).
 */
const resolveShareTarget = (
  value: unknown,
): ResolvedShareTarget | undefined => {
  if (value === undefined || value === false) return undefined;
  const mimeTypes = (value as { mimeTypes?: unknown } | null)?.mimeTypes;
  if (
    typeof value !== 'object' ||
    value === null ||
    !Array.isArray(mimeTypes) ||
    mimeTypes.length === 0 ||
    mimeTypes.some((type) => typeof type !== 'string')
  ) {
    throw new NativeConfigError(
      `shareTarget ${JSON.stringify(value)} is not valid. Give the types the app receives, e.g. { "mimeTypes": ["text/plain", "image/*"] }, or false.`,
    );
  }
  const types = [
    ...new Set((mimeTypes as string[]).map((type) => type.toLowerCase())),
  ];
  for (const type of types) {
    if (!SHARE_MIME_TYPE.test(type)) {
      throw new NativeConfigError(
        `shareTarget.mimeTypes entry "${type}" is not a MIME type. Give a type and subtype, such as "text/plain", "image/*" or "application/pdf".`,
      );
    }
  }
  return { mimeTypes: types };
};

/**
 * Whether `notifications` says nothing more than leaving it out would.
 * Angular CLI fills each array its schema declares in an object it fills in
 * as `[]`, which compact() keeps, so an app that never sets `notifications`
 * hands the builder `{ channels: [] }`. That has to read as unset, or every
 * app without the permission would fail to build.
 */
const isUnsetNotifications = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.entries(value).every(
    ([key, entry]) =>
      key === 'channels' && Array.isArray(entry) && entry.length === 0,
  );

const PRECISE_LOCATION_EXAMPLE =
  '"permissions": { "location": "Shows the shops near you", "preciseLocation": "Finds your parked car" }';

/**
 * Checks `permissions.preciseLocation` and gives it as reasons by purpose
 * key: its one reason under {@link DEFAULT_PRECISE_LOCATION_PURPOSE}, or
 * the reasons it gives by key. Undefined without it. It needs
 * `permissions.location`: iOS asks for the precise location once only of
 * an app that may find the phone, with the module that location keeps.
 */
const resolvePreciseLocation = (
  value: unknown,
  permissions: Partial<Record<Permission, string>>,
): Readonly<Record<string, string>> | undefined => {
  if (value === undefined) return undefined;
  const reasons: Record<string, unknown> =
    typeof value === 'string'
      ? { [DEFAULT_PRECISE_LOCATION_PURPOSE]: value }
      : typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
  if (Object.keys(reasons).length === 0) {
    throw new NativeConfigError(
      `permissions.preciseLocation needs the reason shown to the user, or reasons by purpose, e.g. "Finds your parked car" or { "parking": "Finds your parked car", "directions": "Gives turn-by-turn directions" }.`,
    );
  }
  for (const [purpose, reason] of Object.entries(reasons)) {
    // The key is what the app passes to requestPermission({ precise }), and
    // a key in Info.plist.
    if (!purpose.trim() || hasControlCharacter(purpose)) {
      throw new NativeConfigError(
        `permissions.preciseLocation's purpose ${JSON.stringify(purpose)} is not valid. Use a name such as "parking".`,
      );
    }
    if (typeof reason !== 'string' || !reason.trim()) {
      throw new NativeConfigError(
        `permissions.preciseLocation${typeof value === 'string' ? '' : `.${purpose}`} needs the reason shown to the user, e.g. "Finds your parked car".`,
      );
    }
  }
  if (!permissions.location) {
    throw new NativeConfigError(
      `permissions.preciseLocation needs permissions.location too: iOS asks for the precise location once only of an app that may find the phone. Add it, e.g. ${PRECISE_LOCATION_EXAMPLE}.`,
    );
  }
  return reasons as Record<string, string>;
};

/**
 * Checks `notifications` and gives it the default channel when it lists
 * none. Undefined without `permissions.notifications`, which alone puts the
 * module in the app: options for notifications it can't post would be a
 * mistake, so they're an error without it. What's wrong is caught here,
 * where the message can name the option, rather than in Gradle.
 */
const resolveNotifications = (
  value: unknown,
  permissions: Partial<Record<Permission, string>>,
): ResolvedNotifications | undefined => {
  if (!permissions.notifications) {
    if (value !== undefined && !isUnsetNotifications(value)) {
      throw new NativeConfigError(
        'notifications needs permissions.notifications too: LynxNotifications\' module, which posts the notifications, is only in an app that asks for the permission. Add it, e.g. "permissions": { "notifications": "Reminds you when your timer ends" }.',
      );
    }
    return undefined;
  }
  if (value === undefined) {
    return { channels: [DEFAULT_NOTIFICATION_CHANNEL] };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new NativeConfigError(
      `notifications ${JSON.stringify(value)} is not valid. Use an object, e.g. { "channels": [{ "id": "reminders", "name": "Reminders" }] }.`,
    );
  }
  for (const key of Object.keys(value)) {
    if (key !== 'androidIcon' && key !== 'channels') {
      throw new NativeConfigError(
        `Unknown notifications option "${key}". Supported: androidIcon, channels.`,
      );
    }
  }
  const { androidIcon, channels = [] } = value as {
    androidIcon?: unknown;
    channels?: unknown;
  };
  if (
    androidIcon !== undefined &&
    (typeof androidIcon !== 'string' ||
      !androidIcon.toLowerCase().endsWith('.png'))
  ) {
    throw new NativeConfigError(
      `notifications.androidIcon "${String(androidIcon)}" is not a PNG file. Give the path of a PNG of a white shape on transparency, relative to the project root.`,
    );
  }
  if (!Array.isArray(channels)) {
    throw new NativeConfigError(
      'notifications.channels must list the channels, e.g. [{ "id": "reminders", "name": "Reminders", "importance": "high" }].',
    );
  }
  const ids = new Set<string>();
  const resolved = (channels as unknown[]).map(
    (entry, index): ResolvedNotificationChannel => {
      const channel = (entry ?? {}) as Partial<
        Record<keyof NotificationChannelOptions, unknown>
      >;
      const { id, importance = 'default', description } = channel;
      if (typeof id !== 'string' || !SHORTCUT_ID.test(id)) {
        throw new NativeConfigError(
          `notifications.channels[${index}].id "${String(id)}" is not valid. Use letters, digits, hyphens and underscores, starting with a letter, e.g. "reminders".`,
        );
      }
      // Android tells channels apart by their IDs as they're written.
      if (ids.has(id)) {
        throw new NativeConfigError(
          `notifications.channels has two channels with the id "${id}". Each needs its own.`,
        );
      }
      ids.add(id);
      const name = typeof channel.name === 'string' ? channel.name.trim() : '';
      if (!name || hasControlCharacter(name)) {
        throw new NativeConfigError(
          `notifications.channels "${id}" needs a name on one line, which Settings lists it as, e.g. "Reminders".`,
        );
      }
      if (
        !NOTIFICATION_IMPORTANCE_LEVELS.includes(
          importance as NotificationImportance,
        )
      ) {
        throw new NativeConfigError(
          `notifications.channels "${id}" has the importance "${String(importance)}". Use ${NOTIFICATION_IMPORTANCE_LEVELS.join(', ')}.`,
        );
      }
      if (
        description !== undefined &&
        (typeof description !== 'string' || hasControlCharacter(description))
      ) {
        throw new NativeConfigError(
          `notifications.channels "${id}" has a description that isn't text on one line.`,
        );
      }
      return {
        id,
        name,
        importance: importance as NotificationImportance,
        ...(typeof description === 'string' &&
          description.trim() !== '' && { description: description.trim() }),
      };
    },
  );
  return {
    ...(androidIcon !== undefined && { androidIcon: androidIcon as string }),
    channels: resolved.length > 0 ? resolved : [DEFAULT_NOTIFICATION_CHANNEL],
  };
};

const PUSH_EXAMPLE =
  '{ "ios": { "environment": "production" }, "android": { "googleServicesFile": "google-services.json" } }';

/**
 * Checks `pushNotifications`: off for `false` or nothing, on with the
 * defaults for `true`, and on with what it sets for an object. It needs
 * `permissions.notifications`: a push shows as a notification, which the
 * person has to allow, and its tap goes through the notifications module.
 * Whether the Firebase file is there is checked when the Android project is
 * generated, which has the project root to find it in, and only then, so an
 * app built for iOS alone needs none.
 */
const resolvePushNotifications = (
  value: unknown,
  permissions: Partial<Record<Permission, string>>,
): ResolvedPushNotifications | undefined => {
  if (value === undefined || value === false) return undefined;
  if (
    value !== true &&
    (typeof value !== 'object' || value === null || Array.isArray(value))
  ) {
    throw new NativeConfigError(
      `pushNotifications ${JSON.stringify(value)} is not valid. Use true, false, or an object, e.g. ${PUSH_EXAMPLE}.`,
    );
  }
  const settings = (value === true ? {} : value) as Record<string, unknown>;
  for (const key of Object.keys(settings)) {
    if (key !== 'ios' && key !== 'android') {
      throw new NativeConfigError(
        `Unknown pushNotifications option "${key}". Supported: ios, android.`,
      );
    }
  }
  const platform = (name: 'ios' | 'android', keys: readonly string[]) => {
    const entry = settings[name] ?? {};
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new NativeConfigError(
        `pushNotifications.${name} ${JSON.stringify(entry)} is not valid. Use an object, e.g. ${PUSH_EXAMPLE}.`,
      );
    }
    for (const key of Object.keys(entry)) {
      if (!keys.includes(key)) {
        throw new NativeConfigError(
          `Unknown pushNotifications.${name} option "${key}". Supported: ${keys.join(', ')}.`,
        );
      }
    }
    return entry as Record<string, unknown>;
  };
  // Angular CLI fills each property the schema declares as undefined, so
  // an unset one reads as its default.
  const { environment = 'development' } = platform('ios', ['environment']);
  if (!APNS_ENVIRONMENTS.includes(environment as ApnsEnvironment)) {
    throw new NativeConfigError(
      `pushNotifications.ios.environment "${String(environment)}" is not valid. Use ${APNS_ENVIRONMENTS.join(' or ')}.`,
    );
  }
  const { googleServicesFile = DEFAULT_GOOGLE_SERVICES_FILE } = platform(
    'android',
    ['googleServicesFile'],
  );
  if (
    typeof googleServicesFile !== 'string' ||
    !googleServicesFile.toLowerCase().endsWith('.json')
  ) {
    throw new NativeConfigError(
      `pushNotifications.android.googleServicesFile "${String(googleServicesFile)}" is not a JSON file. Give the path of the google-services.json the Firebase console gives for the app, relative to the project root.`,
    );
  }
  if (!permissions.notifications) {
    throw new NativeConfigError(
      'pushNotifications needs permissions.notifications too: a push shows as a notification, which LynxPushNotifications asks the person to allow, and its tap goes through LynxNotifications\' module. Add it, e.g. "permissions": { "notifications": "Tells you when a message arrives" }.',
    );
  }
  return {
    ios: { environment: environment as ApnsEnvironment },
    android: { googleServicesFile },
  };
};

/**
 * Whether an option was given as an object rather than a plain value.
 */
const isObject = <T>(value: T): value is Extract<T, object> =>
  typeof value === 'object' && value !== null;

const HEALTH_OPTIONS = ['reason', 'data', 'history', 'background'];

const HEALTH_DATA = Object.keys(HEALTH_CONNECT_PERMISSIONS);

/**
 * The Health Connect permissions the app declares for `permissions.health`:
 * one for each kind of data it names, and one each for `history` and
 * `background`. None for the reason alone, or when Android has none of the
 * data.
 */
const resolveHealthConnect = (value: unknown): readonly string[] => {
  // A reason, or nothing, which the other permissions' checks cover.
  if (!isObject(value)) return [];
  for (const [key, option] of Object.entries(value)) {
    // Angular CLI gives what angular.json leaves out as undefined.
    if (option !== undefined && !HEALTH_OPTIONS.includes(key)) {
      throw new NativeConfigError(
        `Unknown permissions.health option "${key}". Supported: ${HEALTH_OPTIONS.join(', ')}.`,
      );
    }
  }
  const { data, history, background } = value as Readonly<
    Record<string, unknown>
  >;
  const extras = [
    resolveSwitch(
      'permissions.health.history',
      history,
      'to read data from more than 30 days before the person allowed it on Android',
    ) && 'android.permission.health.READ_HEALTH_DATA_HISTORY',
    resolveSwitch(
      'permissions.health.background',
      background,
      'to read in the background on Android',
    ) && 'android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND',
  ].filter((permission) => permission !== false);
  if (data === undefined) {
    if (extras.length > 0) {
      throw new NativeConfigError(
        'permissions.health.history and permissions.health.background need permissions.health.data too: they widen what the app reads on Android, which that names, e.g. "data": ["steps", "sleep"].',
      );
    }
    return [];
  }
  if (!Array.isArray(data) || data.length === 0) {
    throw new NativeConfigError(
      'permissions.health.data must list what the app reads on Android, e.g. ["steps", "sleep"].',
    );
  }
  const permissions = (data as unknown[]).map((name) => {
    if (!HEALTH_DATA.includes(name as string)) {
      throw new NativeConfigError(
        `Unknown permissions.health.data ${JSON.stringify(name)}. Supported: ${HEALTH_DATA.join(', ')}.`,
      );
    }
    return HEALTH_CONNECT_PERMISSIONS[name as HealthData];
  });
  // `exerciseTime` and `workouts` are both the exercise sessions'.
  const reads = [...new Set(permissions)].filter((name) => name !== undefined);
  return reads.length > 0 ? [...reads, ...extras] : [];
};

const REMINDERS_OPTIONS = ['reason', 'googleTasks'];

/**
 * Whether `permissions.reminders` has the Android app read Google Tasks,
 * which takes the object form: the reason alone, as an app wrote it for iOS,
 * leaves Android as it is.
 */
const resolveGoogleTasks = (value: unknown): boolean => {
  // A reason, or nothing, which the other permissions' checks cover.
  if (!isObject(value)) return false;
  for (const [key, option] of Object.entries(value)) {
    // Angular CLI gives what angular.json leaves out as undefined.
    if (option !== undefined && !REMINDERS_OPTIONS.includes(key)) {
      throw new NativeConfigError(
        `Unknown permissions.reminders option "${key}". Supported: ${REMINDERS_OPTIONS.join(', ')}.`,
      );
    }
  }
  return resolveSwitch(
    'permissions.reminders.googleTasks',
    (value as RemindersOptions).googleTasks,
    "to read the person's Google Tasks with LynxReminders on Android",
  );
};

/**
 * A boolean option that's off by default, checked so that anything but
 * `true` or `false`, such as the string "false", is an error naming it.
 */
const resolveSwitch = (
  name: string,
  value: unknown,
  purpose: string,
): boolean => {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') {
    throw new NativeConfigError(
      `${name} ${JSON.stringify(value)} is not valid. Use true ${purpose}, or false.`,
    );
  }
  return value;
};

const checkBuildNumber = (option: string, value: unknown): void => {
  if (
    !Number.isInteger(value) ||
    (value as number) < 1 ||
    (value as number) > MAX_BUILD_NUMBER
  ) {
    throw new NativeConfigError(
      `${option} ${String(value)} is not valid. Use a whole number from 1 to ${MAX_BUILD_NUMBER}.`,
    );
  }
};

const WATCH_APP_EXAMPLE = '{ "path": "native/watch" }';

const WATCH_APP_KEYS: readonly string[] = [
  'path',
  'android',
] satisfies (keyof WatchAppOptions)[];

const WATCH_APP_ANDROID_KEYS: readonly string[] = [
  'buildNumber',
  'dependencies',
] satisfies (keyof WatchAppAndroidOptions)[];

/**
 * Checks `watchApp`, except for what's in its folder, which only a build reads,
 * and the Wear OS app's `dependencies`, which are checked with it as those of
 * `nativePlugins` are.
 */
export const resolveWatchApp = (value: unknown): boolean | WatchAppOptions => {
  if (value === undefined) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new NativeConfigError(
      `watchApp ${JSON.stringify(value)} is not valid. Use ${WATCH_APP_EXAMPLE} to build the watch app in that folder, true to only talk to a watch app with LynxWatchApp, or false.`,
    );
  }
  checkKeys('watchApp', value, WATCH_APP_KEYS);
  const { path, android } = value as Partial<
    Record<keyof WatchAppOptions, unknown>
  >;
  if (typeof path !== 'string' || !path.trim()) {
    throw new NativeConfigError(
      `watchApp needs the watch app's folder as path, relative to the project root, e.g. ${WATCH_APP_EXAMPLE}. Use true for an app whose watch app is built elsewhere.`,
    );
  }
  if (android === undefined) return { path };
  if (!isObject(android) || Array.isArray(android)) {
    throw new NativeConfigError(
      `watchApp.android ${JSON.stringify(android)} is not valid. Use an object with the Wear OS app's options: ${WATCH_APP_ANDROID_KEYS.join(', ')}.`,
    );
  }
  checkKeys('watchApp.android', android, WATCH_APP_ANDROID_KEYS);
  const { buildNumber } = android as WatchAppAndroidOptions;
  if (buildNumber !== undefined) {
    checkBuildNumber('watchApp.android.buildNumber', buildNumber);
  }
  return { path, android };
};

const checkKeys = (
  option: string,
  value: object,
  known: readonly string[],
): void => {
  const unknown = Object.keys(value).find((key) => !known.includes(key));
  if (unknown !== undefined) {
    throw new NativeConfigError(
      `${option} has an unknown option "${unknown}". Supported: ${known.join(', ')}.`,
    );
  }
};

/**
 * Whether `permissions.photos` asks for the photos on Android too. A key it
 * doesn't know is an error: one mistyped would leave the photos out of the
 * Android app without a word. The reason is checked with the others.
 */
const resolvePhotosOnAndroid = (
  photos: PermissionOptions['photos'],
): boolean => {
  if (typeof photos !== 'object') return false;
  for (const [key, option] of Object.entries(photos)) {
    // Angular CLI gives what angular.json leaves out as undefined.
    if (
      option !== undefined &&
      !['reason', 'required', 'android'].includes(key)
    ) {
      throw new NativeConfigError(
        `permissions.photos.${key} isn't an option. Supported: reason, android.`,
      );
    }
  }
  return resolveSwitch(
    'permissions.photos.android',
    photos.android,
    "to read the phone's photos on Android too, which Google Play reviews",
  );
};

/** What a Google OAuth client's ID looks like. */
const GOOGLE_CLIENT_ID = /^[A-Za-z0-9-]+\.apps\.googleusercontent\.com$/;

const GOOGLE_SIGN_IN_EXAMPLE =
  '{ "webClientId": "1234-abc.apps.googleusercontent.com", "iosClientId": "1234-def.apps.googleusercontent.com" }';

/**
 * Checks `googleSignIn`: off for `false` or nothing, and on for an object
 * with the web client's ID, which both platforms sign in for. The iOS
 * client's ID is checked as an ID here, and for being there when the iOS
 * project is generated, so an app built for Android alone needs none.
 */
const resolveGoogleSignIn = (
  value: unknown,
): ResolvedGoogleSignIn | undefined => {
  if (value === undefined || value === false) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new NativeConfigError(
      `googleSignIn ${JSON.stringify(value)} is not valid. Use an object of the app's Google OAuth client IDs, e.g. ${GOOGLE_SIGN_IN_EXAMPLE}, or false.`,
    );
  }
  const settings = value as Record<string, unknown>;
  for (const key of Object.keys(settings)) {
    if (key !== 'webClientId' && key !== 'iosClientId') {
      throw new NativeConfigError(
        `Unknown googleSignIn option "${key}". Supported: webClientId, iosClientId.`,
      );
    }
  }
  // Angular CLI fills each property the schema declares as undefined.
  const { webClientId, iosClientId } = settings;
  if (webClientId === undefined) {
    throw new NativeConfigError(
      `googleSignIn needs webClientId: the ID of the Google Cloud project's Web application OAuth client, which the ID token is issued for on both platforms, e.g. ${GOOGLE_SIGN_IN_EXAMPLE}.`,
    );
  }
  for (const [key, id] of [
    ['webClientId', webClientId],
    ['iosClientId', iosClientId],
  ] as const) {
    if (
      id !== undefined &&
      (typeof id !== 'string' || !GOOGLE_CLIENT_ID.test(id))
    ) {
      throw new NativeConfigError(
        `googleSignIn.${key} ${JSON.stringify(id)} is not a Google OAuth client ID. Copy the client ID from the Google Cloud console's Credentials page: it ends in .apps.googleusercontent.com.`,
      );
    }
  }
  return {
    webClientId: webClientId as string,
    ...(iosClientId !== undefined && { iosClientId: iosClientId as string }),
  };
};

/**
 * The URL scheme Google's page sends the iOS app back with: the iOS client's
 * ID backwards (`com.googleusercontent.apps.1234-def` for
 * `1234-def.apps.googleusercontent.com`), as the Google Cloud console shows
 * it. GoogleSignIn refuses to sign in unless Info.plist lists it.
 */
export const reversedGoogleClientId = (clientId: string): string =>
  clientId.split('.').reverse().join('.');

const MAP_EXAMPLE = '"map": { "androidApiKeyEnv": "GOOGLE_MAPS_API_KEY" }';

/**
 * What an API key can be made of. Google doesn't promise a form for its keys,
 * so this only catches what isn't one: a space or a line break copied with it,
 * a `$VARIABLE` nothing fills in, or an empty string.
 */
const API_KEY = /^[\w.-]+$/;

/**
 * Checks `map`: off for `false` or nothing, on for `true` or an object.
 * Whether there's a key is checked when the Android app is built
 * ({@link withMapKey}), so an app built for iOS alone needs none.
 */
const resolveMap = (value: unknown): MapOptions | undefined => {
  if (value === undefined || value === false) return undefined;
  if (value === true) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new NativeConfigError(
      `map ${JSON.stringify(value)} is not valid. Use true, false, or an object with the Google Maps key Android needs, e.g. ${MAP_EXAMPLE}.`,
    );
  }
  const settings = value as Record<string, unknown>;
  for (const key of Object.keys(settings)) {
    if (key !== 'androidApiKey' && key !== 'androidApiKeyEnv') {
      throw new NativeConfigError(
        `Unknown map option "${key}". Supported: androidApiKey, androidApiKeyEnv.`,
      );
    }
  }
  // Angular CLI fills each property the schema declares as undefined.
  const { androidApiKey, androidApiKeyEnv } = settings;
  if (androidApiKey !== undefined && androidApiKeyEnv !== undefined) {
    throw new NativeConfigError(
      'map has both androidApiKey and androidApiKeyEnv. Give the key, or the name of the environment variable that has it.',
    );
  }
  if (androidApiKey !== undefined) {
    if (typeof androidApiKey !== 'string' || !API_KEY.test(androidApiKey)) {
      throw new NativeConfigError(
        "map.androidApiKey is not an API key: it has a character none has, or is empty. Copy the key from the Google Cloud console's Credentials page.",
      );
    }
    return { androidApiKey };
  }
  if (androidApiKeyEnv === undefined) return {};
  if (typeof androidApiKeyEnv !== 'string' || !androidApiKeyEnv) {
    throw new NativeConfigError(
      `map.androidApiKeyEnv ${JSON.stringify(androidApiKeyEnv)} is not valid. Name the environment variable that has the key, e.g. ${MAP_EXAMPLE}.`,
    );
  }
  return { androidApiKeyEnv };
};

/**
 * The app with its Google Maps key read from the environment, for an Android
 * build of an app with `map`. A missing key fails here, before anything is
 * generated: Google's map without one is empty on the phone, with the
 * reason only in the device's log.
 */
export const withMapKey = (
  app: ResolvedApp,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedApp => {
  if (!app.map || app.map.androidApiKey) return app;
  const name = app.map.androidApiKeyEnv;
  if (!name) {
    throw new NativeConfigError(
      `map needs a Google Maps API key to build for Android, which shows Google's map in <map-view>. Make one for the Maps SDK for Android in the Google Cloud console, restrict it to this app (${app.id}), and give it in angular.json, e.g. ${MAP_EXAMPLE}. iOS shows Apple's map, which needs no key.`,
    );
  }
  const androidApiKey = env[name];
  if (!androidApiKey) {
    throw new NativeConfigError(
      `map.androidApiKeyEnv names ${name}, which isn't set in the environment.`,
    );
  }
  if (!API_KEY.test(androidApiKey)) {
    throw new NativeConfigError(
      `map.androidApiKeyEnv names ${name}, whose value is not an API key: it has a character none has.`,
    );
  }
  return { ...app, map: { androidApiKey } };
};

/**
 * Checks `inAppPurchases`: off for `false` or nothing, on for `true` or an
 * object. Whether the StoreKit configuration file is there is checked when
 * the iOS project is generated, which has the project root to find it in,
 * and only then, so an app built for Android alone needs none.
 */
const resolveInAppPurchases = (
  value: unknown,
): ResolvedInAppPurchases | undefined => {
  if (value === undefined || value === false) return undefined;
  const example = '{ "storeKitConfig": "src/Products.storekit" }';
  if (
    value !== true &&
    (typeof value !== 'object' || value === null || Array.isArray(value))
  ) {
    throw new NativeConfigError(
      `inAppPurchases ${JSON.stringify(value)} is not valid. Use true, false, or an object, e.g. ${example}.`,
    );
  }
  const settings = (value === true ? {} : value) as Record<string, unknown>;
  for (const key of Object.keys(settings)) {
    if (key !== 'storeKitConfig') {
      throw new NativeConfigError(
        `Unknown inAppPurchases option "${key}". Supported: storeKitConfig.`,
      );
    }
  }
  // Angular CLI fills each property the schema declares as undefined.
  const { storeKitConfig } = settings;
  if (storeKitConfig === undefined) return {};
  if (
    typeof storeKitConfig !== 'string' ||
    !storeKitConfig.toLowerCase().endsWith('.storekit')
  ) {
    throw new NativeConfigError(
      `inAppPurchases.storeKitConfig ${JSON.stringify(storeKitConfig)} is not a StoreKit configuration file. Give the path of the .storekit file Xcode makes (File > New > File > StoreKit Configuration File), relative to the project root, e.g. ${example}.`,
    );
  }
  return { storeKitConfig };
};

const PAY_EXAMPLE =
  '{ "country": "GB", "ios": { "merchantId": "merchant.com.example.shop" }, "android": { "environment": "test", "tokenization": { "gateway": "example", "gatewayMerchantId": "exampleGatewayMerchantId" } } }';

/** The part of {@link PAY_EXAMPLE} each platform needs, for its own errors. */
export const PAY_IOS_EXAMPLE =
  '"ios": { "merchantId": "merchant.com.example.shop" }';
export const PAY_ANDROID_EXAMPLE =
  '"android": { "environment": "test", "tokenization": { "gateway": "example", "gatewayMerchantId": "exampleGatewayMerchantId" } }';

/** What an Apple merchant ID looks like: Apple adds the `merchant.` itself. */
const APPLE_MERCHANT_ID = /^merchant\.[A-Za-z0-9.-]+$/;

/**
 * The settings of `value`, an object under `pay` named `path`, without the
 * properties left undefined: Angular CLI fills in each one the schema
 * declares. Throws for anything but an object, and for a key it doesn't know.
 */
const paySettings = (
  path: string,
  value: unknown,
  supported: readonly string[],
): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new NativeConfigError(
      `${path} ${JSON.stringify(value)} is not valid. Use an object, e.g. "pay": ${PAY_EXAMPLE}.`,
    );
  }
  const settings = Object.fromEntries(
    Object.entries(value).filter(([, setting]) => setting !== undefined),
  );
  for (const key of Object.keys(settings)) {
    if (!supported.includes(key)) {
      throw new NativeConfigError(
        `Unknown ${path} option "${key}". Supported: ${supported.join(', ')}.`,
      );
    }
  }
  return settings;
};

/**
 * Checks `pay.networks`: at least one of {@link PAY_NETWORKS}, each once.
 */
const resolvePayNetworks = (value: unknown): readonly PayNetwork[] => {
  if (value === undefined) return DEFAULT_PAY_NETWORKS;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some((network) => !PAY_NETWORKS.includes(network as PayNetwork))
  ) {
    throw new NativeConfigError(
      `pay.networks ${JSON.stringify(value)} is not valid. List the card networks the app's payment provider takes: ${PAY_NETWORKS.join(', ')}.`,
    );
  }
  return [...new Set(value as readonly PayNetwork[])];
};

/**
 * Checks `pay.ios`, or undefined when it says nothing.
 */
const resolvePayIos = (value: unknown): ResolvedPay['ios'] => {
  if (value === undefined) return undefined;
  const { merchantId } = paySettings('pay.ios', value, ['merchantId']);
  if (merchantId === undefined) return undefined;
  if (typeof merchantId !== 'string' || !APPLE_MERCHANT_ID.test(merchantId)) {
    throw new NativeConfigError(
      `pay.ios.merchantId ${JSON.stringify(merchantId)} is not an Apple merchant ID. Make one in Apple's developer account under Identifiers > Merchant IDs, and copy it whole: it starts with "merchant.", e.g. "merchant.com.example.shop".`,
    );
  }
  return { merchantId };
};

/**
 * Checks `pay.android`, or undefined when it says nothing.
 */
const resolvePayAndroid = (value: unknown): ResolvedPay['android'] => {
  if (value === undefined) return undefined;
  const settings = paySettings('pay.android', value, [
    'environment',
    'tokenization',
  ]);
  if (Object.keys(settings).length === 0) return undefined;
  const environment = settings['environment'] as PayEnvironment;
  if (!PAY_ENVIRONMENTS.includes(environment)) {
    throw new NativeConfigError(
      `pay.android.environment ${JSON.stringify(environment)} is not valid. Use "test", which charges nobody, or "production" once Google has approved the app.`,
    );
  }
  const tokenization = settings['tokenization'];
  const parameters =
    typeof tokenization === 'object' &&
    tokenization !== null &&
    !Array.isArray(tokenization)
      ? (tokenization as Record<string, unknown>)
      : {};
  // Google Pay takes strings only, and refuses to open for a request with
  // both: a gateway decrypts the card itself, with a key of its own.
  if (
    Object.values(parameters).some(
      (parameter) => typeof parameter !== 'string' || !parameter,
    ) ||
    'gateway' in parameters === 'publicKey' in parameters
  ) {
    throw new NativeConfigError(
      `pay.android.tokenization ${JSON.stringify(tokenization)} is not valid. Copy the tokenization parameters from the payment provider's Google Pay page, each a string: "gateway" and what it needs beside it, e.g. ${PAY_ANDROID_EXAMPLE}, or "publicKey" to decrypt the cards on the app's own server.`,
    );
  }
  return {
    environment,
    tokenization: parameters as Readonly<Record<string, string>>,
  };
};

/**
 * Checks `pay`: off for `false` or nothing, and on for an object that says
 * which country the payments are processed in. Whether `ios` and `android`
 * are there is checked when each project is generated, so an app built for
 * one platform needs only its half.
 */
const resolvePay = (
  value: unknown,
  appName: string,
): ResolvedPay | undefined => {
  if (value === undefined || value === false) return undefined;
  const settings = paySettings('pay', value, [
    'merchantName',
    'country',
    'networks',
    'ios',
    'android',
  ]);
  const { merchantName = appName, country } = settings;
  if (typeof merchantName !== 'string' || !merchantName.trim()) {
    throw new NativeConfigError(
      `pay.merchantName ${JSON.stringify(merchantName)} is not valid. Use the business's name as the payment sheet should show it, or leave it out to use the app's name.`,
    );
  }
  if (typeof country !== 'string' || !/^[A-Z]{2}$/.test(country)) {
    throw new NativeConfigError(
      `pay.country ${JSON.stringify(country)} is not valid. Use the two-letter code, in capitals, of the country the payment provider processes the payments in, e.g. "pay": ${PAY_EXAMPLE}.`,
    );
  }
  const ios = resolvePayIos(settings['ios']);
  const android = resolvePayAndroid(settings['android']);
  return {
    merchantName,
    country,
    networks: resolvePayNetworks(settings['networks']),
    ...(ios && { ios }),
    ...(android && { android }),
  };
};

const GAMES_EXAMPLE =
  '{ "android": { "projectId": "123456789012" }, "achievements": { "first-win": { "ios": "first_win", "android": "CgkI…AQ" } } }';

/** The most characters App Store Connect takes for an ID. */
const MAX_APPLE_GAME_ID = 100;
/** The fewest and most steps Play Console takes for an achievement. */
const LEAST_GAME_STEPS = 2;
const MOST_GAME_STEPS = 10_000;

/**
 * Checks an object of `games` and its keys. One with nothing in it is a
 * mistake rather than a way to turn something off, and Angular CLI hands an
 * empty one over with its keys set to undefined, so those are no entries.
 */
const gameEntries = (
  name: string,
  value: unknown,
  { keys, use }: { readonly keys?: readonly string[]; readonly use: string },
): (readonly [string, unknown])[] => {
  const entries =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.entries(value).filter(([, entry]) => entry !== undefined)
      : [];
  if (entries.length === 0) {
    throw new NativeConfigError(
      `${name} ${JSON.stringify(value)} is not valid. ${use}`,
    );
  }
  for (const [key] of entries) {
    if (keys && !keys.includes(key)) {
      throw new NativeConfigError(
        `Unknown ${name} option "${key}". Supported: ${keys.join(', ')}.`,
      );
    }
    if (!key.trim()) {
      throw new NativeConfigError(
        `${name} has an entry without a name. Give it the name the app's code uses, such as "first-win".`,
      );
    }
  }
  return entries;
};

/**
 * Checks the store IDs the achievements, or the leaderboards, have.
 */
const checkGameIds = (
  name: string,
  entries: readonly (readonly [string, Readonly<Record<string, unknown>>])[],
): void => {
  for (const store of ['ios', 'android'] as const) {
    const names = new Map<unknown, string>();
    for (const [key, entry] of entries) {
      const id = entry[store];
      if (id === undefined) continue;
      const option = `${name}.${key}.${store}`;
      if (typeof id !== 'string' || !/^\S+$/.test(id)) {
        throw new NativeConfigError(
          `${option} ${JSON.stringify(id)} is not an ID. Copy it from ${store === 'ios' ? 'App Store Connect' : 'Play Console'}.`,
        );
      }
      if (store === 'ios' && id.length > MAX_APPLE_GAME_ID) {
        throw new NativeConfigError(
          `${option} has ${id.length} characters. App Store Connect's IDs have at most ${MAX_APPLE_GAME_ID}.`,
        );
      }
      const other = names.get(id);
      if (other !== undefined) {
        throw new NativeConfigError(
          `${name}.${other} and ${name}.${key} have the same ${store} ID, ${JSON.stringify(id)}. Each needs its own.`,
        );
      }
      names.set(id, key);
    }
  }
};

const resolveAchievements = (value: unknown): ResolvedGames['achievements'] => {
  if (value === undefined) return {};
  const name = 'games.achievements';
  const achievements = gameEntries(name, value, {
    use: 'Give each achievement a name of your own and its ID in each store, e.g. { "first-win": { "ios": "first_win", "android": "CgkI…AQ" } }, or leave achievements out.',
  }).map(([key, given]) => {
    const entry = Object.fromEntries(
      gameEntries(`${name}.${key}`, given, {
        keys: ['ios', 'android', 'steps'],
        use: 'Use an object of its ID in each store, e.g. { "ios": "first_win", "android": "CgkI…AQ" }.',
      }),
    );
    const { steps } = entry;
    if (
      steps !== undefined &&
      (!Number.isInteger(steps) ||
        (steps as number) < LEAST_GAME_STEPS ||
        (steps as number) > MOST_GAME_STEPS)
    ) {
      throw new NativeConfigError(
        `${name}.${key}.steps ${JSON.stringify(steps)} is not valid. Use a whole number from ${LEAST_GAME_STEPS} to ${MOST_GAME_STEPS}, the same as Play Console has for it, or leave it out for an achievement that's earned at once.`,
      );
    }
    return [key, entry] as const;
  });
  checkGameIds(name, achievements);
  return Object.fromEntries(achievements);
};

const resolveLeaderboards = (value: unknown): ResolvedGames['leaderboards'] => {
  if (value === undefined) return {};
  const name = 'games.leaderboards';
  const leaderboards = gameEntries(name, value, {
    use: 'Give each leaderboard a name of your own and its ID in each store, e.g. { "high-score": { "ios": "high_score", "android": "CgkI…Aw" } }, or leave leaderboards out.',
  }).map(([key, given]) => {
    const entry = Object.fromEntries(
      gameEntries(`${name}.${key}`, given, {
        keys: ['ios', 'android', 'score'],
        use: 'Use an object of its ID in each store, e.g. { "ios": "high_score", "android": "CgkI…Aw" }.',
      }),
    );
    const { score } = entry;
    if (score !== undefined && score !== 'number' && score !== 'time') {
      throw new NativeConfigError(
        `${name}.${key}.score ${JSON.stringify(score)} is not valid. Use "number", or "time" for scores in milliseconds.`,
      );
    }
    return [key, entry] as const;
  });
  checkGameIds(name, leaderboards);
  return Object.fromEntries(leaderboards);
};

/**
 * Checks `games`: off for `false` or nothing, on for `true` or an object. An
 * ID that's there is checked whatever is being built, and one that's missing
 * only by the platform that needs it ({@link iosGames},
 * {@link androidGames}), so an app built for one store needs nothing from the
 * other.
 */
const resolveGames = (value: unknown): ResolvedGames | undefined => {
  if (value === undefined || value === false) return undefined;
  if (value === true) return { achievements: {}, leaderboards: {} };
  const { android, achievements, leaderboards } = Object.fromEntries(
    gameEntries('games', value, {
      keys: ['android', 'achievements', 'leaderboards'],
      use: `Use an object, e.g. ${GAMES_EXAMPLE}, true to sign in with Game Center on iOS alone, or false.`,
    }),
  );
  let projectId: unknown;
  if (android !== undefined) {
    ({ projectId } = Object.fromEntries(
      gameEntries('games.android', android, {
        keys: ['projectId'],
        use: 'Use { "projectId": "123456789012" }, or leave android out of an app that is built for iOS alone.',
      }),
    ));
    if (typeof projectId !== 'string' || !/^\d+$/.test(projectId)) {
      throw new NativeConfigError(
        `games.android.projectId ${JSON.stringify(projectId)} is not valid. Use the number Play Console shows as the project ID on the game's Play Games Services configuration page, in quotes, e.g. "123456789012".`,
      );
    }
  }
  return {
    ...(projectId !== undefined && { projectId: projectId as string }),
    achievements: resolveAchievements(achievements),
    leaderboards: resolveLeaderboards(leaderboards),
  };
};

/**
 * The achievements and leaderboards with one store's IDs, all of them there.
 */
const storeGames = (
  games: ResolvedGames,
  store: 'ios' | 'android',
): PlatformGames => {
  const id = (option: string, entry: { ios?: string; android?: string }) => {
    const given = entry[store];
    if (given === undefined) {
      throw new NativeConfigError(
        `${option} needs ${store} to build for ${store === 'ios' ? 'iOS: the ID it has in App Store Connect' : 'Android: the ID Play Console gave it'}.`,
      );
    }
    return given;
  };
  return {
    achievements: Object.fromEntries(
      Object.entries(games.achievements).map(([name, entry]) => [
        name,
        {
          id: id(`games.achievements.${name}`, entry),
          ...(entry.steps !== undefined && { steps: entry.steps }),
        },
      ]),
    ),
    leaderboards: Object.fromEntries(
      Object.entries(games.leaderboards).map(([name, entry]) => [
        name,
        {
          id: id(`games.leaderboards.${name}`, entry),
          score: entry.score ?? 'number',
        },
      ]),
    ),
  };
};

/**
 * What the iOS app has of `games`, or undefined when it's off.
 *
 * @throws NativeConfigError naming the achievement or leaderboard that has no
 * ID in App Store Connect.
 */
export const iosGames = (app: ResolvedApp): PlatformGames | undefined =>
  app.games && storeGames(app.games, 'ios');

/**
 * What the Android app has of `games`, or undefined when it's off.
 *
 * @throws NativeConfigError for a missing project ID, without which Google
 * can't tell which game is asking, or a missing Play Console ID.
 */
export const androidGames = (
  app: ResolvedApp,
): (PlatformGames & { readonly projectId: string }) | undefined => {
  if (!app.games) return undefined;
  const { projectId } = app.games;
  if (projectId === undefined) {
    throw new NativeConfigError(
      `games needs android.projectId to build for Android: the number Play Console shows as the project ID on the game's Play Games Services configuration page, e.g. "games": ${GAMES_EXAMPLE}.`,
    );
  }
  return { projectId, ...storeGames(app.games, 'android') };
};

/**
 * Checks `wifi`: an object of the two switches, each a boolean, since the
 * generators keep the module, the entitlements and the permissions for any
 * truthy value. Reading the network's name needs the person's location on
 * both platforms, so `readCurrentNetwork` needs `permissions.location`, whose
 * reason iOS shows: without it, iOS shows no prompt and the name stays hidden.
 */
const resolveWifi = (
  wifi: unknown,
  permissions: Partial<Record<Permission, string>>,
): ResolvedWifi => {
  if (wifi === undefined) return { join: false, readCurrentNetwork: false };
  if (typeof wifi !== 'object' || wifi === null || Array.isArray(wifi)) {
    throw new NativeConfigError(
      `wifi ${JSON.stringify(wifi)} is not valid. Use an object of the parts of LynxWifi the app uses, e.g. { "join": true, "readCurrentNetwork": true }.`,
    );
  }
  for (const key of Object.keys(wifi)) {
    if (key !== 'join' && key !== 'readCurrentNetwork') {
      throw new NativeConfigError(
        `Unknown wifi option "${key}". Supported: join, readCurrentNetwork.`,
      );
    }
  }
  const { join, readCurrentNetwork } = wifi as WifiOptions;
  const resolved = {
    join: resolveSwitch(
      'wifi.join',
      join,
      'to join Wi-Fi networks with LynxWifi',
    ),
    readCurrentNetwork: resolveSwitch(
      'wifi.readCurrentNetwork',
      readCurrentNetwork,
      "to read the phone's Wi-Fi network with LynxWifi",
    ),
  };
  if (resolved.readCurrentNetwork && !permissions.location) {
    throw new NativeConfigError(
      'wifi.readCurrentNetwork needs permissions.location too: iOS and Android give the network\'s name only to an app with the person\'s location. Add the reason iOS shows, e.g. "permissions": { "location": "Find your Wi-Fi network to set up the device" }.',
    );
  }
  return resolved;
};

/**
 * Checks `textScaling` and gives it its default, on. A cap below 1 would make
 * the default text smaller than the app was designed at, so it's caught here,
 * where the message can name the option.
 */
const resolveTextScaling = (
  textScaling: boolean | TextScaling | undefined,
): ResolvedTextScaling => {
  if (textScaling === undefined || textScaling === true) {
    return { enabled: true };
  }
  if (textScaling === false) return { enabled: false };
  const max = textScaling.max;
  if (max === undefined) return { enabled: true };
  if (typeof max !== 'number' || !Number.isFinite(max) || max < 1) {
    throw new NativeConfigError(
      `textScaling.max ${String(max)} is not valid. Use a number of at least 1, such as 1.6, or "textScaling": false to keep the text at its default size.`,
    );
  }
  return { enabled: true, max };
};

/**
 * A shortcut's ID as part of a Swift type name or an Android resource name,
 * neither of which takes a hyphen: `show-photos` → `show_photos`.
 */
export const shortcutIdentifier = (id: string): string => id.replace(/-/g, '_');

const WIDGET_EXAMPLE =
  '{ "id": "walk", "name": "Today\'s walk", "sizes": ["small", "medium"] }';

/**
 * Checks `widgets`, here rather than in Xcode or Gradle, whose errors would be
 * about the code and resources made from it.
 */
const resolveWidgets = (value: unknown): readonly ResolvedWidget[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new NativeConfigError(
      `widgets must list the app's widgets, e.g. [${WIDGET_EXAMPLE}].`,
    );
  }
  if (value.length > MAX_WIDGETS) {
    throw new NativeConfigError(
      `widgets lists ${value.length}. An app can have no more than ${MAX_WIDGETS}.`,
    );
  }
  const identifiers = new Set<string>();
  return (value as unknown[]).map((entry, index) => {
    const widget = (entry ?? {}) as Partial<
      Record<keyof WidgetOptions, unknown>
    >;
    const { id, sizes, showWhenLocked } = widget;
    if (typeof id !== 'string' || !SHORTCUT_ID.test(id)) {
      throw new NativeConfigError(
        `widgets[${index}].id "${String(id)}" is not valid. Use letters, digits, hyphens and underscores, starting with a letter, e.g. "walk".`,
      );
    }
    // As for the shortcuts: Swift, Kotlin and Android's resources are named
    // after the ID.
    const identifier = shortcutIdentifier(id).toLowerCase();
    if (identifiers.has(identifier)) {
      throw new NativeConfigError(
        `widgets has two entries with the id "${id}". Each needs its own (a hyphen and an underscore count as the same, and so do capitals).`,
      );
    }
    identifiers.add(identifier);

    const name = typeof widget.name === 'string' ? widget.name.trim() : '';
    if (!name || hasControlCharacter(name)) {
      throw new NativeConfigError(
        `widgets "${id}" needs a name on one line, which the phone lists it under, e.g. "Today's walk".`,
      );
    }
    const { description } = widget;
    if (
      description !== undefined &&
      (typeof description !== 'string' || hasControlCharacter(description))
    ) {
      throw new NativeConfigError(
        `widgets "${id}" has a description that isn't text on one line.`,
      );
    }
    if (
      !Array.isArray(sizes) ||
      sizes.length === 0 ||
      new Set(sizes).size !== sizes.length ||
      sizes.some((size) => !WIDGET_SIZES.includes(size as WidgetSize))
    ) {
      throw new NativeConfigError(
        `widgets "${id}" has the sizes ${JSON.stringify(sizes)}. List one or more of ${WIDGET_SIZES.join(', ')}, each once, e.g. ["small", "medium"].`,
      );
    }
    return {
      id,
      name,
      ...(description?.trim() && { description: description.trim() }),
      sizes: sizes as WidgetSize[],
      showWhenLocked: resolveSwitch(
        `widgets "${id}" showWhenLocked`,
        showWhenLocked,
        "to show what's in the widget while the phone is locked",
      ),
    };
  });
};

const LIVE_ACTIVITY_EXAMPLE = '{ "kind": "timer" }';
const LIVE_ACTIVITY_KEYS = ['kind', 'swift', 'channel'];

/**
 * Checks `liveActivities`, except for what only one platform reads: the Swift
 * and the channel, which {@link androidLiveActivities} and the iOS generator
 * check when they build for theirs.
 */
const resolveLiveActivities = (
  value: unknown,
): readonly ResolvedLiveActivity[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new NativeConfigError(
      `liveActivities must list the app's kinds of live activity, e.g. [${LIVE_ACTIVITY_EXAMPLE}].`,
    );
  }
  const names = new Set<string>();
  return (value as unknown[]).map((entry, index) => {
    const activity = (entry ?? {}) as Record<string, unknown>;
    const { kind, swift, channel } = activity as Partial<
      Record<keyof LiveActivityOptions, unknown>
    >;
    if (typeof kind !== 'string' || !SHORTCUT_ID.test(kind)) {
      throw new NativeConfigError(
        `liveActivities[${index}].kind "${String(kind)}" is not valid. Use letters, digits, hyphens and underscores, starting with a letter, e.g. "timer".`,
      );
    }
    const unknown = Object.keys(activity).find(
      (key) => !LIVE_ACTIVITY_KEYS.includes(key),
    );
    if (unknown !== undefined) {
      throw new NativeConfigError(
        `liveActivities "${kind}" has an unknown option "${unknown}". Supported: ${LIVE_ACTIVITY_KEYS.join(', ')}.`,
      );
    }
    const name = pascalCase(kind);
    // Its Swift type would hide ActivityKit's own ActivityAttributes.
    if (name.toLowerCase() === 'activity') {
      throw new NativeConfigError(
        `liveActivities can't have the kind "${kind}": Apple's ActivityKit has a type of the name its Swift would get. Name what the activity is about, e.g. "timer".`,
      );
    }
    if (names.has(name.toLowerCase())) {
      throw new NativeConfigError(
        `liveActivities has two entries of the kind "${kind}". Each needs its own, also without its hyphens, underscores and capitals.`,
      );
    }
    names.add(name.toLowerCase());
    for (const [key, text] of [
      ['swift', swift],
      ['channel', channel],
    ] as const) {
      if (text !== undefined && (typeof text !== 'string' || !text.trim())) {
        throw new NativeConfigError(
          `liveActivities "${kind}" has the ${key} ${JSON.stringify(text)}. Use ${key === 'swift' ? 'the path of a folder of Swift, e.g. "live-activities/timer"' : 'the id of one of notifications.channels, e.g. "timers"'}.`,
        );
      }
    }
    return {
      kind,
      name,
      ...(swift !== undefined && { swift: swift as string }),
      ...(channel !== undefined && { channel: channel as string }),
    };
  });
};

/**
 * `greeter-kit` → `GreeterKit`, for the name of a Swift type.
 */
export const pascalCase = (name: string): string =>
  name
    .split(/[^A-Za-z0-9]+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

/**
 * The app's live activities on Android, each with its notification channel.
 *
 * @throws NativeConfigError without `permissions.notifications`, which puts
 * the code that posts them in the app, or for a channel the app hasn't got.
 */
export const androidLiveActivities = (
  app: ResolvedApp,
): readonly { readonly kind: string; readonly channel: string }[] => {
  if (app.liveActivities.length === 0) return [];
  if (!app.notifications) {
    throw new NativeConfigError(
      'liveActivities needs permissions.notifications too to build for Android, which shows a live activity as a notification. Add it, e.g. "permissions": { "notifications": "Shows how long your timer has left" }.',
    );
  }
  const { channels } = app.notifications;
  return app.liveActivities.map(({ kind, channel: id }) => {
    const channel =
      id === undefined ? channels[0]! : channels.find((each) => each.id === id);
    if (!channel) {
      throw new NativeConfigError(
        `liveActivities "${kind}" has the channel "${id}", which notifications.channels doesn't list. It has ${channels.map((each) => `"${each.id}"`).join(', ')}.`,
      );
    }
    if (channel.importance === 'min') {
      throw new NativeConfigError(
        `liveActivities "${kind}" is in the channel "${channel.id}", whose importance is "min". Android shows nothing of that kind as a Live Update. Use "low" or more, or another channel.`,
      );
    }
    return { kind, channel: channel.id };
  });
};

/**
 * Checks each shortcut and gives it its default phrase. What's wrong is
 * caught here, where the message can name the option: the Swift and XML the
 * generators write from these would otherwise fail in Xcode's App Intents
 * step or in Gradle, far from angular.json.
 */
const resolveShortcuts = (
  shortcuts: readonly AppShortcut[],
): readonly ResolvedShortcut[] => {
  if (shortcuts.length > MAX_SHORTCUTS) {
    throw new NativeConfigError(
      `shortcuts lists ${shortcuts.length}. iOS takes no more than ${MAX_SHORTCUTS} from an app.`,
    );
  }
  const identifiers = new Set<string>();
  const heard = new Set<string>();
  return shortcuts.map((entry, index) => {
    // compact() leaves undefined where angular.json has an empty object.
    const shortcut = (entry ?? {}) as Partial<AppShortcut>;
    const { id, route, symbol } = shortcut;
    if (typeof id !== 'string' || !SHORTCUT_ID.test(id)) {
      throw new NativeConfigError(
        `shortcuts[${index}].id "${id}" is not valid. Use letters, digits, hyphens and underscores, starting with a letter, e.g. "show-photos".`,
      );
    }
    // The Swift type and the Android resources are named after the ID with
    // its hyphens as underscores, so two IDs a hyphen apart would share them.
    const identifier = shortcutIdentifier(id).toLowerCase();
    if (identifiers.has(identifier)) {
      throw new NativeConfigError(
        `shortcuts has two entries with the id "${id}". Each needs its own (a hyphen and an underscore count as the same, and so do capitals).`,
      );
    }
    identifiers.add(identifier);

    const title =
      typeof shortcut.title === 'string' ? shortcut.title.trim() : '';
    if (!title || hasControlCharacter(title)) {
      throw new NativeConfigError(
        `shortcuts "${id}" needs a title on one line, the name the phone lists it under, e.g. "Show photos".`,
      );
    }

    const phrases = (
      shortcut.phrases ?? [`${title} in ${APP_NAME_PLACEHOLDER}`]
    ).map((phrase) => (typeof phrase === 'string' ? phrase.trim() : ''));
    if (phrases.length === 0) {
      throw new NativeConfigError(
        `shortcuts "${id}" has no phrases. Give Siri at least one, e.g. "${title} in ${APP_NAME_PLACEHOLDER}", or leave phrases out for that one.`,
      );
    }
    for (const phrase of phrases) {
      if (
        !phrase.includes(APP_NAME_PLACEHOLDER) ||
        hasControlCharacter(phrase)
      ) {
        throw new NativeConfigError(
          `shortcuts "${id}" has the phrase "${phrase}", which doesn't name the app. Siri only listens for phrases that do: put ${APP_NAME_PLACEHOLDER} where the app's name is said, e.g. "${title} in ${APP_NAME_PLACEHOLDER}".`,
        );
      }
      // Siri couldn't tell which of two shortcuts a phrase they share means.
      const spoken = phrase.toLowerCase();
      if (heard.has(spoken)) {
        throw new NativeConfigError(
          `shortcuts has the phrase "${phrase}" twice. Siri needs each phrase to mean one shortcut.`,
        );
      }
      heard.add(spoken);
    }

    if (
      route !== undefined &&
      (typeof route !== 'string' ||
        !route.startsWith('/') ||
        hasControlCharacter(route))
    ) {
      throw new NativeConfigError(
        `shortcuts "${id}" has the route "${route}". Give the path the router navigates to, starting with "/", e.g. "/photos".`,
      );
    }
    if (
      symbol !== undefined &&
      (typeof symbol !== 'string' || !SF_SYMBOL.test(symbol))
    ) {
      throw new NativeConfigError(
        `shortcuts "${id}" has the symbol "${symbol}", which is not an SF Symbol's name, e.g. "arrow.clockwise".`,
      );
    }
    return {
      id,
      title,
      phrases,
      ...(route !== undefined && { route }),
      ...(symbol !== undefined && { symbol }),
    };
  });
};

/**
 * The shared splash with a platform's own over it: each value the platform
 * sets replaces the shared one, dark mode's too. Each platform's is checked
 * whole, under the platform's name (`android.splash`): a shared `imageWidth`
 * with a platform's `image` is a whole splash. The shared one is checked
 * alone only for a platform that takes it as it is.
 */
const resolvePlatformSplashes = (
  shared: SplashOptions,
  ios: SplashOptions | undefined,
  android: SplashOptions | undefined,
): ResolvedApp['splash'] => {
  const forPlatform = (
    own: SplashOptions | undefined,
    name: string,
  ): ResolvedSplash =>
    own
      ? resolveSplash(
          { ...shared, ...own, dark: { ...shared.dark, ...own.dark } },
          name,
        )
      : resolveSplash(shared);
  return {
    ios: forPlatform(ios, 'ios.splash'),
    android: forPlatform(android, 'android.splash'),
  };
};

/**
 * Checks the splash options, and gives dark mode the light values it doesn't
 * set. The images themselves are read when the project is generated.
 */
const resolveSplash = (
  splash: SplashOptions,
  name = 'splash',
): ResolvedSplash => {
  const { image, imageWidth, backgroundColor } = splash;
  const dark = splash.dark ?? {};
  for (const [option, file] of [
    [`${name}.image`, image],
    [`${name}.dark.image`, dark.image],
  ] as const) {
    if (
      file !== undefined &&
      (typeof file !== 'string' || !file.toLowerCase().endsWith('.png'))
    ) {
      throw new NativeConfigError(
        `${option} "${file}" is not a PNG file. Give the path of a PNG with transparency, relative to the project root.`,
      );
    }
  }
  for (const [option, color] of [
    [`${name}.backgroundColor`, backgroundColor],
    [`${name}.dark.backgroundColor`, dark.backgroundColor],
  ] as const) {
    if (
      color !== undefined &&
      (typeof color !== 'string' || !ICON_BACKGROUND_COLOR.test(color))
    ) {
      throw new NativeConfigError(
        `${option} "${color}" is not a color. Use #RRGGBB or #RGB, e.g. "#09090B".`,
      );
    }
  }
  // The dark image takes its size from imageWidth too, and a light mode
  // without an image while dark mode has one would be a mistake.
  if (dark.image !== undefined && image === undefined) {
    throw new NativeConfigError(
      `${name}.dark.image needs ${name}.image too: dark mode has an image of its own only where light mode has one.`,
    );
  }
  if (image !== undefined) {
    if (
      typeof imageWidth !== 'number' ||
      !Number.isFinite(imageWidth) ||
      imageWidth <= 0
    ) {
      throw new NativeConfigError(
        `${name}.imageWidth ${imageWidth === undefined ? 'is missing' : `${imageWidth} is not valid`}. Give the image's width on screen in points and dp, e.g. 200: a phone's screen is about 400 across.`,
      );
    }
  } else if (imageWidth !== undefined) {
    throw new NativeConfigError(
      `${name}.imageWidth needs ${name}.image: it sets how wide the image is drawn.`,
    );
  }
  return {
    ...(image !== undefined && { imageWidth }),
    light: { image, backgroundColor },
    dark: {
      image: dark.image ?? image,
      backgroundColor: dark.backgroundColor ?? backgroundColor,
    },
  };
};

/**
 * `my-app` → `myapp`: a project name as one app ID segment.
 */
const toIdSegment = (projectName: string): string => {
  const segment = projectName.toLowerCase().replace(/[^a-z0-9]/g, '');
  return /^[a-z]/.test(segment) ? segment : `app${segment}`;
};

/**
 * Drops `undefined` values and the objects left empty by that. Angular CLI
 * fills in every property its schema declares for a nested option object,
 * as `undefined` when the user didn't set it, so `ios: {}` arrives as
 * `{ teamId: undefined, signing: { keyIdEnv: undefined, ... } }`, which
 * would read as "signing configured, but incomplete".
 */
export const compact = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(compact);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const entries = Object.entries(value)
    .map(([key, entry]) => [key, compact(entry)] as const)
    .filter(([, entry]) => entry !== undefined);
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
};
