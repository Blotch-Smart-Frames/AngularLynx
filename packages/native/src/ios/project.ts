import {
  copyFileSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

import {
  leaveOutCalendarAccess,
  leaveOutWifi,
  type NativeFeatures,
  removeMarkedLines,
  removeTemplateFiles,
} from '../features.ts';
import type { PlatformGenerator } from '../generate.ts';
import { ANGLE_IOS_FRAMEWORKS } from './frameworks.ts';
import { readPngSize } from '../png.ts';
import {
  APP_NAME_PLACEHOLDER,
  iosGames,
  NativeConfigError,
  type Orientation,
  PAY_IOS_EXAMPLE,
  type PlatformGames,
  type ResolvedApp,
  reversedGoogleClientId,
  shortcutIdentifier,
} from '../options.ts';
import { PERMISSION_MAP } from '../permissions.ts';
import {
  checkIosResources,
  checkSwiftFileNames,
  checkSwiftTypes,
  copyPluginSources,
  iosPackages,
  iosPluginsSwift,
  packageIdentity,
  readNativePlugins,
  SHELL_IOS_FRAMEWORKS,
  type SwiftPackage,
} from '../plugins.ts';
import { IOS_IMAGE_SET, writeIosSplash } from '../splash.ts';
import { escapeXml, replaceMarker } from '../xml.ts';

const ORIENTATIONS: Record<Orientation, readonly string[]> = {
  portrait: ['UIInterfaceOrientationPortrait'],
  landscape: [
    'UIInterfaceOrientationLandscapeLeft',
    'UIInterfaceOrientationLandscapeRight',
  ],
  all: [
    'UIInterfaceOrientationPortrait',
    'UIInterfaceOrientationLandscapeLeft',
    'UIInterfaceOrientationLandscapeRight',
  ],
};

/**
 * Writes the app options into the iOS template: build settings go in
 * Config/App.xcconfig (which App.xcodeproj reads), Info.plist entries go
 * between the template's `angular-lynx:info` markers, the shortcuts
 * become App/AppShortcuts.swift, the options that need a capability
 * (IOS_ENTITLEMENTS) become Config/App.entitlements, and the icon and the splash go in the asset
 * catalog. The barcode scanner's module stays only in an app with the
 * `camera` permission, the Bluetooth module only in an app with the
 * `bluetooth` permission, the store review module only in an app with
 * `storeReview`, the calendar module only in one with `calendar`, the
 * wallet passes module and its button only in one with `walletPasses`, the
 * notifications module only in one with `permissions.notifications`, the
 * push module and the code that registers with APNs only in one with
 * `pushNotifications`, the Sign in with Apple module only in one with `signInWithApple`, the
 * map element only in one with `map`, the
 * Google sign-in module and Google's SDK only in one with `googleSignIn`, the
 * purchases module only in one with `inAppPurchases` (whose StoreKit
 * configuration file the scheme's Run applies), the payment module and its
 * button only in one with `pay`, the games module only in one with `games`, the
 * tracking module only in one with `permissions.tracking`, the NFC module
 * only in one with `permissions.nfc`, the audio recorder's module only in one
 * with `permissions.microphone` (which pauses as the app leaves the screen
 * unless it has `backgroundRecording`), the geolocation module only in one with
 * `permissions.location` (and its Always and area code only in one with
 * `permissions.locationAlways`), the contacts reading module only in one
 * with `permissions.contacts`, the reminders module only in one with
 * `permissions.reminders`, the photo albums module only in one with
 * `permissions.photos`, the Apple Music module only in one with
 * `permissions.appleMusic` or `permissions.nowPlaying`, the health module
 * only in one with `permissions.health`, the home module only in one with
 * `permissions.appleHome`, the motion module only in one with `motion`
 * (and its step counter only in one with `permissions.motion`), the weather
 * module only in one with `weather`, the watch app module and the code that
 * starts its session only in one with `watchApp`,
 * the Share Extension, its target and
 * its module only in one with `shareTarget`, and the Wi-Fi module only in
 * one with `wifi`, with only the parts it turns on.
 */
/** LynxBarcodeScanner's module, which needs the `camera` permission. */
export const IOS_BARCODE_SCANNER_SOURCE = 'App/BarcodeScannerModule.swift';

export const iosGenerator: PlatformGenerator = {
  configure: (dir, app, projectRoot, development = false) => {
    writeFileSync(path.join(dir, 'Config/App.xcconfig'), xcconfig(app));

    const plistPath = path.join(dir, 'App/Info.plist');
    writeFileSync(
      plistPath,
      replaceMarker(
        readFileSync(plistPath, 'utf8'),
        'info',
        infoPlistEntries(app, { development }),
      ),
    );

    // The project compiles every Swift file in App/, so the file only has to
    // be there. An app without shortcuts gets none, and declares no intents.
    if (app.shortcuts.length > 0) {
      writeFileSync(
        path.join(dir, 'App/AppShortcuts.swift'),
        appShortcutsSwift(app),
      );
    }

    // App Store Connect flags an app whose code uses the camera without
    // NSCameraUsageDescription (ITMS-90683), which only the `camera`
    // permission writes. So an app that doesn't ask for the camera leaves
    // the scanner's module out, and on Android its module and the Play
    // services library behind it (see androidGenerator). LynxViewController
    // registers the module by name only when it's compiled in.
    if (!app.permissions.camera) {
      rmSync(path.join(dir, IOS_BARCODE_SCANNER_SOURCE), { force: true });
    }

    // App Store Connect flags an app whose code uses CoreBluetooth without
    // NSBluetoothAlwaysUsageDescription (ITMS-90683), which only the
    // `bluetooth` permission writes. So an app that doesn't ask for Bluetooth
    // leaves the module out, and ships no Bluetooth code at all, on Android
    // as well (see androidGenerator). LynxViewController registers the module
    // by name only when it's compiled in.
    if (!app.permissions.bluetooth) {
      rmSync(path.join(dir, 'App/BluetoothModule.swift'), { force: true });
    }

    // In Config/, beside the xcconfig that points the target at it, rather
    // than in App/: Xcode would copy a file in that synchronized folder into
    // the app as a resource. An app whose options need no capability signs
    // with no entitlements, as the template does.
    if (hasEntitlements(app)) {
      writeFileSync(path.join(dir, ENTITLEMENTS), entitlementsPlist(app));
    }

    // The plugins' Swift packages, and Google's sign-in SDK for an app with
    // `googleSignIn`, which Xcode fetches and builds with the app. In
    // configure rather than writePlugins: angular.json's packages are in the
    // options' hash, so a change to them generates the project again, from
    // the template, rather than editing an edited project.
    const packages = withShellPackages(
      iosPackages(readNativePlugins(app.nativePlugins, projectRoot)),
      app,
    );
    if (packages.length > 0) {
      const projectFile = path.join(dir, PROJECT_FILE);
      writeFileSync(
        projectFile,
        withSwiftPackages(readFileSync(projectFile, 'utf8'), packages),
      );
    }

    // The Share Extension, with its own target, Info.plist and entitlements.
    // The app's half (App Groups, the share scheme and ShareTargetModule) is
    // in the entitlements and Info.plist written above.
    if (app.shareTarget) {
      const projectFile = path.join(dir, PROJECT_FILE);
      writeFileSync(
        projectFile,
        withShareExtension(readFileSync(projectFile, 'utf8'), app),
      );
      const extensionPlist = path.join(
        dir,
        IOS_SHARE_EXTENSION_DIR,
        'Info.plist',
      );
      writeFileSync(
        extensionPlist,
        replaceMarker(
          readFileSync(extensionPlist, 'utf8'),
          'share-extension',
          shareExtensionPlistEntries(app),
        ),
      );
      writeFileSync(
        path.join(dir, SHARE_EXTENSION_ENTITLEMENTS),
        shareExtensionEntitlementsPlist(app),
      );
    }

    if (app.icon) {
      const icon = path.resolve(projectRoot, app.icon);
      const size = readPngSize(icon);
      if (size.width !== 1024 || size.height !== 1024) {
        throw new Error(
          `${app.icon} is ${size.width}×${size.height}. The app icon must be a 1024×1024 PNG.`,
        );
      }
      copyFileSync(
        icon,
        path.join(dir, 'App/Assets.xcassets/AppIcon.appiconset/AppIcon.png'),
      );
    }

    writeIosSplash(dir, app, projectRoot);

    // The StoreKit configuration file, for testing purchases without App
    // Store Connect: Xcode applies the file the scheme's Run names, and
    // only a Run from Xcode does (xcodebuild, simctl and devicectl don't).
    // In Config/ for the same reason as the entitlements.
    const storeKitConfig = app.inAppPurchases?.storeKitConfig;
    if (storeKitConfig) {
      const source = path.resolve(projectRoot, storeKitConfig);
      if (!existsSync(source)) {
        throw new NativeConfigError(
          `inAppPurchases.storeKitConfig names ${storeKitConfig}, which isn't in the project. Make it in Xcode with File > New > File > StoreKit Configuration File, or leave storeKitConfig out to test with App Store Connect's sandbox.`,
        );
      }
      const copy = `Config/${path.basename(source)}`;
      copyFileSync(source, path.join(dir, copy));
      const scheme = path.join(dir, IOS_SCHEME);
      writeFileSync(
        scheme,
        withStoreKitConfig(readFileSync(scheme, 'utf8'), copy),
      );
    }
  },
  // The plugins' Swift, under App/ like the shell's own: App/ is a
  // synchronized folder, which compiles every source file in it, so the
  // project file needs no change. Their resources come with them, as the
  // folder's: asset catalogs compiled with the shell's, other files copied
  // into the app. The registration replaces the template's, which registers
  // nothing.
  writePlugins: (dir, app, projectRoot) => {
    const plugins = readNativePlugins(app.nativePlugins, projectRoot);
    checkSwiftFileNames(plugins, path.join(dir, 'App'));
    checkSwiftTypes(plugins, path.join(dir, 'App'));
    checkIosResources(plugins, path.join(dir, 'App'));
    copyPluginSources(plugins, 'ios', path.join(dir, IOS_PLUGIN_SOURCES));
    writeFileSync(
      path.join(dir, 'App/AngularLynxPlugins.swift'),
      iosPluginsSwift(plugins),
    );
  },
  leaveOut: (dir, features, app) => {
    // Face ID, Touch ID and the Keychain items behind them are only for an
    // app that says why it uses them: without NSFaceIDUsageDescription Face
    // ID fails, and App Review asks about LocalAuthentication code an app
    // gives no reason for. LynxViewController registers the module by name,
    // so the shell builds without it.
    if (!app.permissions.biometrics) {
      removeTemplateFiles(dir, IOS_BIOMETRICS_SOURCES);
    }
    // The document picker is only for an app that turns it on with
    // `filePicker`; LynxViewController registers it by name too.
    if (!app.filePicker) {
      removeTemplateFiles(dir, IOS_FILE_PICKER_SOURCES);
    }
    // An app that doesn't ask for ratings in the app (angular.json's
    // `storeReview`) ships no StoreKit review code it never calls.
    // LynxViewController registers the module by name too.
    if (!app.storeReview) {
      removeTemplateFiles(dir, [IOS_STORE_REVIEW_SOURCE]);
    }
    // Nor does an app that doesn't add events to the calendar (`calendar`)
    // ship EventKit code it never calls.
    if (!app.calendar) {
      removeTemplateFiles(dir, [IOS_CALENDAR_SOURCE]);
    } else {
      leaveOutCalendarAccess(
        path.join(dir, IOS_CALENDAR_SOURCE),
        app.permissions,
        { writeOnlyMarkers: true },
      );
    }
    // Nor does an app that offers no passes for the wallet (`walletPasses`)
    // ship the code for them, or link PassKit for it. LynxViewController
    // registers the module, and XElementRegistry the button, by name.
    if (!app.walletPasses) {
      removeTemplateFiles(dir, IOS_WALLET_PASSES_SOURCES);
    }
    // Push only for an app that turns it on (`pushNotifications`), with the
    // entitlement it needs (see IOS_ENTITLEMENTS): the module, AppDelegate's
    // lines that hand it the device token, and the notifications module's
    // lines that hand it the pushes (`// angular-lynx:push-notifications`).
    // App Store Connect warns about an app whose code calls
    // registerForRemoteNotifications() without aps-environment
    // (ITMS-90078), so an app without it has none of that code. First, while
    // the notifications module, which push needs, is still there.
    if (!app.pushNotifications) {
      removeTemplateFiles(dir, [IOS_PUSH_SOURCE]);
      for (const file of IOS_PUSH_MARKED) {
        removeMarkedLines(path.join(dir, file), 'push-notifications');
      }
    }
    // In-app purchases are only for an app that sells them
    // (`inAppPurchases`): an app without them ships no StoreKit purchase
    // code, and LynxViewController registers the module by name.
    if (!app.inAppPurchases) {
      removeTemplateFiles(dir, [IOS_PURCHASES_SOURCE]);
    }
    // Game Center goes with its entitlement (see IOS_ENTITLEMENTS), which
    // only `games` adds: the module, and SplashScreen's lines that sign the
    // person in once the app is on screen (`// angular-lynx:games`).
    // LynxViewController registers the module by name.
    if (!app.games) {
      removeTemplateFiles(dir, [IOS_GAMES_SOURCE]);
      removeMarkedLines(path.join(dir, IOS_SPLASH_SCREEN_SOURCE), 'games');
    }
    // Refreshes in the background are only for an app that turns them on
    // (`backgroundRefresh`), with the background mode and the identifier they
    // need (infoPlistEntries): the module, and AppDelegate's line that tells
    // iOS what to run (`// angular-lynx:background-refresh`).
    // LynxViewController registers the module by name.
    if (!app.backgroundRefresh) {
      removeTemplateFiles(dir, [IOS_BACKGROUND_REFRESH_SOURCE]);
      removeMarkedLines(
        path.join(dir, 'App/AppDelegate.swift'),
        'background-refresh',
      );
    }
    // Talking to the watch is only for an app with a watch app of its own
    // (`watchApp`): the module, and AppDelegate's line that starts the session
    // (`// angular-lynx:watch-app`). LynxViewController registers the module
    // by name.
    if (!app.watchApp) {
      removeTemplateFiles(dir, [IOS_WATCH_APP_SOURCE]);
      removeMarkedLines(path.join(dir, 'App/AppDelegate.swift'), 'watch-app');
    }
    // What both run the page with while it's off the screen.
    if (!app.backgroundRefresh && !app.watchApp) {
      removeTemplateFiles(dir, [IOS_BACKGROUND_PAGE_SOURCE]);
    }
    // WeatherKit goes with its entitlement (see IOS_ENTITLEMENTS), which only
    // `weather` writes: without it Apple refuses every request.
    // LynxViewController registers the module by name.
    if (!app.weather) {
      removeTemplateFiles(dir, [IOS_WEATHER_SOURCE]);
    }
    // Notifications are only for an app that asks for the permission
    // (`permissions.notifications`), as on Android, where it's declared:
    // the module, and AppDelegate's lines that make it hear the taps
    // (`// angular-lynx:notifications`). LynxViewController registers the
    // module by name.
    if (!app.notifications) {
      removeTemplateFiles(dir, [IOS_NOTIFICATIONS_SOURCE]);
      removeMarkedLines(
        path.join(dir, 'App/AppDelegate.swift'),
        'notifications',
      );
    }
    // Sign in with Apple's sheet goes with its entitlement (see
    // IOS_ENTITLEMENTS): an app that doesn't offer it has neither, and
    // LynxViewController registers the module by name.
    if (!app.signInWithApple) {
      removeTemplateFiles(dir, IOS_APPLE_SIGN_IN_SOURCES);
    }
    // Apple's map is only for an app that shows one (angular.json's `map`).
    // Without `permissions.location` it keeps no code that looks for the
    // person (`// angular-lynx:map-location`), for the reason
    // IOS_GEOLOCATION_SOURCE goes. Registered by name, as above.
    if (!app.map) {
      removeTemplateFiles(dir, IOS_MAP_SOURCES);
    } else if (!app.permissions.location) {
      removeMarkedLines(path.join(dir, IOS_MAP_SOURCES[0]), 'map-location');
    }
    // Apple Pay goes with its entitlement (see IOS_ENTITLEMENTS), which only
    // `pay` writes: App Review asks about PassKit code an app gives no
    // reason for. LynxViewController registers the module, and
    // XElementRegistry the button, by name.
    if (!app.pay) {
      removeTemplateFiles(dir, IOS_PAY_SOURCES);
    }
    // Apple Pay's button and Apple Wallet's both send a tap of their own, so
    // either keeps the check they make first.
    if (!app.pay && !app.walletPasses) {
      removeTemplateFiles(dir, [IOS_TAKES_TOUCH_SOURCE]);
    }
    // Google's sign-in goes with its SDK, which only `googleSignIn` adds
    // (withShellPackages): the module imports it, so an app without the
    // option has neither, and LynxViewController registers the module by
    // name.
    if (!app.googleSignIn) {
      removeTemplateFiles(dir, [IOS_GOOGLE_SIGN_IN_SOURCE]);
    }
    // App Tracking Transparency's prompt is only for an app that says why it
    // tracks (`permissions.tracking`): iOS ends an app that asks without
    // NSUserTrackingUsageDescription.
    if (!app.permissions.tracking) {
      removeTemplateFiles(dir, [IOS_TRACKING_SOURCE]);
    }
    // An app that isn't a share target has no extension, no App Group and
    // no module reading one; the project has no target for the extension
    // either (configure adds it only with shareTarget).
    if (!app.shareTarget) {
      removeTemplateFiles(dir, [IOS_SHARE_TARGET_SOURCE]);
      rmSync(path.join(dir, IOS_SHARE_EXTENSION_DIR), { recursive: true });
    }
    // Core NFC goes with its usage description and entitlement, which only
    // `permissions.nfc` writes: an app without them would be ended, or
    // refused, as it opened a session, and App Review asks about NFC code an
    // app gives no reason for.
    if (!app.permissions.nfc) {
      removeTemplateFiles(dir, [IOS_NFC_SOURCE]);
    }
    // App Store Connect flags an app whose code uses the microphone without
    // NSMicrophoneUsageDescription (ITMS-90683), which only
    // `permissions.microphone` writes, so the recorder goes with it.
    // LynxViewController registers the module by name.
    if (!app.permissions.microphone) {
      removeTemplateFiles(dir, [IOS_AUDIO_RECORDER_SOURCE]);
    } else if (app.backgroundRecording) {
      // The recorder pauses as the app leaves the screen, where iOS would
      // suspend it, unless the app records on in the background: then its
      // `audio` background mode (infoPlistEntries) keeps it running, and
      // the pause goes (`// angular-lynx:foreground-recording`).
      removeMarkedLines(
        path.join(dir, IOS_AUDIO_RECORDER_SOURCE),
        'foreground-recording',
      );
    }
    // App Store Connect flags an app whose code uses CNContactStore without
    // NSContactsUsageDescription (ITMS-90683), which only
    // `permissions.contacts` writes, so the module that reads the address
    // book goes with it. The contact picker stays: it runs outside the app
    // and needs no permission. LynxViewController registers the module by
    // name.
    if (!app.permissions.contacts) {
      removeTemplateFiles(dir, [IOS_CONTACTS_SOURCE]);
    }
    // The same goes for the reminders module and
    // NSRemindersFullAccessUsageDescription, which only
    // `permissions.reminders` writes: iOS ends an app that asks for the
    // reminders without it. LynxViewController registers the module by name.
    if (!app.permissions.reminders) {
      removeTemplateFiles(dir, [IOS_REMINDERS_SOURCE]);
    }
    // The same goes for the photo albums module and
    // NSPhotoLibraryUsageDescription, which only `permissions.photos` writes:
    // iOS ends an app that asks to read the library without it.
    if (!app.permissions.photos) {
      removeTemplateFiles(dir, [IOS_PHOTO_ALBUMS_SOURCE]);
    }
    // And for the Apple Music module and NSAppleMusicUsageDescription, which
    // only `permissions.appleMusic` and `permissions.nowPlaying` write.
    if (!app.permissions.appleMusic && !app.permissions.nowPlaying) {
      removeTemplateFiles(dir, [IOS_APPLE_MUSIC_SOURCE]);
    }
    // HealthKit goes with its usage descriptions and entitlement, which only
    // `permissions.health` writes: App Review asks about HealthKit code an app
    // gives no reason for. LynxViewController registers the module by name.
    if (!app.permissions.health) {
      removeTemplateFiles(dir, [IOS_HEALTH_SOURCE]);
    }
    // And HomeKit with its usage description and entitlement, which only
    // `permissions.appleHome` writes.
    if (!app.permissions.appleHome) {
      removeTemplateFiles(dir, [IOS_APPLE_HOME_SOURCE]);
    }
    // Core Location goes with its usage description, which only
    // `permissions.location` writes: App Store Connect flags an app whose
    // code uses Core Location without NSLocationWhenInUseUsageDescription
    // (ITMS-90683), and iOS shows no prompt without it.
    if (!app.permissions.location) {
      removeTemplateFiles(dir, [IOS_GEOLOCATION_SOURCE]);
    } else if (!app.permissions.locationAlways) {
      // The same for asking for Always and watching areas, which go with
      // NSLocationAlwaysAndWhenInUseUsageDescription: the module keeps only
      // what "while using the app" allows, and the runtime answers
      // requestPermission({ always: true }) and watchRegion() with
      // `unavailable` (`// angular-lynx:location-always`).
      removeMarkedLines(
        path.join(dir, IOS_GEOLOCATION_SOURCE),
        'location-always',
      );
    }
    // Saving to the photo library is only for an app that says why, with
    // its own reason for the prompt. Every app has a reason for the share
    // sheet's Save Image (see infoPlistEntries), but App Review asks about
    // Photos code an app has no use for. Registered by name, as above.
    if (!app.permissions.savePhotos) {
      removeTemplateFiles(dir, IOS_PHOTO_LIBRARY_SOURCES);
    }
    // The Wi-Fi module goes with its entitlements (see IOS_ENTITLEMENTS),
    // each part with its own: an app keeps only the code of the parts it
    // turns on (`// angular-lynx:wifi-read`, `// angular-lynx:wifi-join`).
    // The location code especially, which App Store Connect flags in an app
    // without a location usage description.
    leaveOutWifi(dir, app.wifi, IOS_WIFI_SOURCE);
    // LynxImagePicker's camera goes with NSCameraUsageDescription, which
    // only `permissions.camera` writes: App Store Connect flags an app whose
    // code uses the camera without it (ITMS-90683), and iOS ends one that
    // opens the camera without it. Every other app keeps only the library
    // picker (`// angular-lynx:image-picker-camera`).
    if (!app.permissions.camera) {
      removeMarkedLines(
        path.join(dir, IOS_IMAGE_PICKER_SOURCE),
        'image-picker-camera',
      );
    }
    // An app that doesn't read the motion sensors (angular.json's `motion`)
    // ships no Core Motion or compass code it never calls. LynxViewController
    // registers the module by name, so the shell builds without it.
    if (!app.motion) {
      removeTemplateFiles(dir, [IOS_MOTION_SOURCE]);
    }
    // Nor without `permissions.motion` the step counter's: App Review asks
    // about Core Motion's pedometer in an app without
    // NSMotionUsageDescription, which only it writes, and iOS ends an app
    // that reads the pedometer without it. Registered by name, as above.
    if (!app.permissions.motion) {
      removeTemplateFiles(dir, [IOS_PEDOMETER_SOURCE]);
    }
    // An app whose code never calls crypto.getRandomValues() ships no
    // module for it (see NativeFeatures). Registered by name, as above.
    if (!features.secureRandom) {
      removeTemplateFiles(dir, [IOS_CRYPTO_SOURCE]);
    }
    // Nor does one that never names WebSocket ship the socket module.
    if (!features.webSocket) {
      removeTemplateFiles(dir, [IOS_WEBSOCKET_SOURCE]);
    }
    leaveOutCanvas(dir, features);
    // Last, from the sources still here: the manifest gives reasons only for
    // the required-reason APIs the app's code calls.
    writeFileSync(
      path.join(dir, IOS_PRIVACY_MANIFEST),
      privacyManifest(
        IOS_REQUIRED_REASONS.map(({ file }) => file).filter((file) =>
          existsSync(path.join(dir, file)),
        ),
        app.trackingDomains,
      ),
    );
  },
  bundleDir: (dir) => path.join(dir, 'LynxBundle'),
};

/**
 * Takes the canvas out of an app that never draws, and its WebGL2 context
 * and ANGLE out of one that draws only in 2D.
 */
const leaveOutCanvas = (dir: string, features: NativeFeatures): void => {
  if (features.webgl) return;
  if (features.canvas) {
    // A 2D canvas keeps the module and the canvas's view, without the
    // WebGL2 context and the module's lines that make one.
    removeTemplateFiles(dir, IOS_WEBGL_SOURCES);
    for (const file of IOS_WEBGL_MARKED) {
      removeMarkedLines(path.join(dir, file), 'webgl');
    }
  } else {
    removeTemplateFiles(dir, IOS_CANVAS_SOURCES);
  }
  // Only the WebGL2 context draws with ANGLE. The canvas's view is still
  // a CAMetalLayer, which is QuartzCore's: a 2D context shows its bitmap
  // in a CALayer over it.
  const projectFile = path.join(dir, PROJECT_FILE);
  writeFileSync(
    projectFile,
    withoutFrameworks(readFileSync(projectFile, 'utf8'), ANGLE_IOS_FRAMEWORKS),
  );
};

/**
 * The app's privacy manifest. In App/, a synchronized folder, which copies
 * it into the app as a resource, where App Store Connect reads it.
 */
export const IOS_PRIVACY_MANIFEST = 'App/PrivacyInfo.xcprivacy';

/**
 * A category of Apple's required-reason APIs, as its
 * `NSPrivacyAccessedAPICategory…` name ends.
 */
export type RequiredReasonCategory =
  | 'UserDefaults'
  | 'SystemBootTime'
  | 'FileTimestamp'
  | 'DiskSpace'
  | 'ActiveKeyboards';

/**
 * Each shell source that calls one of Apple's required-reason APIs, with the
 * reasons it calls it for, from Apple's list for the category. App Store
 * Connect refuses an app whose code calls one without the reason in its
 * privacy manifest (ITMS-91053). A test reads the template for these APIs,
 * so a source that starts calling one fails it until it's listed here.
 *
 * The frameworks the app embeds are bundles of their own, which Apple reads
 * their own manifests in: SDWebImage's and MJRefresh's have one, Lynx's
 * don't.
 */
export const IOS_REQUIRED_REASONS: readonly {
  readonly file: string;
  readonly category: RequiredReasonCategory;
  readonly reasons: readonly string[];
}[] = [
  // LynxLocalStorage's values, in a suite only the app reads and writes.
  {
    file: 'App/LocalStorageModule.swift',
    category: 'UserDefaults',
    reasons: ['CA92.1'],
  },
  // How often the app refreshes in the background, and when it's next due, in
  // the app's own defaults.
  {
    file: 'App/BackgroundRefreshModule.swift',
    category: 'UserDefaults',
    reasons: ['CA92.1'],
  },
  // The development build's dev server URL, kept in the app's own defaults
  // (compiled only under DEBUG).
  {
    file: 'App/DevServer.swift',
    category: 'UserDefaults',
    reasons: ['CA92.1'],
  },
  // Whether the app has asked for Always location, a flag in the app's own
  // defaults, since iOS shows that prompt only once. The calls are in the
  // `location-always` lines, which an app without permissions.locationAlways
  // leaves out; the manifest gives CA92.1 for LocalStorageModule anyway.
  {
    file: 'App/GeolocationModule.swift',
    category: 'UserDefaults',
    reasons: ['CA92.1'],
  },
  // Whether the app has asked to read the home, a flag in the app's own
  // defaults, since HomeKit can't say without asking.
  {
    file: 'App/AppleHomeModule.swift',
    category: 'UserDefaults',
    reasons: ['CA92.1'],
  },
  // The time between a device's sightings, which it sends no more often than
  // its interval.
  {
    file: 'App/BluetoothModule.swift',
    category: 'SystemBootTime',
    reasons: ['35F9.1'],
  },
  // How long a recording has run, which the clock being set can't move.
  {
    file: 'App/AudioRecorderModule.swift',
    category: 'SystemBootTime',
    reasons: ['35F9.1'],
  },
  // The time between the events it sends, and each sample's time since
  // 1970, from the uptime Core Motion stamps it with.
  {
    file: 'App/MotionModule.swift',
    category: 'SystemBootTime',
    reasons: ['35F9.1', '8FFB.1'],
  },
  // When a photo was taken, PHAsset's `creationDate`. Apple's list means a
  // file's, but has that name, so it's declared in case App Store Connect
  // goes by the name: 3B52.1 is for what the person gave the app access to.
  {
    file: 'App/PhotoAlbumsModule.swift',
    category: 'FileTimestamp',
    reasons: ['3B52.1'],
  },
];

/** Apple's categories, in the order the manifest lists them. */
const REQUIRED_REASON_CATEGORIES: readonly RequiredReasonCategory[] = [
  'UserDefaults',
  'SystemBootTime',
  'FileTimestamp',
  'DiskSpace',
  'ActiveKeyboards',
];

/**
 * App/PrivacyInfo.xcprivacy: the reasons for the required-reason APIs that
 * `sources` (the files of {@link IOS_REQUIRED_REASONS} the app keeps) call,
 * and the app's tracking.
 *
 * It declares tracking only with `trackingDomains` (the app's
 * `trackingDomains`, which need `permissions.tracking`): Apple requires
 * `NSPrivacyTrackingDomains` with `NSPrivacyTracking` true, and only the app
 * knows the domains it tracks with. It declares no collected data: an app
 * that collects data declares it in an ejected project's manifest, and in
 * App Store Connect.
 */
export const privacyManifest = (
  sources: readonly string[],
  trackingDomains: readonly string[] = [],
): string => {
  const kept = IOS_REQUIRED_REASONS.filter(({ file }) =>
    sources.includes(file),
  );
  const categories = REQUIRED_REASON_CATEGORIES.flatMap((category) => {
    const reasons = [
      ...new Set(
        kept
          .filter((entry) => entry.category === category)
          .flatMap((entry) => entry.reasons),
      ),
    ].sort();
    return reasons.length > 0 ? [{ category, reasons }] : [];
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    "<!-- Written by @blotch/angular-lynx-native on every build: the reasons for the required-reason APIs the shell's code calls, and the tracking domains from angular.json's trackingDomains. The data the app collects is the app's to declare, in an ejected project. -->",
    '<plist version="1.0">',
    '<dict>',
    ...(trackingDomains.length > 0
      ? [
          '\t<key>NSPrivacyTracking</key>',
          '\t<true/>',
          '\t<key>NSPrivacyTrackingDomains</key>',
          '\t<array>',
          ...trackingDomains.map((domain) => `\t\t<string>${domain}</string>`),
          '\t</array>',
        ]
      : []),
    '\t<key>NSPrivacyAccessedAPITypes</key>',
    '\t<array>',
    ...categories.flatMap(({ category, reasons }) => [
      '\t\t<dict>',
      '\t\t\t<key>NSPrivacyAccessedAPIType</key>',
      `\t\t\t<string>NSPrivacyAccessedAPICategory${category}</string>`,
      '\t\t\t<key>NSPrivacyAccessedAPITypeReasons</key>',
      '\t\t\t<array>',
      ...reasons.map((reason) => `\t\t\t\t<string>${reason}</string>`),
      '\t\t\t</array>',
      '\t\t</dict>',
    ]),
    '\t</array>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
};

/** The module behind `LynxStoreReview`, which only `storeReview` keeps. */
export const IOS_STORE_REVIEW_SOURCE = 'App/StoreReviewModule.swift';

/** The module behind `LynxPurchases`, which only `inAppPurchases` keeps. */
export const IOS_PURCHASES_SOURCE = 'App/PurchasesModule.swift';

/** The module behind `LynxGames`, which only `games` keeps. */
export const IOS_GAMES_SOURCE = 'App/GamesModule.swift';

/** Whose lines between `// angular-lynx:games` markers start Game Center. */
export const IOS_SPLASH_SCREEN_SOURCE = 'App/SplashScreen.swift';

/** The shared scheme `xcodebuild` builds and Xcode runs. */
export const IOS_SCHEME = 'App.xcodeproj/xcshareddata/xcschemes/App.xcscheme';

/**
 * The scheme with its Run set to apply the StoreKit configuration file at
 * `file`, relative to the folder `App.xcodeproj` is in. Xcode reads the
 * path from `App.xcodeproj/xcshareddata`, so it starts with `../../`, as
 * Xcode writes it for a project outside a workspace.
 */
export const withStoreKitConfig = (scheme: string, file: string): string => {
  const end = '   </LaunchAction>';
  if (!scheme.includes(end)) {
    throw new Error(
      "The iOS template's scheme has no Run action to add the StoreKit configuration to.",
    );
  }
  return scheme.replace(
    end,
    [
      `      <StoreKitConfigurationFileReference`,
      `         identifier = "../../${escapeXml(file)}">`,
      `      </StoreKitConfigurationFileReference>`,
      end,
    ].join('\n'),
  );
};

/**
 * Info.plist's `AngularLynxGames` dictionary.
 */
const gamesPlist = ({
  achievements,
  leaderboards,
}: PlatformGames): readonly string[] => {
  const dict = (key: string, entries: readonly string[]) => [
    `\t<key>${key}</key>`,
    '\t<dict>',
    ...entries.map((line) => `\t\t${line}`),
    '\t</dict>',
  ];
  const entry = (name: string, values: readonly string[]) => [
    `<key>${escapeXml(name)}</key>`,
    '<dict>',
    ...values.map((line) => `\t${line}`),
    '</dict>',
  ];
  return [
    '<dict>',
    ...dict(
      'achievements',
      Object.entries(achievements).flatMap(([name, { id, steps }]) =>
        entry(name, [
          '<key>id</key>',
          `<string>${escapeXml(id)}</string>`,
          ...(steps === undefined
            ? []
            : ['<key>steps</key>', `<integer>${steps}</integer>`]),
        ]),
      ),
    ),
    ...dict(
      'leaderboards',
      Object.entries(leaderboards).flatMap(([name, { id, score }]) =>
        entry(name, [
          '<key>id</key>',
          `<string>${escapeXml(id)}</string>`,
          '<key>score</key>',
          `<string>${score}</string>`,
        ]),
      ),
    ),
    '</dict>',
  ];
};

/** The module behind `LynxCalendar`, which only `calendar` keeps. */
export const IOS_CALENDAR_SOURCE = 'App/CalendarModule.swift';

/**
 * The module behind `LynxWalletPasses` and the `<add-to-wallet-button>`
 * element, which only `walletPasses` keeps.
 */
export const IOS_WALLET_PASSES_SOURCES = [
  'App/WalletPassesModule.swift',
  'App/AddToWalletButton.swift',
] as const;

/**
 * The module behind `LynxNotifications`, which only
 * `permissions.notifications` keeps.
 */
export const IOS_NOTIFICATIONS_SOURCE = 'App/NotificationsModule.swift';

/**
 * The code behind `LynxBackgroundRefresh` and `provideBackgroundRefresh()`,
 * which only `backgroundRefresh` keeps.
 */
export const IOS_BACKGROUND_REFRESH_SOURCE =
  'App/BackgroundRefreshModule.swift';

/** The code behind `LynxWatchApp`, which only `watchApp` keeps. */
export const IOS_WATCH_APP_SOURCE = 'App/WatchAppModule.swift';

/**
 * What runs the app's page while it's off the screen, which
 * `backgroundRefresh` and `watchApp` each keep.
 */
export const IOS_BACKGROUND_PAGE_SOURCE = 'App/BackgroundPage.swift';

/** The module behind `LynxWeather`, which only `weather` keeps. */
export const IOS_WEATHER_SOURCE = 'App/WeatherModule.swift';

/**
 * The module behind `LynxPushNotifications`, which only `pushNotifications`
 * keeps.
 */
export const IOS_PUSH_SOURCE = 'App/PushModule.swift';

/**
 * The files whose lines between `// angular-lynx:push-notifications` markers
 * hand the push module the device token and the pushes, which only
 * `pushNotifications` keeps.
 */
export const IOS_PUSH_MARKED = [
  'App/AppDelegate.swift',
  IOS_NOTIFICATIONS_SOURCE,
] as const;

/**
 * The module behind `LynxGoogleSignIn`, which only `googleSignIn` keeps,
 * with Google's SDK.
 */
export const IOS_GOOGLE_SIGN_IN_SOURCE = 'App/GoogleSignInModule.swift';

/**
 * Google's sign-in SDK, which GoogleSignInModule.swift signs in with, as the
 * Swift package Google publishes it. It brings AppAuth, GTMAppAuth, GTM
 * Session Fetcher and App Check Core with it. Only an app with
 * `googleSignIn` has it.
 */
export const GOOGLE_SIGN_IN_PACKAGE: SwiftPackage = {
  url: 'https://github.com/google/GoogleSignIn-iOS',
  version: '10.1.0',
  products: ['GoogleSignIn'],
};

/**
 * The Swift packages the app links: the plugins', and the shell's own for
 * the options that need one (Google's sign-in SDK for `googleSignIn`). A
 * package is linked once at one version, so a plugin that names the shell's
 * at another version is refused rather than built against the version the
 * shell's module wasn't written for.
 *
 * @throws NativeConfigError naming the package and both versions.
 */
export const withShellPackages = (
  packages: readonly SwiftPackage[],
  app: ResolvedApp,
): readonly SwiftPackage[] => {
  if (!app.googleSignIn) return packages;
  const shell = GOOGLE_SIGN_IN_PACKAGE;
  const identity = packageIdentity(shell.url);
  const plugin = packages.find(
    (entry) => packageIdentity(entry.url) === identity,
  );
  if (plugin === undefined) return [...packages, shell];
  if (plugin.version !== shell.version) {
    throw new NativeConfigError(
      `A plugin's Swift packages name ${plugin.url} at ${plugin.version}, but googleSignIn links it at ${shell.version}, which the shell's sign-in module is written for. Use ${shell.version} in the plugin.`,
    );
  }
  return packages.map((entry) =>
    entry === plugin
      ? {
          ...entry,
          products: [...new Set([...entry.products, ...shell.products])],
        }
      : entry,
  );
};

/**
 * The module behind `LynxAppleSignIn` and the `<apple-sign-in-button>`
 * element, which only `signInWithApple` keeps.
 */
export const IOS_APPLE_SIGN_IN_SOURCES = [
  'App/AppleSignInModule.swift',
  'App/AppleSignInButton.swift',
] as const;

/** `<map-view>` and the module that announces it, which only `map` keeps. */
export const IOS_MAP_SOURCES = [
  'App/MapView.swift',
  'App/MapData.swift',
  'App/MapModule.swift',
] as const;

/**
 * The module behind `LynxPay` and the `<pay-button>` element, which only
 * `pay` keeps.
 */
export const IOS_PAY_SOURCES = [
  'App/PayModule.swift',
  'App/PayButton.swift',
] as const;

/**
 * What `<pay-button>` and `<add-to-wallet-button>` ask before they send a tap
 * of their own, which `pay` or `walletPasses` keeps.
 */
export const IOS_TAKES_TOUCH_SOURCE = 'App/TakesTouch.swift';

/**
 * The module behind `LynxAudioRecorder`, which only `permissions.microphone`
 * keeps.
 */
export const IOS_AUDIO_RECORDER_SOURCE = 'App/AudioRecorderModule.swift';

/**
 * The module behind `LynxContacts.getAll()`, which only `permissions.contacts`
 * keeps. `ContactPickerModule.swift`, behind `pick()`, is in every app.
 */
export const IOS_CONTACTS_SOURCE = 'App/ContactsModule.swift';

/** The module behind `LynxReminders`, which only `permissions.reminders` keeps. */
export const IOS_REMINDERS_SOURCE = 'App/RemindersModule.swift';

/** The module behind `LynxPhotoAlbums`, which only `permissions.photos` keeps. */
export const IOS_PHOTO_ALBUMS_SOURCE = 'App/PhotoAlbumsModule.swift';

/**
 * The module behind `LynxAppleMusic` and `LynxNowPlaying`, which only
 * `permissions.appleMusic` and `permissions.nowPlaying` keep.
 */
export const IOS_APPLE_MUSIC_SOURCE = 'App/AppleMusicModule.swift';

/** The module behind `LynxHealth`, which only `permissions.health` keeps. */
export const IOS_HEALTH_SOURCE = 'App/HealthModule.swift';

/** The module behind `LynxAppleHome`, which only `permissions.appleHome` keeps. */
export const IOS_APPLE_HOME_SOURCE = 'App/AppleHomeModule.swift';

/** The module behind `LynxNfc`, which only `permissions.nfc` keeps. */
export const IOS_NFC_SOURCE = 'App/NfcModule.swift';

/**
 * LynxImagePicker's module, whose camera (`// angular-lynx:image-picker-camera`)
 * only an app with `permissions.camera` keeps.
 */
export const IOS_IMAGE_PICKER_SOURCE = 'App/ImagePickerModule.swift';

/** The module behind `LynxWifi`, which only `wifi` keeps. */
export const IOS_WIFI_SOURCE = 'App/WifiModule.swift';

/** The module behind `LynxMotion`, which only `motion` keeps. */
export const IOS_MOTION_SOURCE = 'App/MotionModule.swift';

/**
 * The module behind `LynxMotion.steps()` and `stepsBetween()`, which only
 * `permissions.motion` keeps.
 */
export const IOS_PEDOMETER_SOURCE = 'App/PedometerModule.swift';

/**
 * The module behind `crypto.getRandomValues()`, which only an app that calls
 * it keeps (NativeFeatures' `secureRandom`).
 */
export const IOS_CRYPTO_SOURCE = 'App/CryptoModule.swift';

/**
 * The module behind the runtime's `WebSocket`, which only an app that names
 * it keeps (NativeFeatures' `webSocket`).
 */
export const IOS_WEBSOCKET_SOURCE = 'App/WebSocketModule.swift';

/**
 * The module behind `LynxGeolocation`, which only `permissions.location`
 * keeps.
 */
export const IOS_GEOLOCATION_SOURCE = 'App/GeolocationModule.swift';

/**
 * The module behind `LynxTracking`, which only an app with
 * `permissions.tracking` keeps.
 */
export const IOS_TRACKING_SOURCE = 'App/TrackingModule.swift';

/**
 * The shell's biometrics module, `AngularLynxBiometrics` (LynxBiometrics, and
 * the values LynxSecureStorage keeps behind Face ID or Touch ID), which only
 * an app with `permissions.biometrics` keeps.
 */
export const IOS_BIOMETRICS_SOURCES = ['App/BiometricsModule.swift'] as const;

/**
 * The shell's file picker module, `AngularLynxFilePicker` (LynxFilePicker),
 * which only an app with `filePicker` keeps.
 */
export const IOS_FILE_PICKER_SOURCES = ['App/FilePickerModule.swift'] as const;

/** Where the plugins' Swift goes, a folder per plugin. */
export const IOS_PLUGIN_SOURCES = 'App/Plugins';

/**
 * The shell's photo library module, `AngularLynxPhotoLibrary`
 * (LynxPhotoLibrary), which only an app with `permissions.savePhotos` keeps.
 */
export const IOS_PHOTO_LIBRARY_SOURCES = [
  'App/PhotoLibraryModule.swift',
] as const;

/**
 * The shell's `<canvas>`, its `AngularLynxWebGL` module and its contexts, and
 * `<video>`'s readable frames: about 176 kB of the executable. Swift reaches
 * them only by name (NSClassFromString in LynxViewController and
 * XElementRegistry), so without them the shell registers no canvas, keeps
 * XElement's own `<video>`, and still builds: App/ is a synchronized folder,
 * which compiles what's in it.
 */
export const IOS_CANVAS_SOURCES = [
  'App/AngularLynxBitmapRendererContext.m',
  'App/AngularLynxCanvas2DContext.m',
  'App/AngularLynxCanvas2DOps.h',
  'App/AngularLynxVideo.h',
  'App/AngularLynxVideo.m',
  'App/AngularLynxWebGL.h',
  'App/AngularLynxWebGL.m',
  'App/AngularLynxWebGLContext.m',
  'App/AngularLynxWebGLOps.h',
] as const;

/**
 * The WebGL2 context, which an app that draws only in 2D leaves out with
 * ANGLE (issue #847).
 */
export const IOS_WEBGL_SOURCES = [
  'App/AngularLynxWebGLContext.m',
  'App/AngularLynxWebGLOps.h',
] as const;

/**
 * The files whose lines between `// angular-lynx:webgl` markers name the
 * WebGL2 context, and go with it: the class's declaration, and the module's
 * methods that make and run one. Nothing else names it.
 */
const IOS_WEBGL_MARKED = [
  'App/AngularLynxWebGL.h',
  'App/AngularLynxWebGL.m',
] as const;

const PROJECT_FILE = 'App.xcodeproj/project.pbxproj';

/**
 * The project without the XCFrameworks named, which it then neither links
 * nor embeds: ANGLE's, about 6 MB of an app, are only for WebGL. Each
 * reference to a framework is one line of the project (its file, its build
 * files, and their places in the group, the link phase and the embed phase).
 */
export const withoutFrameworks = (
  project: string,
  frameworks: readonly string[],
): string => {
  // The shell's objects for each framework, by their IDs: its file
  // reference, and the build files that link and embed it. A plugin's Swift
  // package can hold a framework's name in its URL or a product's name, so
  // matching the text would take its lines too; its objects never use these
  // IDs.
  const ids = frameworks.flatMap((framework) => {
    const name = `${framework}.xcframework`.replaceAll('.', '\\.');
    const reference = new RegExp(
      `^\\t\\t([0-9A-F]{24}) /\\* ${name} \\*/ = \\{isa = PBXFileReference;`,
      'm',
    ).exec(project)?.[1];
    // A renamed framework would otherwise stay in every app unnoticed.
    if (reference === undefined) {
      throw new Error(
        `The project has no ${framework}.xcframework to leave out.`,
      );
    }
    return [
      reference,
      ...[
        ...project.matchAll(
          new RegExp(
            `^\\t\\t([0-9A-F]{24}) /\\* [^*]+ \\*/ = \\{isa = PBXBuildFile; fileRef = ${reference} `,
            'gm',
          ),
        ),
      ].map(([, buildFile]) => buildFile!),
    ];
  });
  /**
   * The object IDs a line refers to: outside its quoted values (a package's
   * URL, a product's name) and its comments (which name the products), as a
   * whole word.
   */
  const references = (line: string): string[] =>
    line
      .replaceAll(/"(?:[^"\\]|\\.)*"/g, '""')
      .replaceAll(/\/\*.*?\*\//g, '')
      .match(/\b[0-9A-F]{24}\b/g) ?? [];
  return project
    .split('\n')
    .filter((line) => !references(line).some((id) => ids.includes(id)))
    .join('\n');
};

/**
 * A project object's ID for a plugin's package or product: 24 hex digits,
 * as Xcode's are, from a hash of what it is, so a project is the same each
 * time it's generated.
 */
const objectId = (...parts: readonly string[]): string =>
  createHash('sha256')
    .update(['angular-lynx-swift-package', ...parts].join('\0'))
    .digest('hex')
    .slice(0, 24)
    .toUpperCase();

/**
 * The project with the plugins' Swift packages added, as Xcode adds a
 * remote package: a package reference for each, at its exact version, in
 * the project's `packageReferences`, and each product the app's target
 * links, in its `packageProductDependencies` and its link phase. Xcode
 * resolves them, writing Package.resolved, before it builds.
 */
export const withSwiftPackages = (
  project: string,
  packages: readonly SwiftPackage[],
): string => {
  const lines = project.split('\n');
  const find = (predicate: (line: string) => boolean, what: string): number => {
    const found = lines.flatMap((line, index) =>
      predicate(line) ? [index] : [],
    );
    if (found.length !== 1) {
      throw new Error(
        `The project template has ${found.length} ${what}, where the plugins' Swift packages need one.`,
      );
    }
    return found[0]!;
  };
  const ids = packages.map((entry) => ({
    ...entry,
    name: entry.url
      .replace(/\/+$/, '')
      .replace(/\.git$/, '')
      .split('/')
      .pop()!,
    reference: objectId('reference', entry.url),
    products: entry.products.map((product) => ({
      product,
      dependency: objectId('product', entry.url, product),
      buildFile: objectId('build file', entry.url, product),
    })),
  }));
  const products = ids.flatMap(({ products: list }) => list);

  // The link phase's build files.
  lines.splice(
    find(
      (line) => line === '/* End PBXBuildFile section */',
      'PBXBuildFile sections',
    ),
    0,
    ...products.map(
      ({ product, dependency, buildFile }) =>
        `\t\t${buildFile} /* ${product} in Frameworks */ = {isa = PBXBuildFile; productRef = ${dependency} /* ${product} */; };`,
    ),
  );
  // The app's link phase links them, after the shell's frameworks.
  const linkPhase = find(
    (line) =>
      line.trim() === `${TEMPLATE_IDS.frameworksPhase} /* Frameworks */ = {`,
    'app link phases',
  );
  const linkFiles = lines.findIndex(
    (line, index) => index > linkPhase && line.trim() === ');',
  );
  lines.splice(
    linkFiles,
    0,
    ...products.map(
      ({ product, buildFile }) =>
        `\t\t\t\t${buildFile} /* ${product} in Frameworks */,`,
    ),
  );
  // The app's target depends on the products.
  const appTarget = find(
    (line) => line.trim() === `${TEMPLATE_IDS.appTarget} /* App */ = {`,
    'app targets',
  );
  const productName = lines.findIndex(
    (line, index) => index > appTarget && line.trim() === 'productName = App;',
  );
  lines.splice(
    productName,
    0,
    '\t\t\tpackageProductDependencies = (',
    ...products.map(
      ({ product, dependency }) => `\t\t\t\t${dependency} /* ${product} */,`,
    ),
    '\t\t\t);',
  );
  // The project names the packages.
  lines.splice(
    find(
      (line) => line.trim() === 'preferredProjectObjectVersion = 77;',
      'project object versions',
    ),
    0,
    '\t\t\tpackageReferences = (',
    ...ids.map(
      ({ reference, name }) =>
        `\t\t\t\t${reference} /* XCRemoteSwiftPackageReference "${name}" */,`,
    ),
    '\t\t\t);',
  );
  // And the packages and products themselves, in sections of their own at
  // the end of the objects, where Xcode writes them.
  lines.splice(
    find((line) => line.startsWith('\trootObject = '), 'root objects') - 1,
    0,
    '',
    '/* Begin XCRemoteSwiftPackageReference section */',
    ...ids.flatMap(({ reference, name, url, version }) => [
      `\t\t${reference} /* XCRemoteSwiftPackageReference "${name}" */ = {`,
      '\t\t\tisa = XCRemoteSwiftPackageReference;',
      `\t\t\trepositoryURL = ${JSON.stringify(url)};`,
      '\t\t\trequirement = {',
      '\t\t\t\tkind = exactVersion;',
      `\t\t\t\tversion = ${JSON.stringify(version)};`,
      '\t\t\t};',
      '\t\t};',
    ]),
    '/* End XCRemoteSwiftPackageReference section */',
    '',
    '/* Begin XCSwiftPackageProductDependency section */',
    ...ids.flatMap(({ reference, name, products: list }) =>
      list.flatMap(({ product, dependency }) => [
        `\t\t${dependency} /* ${product} */ = {`,
        '\t\t\tisa = XCSwiftPackageProductDependency;',
        `\t\t\tpackage = ${reference} /* XCRemoteSwiftPackageReference "${name}" */;`,
        `\t\t\tproductName = ${JSON.stringify(product)};`,
        '\t\t};',
      ]),
    ),
    '/* End XCSwiftPackageProductDependency section */',
  );
  return lines.join('\n');
};

/**
 * Where Xcode writes a project's resolved Swift packages: each package's
 * identity, as SwiftPM names it, and the version it picked.
 */
export const IOS_PACKAGE_RESOLVED =
  'App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved';

/**
 * The Swift packages of the libraries the shell links as XCFrameworks, by
 * their SwiftPM identities (a repository's name in lowercase). A plugin's
 * package that depends on one would be compiled against the version SwiftPM
 * picks and run with the shell's, which nothing checks, so the build refuses
 * it.
 */
export const SHELL_PACKAGE_IDENTITIES: ReadonlyMap<string, string> = new Map([
  ...['SDWebImage', 'SDWebImageWebPCoder', 'MJRefresh'].map(
    (library) => [library.toLowerCase(), library] as const,
  ),
  // SDWebImage's packaging of libwebp, which SDWebImageWebPCoder depends on.
  ['libwebp-xcode', 'libwebp'],
]);

/**
 * Checks the packages Xcode resolved for the plugins', once it has: none
 * may be one of the shell's own libraries, which an app has once.
 *
 * @throws NativeConfigError naming the library and the version SwiftPM
 *   picked.
 */
export const checkResolvedPackages = (
  dir: string,
  manifests: ReadonlyMap<string, SwiftPackageManifest> = new Map(),
): void => {
  const file = path.join(dir, IOS_PACKAGE_RESOLVED);
  if (!existsSync(file)) return;
  const { pins = [] } = JSON.parse(readFileSync(file, 'utf8')) as {
    pins?: { identity: string; state?: { version?: string } }[];
  };
  for (const { identity, state } of pins) {
    const library = SHELL_PACKAGE_IDENTITIES.get(identity);
    if (library !== undefined) {
      throw new NativeConfigError(
        `A plugin's Swift package depends on ${library}${state?.version ? ` (SwiftPM picked ${state.version})` : ''}, which the app has already, as the shell's XCFramework. The package would be built against one ${library} and run with another: use a package that doesn't depend on it, or the shell's ${library} directly.`,
      );
    }
  }
  // A fork of one of those libraries has another identity, so it's found by
  // the modules its package builds: a target's name is its module's.
  for (const [checkout, manifest] of manifests) {
    const library = manifest.targets.find(
      ({ name, type }) => type !== 'test' && SHELL_IOS_FRAMEWORKS.has(name),
    )?.name;
    if (library !== undefined) {
      throw new NativeConfigError(
        `A plugin's Swift package brings the Swift package ${checkout}, which builds a module named ${library}. The app has ${library} already, as the shell's XCFramework, and can have one module of a name: use a package that doesn't bring it, or the shell's ${library} directly.`,
      );
    }
  }
};

/**
 * Where SwiftPM checks out the packages it resolved, under the build's
 * derived data: one folder for each, named after its repository.
 */
export const IOS_PACKAGE_CHECKOUTS = 'SourcePackages/checkouts';

/**
 * What the build reads of a resolved package, from `swift package
 * dump-package`: its products, with the kind of library each is, and its
 * targets, each a module the package builds.
 */
export type SwiftPackageManifest = {
  readonly products: readonly {
    readonly name: string;
    readonly type: { readonly library?: readonly string[] };
  }[];
  readonly targets: readonly { readonly name: string; readonly type: string }[];
};

/**
 * The products the project links that a resolved package declares as
 * dynamic libraries (`.library(type: .dynamic)`), which the app has to
 * embed. A product's package says what it is, and angular.json doesn't, so
 * the build asks once Xcode has resolved the packages.
 */
export const dynamicProducts = (
  project: string,
  manifests: ReadonlyMap<string, SwiftPackageManifest>,
): string[] => {
  const linked = new Set(
    [...project.matchAll(/^\t\t\tproductName = "([^"]+)";$/gm)].map(
      ([, name]) => name!,
    ),
  );
  return [
    ...new Set(
      [...manifests.values()].flatMap(({ products }) =>
        products
          .filter(
            ({ name, type }) =>
              linked.has(name) && type.library?.includes('dynamic') === true,
          )
          .map(({ name }) => name),
      ),
    ),
  ].sort();
};

/**
 * The project with each of `products` embedded in the app, as Xcode's
 * **Embed & Sign** does: a build file for the product in the app's Embed
 * Frameworks phase, signed as it's copied. Xcode links a package's dynamic
 * product but doesn't copy it into the app by itself, so the app couldn't
 * load it on a phone. A static one can't be embedded: Xcode fails the build
 * looking for its framework. Adding a product the project embeds already
 * changes nothing, so the build can call it on each run.
 */
export const withEmbeddedProducts = (
  project: string,
  products: readonly string[],
): string => {
  const lines = project.split('\n');
  const added = products.flatMap((product) => {
    const dependency = new RegExp(
      `^\\t\\t([0-9A-F]{24}) /\\* ${product.replaceAll('.', '\\.')} \\*/ = \\{$`,
    );
    const index = lines.findIndex(
      (line, at) =>
        dependency.test(line) &&
        lines[at + 1]?.trim() === 'isa = XCSwiftPackageProductDependency;',
    );
    if (index === -1) {
      throw new Error(`The project links no Swift package product ${product}.`);
    }
    const buildFile = objectId('embedded build file', product);
    return project.includes(buildFile)
      ? []
      : [
          {
            product,
            buildFile,
            dependency: dependency.exec(lines[index]!)![1]!,
          },
        ];
  });
  if (added.length === 0) return project;
  lines.splice(
    lines.indexOf('/* End PBXBuildFile section */'),
    0,
    ...added.map(
      ({ product, buildFile, dependency }) =>
        `\t\t${buildFile} /* ${product} in Embed Frameworks */ = {isa = PBXBuildFile; productRef = ${dependency} /* ${product} */; settings = {ATTRIBUTES = (CodeSignOnCopy, ); }; };`,
    ),
  );
  const phase = lines.findIndex(
    (line) =>
      line.trim() ===
      `${TEMPLATE_IDS.embedFrameworksPhase} /* Embed Frameworks */ = {`,
  );
  const files = lines.findIndex(
    (line, index) => index > phase && line.trim() === ');',
  );
  lines.splice(
    files,
    0,
    ...added.map(
      ({ product, buildFile }) =>
        `\t\t\t\t${buildFile} /* ${product} in Embed Frameworks */,`,
    ),
  );
  return lines.join('\n');
};

/** The app's entitlements, from the project folder (see xcconfig). */
const ENTITLEMENTS = 'Config/App.entitlements';

/**
 * An entitlement's value, in the shapes Apple's entitlements take: a flag
 * (`com.apple.developer.siri`), a string (`aps-environment`), or a list
 * of strings (`com.apple.developer.associated-domains`).
 */
export type EntitlementValue = boolean | string | readonly string[];

/** The entitlements one option adds, by key. */
export type Entitlements = Readonly<Record<string, EntitlementValue>>;

/**
 * Each option that needs an iOS capability, and the entitlements it adds to
 * Config/App.entitlements. A feature that needs one (Wi-Fi, in-app
 * purchases, push...) adds its entry here, rather than writing the file: the generator
 * writes the file, and points the target at it, only when an entry adds
 * something, and {@link mergeEntitlements} joins two options' lists under
 * the same key, as Associated Domains holds both `applinks:` and
 * `webcredentials:` domains.
 */
export const IOS_ENTITLEMENTS: readonly {
  /** The angular.json option, named in the file's header and in errors. */
  readonly option: string;
  /**
   * The capability's name as Xcode's signing errors give it, such as
   * "Personal development teams ... do not support the Associated Domains
   * capability", so the build can say which option to change.
   */
  readonly capability: string;
  readonly entitlements: (app: ResolvedApp) => Entitlements;
}[] = [
  {
    // Universal Links: iOS opens the app for an https link to one of the
    // domains, once the domain's apple-app-site-association names the app
    // (see writeSiteFiles). iOS fetches that file through Apple's CDN when
    // the app is installed.
    option: 'appLinkDomains',
    capability: 'Associated Domains',
    entitlements: (app): Entitlements =>
      app.appLinkDomains.length === 0
        ? {}
        : {
            'com.apple.developer.associated-domains': app.appLinkDomains.map(
              (domain) => `applinks:${domain}`,
            ),
          },
  },
  {
    // Shared sign-ins: the password manager offers each site's saved
    // passwords in the app, and saves the app's for the site, once the
    // site's apple-app-site-association lists the app under
    // `webcredentials` (see writeSiteFiles). Apple also ties saving a
    // sign-in, and offering a strong password, to it. Same key as
    // appLinkDomains: mergeEntitlements joins the two lists.
    option: 'webCredentialDomains',
    capability: 'Associated Domains',
    entitlements: (app): Entitlements =>
      app.webCredentialDomains.length === 0
        ? {}
        : {
            'com.apple.developer.associated-domains':
              app.webCredentialDomains.map(
                (domain) => `webcredentials:${domain}`,
              ),
          },
  },
  {
    // registerForRemoteNotifications() fails without it ("no valid
    // aps-environment entitlement string found for application"), behind
    // LynxPushNotifications.register(). Xcode signs a build exported for
    // distribution with `production`, from its profile, whatever this says.
    option: 'pushNotifications',
    capability: 'Push Notifications',
    entitlements: (app): Entitlements =>
      app.pushNotifications
        ? { 'aps-environment': app.pushNotifications.ios.environment }
        : {},
  },
  {
    // ASAuthorizationAppleIDProvider's sheet fails without it
    // (ASAuthorizationError 1000). "Default" is the only value Apple
    // defines: the app is its own primary App ID for the sign-in.
    option: 'signInWithApple',
    capability: 'Sign In with Apple',
    entitlements: (app): Entitlements =>
      app.signInWithApple
        ? { 'com.apple.developer.applesignin': ['Default'] }
        : {},
  },
  {
    // PassKit shows no sheet for a merchant ID the app isn't signed with,
    // behind LynxPay.
    option: 'pay',
    capability: 'Apple Pay Payment Processing',
    entitlements: (app): Entitlements =>
      app.pay?.ios
        ? { 'com.apple.developer.in-app-payments': [app.pay.ios.merchantId] }
        : {},
  },
  {
    // GameKit signs nobody in without it, behind LynxGames.
    option: 'games',
    capability: 'Game Center',
    entitlements: (app): Entitlements =>
      app.games ? { 'com.apple.developer.game-center': true } : {},
  },
  {
    // The container the Share Extension leaves each share in for the app
    // (ShareTargetModule). The extension has the same group in its own
    // entitlements (shareExtensionEntitlementsPlist).
    option: 'shareTarget',
    capability: 'App Groups',
    entitlements: (app): Entitlements =>
      app.shareTarget
        ? { 'com.apple.security.application-groups': [shareGroup(app)] }
        : {},
  },
  {
    // Core NFC's NFCNDEFReaderSession, behind LynxNfc. TAG is the only
    // format an app for iOS 13 and later may declare: it covers NDEF
    // sessions too, and Xcode rejects the older NDEF value.
    option: 'permissions.nfc',
    capability: 'NFC Tag Reading',
    entitlements: (app): Entitlements =>
      app.permissions.nfc
        ? { 'com.apple.developer.nfc.readersession.formats': ['TAG'] }
        : {},
  },
  {
    // HealthKit refuses to ask the person, or to read anything, without it,
    // behind LynxHealth.
    option: 'permissions.health',
    capability: 'HealthKit',
    entitlements: (app): Entitlements =>
      app.permissions.health ? { 'com.apple.developer.healthkit': true } : {},
  },
  {
    // HomeKit gives no homes without it, behind LynxAppleHome.
    option: 'permissions.appleHome',
    capability: 'HomeKit',
    entitlements: (app): Entitlements =>
      app.permissions.appleHome ? { 'com.apple.developer.homekit': true } : {},
  },
  {
    // Apple refuses the app's requests without it, behind LynxWeather.
    option: 'weather',
    capability: 'WeatherKit',
    entitlements: (app): Entitlements =>
      app.weather ? { 'com.apple.developer.weatherkit': true } : {},
  },
  {
    // NEHotspotConfigurationManager's apply fails without it, behind
    // LynxWifi.join().
    option: 'wifi.join',
    capability: 'Hotspot Configuration',
    entitlements: (app): Entitlements =>
      app.wifi.join
        ? { 'com.apple.developer.networking.HotspotConfiguration': true }
        : {},
  },
  {
    // NEHotspotNetwork.fetchCurrent answers nil without it, behind
    // LynxWifi.currentNetwork().
    option: 'wifi.readCurrentNetwork',
    capability: 'Access WiFi Information',
    entitlements: (app): Entitlements =>
      app.wifi.readCurrentNetwork
        ? { 'com.apple.developer.networking.wifi-info': true }
        : {},
  },
];

/**
 * Joins the entitlements several options add into one dictionary, its keys
 * sorted, as Xcode writes them. Two lists under one key become one, each
 * value once, in the order the options name them. Two different flags or
 * strings under one key can't both be signed, so they throw, naming the
 * options.
 */
export const mergeEntitlements = (
  contributions: readonly {
    readonly option: string;
    readonly entitlements: Entitlements;
  }[],
): Entitlements => {
  const merged = new Map<string, { value: EntitlementValue; from: string }>();
  for (const { option, entitlements } of contributions) {
    for (const [key, value] of Object.entries(entitlements)) {
      const seen = merged.get(key);
      if (!seen) {
        merged.set(key, {
          value: Array.isArray(value) ? [...new Set(value)] : value,
          from: option,
        });
      } else if (Array.isArray(seen.value) && Array.isArray(value)) {
        seen.value = [...new Set([...seen.value, ...value])];
        seen.from = `${seen.from}, ${option}`;
      } else if (seen.value !== value) {
        throw new Error(
          `${seen.from} and ${option} set the ${key} entitlement to different values (${JSON.stringify(seen.value)}, ${JSON.stringify(value)}).`,
        );
      }
    }
  }
  return Object.fromEntries(
    [...merged.keys()].sort().map((key) => [key, merged.get(key)!.value]),
  );
};

/**
 * The options that add entitlements to `app`, in IOS_ENTITLEMENTS' order.
 */
const entitlementContributions = (app: ResolvedApp) =>
  IOS_ENTITLEMENTS.map(({ option, entitlements }) => ({
    option,
    entitlements: entitlements(app),
  })).filter(({ entitlements }) => Object.keys(entitlements).length > 0);

/** The app's entitlements, from every option that adds some. */
export const iosEntitlements = (app: ResolvedApp): Entitlements =>
  mergeEntitlements(entitlementContributions(app));

const hasEntitlements = (app: ResolvedApp): boolean =>
  entitlementContributions(app).length > 0;

/**
 * xcconfig values can't be quoted; `$` and `//` would start a variable or a comment.
 */
const xcconfigValue = (value: string) =>
  value.replace(/\$/g, '$$$$').replace(/\/\//g, '/$()/');

export const xcconfig = (app: ResolvedApp): string =>
  [
    '// Written by @blotch/angular-lynx-native from the builder options in',
    '// angular.json on every build. Edits here are overwritten; change',
    '// angular.json instead (or eject).',
    `ANGULAR_LYNX_PRODUCT_NAME = ${app.productName}`,
    `ANGULAR_LYNX_DISPLAY_NAME = ${xcconfigValue(app.name)}`,
    `PRODUCT_BUNDLE_IDENTIFIER = ${app.id}`,
    `MARKETING_VERSION = ${app.version}`,
    `CURRENT_PROJECT_VERSION = ${app.buildNumber}`,
    `DEVELOPMENT_TEAM = ${app.ios.teamId ?? ''}`,
    // Only when an option needs a capability (IOS_ENTITLEMENTS): an
    // entitlement nobody asked for could keep a free Personal Team from
    // signing the app.
    ...(hasEntitlements(app)
      ? [`CODE_SIGN_ENTITLEMENTS = ${ENTITLEMENTS}`]
      : []),
    '',
  ].join('\n');

/**
 * Config/App.entitlements: the capabilities the app's options ask for
 * ({@link IOS_ENTITLEMENTS}), merged.
 *
 * Signing most of them needs a team in the paid Apple Developer Program: a
 * free Personal Team can't sign Associated Domains, Sign in with Apple, NFC
 * Tag Reading or App Groups (explainSigningFailure in build.ts names the
 * option). The simulator app
 * needs no team.
 */
export const entitlementsPlist = (app: ResolvedApp): string => {
  const options = entitlementContributions(app).map(({ option }) => option);
  const value = (entitlement: EntitlementValue): string[] => {
    if (typeof entitlement === 'boolean') {
      return [entitlement ? '\t<true/>' : '\t<false/>'];
    }
    if (typeof entitlement === 'string') {
      return [`\t<string>${escapeXml(entitlement)}</string>`];
    }
    return [
      '\t<array>',
      ...entitlement.map((item) => `\t\t<string>${escapeXml(item)}</string>`),
      '\t</array>',
    ];
  };
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    `<!-- Written by @blotch/angular-lynx-native from ${options.join(', ')} in angular.json. -->`,
    '<plist version="1.0">',
    '<dict>',
    ...Object.entries(iosEntitlements(app)).flatMap(([key, entitlement]) => [
      `\t<key>${escapeXml(key)}</key>`,
      ...value(entitlement),
    ]),
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
};

/** What iOS shows the first time someone taps Save Image, without `savePhotos`. */
export const DEFAULT_SAVE_PHOTOS_REASON =
  'Saves the images you choose to your photo library.';

/**
 * What iOS shows the first time the development app connects to the dev
 * server, on a real iPhone. The simulator never asks.
 */
export const LOCAL_NETWORK_REASON =
  'Loads the app from ng serve on your computer while you develop it.';

export const infoPlistEntries = (
  app: ResolvedApp,
  { development = false }: { readonly development?: boolean } = {},
): string => {
  const lines: string[] = [];
  const array = (key: string, values: readonly string[]) => {
    lines.push(`<key>${key}</key>`, '<array>');
    values.forEach((value) =>
      lines.push(`\t<string>${escapeXml(value)}</string>`),
    );
    lines.push('</array>');
  };

  // The hardware the App Store looks for before it offers the app: a 64-bit
  // ARM processor, and the hardware of each permission set `required`, as
  // Google Play looks for its Android features. Without them, the App Store
  // also offers an iPhone app on iPads, which have no NFC reader. The Set
  // keeps the list free of repeats should two permissions share one.
  array('UIRequiredDeviceCapabilities', [
    'arm64',
    ...new Set(
      app.requiredHardware.flatMap(
        (permission) => PERMISSION_MAP[permission].iosCapabilities ?? [],
      ),
    ),
  ]);

  // The launch screen: angular.json's splash, its color (LaunchBackground,
  // white by default) and its image, if it has one, centered on the whole
  // screen. LynxViewController draws the same over the app until the app
  // hides it (SplashScreen.swift).
  lines.push(
    '<key>UILaunchScreen</key>',
    '<dict>',
    '\t<key>UIColorName</key>',
    '\t<string>LaunchBackground</string>',
    ...(app.splash.ios.light.image
      ? ['\t<key>UIImageName</key>', `\t<string>${IOS_IMAGE_SET}</string>`]
      : []),
    '</dict>',
  );
  array('UISupportedInterfaceOrientations', ORIENTATIONS[app.orientation]);
  // Read by LynxViewController, which lays the LynxView out over the whole
  // screen or inside the safe area.
  lines.push(
    '<key>AngularLynxEdgeToEdge</key>',
    app.edgeToEdge ? '<true/>' : '<false/>',
  );
  // Read by LynxViewController, which sets the LynxView's font scale from
  // Dynamic Type, capped at the max, or keeps it at 1.
  lines.push(
    '<key>AngularLynxTextScaling</key>',
    app.textScaling.enabled ? '<true/>' : '<false/>',
  );
  if (app.textScaling.max !== undefined) {
    lines.push(
      '<key>AngularLynxMaxTextScale</key>',
      `<real>${app.textScaling.max}</real>`,
    );
  }

  // The share sheet LynxShare opens has Save Image for an image, which adds
  // it to the photo library, and iOS ends an app that does so without a
  // reason in Info.plist. So every app has one, which `savePhotos` changes.
  const permissions = {
    savePhotos: DEFAULT_SAVE_PHOTOS_REASON,
    ...app.permissions,
  };
  // Two permissions can share a key (both of the calendar's write
  // NSCalendarsUsageDescription, which iOS 16 and earlier ask with), and a
  // plist with a key twice is malformed. `calendar`'s reason stands, which
  // asks for the more: iOS 16 has only full access to ask for. So does
  // `appleMusic`'s over `nowPlaying`'s, since it also reads what was played
  // before. angular.json may list either of a pair first, so it can't simply
  // be the first permission's.
  const reasons = new Map<string, string>();
  for (const [permission, reason] of Object.entries(permissions)) {
    for (const key of PERMISSION_MAP[permission as keyof typeof PERMISSION_MAP]
      .ios) {
      if (
        !reasons.has(key) ||
        permission === 'calendar' ||
        permission === 'appleMusic'
      ) {
        reasons.set(key, reason!);
      }
    }
  }
  for (const [key, reason] of reasons) {
    lines.push(`<key>${key}</key>`, `<string>${escapeXml(reason)}</string>`);
  }
  // The reasons iOS shows when LynxGeolocation asks for the precise location
  // once (`requestPermission({ precise })`), by the purpose key it asks
  // with: GeolocationModule reads the dictionary, and answers `unavailable`
  // for a purpose it doesn't hold.
  if (app.preciseLocation) {
    lines.push(
      '<key>NSLocationTemporaryUsageDescriptionDictionary</key>',
      '<dict>',
    );
    for (const [purpose, reason] of Object.entries(app.preciseLocation)) {
      lines.push(
        `\t<key>${escapeXml(purpose)}</key>`,
        `\t<string>${escapeXml(reason)}</string>`,
      );
    }
    lines.push('</dict>');
  }

  // `ng serve --platform ios`'s development app loads from the dev server at
  // the Mac's address on the local network, which iOS (14 and later) lets an
  // app reach only once the person allows it. iOS asks the first time, with
  // this reason. Only the development app has it, unless the app asks for
  // `localNetwork` itself: the app for the stores loads its own bundle, and
  // App Review asks about any reason it doesn't need.
  // An app that asks for `localNetwork` already has the key, with its own
  // reason, which also covers the dev server.
  if (development && !app.permissions.localNetwork) {
    lines.push(
      '<key>NSLocalNetworkUsageDescription</key>',
      `<string>${escapeXml(LOCAL_NETWORK_REASON)}</string>`,
    );
  }

  // The app's Documents folder in the Files app, under On My iPhone, where
  // LynxFilePicker's save() can put a file and pick() find it again. iOS
  // lists the folder only with both keys.
  if (app.fileSharing) {
    lines.push(
      '<key>UIFileSharingEnabled</key>',
      '<true/>',
      '<key>LSSupportsOpeningDocumentsInPlace</key>',
      '<true/>',
    );
  }

  // Read by WebSocketModule, which adds the app's cookies for the host to a
  // handshake unless the key is false. Only the opt-out is written, so a
  // project generated before the option existed, without the key, sends
  // them as it always has.
  if (!app.webSocketCookies) {
    lines.push('<key>AngularLynxWebSocketCookies</key>', '<false/>');
  }

  // LynxAudioPlayer playing on in the background and with the phone locked
  // (AudioPlayerModule reads it, and pauses the track when the app leaves
  // the screen without it). Only with `backgroundAudio`: App Review rejects
  // an app with the mode that plays nothing in the background (guideline
  // 2.5.4).
  // LynxGeolocation's background watches (GeolocationModule checks for it
  // before it lets a watch go on in the background: iOS ends an app that
  // asks for background updates without it). Only with
  // `backgroundLocation`, for the same reason as `audio`.
  // LynxAudioRecorder recording on in the background takes the same `audio`
  // mode (`backgroundRecording`): iOS keeps an app with it running while
  // its audio session records. AudioRecorderModule's pause as the app
  // leaves the screen is taken out then, so `backgroundAudio` alone doesn't
  // record on.
  // The app refreshing in the background takes `fetch`, and the identifier of
  // its task, which BackgroundRefreshModule registers and iOS checks. It
  // starts with the app's own, so it's no other app's.
  const backgroundModes = [
    ...(app.backgroundAudio || app.backgroundRecording ? ['audio'] : []),
    ...(app.backgroundLocation ? ['location'] : []),
    ...(app.backgroundRefresh ? ['fetch'] : []),
  ];
  if (backgroundModes.length > 0) array('UIBackgroundModes', backgroundModes);
  if (app.backgroundRefresh) {
    array('BGTaskSchedulerPermittedIdentifiers', [
      '$(PRODUCT_BUNDLE_IDENTIFIER).background-refresh',
    ]);
  }
  // The mode alone can't tell AudioPlayerModule whether the app plays in the
  // background: `backgroundRecording` writes it too. So `backgroundAudio`
  // writes a key of the shell's own, which the player reads instead.
  if (app.backgroundAudio) {
    lines.push('<key>AngularLynxBackgroundAudio</key>', '<true/>');
  }

  // The schemes LinkingModule's canOpenURL can ask about: iOS answers false
  // for any other. UIApplication.open needs none of them.
  array('LSApplicationQueriesSchemes', app.canOpenURLSchemes);

  // Google's sign-in SDK reads the clients from GIDClientID and
  // GIDServerClientID: it signs in as the iOS client, and asks for an ID
  // token issued for the web client, as Android's Credential Manager does,
  // so the server checks one audience. Google's page sends the person back
  // with the iOS client's reversed ID as the URL scheme, which the SDK
  // refuses to sign in without in CFBundleURLSchemes.
  const googleSignIn = app.googleSignIn;
  if (googleSignIn) {
    if (googleSignIn.iosClientId === undefined) {
      throw new NativeConfigError(
        `googleSignIn needs iosClientId to build for iOS: the ID of an iOS OAuth client made for the bundle ID ${app.id} in the same Google Cloud project as the web client, e.g. "googleSignIn": { "webClientId": "${googleSignIn.webClientId}", "iosClientId": "1234-def.apps.googleusercontent.com" }.`,
      );
    }
    lines.push(
      '<key>GIDClientID</key>',
      `<string>${escapeXml(googleSignIn.iosClientId)}</string>`,
      '<key>GIDServerClientID</key>',
      `<string>${escapeXml(googleSignIn.webClientId)}</string>`,
    );
  }

  // What PayModule puts in each payment request: Apple encrypts the card for
  // the merchant ID, and shows the person the name.
  const pay = app.pay;
  if (pay) {
    if (!pay.ios) {
      throw new NativeConfigError(
        `pay needs ios.merchantId to build for iOS: the merchant ID made in Apple's developer account, which Apple Pay encrypts each card for. Add it to pay, e.g. ${PAY_IOS_EXAMPLE}.`,
      );
    }
    const text = (key: string, value: string) => [
      `\t<key>${key}</key>`,
      `\t<string>${escapeXml(value)}</string>`,
    ];
    lines.push(
      '<key>AngularLynxPay</key>',
      '<dict>',
      ...text('merchantId', pay.ios.merchantId),
      ...text('merchantName', pay.merchantName),
      ...text('country', pay.country),
      '\t<key>networks</key>',
      '\t<array>',
      ...pay.networks.map((network) => `\t\t<string>${network}</string>`),
      '\t</array>',
      '</dict>',
    );
  }

  // The app's names for its achievements and leaderboards, with the IDs they
  // have in App Store Connect, which GamesModule reads.
  const games = iosGames(app);
  if (games) {
    lines.push('<key>AngularLynxGames</key>', ...gamesPlist(games));
  }

  // The Share Extension opens the app with a scheme of its own, which
  // SceneDelegate tells from a deep link, and leaves the share in the App
  // Group ShareTargetModule reads.
  const schemes = [
    ...app.deepLinkSchemes,
    ...(app.shareTarget ? [shareScheme(app)] : []),
    ...(googleSignIn?.iosClientId
      ? [reversedGoogleClientId(googleSignIn.iosClientId)]
      : []),
  ];
  if (app.shareTarget) {
    lines.push(
      '<key>AngularLynxShareGroup</key>',
      `<string>${escapeXml(shareGroup(app))}</string>`,
      '<key>AngularLynxShareScheme</key>',
      `<string>${escapeXml(shareScheme(app))}</string>`,
    );
  }
  if (schemes.length > 0) {
    lines.push(
      '<key>CFBundleURLTypes</key>',
      '<array>',
      '\t<dict>',
      '\t\t<key>CFBundleURLName</key>',
      `\t\t<string>${escapeXml(app.id)}</string>`,
      '\t\t<key>CFBundleURLSchemes</key>',
      '\t\t<array>',
      ...schemes.map((scheme) => `\t\t\t<string>${escapeXml(scheme)}</string>`),
      '\t\t</array>',
      '\t</dict>',
      '</array>',
    );
  }
  return lines.join('\n');
};

/**
 * Text as the inside of a Swift string literal.
 */
const swiftString = (text: string): string =>
  text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/**
 * A shortcut's phrase as a Swift string literal, with the app's name as the
 * interpolation App Intents reads it from: Siri then hears the name the
 * person knows the app by, and the names in Info.plist's
 * INAlternativeAppNames.
 */
const swiftPhrase = (phrase: string): string =>
  `"${phrase
    .split(APP_NAME_PLACEHOLDER)
    .map(swiftString)
    .join('\\(.applicationName)')}"`;

/**
 * App/AppShortcuts.swift: angular.json's `shortcuts` as App Intents, which is
 * how iOS offers an app's actions to Siri, Spotlight and the Shortcuts app.
 *
 * It's written as source, not read from a file when the app starts, because
 * Xcode's App Intents step reads the titles and phrases out of the compiled
 * code at build time, and takes only literals. Each intent opens the app
 * and leaves its shortcut with ShortcutCenter (ShortcutsModule.swift), where
 * the runtime's LynxShortcuts takes it.
 *
 * The intents are iOS 16's, which is when App Shortcuts arrived, and the
 * shell runs on iOS 15, which gets none. An intent's type name is what iOS
 * stores a saved shortcut under, so it comes from the ID alone.
 */
export const appShortcutsSwift = (app: ResolvedApp): string => {
  const intents = app.shortcuts.map((shortcut) => {
    const route =
      shortcut.route === undefined
        ? ''
        : `, route: "${swiftString(shortcut.route)}"`;
    return [
      '@available(iOS 16.0, *)',
      `struct Shortcut_${shortcutIdentifier(shortcut.id)}: AppIntent {`,
      `  static let title: LocalizedStringResource = "${swiftString(shortcut.title)}"`,
      '  // The app handles it, so it comes to the front: iOS 26 and later read',
      '  // supportedModes, and earlier ones openAppWhenRun.',
      '  static let openAppWhenRun = true',
      '  @available(iOS 26.0, *)',
      '  static var supportedModes: IntentModes { .foreground }',
      '',
      '  func perform() async throws -> some IntentResult {',
      `    ShortcutCenter.shared.run(id: "${swiftString(shortcut.id)}"${route})`,
      '    return .result()',
      '  }',
      '}',
    ].join('\n');
  });

  const shortcuts = app.shortcuts.map((shortcut) =>
    [
      '    AppShortcut(',
      `      intent: Shortcut_${shortcutIdentifier(shortcut.id)}(),`,
      '      phrases: [',
      ...shortcut.phrases.map((phrase) => `        ${swiftPhrase(phrase)},`),
      '      ],',
      `      shortTitle: "${swiftString(shortcut.title)}"${shortcut.symbol === undefined ? '' : ','}`,
      ...(shortcut.symbol === undefined
        ? []
        : [`      systemImageName: "${shortcut.symbol}"`]),
      '    )',
    ].join('\n'),
  );

  return [
    '// Written by @blotch/angular-lynx-native from the shortcuts in',
    "// angular.json's builder options on every build. Edits here are",
    '// overwritten; change angular.json instead (or eject).',
    'import AppIntents',
    '',
    intents.join('\n\n'),
    '',
    "/// What iOS reads the app's shortcuts from: there is one provider per app.",
    '@available(iOS 16.0, *)',
    'struct AngularLynxAppShortcuts: AppShortcutsProvider {',
    '  static var appShortcuts: [AppShortcut] {',
    shortcuts.join('\n'),
    '  }',
    '}',
    '',
  ].join('\n');
};

// ─── shareTarget: the Share Extension ────────────────────────────────────────

/** LynxShareTarget's module in the app, which only `shareTarget` keeps. */
export const IOS_SHARE_TARGET_SOURCE = 'App/ShareTargetModule.swift';

/**
 * The Share Extension's folder: the extension's code and its Info.plist,
 * which only `shareTarget` keeps, with the target the generator adds to the
 * project for it ({@link withShareExtension}).
 */
export const IOS_SHARE_EXTENSION_DIR = 'ShareExtension';

/** The extension's entitlements, beside the app's (see ENTITLEMENTS). */
const SHARE_EXTENSION_ENTITLEMENTS = 'Config/ShareExtension.entitlements';

/**
 * The App Group the app and its Share Extension share, where the extension
 * leaves each share for the app: `group.` and the app's bundle ID, as Xcode
 * names a new group.
 */
export const shareGroup = (app: ResolvedApp): string => `group.${app.id}`;

/**
 * The URL scheme the Share Extension opens the app with once it has left a
 * share: one of the app's own, from its bundle ID, so no other app answers
 * to it. SceneDelegate takes it for the share, never for a deep link.
 */
export const shareScheme = (app: ResolvedApp): string =>
  `angularlynx-share.${app.id.toLowerCase().replace(/[^a-z0-9.-]/g, '-')}`;

/**
 * The activation rule's keys for `mimeTypes`: which kinds of things in a
 * share sheet show the app. Apple's rule can't name a MIME type, only kinds,
 * so a type that isn't text, a link, an image or a video allows files, and
 * the extension then checks each file's own type against the list.
 */
export const shareActivationRule = (
  mimeTypes: readonly string[],
): Record<string, boolean | number> => {
  const takes = (kind: string) =>
    mimeTypes.some(
      (type) =>
        type === '*/*' || type === `${kind}/*` || type.startsWith(`${kind}/`),
    );
  // Version 2 shows the app when the share holds one thing it takes. The
  // first version asks that it take everything shared, and Safari shares a
  // page as both a link and text, so a text-only app wasn't listed there.
  const rule: Record<string, boolean | number> = {
    NSExtensionActivationDictionaryVersion: 2,
  };
  // The most of each kind iOS offers the app for. It only decides whether
  // the app shows in the share sheet: the extension's 20 MiB of files per
  // share is what limits a share, so this is high enough that a selection
  // of small photos that fits is never refused for its count alone.
  const most = 100;
  if (
    mimeTypes.some(
      (type) => type === '*/*' || type === 'text/*' || type === 'text/plain',
    )
  ) {
    rule['NSExtensionActivationSupportsText'] = true;
  }
  // Links for text/plain too, as Android shares them: iOS doesn't count a
  // page's link as text, and the extension hands a link to an app that
  // takes only text as its text.
  if (
    mimeTypes.some(
      (type) =>
        type === '*/*' ||
        type === 'text/*' ||
        type === 'text/uri-list' ||
        type === 'text/plain',
    )
  ) {
    rule['NSExtensionActivationSupportsWebURLWithMaxCount'] = 1;
    rule['NSExtensionActivationSupportsWebPageWithMaxCount'] = 1;
  }
  if (takes('image')) {
    rule['NSExtensionActivationSupportsImageWithMaxCount'] = most;
  }
  if (takes('video')) {
    rule['NSExtensionActivationSupportsMovieWithMaxCount'] = most;
  }
  if (
    mimeTypes.some(
      (type) =>
        !type.startsWith('image/') &&
        !type.startsWith('video/') &&
        type !== 'text/plain' &&
        type !== 'text/uri-list',
    )
  ) {
    rule['NSExtensionActivationSupportsFileWithMaxCount'] = most;
  }
  return Object.fromEntries(
    Object.keys(rule)
      .sort()
      .map((key) => [key, rule[key]!]),
  );
};

/**
 * The Share Extension's Info.plist entries, between its template's
 * `angular-lynx:share-extension` markers: the extension point, the
 * activation rule for `mimeTypes`, and what the extension reads (the types,
 * the App Group and the app's share scheme).
 */
export const shareExtensionPlistEntries = (app: ResolvedApp): string => {
  const { mimeTypes } = app.shareTarget!;
  return [
    '<key>AngularLynxShareGroup</key>',
    `<string>${escapeXml(shareGroup(app))}</string>`,
    '<key>AngularLynxShareScheme</key>',
    `<string>${escapeXml(shareScheme(app))}</string>`,
    '<key>AngularLynxShareMimeTypes</key>',
    '<array>',
    ...mimeTypes.map((type) => `\t<string>${escapeXml(type)}</string>`),
    '</array>',
    '<key>NSExtension</key>',
    '<dict>',
    '\t<key>NSExtensionAttributes</key>',
    '\t<dict>',
    '\t\t<key>NSExtensionActivationRule</key>',
    '\t\t<dict>',
    ...Object.entries(shareActivationRule(mimeTypes)).flatMap(
      ([key, value]) => [
        `\t\t\t<key>${key}</key>`,
        typeof value === 'boolean'
          ? '\t\t\t<true/>'
          : `\t\t\t<integer>${value}</integer>`,
      ],
    ),
    '\t\t</dict>',
    '\t</dict>',
    '\t<key>NSExtensionPointIdentifier</key>',
    '\t<string>com.apple.share-services</string>',
    '\t<key>NSExtensionPrincipalClass</key>',
    '\t<string>$(PRODUCT_MODULE_NAME).ShareViewController</string>',
    '</dict>',
  ].join('\n');
};

/**
 * Config/ShareExtension.entitlements: the App Group alone, which is all the
 * extension needs to leave a share where the app reads it.
 */
export const shareExtensionEntitlementsPlist = (app: ResolvedApp): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<!-- Written by @blotch/angular-lynx-native from shareTarget in angular.json. -->',
    '<plist version="1.0">',
    '<dict>',
    '\t<key>com.apple.security.application-groups</key>',
    '\t<array>',
    `\t\t<string>${escapeXml(shareGroup(app))}</string>`,
    '\t</array>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');

/**
 * The IDs of what {@link withShareExtension} adds to the project. Any 24 hex
 * digits do, as long as they're not the template's: fixed ones keep the
 * project the same from one build to the next, which Xcode's incremental
 * build state relies on.
 */
const SHARE_IDS = {
  target: '9D15F9546F164C486D749216',
  product: '57C1796F1E1D5E76E66D6B1C',
  embedFile: '7F7C1C4CBB392ABDC1101D98',
  embedPhase: '7AAA86580D6ADC71A7F9AEF7',
  exceptions: '5CCA31789B464279D620DE7A',
  group: 'B63CC0C639B6A1AFBB041D9A',
  frameworks: '37E44BB912BEB62673EF446D',
  resources: '845DC63496E277892316007B',
  sources: 'CF43D7AA4D8685F579119344',
  proxy: '9C2EA95DB61269E81E8FEF29',
  dependency: 'BF032A8D37EBD074ECB8FB5F',
  debug: 'B32A48D083991B263D7C3F38',
  release: '200485B5D20BCAA13A707402',
  configurations: '9BE5D382CCC82CC4917AEC6A',
} as const;

/** The template's own objects that the extension's are tied to. */
const TEMPLATE_IDS = {
  project: '0C772889932C3A1BA02CADB1',
  appTarget: 'FAC36A2364C8DD5EE47C8F83',
  xcconfig: '33520879069FA35A78AACE2A',
  frameworksPhase: '5AA9C02D0658383168B86040',
  embedFrameworksPhase: '60782C70CAE3611E1ABED20A',
} as const;

/**
 * The project with the Share Extension's target added: built from the
 * synchronized ShareExtension/ folder, embedded in the app (Embed Foundation
 * Extensions), and built before it. The target reads App.xcconfig, as the
 * app's does, for the version, the team and the display name, and has
 * settings of its own for its bundle ID (the app's, then `.ShareExtension`,
 * as Apple requires), its Info.plist and its entitlements. It links none of
 * Lynx's frameworks: it can't run Lynx.
 *
 * Xcode's project format has no includes, so the target's objects are
 * written into the sections they belong to, and each list that names them
 * (the project's targets, the app's build phases and dependencies, the
 * groups) gets a line after a line of the template's it must find once.
 */
export const withShareExtension = (
  project: string,
  app: ResolvedApp,
): string => {
  const ids = SHARE_IDS;
  const lines = project.split('\n');
  /**
   * Inserts `added` after the one line that is `after`, trimmed.
   */
  const insertAfter = (after: string, added: readonly string[]) => {
    const found = lines.flatMap((line, index) =>
      line.trim() === after ? [index] : [],
    );
    if (found.length !== 1) {
      throw new Error(
        `The project template has ${found.length} lines "${after}", where the Share Extension's target needs one.`,
      );
    }
    const indent = /^\s*/.exec(lines[found[0]!]!)![0];
    lines.splice(found[0]! + 1, 0, ...added.map((line) => `${indent}${line}`));
  };
  /**
   * Inserts a section of its own after the section `after` ends.
   */
  const section = (after: string, name: string, objects: readonly string[]) => {
    const end = lines.findIndex(
      (line) => line === `/* End ${after} section */`,
    );
    if (end === -1) {
      throw new Error(`The project template has no ${after} section.`);
    }
    lines.splice(
      end + 1,
      0,
      '',
      `/* Begin ${name} section */`,
      ...objects,
      `/* End ${name} section */`,
    );
  };
  /**
   * Adds objects at the end of a section the template has.
   */
  const intoSection = (name: string, objects: readonly string[]) => {
    const end = lines.findIndex(
      (line) => line.trim() === `/* End ${name} section */`,
    );
    if (end === -1) {
      throw new Error(`The project template has no ${name} section.`);
    }
    lines.splice(end, 0, ...objects);
  };
  const settings = (configuration: 'Debug' | 'Release') => [
    `\t\t${ids[configuration === 'Debug' ? 'debug' : 'release']} /* ${configuration} */ = {`,
    '\t\t\tisa = XCBuildConfiguration;',
    `\t\t\tbaseConfigurationReference = ${TEMPLATE_IDS.xcconfig} /* Config/App.xcconfig */;`,
    '\t\t\tbuildSettings = {',
    '\t\t\t\tAPPLICATION_EXTENSION_API_ONLY = YES;',
    `\t\t\t\tCODE_SIGN_ENTITLEMENTS = ${SHARE_EXTENSION_ENTITLEMENTS};`,
    '\t\t\t\tCODE_SIGN_STYLE = Automatic;',
    '\t\t\t\tGENERATE_INFOPLIST_FILE = NO;',
    `\t\t\t\tINFOPLIST_FILE = ${IOS_SHARE_EXTENSION_DIR}/Info.plist;`,
    '\t\t\t\tLD_RUNPATH_SEARCH_PATHS = (',
    '\t\t\t\t\t"$(inherited)",',
    '\t\t\t\t\t"@executable_path/Frameworks",',
    '\t\t\t\t\t"@executable_path/../../Frameworks",',
    '\t\t\t\t);',
    `\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "${app.id}.ShareExtension";`,
    '\t\t\t\tPRODUCT_NAME = ShareExtension;',
    '\t\t\t\tSKIP_INSTALL = YES;',
    '\t\t\t\tTARGETED_DEVICE_FAMILY = 1;',
    '\t\t\t};',
    `\t\t\tname = ${configuration};`,
    '\t\t};',
  ];

  intoSection('PBXBuildFile', [
    `\t\t${ids.embedFile} /* ShareExtension.appex in Embed Foundation Extensions */ = {isa = PBXBuildFile; fileRef = ${ids.product} /* ShareExtension.appex */; settings = {ATTRIBUTES = (RemoveHeadersOnCopy, ); }; };`,
  ]);
  section('PBXBuildFile', 'PBXContainerItemProxy', [
    `\t\t${ids.proxy} /* PBXContainerItemProxy */ = {`,
    '\t\t\tisa = PBXContainerItemProxy;',
    `\t\t\tcontainerPortal = ${TEMPLATE_IDS.project} /* Project object */;`,
    '\t\t\tproxyType = 1;',
    `\t\t\tremoteGlobalIDString = ${ids.target};`,
    '\t\t\tremoteInfo = ShareExtension;',
    '\t\t};',
  ]);
  intoSection('PBXCopyFilesBuildPhase', [
    `\t\t${ids.embedPhase} /* Embed Foundation Extensions */ = {`,
    '\t\t\tisa = PBXCopyFilesBuildPhase;',
    '\t\t\tbuildActionMask = 2147483647;',
    '\t\t\tdstPath = "";',
    '\t\t\tdstSubfolderSpec = 13;',
    '\t\t\tfiles = (',
    `\t\t\t\t${ids.embedFile} /* ShareExtension.appex in Embed Foundation Extensions */,`,
    '\t\t\t);',
    '\t\t\tname = "Embed Foundation Extensions";',
    '\t\t\trunOnlyForDeploymentPostprocessing = 0;',
    '\t\t};',
  ]);
  intoSection('PBXFileReference', [
    `\t\t${ids.product} /* ShareExtension.appex */ = {isa = PBXFileReference; explicitFileType = "wrapper.app-extension"; includeInIndex = 0; path = ShareExtension.appex; sourceTree = BUILT_PRODUCTS_DIR; };`,
  ]);
  intoSection('PBXFileSystemSynchronizedBuildFileExceptionSet', [
    `\t\t${ids.exceptions} /* PBXFileSystemSynchronizedBuildFileExceptionSet */ = {`,
    '\t\t\tisa = PBXFileSystemSynchronizedBuildFileExceptionSet;',
    '\t\t\tmembershipExceptions = (',
    '\t\t\t\tInfo.plist,',
    '\t\t\t);',
    `\t\t\ttarget = ${ids.target} /* ShareExtension */;`,
    '\t\t};',
  ]);
  intoSection('PBXFileSystemSynchronizedRootGroup', [
    `\t\t${ids.group} /* ShareExtension */ = {`,
    '\t\t\tisa = PBXFileSystemSynchronizedRootGroup;',
    '\t\t\texceptions = (',
    `\t\t\t\t${ids.exceptions} /* PBXFileSystemSynchronizedBuildFileExceptionSet */,`,
    '\t\t\t);',
    `\t\t\tpath = ${IOS_SHARE_EXTENSION_DIR};`,
    '\t\t\tsourceTree = "<group>";',
    '\t\t};',
  ]);
  const phase = (id: string, isa: string, name: string) => [
    `\t\t${id} /* ${name} */ = {`,
    `\t\t\tisa = ${isa};`,
    '\t\t\tbuildActionMask = 2147483647;',
    '\t\t\tfiles = (',
    '\t\t\t);',
    '\t\t\trunOnlyForDeploymentPostprocessing = 0;',
    '\t\t};',
  ];
  intoSection(
    'PBXFrameworksBuildPhase',
    phase(ids.frameworks, 'PBXFrameworksBuildPhase', 'Frameworks'),
  );
  intoSection('PBXNativeTarget', [
    `\t\t${ids.target} /* ShareExtension */ = {`,
    '\t\t\tisa = PBXNativeTarget;',
    `\t\t\tbuildConfigurationList = ${ids.configurations} /* Build configuration list for PBXNativeTarget "ShareExtension" */;`,
    '\t\t\tbuildPhases = (',
    `\t\t\t\t${ids.sources} /* Sources */,`,
    `\t\t\t\t${ids.frameworks} /* Frameworks */,`,
    `\t\t\t\t${ids.resources} /* Resources */,`,
    '\t\t\t);',
    '\t\t\tbuildRules = (',
    '\t\t\t);',
    '\t\t\tdependencies = (',
    '\t\t\t);',
    '\t\t\tfileSystemSynchronizedGroups = (',
    `\t\t\t\t${ids.group} /* ShareExtension */,`,
    '\t\t\t);',
    '\t\t\tname = ShareExtension;',
    '\t\t\tproductName = ShareExtension;',
    `\t\t\tproductReference = ${ids.product} /* ShareExtension.appex */;`,
    '\t\t\tproductType = "com.apple.product-type.app-extension";',
    '\t\t};',
  ]);
  intoSection(
    'PBXResourcesBuildPhase',
    phase(ids.resources, 'PBXResourcesBuildPhase', 'Resources'),
  );
  intoSection(
    'PBXSourcesBuildPhase',
    phase(ids.sources, 'PBXSourcesBuildPhase', 'Sources'),
  );
  section('PBXSourcesBuildPhase', 'PBXTargetDependency', [
    `\t\t${ids.dependency} /* PBXTargetDependency */ = {`,
    '\t\t\tisa = PBXTargetDependency;',
    `\t\t\ttarget = ${ids.target} /* ShareExtension */;`,
    `\t\t\ttargetProxy = ${ids.proxy} /* PBXContainerItemProxy */;`,
    '\t\t};',
  ]);
  intoSection('XCBuildConfiguration', [
    ...settings('Debug'),
    ...settings('Release'),
  ]);
  intoSection('XCConfigurationList', [
    `\t\t${ids.configurations} /* Build configuration list for PBXNativeTarget "ShareExtension" */ = {`,
    '\t\t\tisa = XCConfigurationList;',
    '\t\t\tbuildConfigurations = (',
    `\t\t\t\t${ids.debug} /* Debug */,`,
    `\t\t\t\t${ids.release} /* Release */,`,
    '\t\t\t);',
    '\t\t\tdefaultConfigurationIsVisible = 0;',
    '\t\t\tdefaultConfigurationName = Release;',
    '\t\t};',
  ]);

  // The lists that name the new objects.
  insertAfter('D84EC48E5D673EC745AF0F7D /* LynxBundle */,', [
    `${ids.group} /* ShareExtension */,`,
  ]);
  insertAfter('15B4BAB9D017652EC88BA5A1 /* App.app */,', [
    `${ids.product} /* ShareExtension.appex */,`,
  ]);
  // The app embeds the extension after its frameworks, and builds it first.
  insertAfter('60782C70CAE3611E1ABED20A /* Embed Frameworks */,', [
    `${ids.embedPhase} /* Embed Foundation Extensions */,`,
  ]);
  const appTarget = lines.findIndex((line) =>
    line.trim().startsWith(`${TEMPLATE_IDS.appTarget} /* App */ = {`),
  );
  const dependencies = lines.findIndex(
    (line, index) => index > appTarget && line.trim() === 'dependencies = (',
  );
  if (appTarget === -1 || dependencies === -1) {
    throw new Error("The project template's App target has no dependencies.");
  }
  const indent = /^\s*/.exec(lines[dependencies]!)![0];
  lines.splice(
    dependencies + 1,
    0,
    `${indent}\t${ids.dependency} /* PBXTargetDependency */,`,
  );
  insertAfter(`${TEMPLATE_IDS.appTarget} /* App */,`, [
    `${ids.target} /* ShareExtension */,`,
  ]);
  insertAfter('TargetAttributes = {', [
    `\t${ids.target} = {`,
    '\t\tCreatedOnToolsVersion = 27.0;',
    '\t};',
  ]);
  return lines.join('\n');
};
