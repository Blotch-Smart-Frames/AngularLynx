import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import type { NativeFeatures } from '@blotch/angular-lynx-native';

import { REPO_ROOT } from '../../../release/src/packages.ts';

import { CheckError, check, step } from '../process.ts';
import {
  buildFromBundle,
  loadNativePackage,
  type Platform,
  readAngularJson,
} from './native-package.ts';

/**
 * The projects `ng build --platform` generates with code left out, which the
 * E2E app, with a fixture for every feature, never gets: no canvas at all
 * (issue #837), the build most apps get, and a canvas that draws only in 2D
 * (#847), what a chart or a signature pad gets.
 *
 * The first is also built without `permissions.biometrics`,
 * `permissions.camera` and `permissions.savePhotos`, as most apps are, which
 * leaves the biometrics module (#918), the barcode scanner's (#917), the
 * image picker's camera (#919) and the photo library's (#927) out. The E2E app asks for all three, so its own
 * build has the modules. Both are built
 * without `storeReview`, `calendar`, `permissions.tracking`,
 * `permissions.nfc`, `permissions.microphone`, `permissions.contacts`,
 * `permissions.notifications`, `permissions.location` and
 * `permissions.stepHistory` (and `no-canvas` without `motion` and
 * `permissions.motion`), which the E2E app sets and most apps don't (#931,
 * #926, #920, #935, #921, #922, #925, #929, #916, #973), and without
 * `pushNotifications`, which leaves the push module out of both shells, with
 * iOS's aps-environment entitlement and Android's Firebase (#930), and
 * without `signInWithApple`, which leaves the iOS shell's
 * Sign in with Apple module and its entitlement out (#932), and without
 * `shareTarget`, which leaves the share target module out of both shells,
 * with the iOS Share Extension and its App Group (#936), and without
 * `inAppPurchases`, which leaves the purchases module out of both shells,
 * with Android's Play Billing Library (#933), and without `googleSignIn`,
 * which leaves the Google sign-in module out of both shells, with Google's
 * Swift package and Android's Credential Manager (#934), and without `pay`,
 * which leaves the payment module and `<pay-button>` out of both shells, with
 * iOS's Apple Pay entitlement and Google Pay's library, and without
 * `walletPasses`, which leaves the wallet module and `<add-to-wallet-button>`
 * out of both shells, with Google's two libraries on Android, and without
 * `backgroundAudio`, which leaves Android's playback service and iOS's audio
 * background mode out (#928), and without `backgroundRecording`, which goes
 * with the microphone and leaves Android's recording service out (#1038).
 * `no-canvas` is
 * built without angular.json's `filePicker` too, which leaves the file picker
 * module and MainActivity's launcher for it out (#924), while the E2E app
 * sets it. It's also built as an app that never calls
 * `crypto.getRandomValues()`, which leaves the `AngularLynxCrypto` module and
 * MainActivity's lines for it out, and `canvas-2d` as one that does, which
 * keeps them. The same goes for `WebSocket` and the `AngularLynxWebSocket`
 * module. Both are built without `weather`, which leaves the iOS shell's
 * WeatherKit module and its entitlement out. Neither has `widgets`, which
 * leaves out the Home Screen's widgets: the iOS shell's two WidgetKit
 * extensions with their App Group, Android's receivers and the module in both.
 * On iOS `canvas-2d` has a live activity, whose extension then has no widget
 * and no App Group. On Android a live activity needs the notifications that
 * the variants leave out, so neither has one there.
 *
 * The first also has a native plugin, examples/native-plugin's, so the
 * registration the builder writes for one is compiled too: unit tests read
 * the Swift and Kotlin it writes, but only Xcode and Gradle check the Lynx
 * calls in it and the plugin's classes they name.
 *
 * The E2E app turns on both parts of angular.json's `wifi` (#923). `no-canvas`
 * is built without it, which leaves the Wi-Fi module out, and `canvas-2d`
 * with `"join": true` alone, which keeps the module without its location
 * code (`// angular-lynx:wifi-read`): only a build shows the module still
 * compiles once those lines are taken out.
 *
 * The E2E app asks for `permissions.location`, `permissions.locationAlways`
 * and `backgroundLocation` (#1007). `canvas-2d` keeps the location alone, as
 * an app that finds the phone only while it's in use, which keeps the
 * geolocation module without its Always and area code
 * (`// angular-lynx:location-always`), Android's area receiver, its location
 * service and iOS's location background mode.
 *
 * The E2E app leaves `games` out, unlike every other option: Game Center and
 * Play Games Services sign the person in as an app with it starts, and their
 * screen may cover the page a flow is on. `canvas-2d` has it instead, and
 * games.ts opens the app it builds, by itself.
 *
 * The E2E app also sets `permissions.stepHistory`, which reads
 * `LynxMotion.stepsBetween()`'s history from Health Connect on Android
 * (#1363). `no-canvas` leaves `motion` out, and so the step counter with it;
 * `canvas-2d` keeps `motion` and `permissions.motion` without
 * `permissions.stepHistory`, an app that counts steps from now, which keeps
 * the step counter's module without its Health Connect lines
 * (`// angular-lynx:step-history`).
 *
 * The E2E app sets `permissions.health` too, whose module reads Health
 * Connect on Android with the same client library, permission screen and
 * screen that says why the app reads it (`// angular-lynx:health-connect`).
 * `no-canvas` keeps it, so those are compiled once without the step history,
 * and `canvas-2d` has neither, which leaves them out.
 *
 * The E2E app sets angular.json's `map` too, with `permissions.location`.
 * `canvas-2d` is built without it, which leaves `<map-view>` out of both
 * shells, with Google's Maps library and key on Android. `no-canvas` keeps
 * the map without the location, as an app that only shows places, which
 * takes the lines that look for the person out of it
 * (`// angular-lynx:map-location`).
 */
export const VARIANTS: readonly {
  readonly name: string;
  readonly features: NativeFeatures;
  readonly biometrics: boolean;
  readonly filePicker: boolean;
  readonly camera: boolean;
  readonly savePhotos: boolean;
  /** Whether it sets `"wifi": { "join": true }`, and no more of `wifi`. */
  readonly wifiJoin: boolean;
  /**
   * Whether it keeps `permissions.location`, without `locationAlways` or
   * `backgroundLocation`.
   */
  readonly location: boolean;
  /**
   * Whether it keeps `motion` and `permissions.motion`, without
   * `permissions.stepHistory`.
   */
  readonly stepCounter: boolean;
  /** Whether it keeps `map`. */
  readonly map: boolean;
  /** Whether it sets `games` (see {@link GAMES}). */
  readonly games: boolean;
  /** Whether it sets `liveActivities` on iOS. */
  readonly liveActivities: boolean;
  /** Whether it keeps `permissions.health`. */
  readonly health: boolean;
  readonly plugin?: boolean;
}[] = [
  {
    name: 'no-canvas',
    features: {
      canvas: false,
      webgl: false,
      secureRandom: false,
      webSocket: false,
    },
    biometrics: false,
    filePicker: false,
    camera: false,
    savePhotos: false,
    wifiJoin: false,
    location: false,
    stepCounter: false,
    map: true,
    games: false,
    liveActivities: false,
    health: true,
    plugin: true,
  },
  {
    name: 'canvas-2d',
    features: {
      canvas: true,
      webgl: false,
      secureRandom: true,
      webSocket: true,
    },
    biometrics: true,
    filePicker: true,
    camera: true,
    savePhotos: true,
    wifiJoin: true,
    location: true,
    stepCounter: true,
    map: false,
    games: true,
    liveActivities: true,
    health: false,
  },
];

/**
 * angular.json's `games` for the variant that sets it. The IDs are made up,
 * which neither store has to know for the app to start and say who's playing.
 * fixtures/games.ts names `first-win`.
 */
const GAMES = {
  android: { projectId: '123456789012' },
  achievements: {
    'first-win': { ios: 'first_win', android: 'CgkI-first-win' },
    collector: { ios: 'collector', android: 'CgkI-collector', steps: 50 },
  },
  leaderboards: {
    'best-lap': {
      ios: 'best_lap',
      android: 'CgkI-best-lap',
      score: 'time',
    },
  },
};

/**
 * What `games` adds: the module and, in files every app has, the lines and
 * entries that go with it: on iOS what signs the person in and the
 * entitlement, and on Android what registers the module, Google's library
 * and the project ID it reads.
 */
const GAMES_PROBES: Record<
  Platform,
  readonly { readonly path: string; readonly text?: string }[]
> = {
  ios: [
    { path: 'App/GamesModule.swift' },
    { path: 'App/SplashScreen.swift', text: 'GameSession' },
    { path: 'App/Info.plist', text: 'AngularLynxGames' },
    {
      path: 'Config/App.entitlements',
      text: 'com.apple.developer.game-center',
    },
  ],
  android: [
    { path: 'app/src/main/java/dev/angularlynx/shell/GamesModule.kt' },
    { path: 'app/src/main/res/raw/angular_lynx_games.json' },
    {
      path: 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
      text: 'GamesModule',
    },
    { path: 'app/build.gradle.kts', text: 'play-services-games' },
    {
      path: 'app/src/main/AndroidManifest.xml',
      text: 'com.google.android.gms.games.APP_ID',
    },
  ],
};

/** The example whose plugin the first variant builds with. */
const PLUGIN_EXAMPLE_DIR = path.join(REPO_ROOT, 'examples/native-plugin');

/**
 * The plugin the first variant builds with: the example's own entry in its
 * angular.json, so the variant registers what the example does.
 */
const PLUGIN_ENTRY = (
  Object.values(readAngularJson(PLUGIN_EXAMPLE_DIR).projects)[0]!.architect
    .build.options['nativePlugins'] as readonly { path: string }[]
)[0]!;

/** The plugin's folder, in the repository's checkout. */
const PLUGIN_DIR = path.join(PLUGIN_EXAMPLE_DIR, PLUGIN_ENTRY.path);

/**
 * A file of the plugin's in the generated project, and the calls in the
 * registration file that register its module and its element: whether
 * they're there shows the plugin was built in, rather than left out by a
 * builder that stopped reading `nativePlugins`.
 */
const PLUGIN_PROBES: Record<
  Platform,
  { file: string; registration: string; calls: readonly string[] }
> = {
  ios: {
    file: 'App/Plugins/greeter/NativeSwitch.swift',
    registration: 'App/AngularLynxPlugins.swift',
    calls: [
      'config.register(GreeterModule.self, withName: "Greeter"',
      'config.registerUI(NativeSwitch.self, withName: "native-switch")',
    ],
  },
  android: {
    file: 'app/src/main/java/plugins/greeter/com/example/greeter/NativeSwitch.kt',
    registration:
      'app/src/main/java/dev/angularlynx/shell/AngularLynxPlugins.kt',
    calls: [
      'builder.registerModule("Greeter", com.example.greeter.GreeterModule::class.java',
      'builder.addBehavior(object : Behavior("native-switch")',
    ],
  },
};

/**
 * A file of each set the builder leaves out, relative to the generated
 * project: whether it's there shows the variant really is the project an app
 * with those features gets, rather than everything compiled again (a features
 * file the builder stopped reading, for instance, gives an app everything).
 */
const PROBES: Record<
  Platform,
  {
    canvas: string;
    webgl: string;
    secureRandom: string;
    webSocket: string;
    biometrics: string;
    filePicker: string;
    camera: string;
    savePhotos: string;
  }
> = {
  ios: {
    canvas: 'App/AngularLynxCanvas2DContext.m',
    webgl: 'App/AngularLynxWebGLContext.m',
    secureRandom: 'App/CryptoModule.swift',
    webSocket: 'App/WebSocketModule.swift',
    biometrics: 'App/BiometricsModule.swift',
    filePicker: 'App/FilePickerModule.swift',
    camera: 'App/BarcodeScannerModule.swift',
    savePhotos: 'App/PhotoLibraryModule.swift',
  },
  android: {
    canvas: 'app/src/main/java/dev/angularlynx/shell/Canvas2DContext.kt',
    webgl: 'app/src/main/java/dev/angularlynx/shell/WebGLContext.kt',
    secureRandom: 'app/src/main/java/dev/angularlynx/shell/CryptoModule.kt',
    webSocket: 'app/src/main/java/dev/angularlynx/shell/WebSocketModule.kt',
    biometrics: 'app/src/main/java/dev/angularlynx/shell/BiometricsModule.kt',
    filePicker: 'app/src/main/java/dev/angularlynx/shell/FilePickerModule.kt',
    camera: 'app/src/main/java/dev/angularlynx/shell/BarcodeScannerModule.kt',
    savePhotos: 'app/src/main/java/dev/angularlynx/shell/PhotoLibraryModule.kt',
  },
};

/**
 * The store review module, which the variants build without: the E2E app
 * sets angular.json's `storeReview`, which most apps don't, so only these
 * builds show the shells still compile once it and its registration are
 * taken out (issue #931).
 */
const STORE_REVIEW_PROBES: Record<Platform, string> = {
  ios: 'App/StoreReviewModule.swift',
  android: 'app/src/main/java/dev/angularlynx/shell/StoreReviewModule.kt',
};

/** A file that's to be gone, or with a `text`, one that's to go without it. */
type Probe = { readonly path: string; readonly text?: string };

/**
 * What `watchApp` adds, which the variants build without for the same reason:
 * the module and what starts it, what both it and `backgroundRefresh` run the
 * page with, on Android the service, the capability and Google's library, and
 * the watch app itself.
 */
const WATCH_APP_PROBES: Record<Platform, readonly Probe[]> = {
  ios: [
    { path: 'App/WatchAppModule.swift' },
    { path: 'App/BackgroundPage.swift' },
    { path: 'App/AppDelegate.swift', text: 'WatchApp' },
    { path: 'App.xcodeproj/project.pbxproj', text: 'watchos' },
  ],
  android: [
    { path: 'app/src/main/java/dev/angularlynx/shell/WatchAppModule.kt' },
    { path: 'app/src/main/java/dev/angularlynx/shell/WatchLink.kt' },
    { path: 'app/src/main/java/dev/angularlynx/shell/BackgroundPage.kt' },
    { path: 'app/src/main/res/values/wear.xml' },
    {
      path: 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
      text: 'WatchApp',
    },
    { path: 'app/src/main/AndroidManifest.xml', text: 'WatchAppService' },
    { path: 'app/build.gradle.kts', text: 'play-services-wearable' },
    { path: 'watch' },
    { path: 'settings.gradle.kts', text: ':watch' },
    { path: 'build.gradle.kts', text: 'plugin.compose' },
  ],
};

/**
 * What `backgroundRefresh` adds, which the variants build without for the
 * same reason: the module and what registers it, on Android the job in the
 * manifest, and on iOS the background mode. A file with a `text` stays, and
 * goes without it.
 */
const BACKGROUND_REFRESH_PROBES: Record<Platform, readonly Probe[]> = {
  ios: [
    { path: 'App/BackgroundRefreshModule.swift' },
    { path: 'App/AppDelegate.swift', text: 'BackgroundRefresh' },
    { path: 'App/Info.plist', text: '<string>fetch</string>' },
  ],
  android: [
    {
      path: 'app/src/main/java/dev/angularlynx/shell/BackgroundRefreshModule.kt',
    },
    {
      path: 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
      text: 'BackgroundRefresh',
    },
    {
      path: 'app/src/main/AndroidManifest.xml',
      text: 'BackgroundRefreshService',
    },
  ],
};

/**
 * What `syncedStorage` adds, which the variants build without for the same
 * reason: the module and what registers or starts it, and on iOS the iCloud
 * entitlement. Google's part on Android is with {@link REMINDERS_PROBES},
 * which share it.
 */
const SYNCED_STORAGE_PROBES: Record<
  Platform,
  readonly { readonly path: string; readonly text?: string }[]
> = {
  ios: [
    { path: 'App/SyncedStorageModule.swift' },
    { path: 'App/SyncedValues.swift' },
    { path: 'App/AppDelegate.swift', text: 'SyncedStorage' },
    {
      path: 'Config/App.entitlements',
      text: 'com.apple.developer.ubiquity-kvstore-identifier',
    },
  ],
  android: [
    { path: 'app/src/main/java/dev/angularlynx/shell/SyncedStorageModule.kt' },
    { path: 'app/src/main/java/dev/angularlynx/shell/SyncedValues.kt' },
    { path: 'app/src/main/java/dev/angularlynx/shell/DriveSync.kt' },
    {
      path: 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
      text: 'SyncedStorage',
    },
  ],
};

/**
 * What `widgets` adds, which the variants build without for the same reason:
 * the module, on iOS the protected extension and the App Group, and on Android
 * the receivers.
 */
const WIDGETS_PROBES: typeof BACKGROUND_REFRESH_PROBES = {
  ios: [
    { path: 'App/WidgetsModule.swift' },
    { path: 'App/Info.plist', text: 'AngularLynxWidget' },
    { path: 'App.xcodeproj/project.pbxproj', text: 'ProtectedWidgetKit' },
  ],
  android: [
    { path: 'app/src/main/java/dev/angularlynx/shell/WidgetsModule.kt' },
    { path: 'app/src/main/java/dev/angularlynx/shell/AngularLynxWidgets.kt' },
    {
      path: 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
      text: 'WidgetsModule::class',
    },
    { path: 'app/src/main/AndroidManifest.xml', text: 'APPWIDGET' },
  ],
};

/**
 * What `liveActivities` adds: the module, on iOS the extension that draws them
 * and what reads the route of a tapped one, and on Android the receiver of a
 * dismissal.
 */
const LIVE_ACTIVITIES_PROBES: typeof BACKGROUND_REFRESH_PROBES = {
  ios: [
    { path: 'App/LiveActivitiesModule.swift' },
    { path: 'WidgetKitExtension/LiveActivityDrawing.swift' },
    { path: 'App/AppDelegate.swift', text: 'Widget' },
    { path: 'App/LynxViewController.swift', text: 'initialRoute' },
    { path: 'App/Info.plist', text: 'NSSupportsLiveActivities' },
    { path: 'App.xcodeproj/project.pbxproj', text: 'WidgetKitExtension' },
  ],
  android: [
    { path: 'app/src/main/java/dev/angularlynx/shell/LiveActivitiesModule.kt' },
    {
      path: 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
      text: 'LiveActivitiesModule::class',
    },
    {
      path: 'app/src/main/AndroidManifest.xml',
      text: 'POST_PROMOTED_NOTIFICATIONS',
    },
  ],
};

/**
 * The purchases module, which the variants build without for the same
 * reason (issue #933): on Android, Play's Billing Library and MainActivity's
 * registration go too, and on iOS the scheme names no StoreKit
 * configuration.
 */
const PURCHASES_PROBES: Record<Platform, string> = {
  ios: 'App/PurchasesModule.swift',
  android: 'app/src/main/java/dev/angularlynx/shell/PurchasesModule.kt',
};

/**
 * The Google sign-in module, which the variants build without for the same
 * reason (issue #934): on iOS, Google's Swift package goes too, and on
 * Android Credential Manager and MainActivity's registration.
 */
const GOOGLE_SIGN_IN_PROBES: Record<Platform, string> = {
  ios: 'App/GoogleSignInModule.swift',
  android: 'app/src/main/java/dev/angularlynx/shell/GoogleSignInModule.kt',
};

/**
 * `<map-view>` and the module that announces it, which `canvas-2d` builds
 * without, as most apps are, with Google's Maps library on Android. `person`
 * is what looks for the person, which `no-canvas`, without
 * `permissions.location`, has none of in its map.
 */
const MAP_PROBES: Record<
  Platform,
  { readonly files: readonly string[]; readonly person: string }
> = {
  ios: {
    files: ['App/MapView.swift', 'App/MapData.swift', 'App/MapModule.swift'],
    person: 'showsUserLocation',
  },
  android: {
    files: [
      'app/src/main/java/dev/angularlynx/shell/MapUI.kt',
      'app/src/main/java/dev/angularlynx/shell/MapOverlays.kt',
      'app/src/main/java/dev/angularlynx/shell/MapMoves.kt',
      'app/src/main/java/dev/angularlynx/shell/MapData.kt',
      'app/src/main/java/dev/angularlynx/shell/MapModule.kt',
    ],
    person: 'isMyLocationEnabled',
  },
};

/**
 * The payment module, which the variants build without, as most apps are:
 * the E2E app sets angular.json's `pay`. With it go `<pay-button>`, iOS's
 * Apple Pay entitlement, and Google Pay's library on Android. The check it
 * shares with `<add-to-wallet-button>` goes as well, since the variants have
 * neither.
 */
const PAY_PROBES: Record<Platform, readonly string[]> = {
  ios: ['App/PayModule.swift', 'App/PayButton.swift', 'App/TakesTouch.swift'],
  android: [
    'app/src/main/java/dev/angularlynx/shell/PayModule.kt',
    'app/src/main/java/dev/angularlynx/shell/PayRequests.kt',
    'app/src/main/java/dev/angularlynx/shell/PayButtonUI.kt',
    'app/src/main/java/dev/angularlynx/shell/TakesTouches.kt',
    'app/src/main/res/raw/angular_lynx_pay.json',
  ],
};

/**
 * The calendar module, which the variants build without for the same reason
 * (issue #926): on Android, MainActivity's launcher for it goes too.
 */
const CALENDAR_PROBES: Record<Platform, string> = {
  ios: 'App/CalendarModule.swift',
  android: 'app/src/main/java/dev/angularlynx/shell/CalendarModule.kt',
};

/**
 * The wallet passes module and `<add-to-wallet-button>`, which the variants
 * build without, as most apps are: the E2E app sets angular.json's
 * `walletPasses`. Google's libraries for them go too.
 */
const WALLET_PASSES_PROBES: Record<Platform, readonly string[]> = {
  ios: ['App/WalletPassesModule.swift', 'App/AddToWalletButton.swift'],
  android: [
    'app/src/main/java/dev/angularlynx/shell/WalletPassesModule.kt',
    'app/src/main/java/dev/angularlynx/shell/AddToWalletButtonUI.kt',
  ],
};

/**
 * The share target module, which the variants build without, as most apps
 * are: the E2E app sets angular.json's `shareTarget` (issue #936).
 */
const SHARE_TARGET_PROBES: Record<Platform, string> = {
  ios: 'App/ShareTargetModule.swift',
  android: 'app/src/main/java/dev/angularlynx/shell/ShareTargetModule.kt',
};

/**
 * The iOS shell's Sign in with Apple module, which the variants build
 * without, as most apps are: the E2E app sets angular.json's
 * `signInWithApple` (issue #932).
 */
const APPLE_SIGN_IN_PROBE = 'App/AppleSignInModule.swift';

/**
 * The tracking module, which the variants build without for the same reason
 * (issue #935): on Android, Play's advertising ID library goes too.
 */
const TRACKING_PROBES: Record<Platform, string> = {
  ios: 'App/TrackingModule.swift',
  android: 'app/src/main/java/dev/angularlynx/shell/TrackingModule.kt',
};

/**
 * The NFC module, which the variants build without, as most apps are: the
 * E2E app sets angular.json's `permissions.nfc` (issue #921).
 */
const NFC_PROBES: Record<Platform, string> = {
  ios: 'App/NfcModule.swift',
  android: 'app/src/main/java/dev/angularlynx/shell/NfcModule.kt',
};

/**
 * The module that reads the address book, which the variants build without,
 * as most apps are: the E2E app sets angular.json's `permissions.contacts`
 * (issue #925). The contact picker stays in every build.
 */
const CONTACTS_PROBES: Record<Platform, string> = {
  ios: 'App/ContactsModule.swift',
  android: 'app/src/main/java/dev/angularlynx/shell/ContactsModule.kt',
};

/**
 * The module that reads the reminders, which the variants build without, as
 * most apps are: the E2E app sets angular.json's `permissions.reminders`, with
 * `googleTasks`. On Android its Google Tasks reader goes too, and so does what
 * it shares with the synced storage: Google's authorization library and the
 * code that asks through it.
 */
const REMINDERS_PROBES: Record<
  Platform,
  readonly { readonly file: string; readonly text?: string }[]
> = {
  ios: [{ file: 'App/RemindersModule.swift' }],
  android: [
    { file: 'app/src/main/java/dev/angularlynx/shell/RemindersModule.kt' },
    { file: 'app/src/main/java/dev/angularlynx/shell/GoogleTasks.kt' },
    { file: 'app/src/main/java/dev/angularlynx/shell/GoogleApi.kt' },
    { file: 'app/src/main/java/dev/angularlynx/shell/GoogleAccess.kt' },
    {
      file: 'app/build.gradle.kts',
      text: 'com.google.android.gms:play-services-auth',
    },
  ],
};

/**
 * The module that reads the Music app, which the variants build without, as
 * most apps are: the E2E app sets angular.json's `permissions.appleMusic`.
 * iOS's alone.
 */
const APPLE_MUSIC_PROBE = 'App/AppleMusicModule.swift';

/**
 * What reads what's playing, which the variants build without, as most apps
 * are: the E2E app sets angular.json's `permissions.nowPlaying`. On iOS it's
 * APPLE_MUSIC_PROBE's module under another name. On Android the notification
 * listener goes from the manifest too, which every app would otherwise ask
 * the person to turn on. A file with a `text` stays, and goes without it.
 */
const NOW_PLAYING_PROBES: Record<
  Platform,
  readonly { readonly path: string; readonly text?: string }[]
> = {
  ios: [{ path: APPLE_MUSIC_PROBE }],
  android: [
    { path: 'app/src/main/java/dev/angularlynx/shell/NowPlayingModule.kt' },
    { path: 'app/src/main/java/dev/angularlynx/shell/NowPlayingArtwork.kt' },
    { path: 'app/src/main/java/dev/angularlynx/shell/PlayingSession.kt' },
    {
      path: 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
      text: 'NowPlaying',
    },
    {
      path: 'app/src/main/AndroidManifest.xml',
      text: 'BIND_NOTIFICATION_LISTENER_SERVICE',
    },
  ],
};

/**
 * The module that reads the photo albums, which the variants build without,
 * as most apps are: the E2E app sets angular.json's `permissions.photos`,
 * with the `android` that brings Android's.
 */
const PHOTO_ALBUMS_PROBES: Record<Platform, readonly string[]> = {
  ios: ['App/PhotoAlbumsModule.swift'],
  android: [
    'app/src/main/java/dev/angularlynx/shell/PhotoAlbumsModule.kt',
    'app/src/main/java/dev/angularlynx/shell/PhotoStore.kt',
  ],
};

/**
 * The module that reads the health data, which a variant keeps only with
 * `health`. With it, on Android, go its reader and what it shares with the
 * step history, which no variant keeps: Health Connect's client library and
 * the screen that says why the app reads from it.
 */
const HEALTH_PROBES: Record<
  Platform,
  readonly { readonly path: string; readonly text?: string }[]
> = {
  ios: [{ path: 'App/HealthModule.swift' }],
  android: [
    { path: 'app/src/main/java/dev/angularlynx/shell/HealthModule.kt' },
    { path: 'app/src/main/java/dev/angularlynx/shell/HealthReader.kt' },
    { path: 'app/src/main/java/dev/angularlynx/shell/HealthStore.kt' },
    { path: 'app/src/main/java/dev/angularlynx/shell/HealthConnect.kt' },
    {
      path: 'app/src/main/java/dev/angularlynx/shell/HealthConnectRationaleActivity.kt',
    },
    { path: 'app/build.gradle.kts', text: 'androidx.health.connect' },
    {
      path: 'app/src/main/AndroidManifest.xml',
      text: 'android.permission.health.',
    },
  ],
};

/**
 * The module that reads the Home app, which the variants build without, as
 * most apps are: the E2E app sets angular.json's `permissions.appleHome`.
 * iOS's alone.
 */
const APPLE_HOME_PROBE = 'App/AppleHomeModule.swift';

/**
 * The module that asks WeatherKit, which the variants build without, as most
 * apps are: the E2E app sets angular.json's `weather`. iOS's alone: Android
 * asks Apple's web API from the runtime.
 */
const WEATHER_PROBE = 'App/WeatherModule.swift';

/**
 * The notifications module, which the variants build without, as most apps
 * are: the E2E app sets angular.json's `permissions.notifications` (issue
 * #929). On Android its receivers and MainActivity's lines for it go too, and
 * on iOS the AppDelegate's line that installs its delegate.
 */
const NOTIFICATIONS_PROBES: Record<Platform, string> = {
  ios: 'App/NotificationsModule.swift',
  android: 'app/src/main/java/dev/angularlynx/shell/NotificationsModule.kt',
};

/**
 * The push module, which the variants build without, as most apps are: the
 * E2E app sets angular.json's `pushNotifications` (issue #930). With it go
 * iOS's aps-environment entitlement, whose absence beside code that
 * registers for remote notifications App Store Connect warns about
 * (ITMS-90078), and Android's Firebase library.
 */
const PUSH_PROBES: Record<Platform, string> = {
  ios: 'App/PushModule.swift',
  android: 'app/src/main/java/dev/angularlynx/shell/PushModule.kt',
};

/**
 * The audio recorder's module, which the variants build without, as most
 * apps are: the E2E app sets angular.json's `permissions.microphone` (issue
 * #922).
 */
const AUDIO_RECORDER_PROBES: Record<Platform, string> = {
  ios: 'App/AudioRecorderModule.swift',
  android: 'app/src/main/java/dev/angularlynx/shell/AudioRecorderModule.kt',
};

/**
 * The Wi-Fi module, which a variant keeps only with `wifiJoin`, and then
 * without the lines that read the network (issue #923).
 */
const WIFI_PROBES: Record<Platform, string> = {
  ios: 'App/WifiModule.swift',
  android: 'app/src/main/java/dev/angularlynx/shell/WifiModule.kt',
};

/**
 * The geolocation module, which a variant keeps only with `location`: the
 * E2E app sets angular.json's `permissions.location` (issue #916), which
 * most apps don't.
 */
const GEOLOCATION_PROBES: Record<Platform, string> = {
  ios: 'App/GeolocationModule.swift',
  android: 'app/src/main/java/dev/angularlynx/shell/GeolocationModule.kt',
};

/**
 * What `permissions.locationAlways` and `backgroundLocation` add, which no
 * variant keeps (issue #1007): a call only the Always and area code makes
 * (whose markers it's between), and on Android the area receiver and the
 * location service, and on iOS the location background mode.
 */
const LOCATION_ALWAYS_PROBES: Record<
  Platform,
  {
    readonly call: string;
    readonly files: readonly string[];
    readonly infoPlistText?: string;
  }
> = {
  ios: {
    call: 'requestAlwaysAuthorization()',
    files: [],
    infoPlistText: '<string>location</string>',
  },
  android: {
    call: 'addProximityAlert(',
    files: [
      'app/src/main/java/dev/angularlynx/shell/GeolocationRegionReceiver.kt',
      'app/src/main/java/dev/angularlynx/shell/LocationService.kt',
    ],
  },
};

/**
 * The motion module and its step counter, which a variant without
 * `stepCounter` builds without, as for STORE_REVIEW_PROBES (issues #920 and
 * #973).
 */
const MOTION_PROBES: Record<Platform, readonly string[]> = {
  ios: ['App/MotionModule.swift', 'App/PedometerModule.swift'],
  android: [
    'app/src/main/java/dev/angularlynx/shell/MotionModule.kt',
    'app/src/main/java/dev/angularlynx/shell/PedometerModule.kt',
  ],
};

/**
 * What `permissions.stepHistory` adds on Android, which the variants build
 * without (issue #1363): what reads the steps from Health Connect. What it
 * shares with `permissions.health` is in HEALTH_PROBES. iOS reads the history
 * with Motion & Fitness, so it has nothing of its own.
 */
const STEP_HISTORY_PROBES: Record<Platform, readonly string[]> = {
  ios: [],
  android: ['app/src/main/java/dev/angularlynx/shell/StepHistory.kt'],
};

/**
 * What `backgroundAudio` adds, which the variants build without, as most
 * apps are: the E2E app sets it (issue #928). The player itself is in every
 * app, so on Android it's the playback service that goes, and on iOS the
 * audio background mode in Info.plist.
 */
const BACKGROUND_AUDIO_PROBES: Record<
  Platform,
  { readonly file: string; readonly text?: string }
> = {
  ios: { file: 'App/Info.plist', text: '<key>UIBackgroundModes</key>' },
  android: {
    file: 'app/src/main/java/dev/angularlynx/shell/AudioPlaybackService.kt',
  },
};

/**
 * Compiles the app's native project once per VARIANTS entry, without
 * running it, with the native builder in `nativeDir`.
 *
 * Unit tests read the generated sources, but only the compiler and the linker
 * see everything a project with code left out still names: while #852 was
 * written, the 2D-only iOS project compiled and then failed to link, since
 * the 2D context called a function defined in the WebGL context's file
 * (#853). Each variant builds from a copy of the app's dist/ whose features
 * file says what the variant uses, so the builder generates the project as it
 * would for an app that uses only that. The bundle still draws on a canvas,
 * which is why no flow runs it: games.ts opens the one with `games`, at a page
 * without one.
 */
export const compileFeatureVariants = async ({
  platform,
  appDir,
  nativeDir,
  artifactsDir,
  only,
  keepDir,
}: {
  platform: Platform;
  appDir: string;
  nativeDir: string;
  artifactsDir: string;
  /** Compile this variant alone. */
  only?: string;
  /** A folder to put the app with `games` in, for games.ts to open. */
  keepDir?: string;
}) => {
  const variants = VARIANTS.filter(({ name }) => !only || name === only);
  check(
    variants.length > 0,
    `There's no variant ${only}, only ${VARIANTS.map(({ name }) => name).join(' and ')}.`,
  );
  mkdirSync(artifactsDir, { recursive: true });
  const logFile = path.join(artifactsDir, `${platform}-features.log`);
  writeFileSync(logFile, '');
  const log = (message: string) => {
    console.log(message);
    appendFileSync(logFile, `${message}\n`);
  };
  const native = await loadNativePackage(nativeDir);
  const root = mkdtempSync(
    path.join(tmpdir(), 'angular-lynx-e2e-native-features-'),
  );
  const failures: string[] = [];
  try {
    const project = Object.values(readAngularJson(appDir).projects)[0]!;
    const appPermissions =
      (project.architect.build.options['permissions'] as
        | Record<string, unknown>
        | undefined) ?? {};
    // The folder the builder resolves nativePlugins from, as buildFromBundle
    // gives it.
    const projectRoot = path.join(appDir, project.root ?? '');
    for (const {
      name,
      features,
      biometrics,
      filePicker,
      camera,
      savePhotos,
      wifiJoin,
      location,
      stepCounter,
      map,
      games,
      liveActivities,
      health,
      plugin,
    } of variants) {
      const hasLiveActivities = liveActivities && platform === 'ios';
      step(`The ${platform} project with ${name}`);
      const variantDir = path.join(root, name);
      const bundleDir = path.join(variantDir, 'dist');
      // The bundle and its assets, without the binaries already built
      // beside them, which copyBundle would skip anyway.
      cpSync(path.join(appDir, 'dist'), bundleDir, {
        recursive: true,
        filter: (source) =>
          !['ios', 'android'].includes(
            path.relative(path.join(appDir, 'dist'), source),
          ),
      });
      writeFileSync(
        path.join(bundleDir, native.NATIVE_FEATURES_FILE),
        `${JSON.stringify(features, null, 2)}\n`,
      );
      // The builder reads the file the same way, so a format it no longer
      // reads fails here rather than compiling everything again unnoticed.
      const read = native.readNativeFeatures(bundleDir);
      if (JSON.stringify(read) !== JSON.stringify(features)) {
        failures.push(
          `${name}: the native builder read ${JSON.stringify(read)} from ${native.NATIVE_FEATURES_FILE}, not ${JSON.stringify(features)}.`,
        );
        continue;
      }
      try {
        const { artifacts, projectDir } = await buildFromBundle({
          native,
          platform,
          appDir,
          bundleDir,
          // A folder per variant, apart from the app's own build, so each
          // generates its own project.
          workDir: path.join(variantDir, 'work'),
          outputDir: path.join(variantDir, 'out'),
          log,
          // Without storeReview, calendar, pay, walletPasses, signInWithApple,
          // weather, tracking, nfc, microphone, contacts, reminders, photos,
          // appleMusic, nowPlaying, health (unless the variant keeps it),
          // appleHome, notifications, stepHistory, motion
          // (unless the variant keeps the step counter), syncedStorage, backgroundAudio,
          // backgroundLocation, backgroundRecording, watchApp, locationAlways and
          // preciseLocation, which the E2E app sets
          // and most apps don't, and the app's permissions without the ones
          // the variant leaves out (location among them). The plugin is
          // relative to the project's root, as angular.json would list it.
          overrides: {
            storeReview: false,
            calendar: false,
            signInWithApple: false,
            shareTarget: false,
            wifi: wifiJoin ? { join: true } : {},
            motion: stepCounter,
            backgroundAudio: false,
            backgroundLocation: false,
            backgroundRefresh: false,
            syncedStorage: false,
            widgets: [],
            liveActivities: hasLiveActivities ? [{ kind: 'timer' }] : [],
            watchApp: false,
            weather: false,
            // Off with the microphone, which it needs.
            backgroundRecording: false,
            // Its channels need permissions.notifications, which the
            // variants leave out; compact() drops the undefined.
            notifications: undefined,
            // As do pushes.
            pushNotifications: false,
            inAppPurchases: false,
            walletPasses: false,
            googleSignIn: false,
            // The variant that keeps it takes the app's own, with its key.
            ...(!map && { map: false }),
            pay: false,
            games: games && GAMES,
            permissions: Object.fromEntries(
              Object.entries(appPermissions).filter(
                ([permission]) =>
                  permission !== 'tracking' &&
                  permission !== 'nfc' &&
                  permission !== 'microphone' &&
                  permission !== 'contacts' &&
                  permission !== 'reminders' &&
                  permission !== 'photos' &&
                  permission !== 'appleMusic' &&
                  permission !== 'nowPlaying' &&
                  (health || permission !== 'health') &&
                  permission !== 'appleHome' &&
                  permission !== 'notifications' &&
                  // It needs `motion`, which only `stepCounter` keeps.
                  (stepCounter || permission !== 'motion') &&
                  permission !== 'stepHistory' &&
                  // Each needs `calendar`, which the variants leave out.
                  permission !== 'calendar' &&
                  permission !== 'calendarWriteOnly' &&
                  permission !== 'locationAlways' &&
                  permission !== 'preciseLocation' &&
                  (location || permission !== 'location') &&
                  (biometrics || permission !== 'biometrics') &&
                  (camera || permission !== 'camera') &&
                  (savePhotos || permission !== 'savePhotos'),
              ),
            ),
            ...(!filePicker && { filePicker: false }),
            ...(plugin && {
              nativePlugins: [
                {
                  ...PLUGIN_ENTRY,
                  path: path.relative(projectRoot, PLUGIN_DIR),
                },
              ],
            }),
          },
        });
        if (plugin) {
          const { file, registration, calls } = PLUGIN_PROBES[platform];
          if (!existsSync(path.join(projectDir, file))) {
            failures.push(
              `${name}: the generated project lacks ${file}, so the plugin wasn't built in.`,
            );
          }
          // The module's and the element's, each on a line of code: the
          // file's comments mention the plugins too.
          const code = readFileSync(path.join(projectDir, registration), 'utf8')
            .split('\n')
            .filter((line) => !line.trim().startsWith('//'));
          for (const call of calls) {
            if (!code.some((line) => line.includes(call))) {
              failures.push(
                `${name}: ${registration} lacks \`${call}\`, so the plugin isn't registered.`,
              );
            }
          }
        }
        const kept = {
          ...features,
          biometrics,
          filePicker,
          camera,
          savePhotos,
        };
        for (const [feature, file] of Object.entries(PROBES[platform]) as [
          keyof typeof kept,
          string,
        ][]) {
          if (existsSync(path.join(projectDir, file)) !== kept[feature]) {
            failures.push(
              `${name}: the generated project ${kept[feature] ? 'has no' : 'still has'} ${file}, so it isn't the project an app with ${JSON.stringify(kept)} gets.`,
            );
          }
        }
        // Sign in with Apple is iOS's alone: Android has no module to probe.
        // Its entitlement is in Config/App.entitlements, which a variant
        // with wifiJoin has for Hotspot Configuration's.
        const entitlements = path.join(projectDir, 'Config/App.entitlements');
        if (
          platform === 'ios' &&
          (existsSync(path.join(projectDir, APPLE_SIGN_IN_PROBE)) ||
            (existsSync(entitlements) &&
              readFileSync(entitlements, 'utf8').includes('applesignin')))
        ) {
          failures.push(
            `${name}: the generated project still has ${APPLE_SIGN_IN_PROBE} or its entitlement, though the variant builds without signInWithApple.`,
          );
        }
        if (
          existsSync(path.join(projectDir, SHARE_TARGET_PROBES[platform])) ||
          (platform === 'ios' &&
            existsSync(path.join(projectDir, 'ShareExtension')))
        ) {
          failures.push(
            `${name}: the generated project still has ${SHARE_TARGET_PROBES[platform]} or the Share Extension, though the variant builds without shareTarget.`,
          );
        }
        if (existsSync(path.join(projectDir, STORE_REVIEW_PROBES[platform]))) {
          failures.push(
            `${name}: the generated project still has ${STORE_REVIEW_PROBES[platform]}, though the variant builds without storeReview.`,
          );
        }
        for (const [option, probes] of [
          ['backgroundRefresh', BACKGROUND_REFRESH_PROBES],
          ['widgets', WIDGETS_PROBES],
        ] as const) {
          for (const file of probes[platform]) {
            const left = path.join(projectDir, file.path);
            if (
              file.text === undefined
                ? existsSync(left)
                : readFileSync(left, 'utf8').includes(file.text)
            ) {
              failures.push(
                `${name}: the generated project still has ${file.text ? `${file.text} in ` : ''}${file.path}, though the variant builds without ${option}.`,
              );
            }
          }
        }
        for (const { path: file, text } of GAMES_PROBES[platform]) {
          const probe = path.join(projectDir, file);
          const has =
            existsSync(probe) &&
            (text === undefined || readFileSync(probe, 'utf8').includes(text));
          if (has !== games) {
            failures.push(
              `${name}: the generated project ${games ? 'has no' : 'still has'} ${text ? `${text} in ` : ''}${file}, though the variant builds ${games ? 'with' : 'without'} games.`,
            );
          }
        }
        for (const { path: file, text } of LIVE_ACTIVITIES_PROBES[platform]) {
          const probe = path.join(projectDir, file);
          const has =
            existsSync(probe) &&
            (text === undefined || readFileSync(probe, 'utf8').includes(text));
          if (has !== hasLiveActivities) {
            failures.push(
              `${name}: the generated project ${hasLiveActivities ? 'has no' : 'still has'} ${text ? `${text} in ` : ''}${file}, though the variant builds ${hasLiveActivities ? 'with' : 'without'} liveActivities.`,
            );
          }
        }
        for (const file of WATCH_APP_PROBES[platform]) {
          const left = path.join(projectDir, file.path);
          if (
            file.text === undefined
              ? existsSync(left)
              : readFileSync(left, 'utf8').includes(file.text)
          ) {
            failures.push(
              `${name}: the generated project still has ${file.text ? `${file.text} in ` : ''}${file.path}, though the variant builds without watchApp.`,
            );
          }
        }
        for (const file of SYNCED_STORAGE_PROBES[platform]) {
          const left = path.join(projectDir, file.path);
          // A variant that needs no entitlement has no file of them.
          if (
            existsSync(left) &&
            (file.text === undefined ||
              readFileSync(left, 'utf8').includes(file.text))
          ) {
            failures.push(
              `${name}: the generated project still has ${file.text ? `${file.text} in ` : ''}${file.path}, though the variant builds without syncedStorage.`,
            );
          }
        }
        // The module, and on Android Play's Billing Library, which declares
        // the BILLING permission, and on iOS the scheme's StoreKit
        // configuration.
        const purchasesLeft =
          existsSync(path.join(projectDir, PURCHASES_PROBES[platform])) ||
          (platform === 'ios'
            ? readFileSync(
                path.join(
                  projectDir,
                  'App.xcodeproj/xcshareddata/xcschemes/App.xcscheme',
                ),
                'utf8',
              ).includes('StoreKitConfigurationFileReference')
            : readFileSync(
                path.join(projectDir, 'app/build.gradle.kts'),
                'utf8',
              ).includes('billingclient'));
        if (purchasesLeft) {
          failures.push(
            `${name}: the generated project still has ${PURCHASES_PROBES[platform]}, Play's Billing Library or a StoreKit configuration, though the variant builds without inAppPurchases.`,
          );
        }
        // The module, and Google's Swift package on iOS or Credential
        // Manager on Android.
        const googleSignInLeft =
          existsSync(path.join(projectDir, GOOGLE_SIGN_IN_PROBES[platform])) ||
          readFileSync(
            path.join(
              projectDir,
              platform === 'ios'
                ? 'App.xcodeproj/project.pbxproj'
                : 'app/build.gradle.kts',
            ),
            'utf8',
          ).includes(
            platform === 'ios' ? 'GoogleSignIn' : 'androidx.credentials',
          );
        if (googleSignInLeft) {
          failures.push(
            `${name}: the generated project still has ${GOOGLE_SIGN_IN_PROBES[platform]}, Google's Swift package or Credential Manager, though the variant builds without googleSignIn.`,
          );
        }
        const mapFiles = MAP_PROBES[platform].files.map((file) =>
          path.join(projectDir, file),
        );
        const googleMaps =
          platform === 'android' &&
          readFileSync(
            path.join(projectDir, 'app/build.gradle.kts'),
            'utf8',
          ).includes('play-services-maps');
        if (map && !mapFiles.every((file) => existsSync(file))) {
          failures.push(
            `${name}: the generated project has not all of ${MAP_PROBES[platform].files.join(', ')}, though the variant builds with map.`,
          );
        } else if (
          map &&
          !location &&
          readFileSync(mapFiles[0]!, 'utf8').includes(
            MAP_PROBES[platform].person,
          )
        ) {
          failures.push(
            `${name}: ${MAP_PROBES[platform].files[0]} still has ${MAP_PROBES[platform].person}, though the variant builds without permissions.location.`,
          );
        } else if (
          !map &&
          (googleMaps || mapFiles.some((file) => existsSync(file)))
        ) {
          failures.push(
            `${name}: the generated project still has one of ${MAP_PROBES[platform].files.join(', ')}, or Google's Maps library, though the variant builds without map.`,
          );
        }
        // The module and the button, and on iOS the entitlement, or on
        // Android Google Pay's library.
        const payLeft =
          PAY_PROBES[platform].some((file) =>
            existsSync(path.join(projectDir, file)),
          ) ||
          (platform === 'ios'
            ? existsSync(entitlements) &&
              readFileSync(entitlements, 'utf8').includes('in-app-payments')
            : readFileSync(
                path.join(projectDir, 'app/build.gradle.kts'),
                'utf8',
              ).includes('play-services-wallet'));
        if (payLeft) {
          failures.push(
            `${name}: the generated project still has one of ${PAY_PROBES[platform].join(', ')}, the Apple Pay entitlement or Google Pay's library, though the variant builds without pay.`,
          );
        }
        if (existsSync(path.join(projectDir, TRACKING_PROBES[platform]))) {
          failures.push(
            `${name}: the generated project still has ${TRACKING_PROBES[platform]}, though the variant builds without permissions.tracking.`,
          );
        }
        const geolocationModule = path.join(
          projectDir,
          GEOLOCATION_PROBES[platform],
        );
        if (existsSync(geolocationModule) !== location) {
          failures.push(
            `${name}: the generated project ${location ? 'has no' : 'still has'} ${GEOLOCATION_PROBES[platform]}, though the variant builds ${location ? 'with' : 'without'} permissions.location.`,
          );
        }
        const always = LOCATION_ALWAYS_PROBES[platform];
        if (
          location &&
          existsSync(geolocationModule) &&
          readFileSync(geolocationModule, 'utf8').includes(always.call)
        ) {
          failures.push(
            `${name}: ${GEOLOCATION_PROBES[platform]} still calls ${always.call}, though the variant builds without permissions.locationAlways.`,
          );
        }
        for (const file of always.files) {
          if (existsSync(path.join(projectDir, file))) {
            failures.push(
              `${name}: the generated project still has ${file}, though the variant builds without permissions.locationAlways and backgroundLocation.`,
            );
          }
        }
        if (
          always.infoPlistText &&
          readFileSync(
            path.join(projectDir, 'App/Info.plist'),
            'utf8',
          ).includes(always.infoPlistText)
        ) {
          failures.push(
            `${name}: App/Info.plist still has the location background mode, though the variant builds without backgroundLocation.`,
          );
        }
        if (existsSync(path.join(projectDir, NFC_PROBES[platform]))) {
          failures.push(
            `${name}: the generated project still has ${NFC_PROBES[platform]}, though the variant builds without permissions.nfc.`,
          );
        }
        if (
          existsSync(path.join(projectDir, AUDIO_RECORDER_PROBES[platform]))
        ) {
          failures.push(
            `${name}: the generated project still has ${AUDIO_RECORDER_PROBES[platform]}, though the variant builds without permissions.microphone.`,
          );
        }
        if (existsSync(path.join(projectDir, CONTACTS_PROBES[platform]))) {
          failures.push(
            `${name}: the generated project still has ${CONTACTS_PROBES[platform]}, though the variant builds without permissions.contacts.`,
          );
        }
        for (const { file, text } of REMINDERS_PROBES[platform]) {
          const probe = path.join(projectDir, file);
          if (
            existsSync(probe) &&
            (text === undefined || readFileSync(probe, 'utf8').includes(text))
          ) {
            failures.push(
              `${name}: the generated project still has ${text ? `${text} in ` : ''}${file}, though the variant builds without permissions.reminders and syncedStorage.`,
            );
          }
        }
        if (existsSync(path.join(projectDir, APPLE_MUSIC_PROBE))) {
          failures.push(
            `${name}: the generated project still has ${APPLE_MUSIC_PROBE}, though the variant builds without permissions.appleMusic.`,
          );
        }
        for (const file of NOW_PLAYING_PROBES[platform]) {
          const left = path.join(projectDir, file.path);
          if (
            file.text === undefined
              ? existsSync(left)
              : readFileSync(left, 'utf8').includes(file.text)
          ) {
            failures.push(
              `${name}: the generated project still has ${file.text ? `${file.text} in ` : ''}${file.path}, though the variant builds without permissions.nowPlaying.`,
            );
          }
        }
        for (const probe of PHOTO_ALBUMS_PROBES[platform]) {
          if (existsSync(path.join(projectDir, probe))) {
            failures.push(
              `${name}: the generated project still has ${probe}, though the variant builds without permissions.photos.`,
            );
          }
        }
        if (existsSync(path.join(projectDir, APPLE_HOME_PROBE))) {
          failures.push(
            `${name}: the generated project still has ${APPLE_HOME_PROBE}, though the variant builds without permissions.appleHome.`,
          );
        }
        if (
          existsSync(path.join(projectDir, WEATHER_PROBE)) ||
          (existsSync(entitlements) &&
            readFileSync(entitlements, 'utf8').includes('weatherkit'))
        ) {
          failures.push(
            `${name}: the generated project still has ${WEATHER_PROBE} or its entitlement, though the variant builds without weather.`,
          );
        }
        for (const file of HEALTH_PROBES[platform]) {
          const probe = path.join(projectDir, file.path);
          const has =
            existsSync(probe) &&
            (file.text === undefined ||
              readFileSync(probe, 'utf8').includes(file.text));
          if (has !== health) {
            failures.push(
              `${name}: the generated project ${health ? 'has no' : 'still has'} ${file.text ? `${file.text} in ` : ''}${file.path}, though the variant builds ${health ? 'with' : 'without'} permissions.health.`,
            );
          }
        }
        if (existsSync(path.join(projectDir, NOTIFICATIONS_PROBES[platform]))) {
          failures.push(
            `${name}: the generated project still has ${NOTIFICATIONS_PROBES[platform]}, though the variant builds without permissions.notifications.`,
          );
        }
        // The module, and on iOS any code that registers with APNs and the
        // entitlement, and on Android Firebase's library.
        const pushLeft =
          existsSync(path.join(projectDir, PUSH_PROBES[platform])) ||
          (platform === 'ios'
            ? (existsSync(entitlements) &&
                readFileSync(entitlements, 'utf8').includes(
                  'aps-environment',
                )) ||
              /registerForRemoteNotifications/i.test(
                readFileSync(
                  path.join(projectDir, 'App/AppDelegate.swift'),
                  'utf8',
                ),
              )
            : readFileSync(
                path.join(projectDir, 'app/build.gradle.kts'),
                'utf8',
              ).includes('firebase-messaging'));
        if (pushLeft) {
          failures.push(
            `${name}: the generated project still has ${PUSH_PROBES[platform]}, its entitlement or Firebase, though the variant builds without pushNotifications.`,
          );
        }
        const wifiModule = path.join(projectDir, WIFI_PROBES[platform]);
        if (existsSync(wifiModule) !== wifiJoin) {
          failures.push(
            `${name}: the generated project ${wifiJoin ? 'has no' : 'still has'} ${WIFI_PROBES[platform]}, though the variant builds ${wifiJoin ? 'with' : 'without'} wifi.`,
          );
        } else if (
          wifiJoin &&
          // A marker line, not the doc comment that names it.
          /^\s*\/\/ angular-lynx:wifi-read$/m.test(
            readFileSync(wifiModule, 'utf8'),
          )
        ) {
          failures.push(
            `${name}: ${WIFI_PROBES[platform]} still has the lines that read the network, though the variant builds without wifi.readCurrentNetwork.`,
          );
        }
        if (
          WALLET_PASSES_PROBES[platform].some((file) =>
            existsSync(path.join(projectDir, file)),
          ) ||
          (platform === 'android' &&
            /play-services-pay|compose-wallet-button/.test(
              readFileSync(
                path.join(projectDir, 'app/build.gradle.kts'),
                'utf8',
              ),
            ))
        ) {
          failures.push(
            `${name}: the generated project still has one of ${WALLET_PASSES_PROBES[platform].join(', ')}, or Google's wallet libraries, though the variant builds without walletPasses.`,
          );
        }
        if (existsSync(path.join(projectDir, CALENDAR_PROBES[platform]))) {
          failures.push(
            `${name}: the generated project still has ${CALENDAR_PROBES[platform]}, though the variant builds without calendar.`,
          );
        }
        if (!stepCounter) {
          for (const probe of MOTION_PROBES[platform]) {
            if (existsSync(path.join(projectDir, probe))) {
              failures.push(
                `${name}: the generated project still has ${probe}, though the variant builds without motion.`,
              );
            }
          }
        }
        for (const probe of STEP_HISTORY_PROBES[platform]) {
          if (existsSync(path.join(projectDir, probe))) {
            failures.push(
              `${name}: the generated project still has ${probe}, though the variant builds without permissions.stepHistory.`,
            );
          }
        }
        if (
          stepCounter &&
          platform === 'android' &&
          // A marker line, not the doc comment that names it.
          /^\s*\/\/ angular-lynx:step-history$/m.test(
            readFileSync(
              path.join(projectDir, MOTION_PROBES.android[1]!),
              'utf8',
            ),
          )
        ) {
          failures.push(
            `${name}: ${MOTION_PROBES.android[1]} still has the lines that read Health Connect, though the variant builds without permissions.stepHistory.`,
          );
        }
        const backgroundAudio = BACKGROUND_AUDIO_PROBES[platform];
        const backgroundAudioFile = path.join(projectDir, backgroundAudio.file);
        if (
          backgroundAudio.text === undefined
            ? existsSync(backgroundAudioFile)
            : readFileSync(backgroundAudioFile, 'utf8').includes(
                backgroundAudio.text,
              )
        ) {
          failures.push(
            `${name}: the generated project still has ${backgroundAudio.text ?? backgroundAudio.file}${backgroundAudio.text ? ` in ${backgroundAudio.file}` : ''}, though the variant builds without backgroundAudio.`,
          );
        }
        check(
          artifacts.length > 0,
          `${name}: the build wrote no app to ${path.join(variantDir, 'out')}.`,
        );
        for (const artifact of artifacts) {
          log(`  ✓ ${name}: ${path.basename(artifact)}`);
          if (games && keepDir && /(-simulator\.app|\.apk)$/.test(artifact)) {
            mkdirSync(keepDir, { recursive: true });
            // As it is, links and all, or the app's signature no longer fits.
            cpSync(artifact, path.join(keepDir, path.basename(artifact)), {
              recursive: true,
              verbatimSymlinks: true,
            });
          }
        }
      } catch (error) {
        // The builder's error names its log, which is under `root`: keep
        // the build's own log with the artifacts.
        const buildLog = path.join(variantDir, 'work/logs', `${platform}.log`);
        if (existsSync(buildLog)) {
          cpSync(
            buildLog,
            path.join(artifactsDir, `${platform}-${name}-build.log`),
          );
        }
        failures.push(`${name}: ${(error as Error).message}`);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  check(
    failures.length === 0,
    `The ${platform} projects with code left out failed to build:\n  - ${failures.join('\n  - ')}\nThe build logs are in ${artifactsDir}.`,
  );
  console.log(
    `✓ The ${platform} projects build with ${variants.map(({ name }) => name).join(' and ')}`,
  );
};

/**
 *   node packages/e2e/src/native/compile-features.ts --platform ios \
 *     --app <app> --native <unpacked @blotch/angular-lynx-native>
 *
 * `--app` is a built app's folder, with its bundle in dist/ (node_modules
 * isn't needed), as CI's build-app job exports it. `--only <variant>` compiles
 * one of them, and `--keep <folder>` keeps the app with `games` for games.ts.
 */
if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      platform: { type: 'string' },
      app: { type: 'string' },
      native: { type: 'string' },
      'artifacts-dir': { type: 'string' },
      only: { type: 'string' },
      keep: { type: 'string' },
    },
  });
  try {
    check(
      values.platform === 'ios' || values.platform === 'android',
      '--platform must be ios or android',
    );
    check(values.app, '--app must point at the built app');
    check(
      values.native,
      '--native must point at an unpacked or installed @blotch/angular-lynx-native',
    );
    await compileFeatureVariants({
      platform: values.platform,
      appDir: path.resolve(values.app),
      nativeDir: path.resolve(values.native),
      artifactsDir: path.resolve(
        values['artifacts-dir'] ??
          path.join(import.meta.dirname, '../../artifacts'),
      ),
      only: values.only,
      keepDir: values.keep && path.resolve(values.keep),
    });
  } catch (error) {
    console.error(
      `\n✗ ${error instanceof CheckError ? error.message : (error as Error).stack}`,
    );
    process.exit(1);
  }
}
