import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  type NativeFeatures,
  leaveOutCalendarAccess,
  leaveOutWifi,
  removeMarkedLines,
  removeTemplateFiles,
} from '../features.ts';
import type { PlatformGenerator } from '../generate.ts';
import {
  androidGames,
  type Orientation,
  type PlatformGames,
  type ResolvedApp,
  type ResolvedNotificationChannel,
  type ResolvedPay,
  NativeConfigError,
  PAY_ANDROID_EXAMPLE,
  shortcutIdentifier,
} from '../options.ts';
import {
  type AndroidPermission,
  PERMISSION_MAP,
  PHOTOS_ANDROID_PERMISSIONS,
} from '../permissions.ts';
import { readPngSize } from '../png.ts';
import {
  ANDROID_PLUGIN_DEPENDENCIES_FILE,
  ANDROID_PLUGIN_REPOSITORIES_FILE,
  androidDependencies,
  androidPluginsKotlin,
  androidRepositories,
  checkAndroidResources,
  checkJvmPackages,
  copyPluginResources,
  copyPluginSources,
  lines,
  readNativePlugins,
} from '../plugins.ts';
import { writeAndroidSplash } from '../splash.ts';
import { writeAndroidIcon } from './icon.ts';
import { escapeXml, replaceMarker } from '../xml.ts';
import { stringResource } from './string-resource.ts';
import { leaveOutRouteTaps } from './route-taps.ts';
import {
  leaveOutLiveActivities,
  LIVE_ACTIVITY_PERMISSIONS,
  liveActivityEntries,
  writeLiveActivities,
} from './live-activities.ts';
import {
  androidWatchApp,
  leaveOutWatchModule,
  WATCH_MODULE,
  writeWatchModule,
} from './watch-app.ts';
import { leaveOutWidgets, widgetEntries, writeWidgets } from './widgets.ts';

const MANIFEST = 'app/src/main/AndroidManifest.xml';
const RESOURCES = 'app/src/main/res';
const APP_BUILD_FILE = 'app/build.gradle.kts';
const BARCODE_SCANNER_MARKER = '// angular-lynx:barcode-scanner';

/**
 * The shell's own JVM unit tests, which `npm run test:android` runs in a
 * project made from the template (scripts/android-unit-tests.ts). The
 * package doesn't ship them (package.json's `files`), and leaveOut takes
 * them out of a project made from the repository's template, with the
 * Gradle lines that run them.
 */
const UNIT_TESTS = 'app/src/test';

/** LynxBarcodeScanner's module, which needs the `camera` permission. */
export const ANDROID_BARCODE_SCANNER_SOURCE =
  'app/src/main/java/dev/angularlynx/shell/BarcodeScannerModule.kt';
const BLUETOOTH_MODULE =
  'app/src/main/java/dev/angularlynx/shell/BluetoothModule.kt';

const SCREEN_ORIENTATIONS: Record<Orientation, string> = {
  portrait: 'portrait',
  landscape: 'sensorLandscape',
  all: 'unspecified',
};

/**
 * Writes the app options into the Android template: identity goes in
 * angular-lynx.properties (which app/build.gradle.kts reads), and permissions,
 * deep links and the apps canOpenURL can see go between the manifest's
 * `angular-lynx:*` markers, the icon options become the launcher icon's
 * resources, the shortcuts become the static shortcuts' resources, and the
 * splash becomes the splash theme's color and image. The barcode scanner's
 * module and the library behind it stay only in an app with the `camera`
 * permission, and the Bluetooth module only in an app with the `bluetooth`
 * permission. The store review module stays only in an app with
 * `storeReview`, the purchases module and Play's Billing Library only in one
 * with `inAppPurchases`, the payment module, its button and Google Pay's
 * library only in one with `pay`, the games module and Google's games library
 * only in one with `games`, the Google sign-in module and Credential Manager
 * only in one with `googleSignIn`, the map element, Google's Maps library and
 * its key only in one with `map`, the reminders module only in one with
 * `permissions.reminders.googleTasks`, the synced storage only in one with
 * `syncedStorage`, Google's authorization library only in one with either,
 * the calendar module only in one with `calendar`, the wallet passes module,
 * its button and Google's libraries for them only in one with `walletPasses`, the
 * notifications module, its receivers and channels only in one with
 * `permissions.notifications`, the push module, Firebase Cloud Messaging and
 * the values it reads from `google-services.json` only in one with
 * `pushNotifications`, the tracking module only in one with `permissions.tracking`, the NFC module
 * only in one with `permissions.nfc`, the audio recorder's module only in one
 * with `permissions.microphone`, the geolocation module only in one with
 * `permissions.location` (its Always and area code and receiver only in one
 * with `permissions.locationAlways`, and its foreground service only in one
 * with `backgroundLocation`), the audio recorder's foreground service only in
 * one with `backgroundRecording`, the contacts reading module only in one with
 * `permissions.contacts`, the module that says what's playing and its
 * notification listener only in one with `permissions.nowPlaying`, the photo
 * albums module only in one with `permissions.photos.android`, the motion
 * module only in one with `motion` (its
 * step counter only in one with `permissions.motion`, and Health Connect's
 * step history only in one with `permissions.stepHistory`), the health module
 * only in one with `permissions.health` that names data Android has, the audio
 * player's background service only in one with `backgroundAudio`, the watch app
 * module, its service and Google's wearable library only in one with
 * `watchApp`, the Wear OS app's module only in one whose `watchApp` folder has
 * one, and
 * the Wi-Fi module only in one with `wifi`, with only the parts it turns on.
 * The widgets' module, receivers and layouts are only in one with `widgets`.
 */
export const androidGenerator: PlatformGenerator = {
  configure: (dir, app, projectRoot) => {
    // npm keeps file modes when it packs, but a copy through another tool
    // (or a Windows checkout) may not, and Gradle can't start without it.
    chmodSync(path.join(dir, 'gradlew'), 0o755);
    writeFileSync(path.join(dir, 'angular-lynx.properties'), properties(app));

    const manifestPath = path.join(dir, MANIFEST);
    let manifest = readFileSync(manifestPath, 'utf8');
    manifest = replaceMarker(manifest, 'permissions', permissionEntries(app));
    manifest = replaceMarker(manifest, 'uses-sdk', usesSdkEntries(app));
    manifest = replaceMarker(manifest, 'deep-links', deepLinkEntries(app));
    manifest = replaceMarker(manifest, 'queries', queriesEntries(app));
    manifest = replaceMarker(manifest, 'share-target', shareTargetEntries(app));
    manifest = replaceMarker(
      manifest,
      'background-audio',
      backgroundAudioEntries(app),
    );
    manifest = replaceMarker(
      manifest,
      'background-location',
      backgroundLocationEntries(app),
    );
    manifest = replaceMarker(
      manifest,
      'background-recording',
      backgroundRecordingEntries(app),
    );
    manifest = replaceMarker(
      manifest,
      'background-refresh',
      backgroundRefreshEntries(app),
    );
    manifest = replaceMarker(manifest, 'widgets', widgetEntries(app));
    manifest = replaceMarker(
      manifest,
      'live-activities',
      liveActivityEntries(app),
    );
    manifest = replaceMarker(manifest, 'watch-app', watchAppEntries(app));
    manifest = replaceMarker(
      manifest,
      'location-regions',
      locationRegionEntries(app),
    );
    manifest = replaceMarker(
      manifest,
      'notifications',
      notificationsEntries(app),
    );
    manifest = replaceMarker(manifest, 'now-playing', nowPlayingEntries(app));
    manifest = replaceMarker(
      manifest,
      'push-notifications',
      pushNotificationsEntries(app),
    );
    manifest = replaceMarker(manifest, 'push-tap', pushTapEntries(app));
    manifest = replaceMarker(manifest, 'games', gamesEntries(app));
    manifest = replaceMarker(
      manifest,
      'health-connect',
      healthConnectEntries(app),
    );
    manifest = replaceMarker(
      manifest,
      'web-credentials',
      webCredentialsEntries(app),
    );
    manifest = replaceMarker(manifest, 'map', mapEntries(app));
    manifest = replaceMarker(manifest, 'pay', payEntries(app));
    writeFileSync(manifestPath, manifest);

    // The channels Notifications.kt creates and posts to, and the icon it
    // posts with. leaveOut deletes them, with the module, from an app
    // without permissions.notifications.
    if (app.notifications) {
      writeFileSync(
        path.join(dir, NOTIFICATION_CHANNELS),
        notificationChannelsXml(app.notifications.channels),
      );
      const icon = app.notifications.androidIcon;
      if (icon) {
        // Checked before anything is written: Gradle would only fail on a
        // file that isn't a PNG long after, naming the copy.
        const source = path.resolve(projectRoot, icon);
        readPngSize(source);
        // In place of the bell, under the same name. drawable-nodpi, so
        // Android scales the one image to the icon's size on every screen
        // rather than taking it as a medium density one and blurring it.
        rmSync(path.join(dir, NOTIFICATION_ICON));
        mkdirSync(path.join(dir, NOTIFICATION_ICON_PNG_DIR), {
          recursive: true,
        });
        copyFileSync(
          source,
          path.join(
            dir,
            NOTIFICATION_ICON_PNG_DIR,
            'ic_angular_lynx_notification.png',
          ),
        );
      }
    }

    // Firebase's settings for the app, from the google-services.json the
    // Firebase console gave for it. leaveOut deletes the push module, and
    // Firebase, from an app without pushNotifications.
    if (app.pushNotifications) {
      const file = app.pushNotifications.android.googleServicesFile;
      const source = path.resolve(projectRoot, file);
      if (!existsSync(source)) {
        throw new NativeConfigError(
          `pushNotifications needs Firebase's ${file} for Android, which isn't in the project. Add the app to a Firebase project with the package name ${app.id}, download google-services.json from its settings into the project root, or set pushNotifications.android.googleServicesFile to where it is.`,
        );
      }
      writeFileSync(
        path.join(dir, GOOGLE_SERVICES_VALUES),
        googleServicesXml(readFileSync(source, 'utf8'), file, app.id),
      );
    }

    // The template's shortcuts.xml is an empty list, which an app without
    // shortcuts keeps.
    if (app.shortcuts.length > 0) {
      writeFileSync(
        path.join(dir, RESOURCES, 'xml/shortcuts.xml'),
        shortcutsXml(app),
      );
      writeFileSync(
        path.join(dir, RESOURCES, 'values/shortcuts.xml'),
        shortcutStringsXml(app),
      );
    }

    // As on iOS (see iosGenerator), an app that doesn't ask for the camera
    // ships no scanner: neither the module nor Google's code scanner, which
    // brings Play services' libraries. MainActivity registers the module
    // only when its class is there.
    if (!app.permissions.camera) {
      rmSync(path.join(dir, ANDROID_BARCODE_SCANNER_SOURCE), { force: true });
      const buildFile = path.join(dir, APP_BUILD_FILE);
      // Configuring the same copy twice finds the lines already gone.
      if (readFileSync(buildFile, 'utf8').includes(BARCODE_SCANNER_MARKER)) {
        removeMarkedLines(buildFile, 'barcode-scanner');
      }
    }

    // As on iOS (see iosGenerator), an app that doesn't ask for Bluetooth
    // ships no Bluetooth code. MainActivity registers the module only when
    // its class is there.
    if (!app.permissions.bluetooth) {
      rmSync(path.join(dir, BLUETOOTH_MODULE), { force: true });
    }

    // Here rather than in leaveOut, which doesn't know the folder. Configuring
    // the same copy twice finds it already gone.
    if (
      !androidWatchApp(app, projectRoot) &&
      existsSync(path.join(dir, WATCH_MODULE))
    ) {
      leaveOutWatchModule(dir);
    }

    writeAndroidIcon(dir, app, projectRoot);
    writeAndroidSplash(dir, app, projectRoot);

    // The web client GoogleSignInModule asks Credential Manager for an ID
    // token for. leaveOut deletes the file, with the module, without
    // googleSignIn.
    if (app.googleSignIn) {
      writeFileSync(
        path.join(dir, GOOGLE_SIGN_IN_STRINGS),
        googleSignInStringsXml(app.googleSignIn.webClientId),
      );
    }

    // What PayModule and PayButtonUI put in each Google Pay request. leaveOut
    // deletes the file, with both, without `pay`.
    if (app.pay) {
      if (!app.pay.android) {
        throw new NativeConfigError(
          `pay needs android to build for Android: Google Pay's environment, and how Google encrypts the card for the app's payment provider. Add it to pay, e.g. ${PAY_ANDROID_EXAMPLE}.`,
        );
      }
      writeFileSync(
        path.join(dir, PAY_CONFIG),
        payConfigJson(app.pay, app.pay.android),
      );
    }

    // The game's project ID, which Google's library reads through the
    // manifest, and the IDs Play Console gave its achievements and
    // leaderboards, for GamesModule. leaveOut deletes both files without
    // `games`.
    const games = androidGames(app);
    if (games) {
      writeFileSync(path.join(dir, GAMES_VALUES), gamesXml(games.projectId));
      writeFileSync(path.join(dir, GAMES_IDS), gamesJson(games));
    }

    // The statements asset_statements names. Written only with
    // webCredentialDomains, as the manifest refers to it only then.
    if (app.webCredentialDomains.length > 0) {
      writeFileSync(
        path.join(dir, WEB_CREDENTIALS_STRINGS),
        webCredentialsStringsXml(app.webCredentialDomains),
      );
    }

    writeWidgets(dir, app);
    writeLiveActivities(dir, app);

    // The types ShareTargetModule checks each shared file against.
    if (app.shareTarget) {
      writeFileSync(
        path.join(dir, SHARE_TARGET_STRINGS),
        shareTargetStringsXml(app.shareTarget.mimeTypes),
      );
    }

    // The prompt's subtitle when the app gives none, as iOS shows
    // NSFaceIDUsageDescription. leaveOut deletes the file without it.
    const reason = app.permissions.biometrics;
    if (reason) {
      writeFileSync(
        path.join(dir, BIOMETRICS_STRINGS),
        biometricsStringsXml(reason),
      );
    }

    // Why the app reads from Health Connect, which the screen Health Connect
    // opens shows. leaveOut deletes the file without a reason.
    const reasons = healthConnectReasons(app);
    if (reasons.length > 0) {
      writeFileSync(
        path.join(dir, HEALTH_CONNECT_STRINGS),
        healthConnectStringsXml(reasons),
      );
    }

    // Why the app reads what's playing, which Settings shows beside the
    // switch for it. leaveOut deletes the file without it.
    const nowPlaying = app.permissions.nowPlaying;
    if (nowPlaying) {
      writeFileSync(
        path.join(dir, NOW_PLAYING_STRINGS),
        nowPlayingStringsXml(nowPlaying),
      );
    }
  },
  // The plugins' Kotlin and Java: Gradle compiles everything under
  // src/main/java, whatever its package. Their resources, a resource folder
  // each, which build.gradle.kts adds to the app module's. Their Maven
  // dependencies and repositories, as lists the Gradle files read, written
  // every time, empty without any, so a dependency taken out of angular.json
  // goes from the project too. The registration replaces the template's,
  // which registers nothing. And the Wear OS app, the same way.
  writePlugins: (dir, app, projectRoot) => {
    const plugins = readNativePlugins(app.nativePlugins, projectRoot);
    checkJvmPackages(plugins);
    checkAndroidResources(plugins, path.join(dir, 'app'));
    copyPluginSources(
      plugins,
      'android',
      path.join(dir, ANDROID_PLUGIN_SOURCES),
    );
    copyPluginResources(plugins, path.join(dir, ANDROID_PLUGIN_RESOURCES));
    writeFileSync(
      path.join(dir, ANDROID_PLUGIN_DEPENDENCIES_FILE),
      lines(androidDependencies(plugins)),
    );
    writeFileSync(
      path.join(dir, ANDROID_PLUGIN_REPOSITORIES_FILE),
      lines(androidRepositories(plugins)),
    );
    writeFileSync(
      path.join(dir, SHELL_SOURCES, 'AngularLynxPlugins.kt'),
      androidPluginsKotlin(plugins),
    );
    writeWatchModule(dir, app, projectRoot);
  },
  leaveOut: (dir, features, app) => {
    // No app builds the shell's unit tests, or needs the libraries they run
    // with (`// angular-lynx:unit-tests`). `force`, as the published
    // template has no tests to take out.
    rmSync(path.join(dir, UNIT_TESTS), { recursive: true, force: true });
    removeMarkedLines(path.join(dir, APP_BUILD_FILE), 'unit-tests');
    // The biometrics module, AndroidX Biometric and the lines that register
    // it are only for an app that asks for biometrics.
    if (!app.permissions.biometrics) {
      removeTemplateFiles(dir, [
        ...ANDROID_BIOMETRICS_SOURCES.map((file) =>
          path.join(SHELL_SOURCES, file),
        ),
        BIOMETRICS_STRINGS,
      ]);
      for (const file of ANDROID_BIOMETRICS_MARKED) {
        removeMarkedLines(path.join(dir, file), 'biometrics');
      }
    }
    // The document picker is only for an app that turns it on with
    // `filePicker`: the module, and MainActivity's lines that launch the
    // pickers and register it.
    if (!app.filePicker) {
      removeTemplateFiles(
        dir,
        ANDROID_FILE_PICKER_SOURCES.map((file) =>
          path.join(SHELL_SOURCES, file),
        ),
      );
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'file-picker',
      );
    }
    // As on iOS, an app that doesn't ask for ratings in the app leaves the
    // module out, with the lines that register it and Google Play's review
    // library (`// angular-lynx:store-review`), so its APK carries none of
    // Play's review code.
    if (!app.storeReview) {
      removeTemplateFiles(dir, [ANDROID_STORE_REVIEW_SOURCE]);
      for (const file of ANDROID_STORE_REVIEW_MARKED) {
        removeMarkedLines(path.join(dir, file), 'store-review');
      }
    }
    // As on iOS, an app that doesn't sign in with Google (`googleSignIn`)
    // leaves out the module, the lines that register it, Credential Manager
    // and Google's ID library (`// angular-lynx:google-sign-in`), and the
    // web client's ID.
    if (!app.googleSignIn) {
      removeTemplateFiles(dir, [
        ANDROID_GOOGLE_SIGN_IN_SOURCE,
        GOOGLE_SIGN_IN_STRINGS,
      ]);
      for (const file of ANDROID_GOOGLE_SIGN_IN_MARKED) {
        removeMarkedLines(path.join(dir, file), 'google-sign-in');
      }
    }
    // As on iOS, an app that shows no maps (angular.json's `map`) leaves out
    // the map element and its module, the lines that register them, Google's
    // Maps library and the key (`// angular-lynx:map`). Without
    // `permissions.location`, the map keeps no code that looks for the
    // person (`// angular-lynx:map-location`): the manifest declares no
    // location permission for it.
    if (!app.map) {
      removeTemplateFiles(dir, ANDROID_MAP_SOURCES);
      for (const file of ANDROID_MAP_MARKED) {
        removeMarkedLines(path.join(dir, file), 'map');
      }
    } else if (!app.permissions.location) {
      removeMarkedLines(path.join(dir, ANDROID_MAP_SOURCES[0]), 'map-location');
    }
    // The reminders module reads the person's Google Tasks, so it's only for
    // an app that says so (`permissions.reminders.googleTasks`): the reason
    // `permissions.reminders` gives for iOS doesn't bring the module and the
    // lines that register it (`// angular-lynx:google-tasks`).
    if (!app.googleTasks) {
      removeTemplateFiles(dir, ANDROID_GOOGLE_TASKS_SOURCES);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'google-tasks',
      );
    }
    // The synced storage's module and its Google Drive code are only for an
    // app that keeps values there (`syncedStorage`), as on iOS.
    if (!app.syncedStorage) {
      removeTemplateFiles(dir, ANDROID_SYNCED_STORAGE_SOURCES);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'synced-storage',
      );
    }
    // Both ask the person through Google, with its authorization library
    // (`// angular-lynx:google-access`).
    if (!app.googleTasks && !app.syncedStorage) {
      removeTemplateFiles(dir, ANDROID_GOOGLE_ACCESS_SOURCES);
      for (const file of ANDROID_GOOGLE_ACCESS_MARKED) {
        removeMarkedLines(path.join(dir, file), 'google-access');
      }
    }
    // As on iOS, an app that doesn't sell in-app purchases
    // (`inAppPurchases`) leaves out the module, the lines that register it
    // and Play's Billing Library (`// angular-lynx:in-app-purchases`). The
    // library declares the BILLING permission, which Play reads as the app
    // selling through Play.
    if (!app.inAppPurchases) {
      removeTemplateFiles(dir, [ANDROID_PURCHASES_SOURCE]);
      for (const file of ANDROID_PURCHASES_MARKED) {
        removeMarkedLines(path.join(dir, file), 'in-app-purchases');
      }
    }
    // As on iOS, an app that takes no payments (`pay`) leaves out the module
    // and the button, the lines that register them and Google Pay's library
    // (`// angular-lynx:pay`).
    if (!app.pay) {
      removeTemplateFiles(dir, [...ANDROID_PAY_SOURCES, PAY_CONFIG]);
      for (const file of ANDROID_PAY_MARKED) {
        removeMarkedLines(path.join(dir, file), 'pay');
      }
    }
    // As on iOS, an app without `games` leaves out the module, the lines that
    // register it, and Google's games library (`// angular-lynx:games`),
    // which signs the person in as the app starts, with what it reads.
    if (!app.games) {
      removeTemplateFiles(dir, [ANDROID_GAMES_SOURCE, GAMES_VALUES, GAMES_IDS]);
      for (const file of ANDROID_GAMES_MARKED) {
        removeMarkedLines(path.join(dir, file), 'games');
      }
    }
    // An app that doesn't add events to the calendar (angular.json's
    // `calendar`) leaves out the module and MainActivity's lines that open
    // the calendar app's editor for it (`// angular-lynx:calendar`).
    if (!app.calendar) {
      removeTemplateFiles(dir, [ANDROID_CALENDAR_SOURCE]);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'calendar',
      );
    } else {
      // Android has no write-only access of its own (see CalendarModule.kt),
      // so no write-only markers.
      leaveOutCalendarAccess(
        path.join(dir, ANDROID_CALENDAR_SOURCE),
        app.permissions,
        { writeOnlyMarkers: false },
      );
    }
    // An app that offers no passes for the wallet (angular.json's
    // `walletPasses`) leaves out the module and the button, the lines that
    // register them and hand the module Google's answers, and Google's
    // libraries (`// angular-lynx:wallet-passes`).
    if (!app.walletPasses) {
      removeTemplateFiles(dir, ANDROID_WALLET_PASSES_SOURCES);
      for (const file of ANDROID_WALLET_PASSES_MARKED) {
        removeMarkedLines(path.join(dir, file), 'wallet-passes');
      }
    }
    // The Compose compiler, which Google's button for them and the Wear OS app
    // are made with (`// angular-lynx:compose`).
    if (!app.walletPasses && !existsSync(path.join(dir, WATCH_MODULE))) {
      removeMarkedLines(path.join(dir, 'build.gradle.kts'), 'compose');
    }
    // Both of those buttons send a tap of their own, so either keeps the
    // check they make first.
    if (!app.pay && !app.walletPasses) {
      removeTemplateFiles(dir, [ANDROID_TAKES_TOUCHES_SOURCE]);
    }
    // An app that isn't a share target (angular.json's `shareTarget`) has
    // no intent filters for it (configure writes none), and leaves out the
    // module, its types and MainActivity's lines that hand it the intents
    // (`// angular-lynx:share-target`).
    if (!app.shareTarget) {
      removeTemplateFiles(dir, [
        ANDROID_SHARE_TARGET_SOURCE,
        SHARE_TARGET_STRINGS,
      ]);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'share-target',
      );
    }
    // As on iOS, an app that doesn't say why it tracks
    // (`permissions.tracking`) leaves out the module, the lines that register
    // it and Play's advertising ID library (`// angular-lynx:tracking`),
    // which would otherwise declare AD_ID for it.
    if (!app.permissions.tracking) {
      removeTemplateFiles(dir, [ANDROID_TRACKING_SOURCE]);
      for (const file of ANDROID_TRACKING_MARKED) {
        removeMarkedLines(path.join(dir, file), 'tracking');
      }
    }
    // As on iOS, the NFC module is only for an app that says why it reads
    // tags (`permissions.nfc`, which also declares the NFC permission): the
    // module and MainActivity's lines that register it
    // (`// angular-lynx:nfc`).
    if (!app.permissions.nfc) {
      removeTemplateFiles(dir, [ANDROID_NFC_SOURCE]);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'nfc',
      );
    }
    // As on iOS, the recorder is only for an app that says why it uses the
    // microphone (`permissions.microphone`, which also declares
    // RECORD_AUDIO): the module and MainActivity's lines that register it
    // (`// angular-lynx:audio-recorder`).
    if (!app.permissions.microphone) {
      removeTemplateFiles(dir, [ANDROID_AUDIO_RECORDER_SOURCE]);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'audio-recorder',
      );
    }
    // As the location service: only an app with `backgroundRecording` has
    // the foreground service that keeps a recording going in the
    // background, and its notification's icon. AudioRecorderModule finds the
    // service by name, and pauses as the app leaves the screen without it.
    if (!app.backgroundRecording) {
      removeTemplateFiles(dir, ANDROID_RECORDING_SERVICE_SOURCES);
    }
    // As on iOS, reading the address book is only for an app that says why
    // (`permissions.contacts`, which also declares READ_CONTACTS): the module
    // and MainActivity's lines that register it (`// angular-lynx:contacts`).
    // The contact picker stays, since picking needs no permission.
    if (!app.permissions.contacts) {
      removeTemplateFiles(dir, [ANDROID_CONTACTS_SOURCE]);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'contacts',
      );
    }
    // What the other apps play is only for an app that says why it reads it
    // (`permissions.nowPlaying`, which also declares the notification
    // listener): the module, its reason and MainActivity's lines that register
    // it (`// angular-lynx:now-playing`). `permissions.appleMusic`, whose iOS
    // module this is, doesn't keep it: notification access lets an app read
    // every notification, so no app gets it without asking for it by name.
    if (!app.permissions.nowPlaying) {
      removeTemplateFiles(dir, ANDROID_NOW_PLAYING_SOURCES);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'now-playing',
      );
    }
    // Reading the photo library is only for an app that asks for it on
    // Android (`permissions.photos.android`, which also declares the photo
    // permissions): the module, what it reads MediaStore with and
    // MainActivity's lines that register it (`// angular-lynx:photo-albums`).
    // The reason alone turns it on only on iOS, and the image picker stays,
    // since picking needs no permission.
    if (!app.photosOnAndroid) {
      removeTemplateFiles(dir, ANDROID_PHOTO_ALBUMS_SOURCES);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'photo-albums',
      );
    }
    // As on iOS, the geolocation module is only for an app that says why it
    // finds the phone (`permissions.location`, which also declares the
    // location permissions): the module and MainActivity's lines that
    // register it (`// angular-lynx:geolocation`).
    if (!app.permissions.location) {
      removeTemplateFiles(dir, [ANDROID_GEOLOCATION_SOURCE]);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'geolocation',
      );
    }
    // As on iOS, asking for the location all the time and watching areas
    // are only for an app with `permissions.locationAlways`, which declares
    // ACCESS_BACKGROUND_LOCATION: the module's code for them
    // (`// angular-lynx:location-always`) and the receiver that hears the
    // areas, which configure declares only then. The runtime answers both
    // with `unavailable` otherwise.
    if (!app.permissions.locationAlways) {
      removeTemplateFiles(dir, [ANDROID_LOCATION_REGION_RECEIVER_SOURCE]);
      if (app.permissions.location) {
        removeMarkedLines(
          path.join(dir, ANDROID_GEOLOCATION_SOURCE),
          'location-always',
        );
      }
    }
    // As on iOS, push is only for an app that turns it on
    // (`pushNotifications`, whose manifest entries configure writes): the
    // module and its service, Firebase's library, and the lines in
    // MainActivity, ShellApplication and the notifications module that hand
    // them the pushes and their taps (`// angular-lynx:push-notifications`).
    // First, while the notifications module, which push needs, is still there.
    if (!app.pushNotifications) {
      removeTemplateFiles(dir, [ANDROID_PUSH_SOURCE]);
      for (const file of ANDROID_PUSH_MARKED) {
        removeMarkedLines(path.join(dir, file), 'push-notifications');
      }
    }
    // As on iOS, notifications are only for an app that asks for the
    // permission (`permissions.notifications`, which also declares
    // POST_NOTIFICATIONS and RECEIVE_BOOT_COMPLETED, and the receivers, in
    // configure): the module, its scheduler and receivers, their channels
    // and icon, and MainActivity's lines that register the module and hand
    // it the taps (`// angular-lynx:notifications`).
    if (!app.notifications) {
      removeTemplateFiles(dir, ANDROID_NOTIFICATIONS_SOURCES);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'notifications',
      );
    }
    // As the audio player's service: only an app with `backgroundLocation`
    // has the foreground service that keeps a watch going in the background,
    // and its notification's icon. GeolocationModule finds the service by
    // name.
    if (!app.backgroundLocation) {
      removeTemplateFiles(dir, ANDROID_LOCATION_SERVICE_SOURCES);
    }
    // As on iOS, only an app with `backgroundRefresh` has the code that runs
    // it in the background: the module, its job, which the manifest names,
    // and MainActivity's lines (`// angular-lynx:background-refresh`).
    if (!app.backgroundRefresh) {
      removeTemplateFiles(dir, [ANDROID_BACKGROUND_REFRESH_SOURCE]);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'background-refresh',
      );
    }
    // As on iOS, only an app that lists `widgets` has their code: the module,
    // their receivers, which configure declares, and layouts.
    if (app.widgets.length === 0) leaveOutWidgets(dir);
    // The same for `liveActivities`: the module, its notifications, and the
    // receiver configure declares.
    if (app.liveActivities.length === 0) leaveOutLiveActivities(dir);
    // What takes the route of a tap on either to the router
    // (`// angular-lynx:route-taps`).
    if (app.widgets.length === 0 && app.liveActivities.length === 0) {
      leaveOutRouteTaps(dir);
    }
    // As on iOS, only an app with `watchApp` talks to a watch: the module and
    // its service, which the manifest names, the capability the watch app
    // finds this one by, Google's library, and MainActivity's lines
    // (`// angular-lynx:watch-app`).
    if (!app.watchApp) {
      removeTemplateFiles(dir, ANDROID_WATCH_APP_SOURCES);
      for (const file of [
        path.join(SHELL_SOURCES, 'MainActivity.kt'),
        'app/build.gradle.kts',
      ]) {
        removeMarkedLines(path.join(dir, file), 'watch-app');
      }
    }
    // What both run the page with while it's off the screen, and the lines
    // that tell it which page (`// angular-lynx:background-page`).
    if (!app.backgroundRefresh && !app.watchApp) {
      removeTemplateFiles(dir, [ANDROID_BACKGROUND_PAGE_SOURCE]);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'background-page',
      );
    }
    // The photo library module, and the lines that register it, are only
    // for an app that asks for savePhotos.
    if (!app.permissions.savePhotos) {
      removeTemplateFiles(
        dir,
        ANDROID_PHOTO_LIBRARY_SOURCES.map((file) =>
          path.join(SHELL_SOURCES, file),
        ),
      );
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'photo-library',
      );
    }
    // As on iOS, an app keeps only the Wi-Fi code of the parts of `wifi` it
    // turns on, and none, nor MainActivity's lines that register the module
    // (`// angular-lynx:wifi`), without either.
    if (!app.wifi.join && !app.wifi.readCurrentNetwork) {
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'wifi',
      );
    }
    leaveOutWifi(dir, app.wifi, ANDROID_WIFI_SOURCE);
    // The audio player plays in every app, but only one with
    // `backgroundAudio` plays on in the background: the service, which
    // configure declares with its permissions only then. Play Console asks
    // what a foreground service is for, so an app without it has none.
    // AudioPlayerModule finds the service by name.
    if (!app.backgroundAudio) {
      removeTemplateFiles(dir, [ANDROID_AUDIO_PLAYBACK_SERVICE_SOURCE]);
    }
    // As on iOS, an app that doesn't read the motion sensors leaves the
    // module out, with the lines in MainActivity that register it
    // (`// angular-lynx:motion`).
    if (!app.motion) {
      removeTemplateFiles(dir, [ANDROID_MOTION_SOURCE]);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'motion',
      );
    }
    // As on iOS, the step counter is only for an app that says why it
    // counts steps (`permissions.motion`, which also declares
    // ACTIVITY_RECOGNITION): the module and MainActivity's lines that
    // register it (`// angular-lynx:pedometer`).
    if (!app.permissions.motion) {
      removeTemplateFiles(dir, [ANDROID_PEDOMETER_SOURCE]);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'pedometer',
      );
    }
    // What reads Health Connect at all, for the step history and for
    // LynxHealth: its client library, the launcher of its permission screen,
    // and the screen that says why, with its reasons. Neither needs them
    // twice, and an app with neither gets none of them: Google Play reviews
    // an app that declares a permission of Health Connect's, and the library
    // would bring Health Connect's service into every app.
    if (healthConnectReasons(app).length === 0) {
      removeTemplateFiles(dir, ANDROID_HEALTH_CONNECT_SOURCES);
      for (const file of ANDROID_HEALTH_CONNECT_MARKED) {
        removeMarkedLines(path.join(dir, file), 'health-connect');
      }
    }
    // LynxHealth's module, with the lines in MainActivity that register it
    // (`// angular-lynx:health`), is only for an app that names some data
    // Android has (`permissions.health.data`).
    if (app.healthConnectPermissions.length === 0) {
      removeTemplateFiles(dir, ANDROID_HEALTH_SOURCES);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'health',
      );
    }
    // What both ask whether the app is on the screen.
    if (
      app.healthConnectPermissions.length === 0 &&
      app.liveActivities.length === 0
    ) {
      removeTemplateFiles(dir, [ANDROID_IN_FRONT_SOURCE]);
    }
    // The step history's reader is only for an app that says why it reads
    // the steps (`permissions.stepHistory`, which also declares READ_STEPS).
    // Without it the pedometer module answers stepsBetween() with
    // `unavailable` (`// angular-lynx:no-step-history` is what an app with it
    // loses). It needs `permissions.motion`, so the module is there whenever
    // it is.
    if (app.permissions.stepHistory) {
      removeMarkedLines(
        path.join(dir, ANDROID_PEDOMETER_SOURCE),
        'no-step-history',
      );
    } else {
      removeTemplateFiles(dir, [ANDROID_STEP_HISTORY_SOURCE]);
      // The pedometer module is gone already without `permissions.motion`.
      const pedometer = path.join(dir, ANDROID_PEDOMETER_SOURCE);
      if (existsSync(pedometer)) removeMarkedLines(pedometer, 'step-history');
    }
    // As on iOS, LynxImagePicker's camera is only for an app that says why
    // it uses the camera (`permissions.camera`, which also declares CAMERA):
    // the module's takePhoto, MainActivity's camera launcher
    // (`// angular-lynx:image-picker-camera`), and the folder FileProvider
    // shares the photo from.
    if (!app.permissions.camera) {
      for (const file of ANDROID_IMAGE_PICKER_CAMERA_MARKED) {
        removeMarkedLines(path.join(dir, file), 'image-picker-camera');
      }
      const paths = path.join(dir, FILE_PROVIDER_PATHS);
      writeFileSync(
        paths,
        replaceMarker(readFileSync(paths, 'utf8'), 'image-picker-camera', ''),
      );
    }
    // As on iOS, an app whose code never calls crypto.getRandomValues()
    // leaves its module out, with the lines in MainActivity that register it
    // (`// angular-lynx:secure-random`).
    if (!features.secureRandom) {
      removeTemplateFiles(dir, [ANDROID_CRYPTO_SOURCE]);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'secure-random',
      );
    }
    // The same for an app that never names WebSocket, with its lines
    // (`// angular-lynx:websocket`).
    if (!features.webSocket) {
      removeTemplateFiles(dir, [ANDROID_WEBSOCKET_SOURCE]);
      removeMarkedLines(
        path.join(dir, SHELL_SOURCES, 'MainActivity.kt'),
        'websocket',
      );
    }
    leaveOutCanvas(dir, features);
  },
  bundleDir: (dir) => path.join(dir, 'app/src/main/assets'),
};

/**
 * Takes out the canvas code the bundle doesn't use (see NativeFeatures).
 */
const leaveOutCanvas = (dir: string, features: NativeFeatures): void => {
  if (features.webgl) return;
  if (features.canvas) {
    // A 2D canvas keeps the module, without the WebGL2 context and the
    // module's lines that make one (`// angular-lynx:webgl`).
    removeTemplateFiles(
      dir,
      ANDROID_WEBGL_SOURCES.map((file) => path.join(SHELL_SOURCES, file)),
    );
    removeMarkedLines(path.join(dir, SHELL_SOURCES, 'WebGLModule.kt'), 'webgl');
    return;
  }
  removeTemplateFiles(
    dir,
    ANDROID_CANVAS_SOURCES.map((file) => path.join(SHELL_SOURCES, file)),
  );
  // The lines that register them (`// angular-lynx:canvas`).
  removeMarkedLines(path.join(dir, SHELL_SOURCES, 'MainActivity.kt'), 'canvas');
};

const SHELL_SOURCES = 'app/src/main/java/dev/angularlynx/shell';

/** The module behind `LynxStoreReview`, which only `storeReview` keeps. */
export const ANDROID_STORE_REVIEW_SOURCE = `${SHELL_SOURCES}/StoreReviewModule.kt`;

/** The module behind `LynxWifi`, which only `wifi` keeps. */
export const ANDROID_WIFI_SOURCE = `${SHELL_SOURCES}/WifiModule.kt`;

/** The module behind `LynxCalendar`, which only `calendar` keeps. */
export const ANDROID_CALENDAR_SOURCE = `${SHELL_SOURCES}/CalendarModule.kt`;

/**
 * The module behind `LynxWalletPasses` and the `<add-to-wallet-button>`
 * element, which only `walletPasses` keeps.
 */
export const ANDROID_WALLET_PASSES_SOURCES = [
  `${SHELL_SOURCES}/WalletPassesModule.kt`,
  `${SHELL_SOURCES}/AddToWalletButtonUI.kt`,
] as const;

/**
 * The files whose lines between `// angular-lynx:wallet-passes` markers
 * register the module and the button, hand the module what Google's sheet
 * answers, and pull in Google's libraries, which only `walletPasses` keeps.
 */
export const ANDROID_WALLET_PASSES_MARKED = [
  `${SHELL_SOURCES}/MainActivity.kt`,
  'app/build.gradle.kts',
] as const;

/**
 * What `<pay-button>` and `<add-to-wallet-button>` ask before they send a tap
 * of their own, which `pay` or `walletPasses` keeps.
 */
export const ANDROID_TAKES_TOUCHES_SOURCE = `${SHELL_SOURCES}/TakesTouches.kt`;

/**
 * The module behind `LynxAudioRecorder`, which only `permissions.microphone`
 * keeps.
 */
export const ANDROID_AUDIO_RECORDER_SOURCE = `${SHELL_SOURCES}/AudioRecorderModule.kt`;

/**
 * The module behind `LynxContacts.getAll()`, which only `permissions.contacts`
 * keeps. `ContactPickerModule.kt`, behind `pick()`, is in every app.
 */
export const ANDROID_CONTACTS_SOURCE = `${SHELL_SOURCES}/ContactsModule.kt`;

/**
 * What's behind `LynxNowPlaying`, which only `permissions.nowPlaying` keeps:
 * the module with its notification listener, what it picks and reads, and the
 * reason Settings shows.
 */
export const ANDROID_NOW_PLAYING_SOURCES = [
  `${SHELL_SOURCES}/NowPlayingModule.kt`,
  `${SHELL_SOURCES}/NowPlayingArtwork.kt`,
  `${SHELL_SOURCES}/PlayingSession.kt`,
  'app/src/main/res/values/now_playing.xml',
] as const;

/** `permissions.nowPlaying`, which Settings shows. */
const NOW_PLAYING_STRINGS = `${RESOURCES}/values/now_playing.xml`;

/**
 * res/values/now_playing.xml: why the app reads what's playing, angular.json's
 * `permissions.nowPlaying`.
 */
export const nowPlayingStringsXml = (reason: string): string =>
  [
    '<?xml version="1.0" encoding="utf-8"?>',
    "<!-- Written from angular.json's permissions.nowPlaying on every build. -->",
    '<resources>',
    `    <string name="angular_lynx_now_playing_reason" formatted="false">${stringResource(reason)}</string>`,
    '</resources>',
    '',
  ].join('\n');

/**
 * `permissions.nowPlaying`: the notification listener the person turns on in
 * Settings, which is what lets an app hear about the other apps' media
 * sessions. Its label is the reason, which Settings shows under the app's
 * name. Only Android itself may start the service (its permission).
 *
 * The two entries keep every notification from it. From Android 14 the system
 * never starts it (`default_autobind_listenerservice`), and from Android 12
 * Settings shows each kind of notification as off, with no way to turn it on
 * (`disabled_filter_types`). Media sessions need neither.
 */
export const nowPlayingEntries = (app: ResolvedApp): string =>
  app.permissions.nowPlaying
    ? [
        '<service',
        '    android:name=".NowPlayingListenerService"',
        '    android:exported="false"',
        '    android:label="@string/angular_lynx_now_playing_reason"',
        '    android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE">',
        '    <intent-filter>',
        '        <action android:name="android.service.notification.NotificationListenerService" />',
        '    </intent-filter>',
        '    <meta-data',
        '        android:name="android.service.notification.default_autobind_listenerservice"',
        '        android:value="false" />',
        '    <meta-data',
        '        android:name="android.service.notification.disabled_filter_types"',
        '        android:value="conversations|alerting|ongoing|silent" />',
        '</service>',
      ].join('\n')
    : '';

/**
 * The module behind `LynxPhotoAlbums` and what it reads the photos with,
 * which only `permissions.photos.android` keeps. `ScaledJpeg.kt`, which it
 * shares with the image picker, is in every app.
 */
export const ANDROID_PHOTO_ALBUMS_SOURCES = [
  `${SHELL_SOURCES}/PhotoAlbumsModule.kt`,
  `${SHELL_SOURCES}/PhotoStore.kt`,
] as const;

/** The module behind `LynxNfc`, which only `permissions.nfc` keeps. */
export const ANDROID_NFC_SOURCE = `${SHELL_SOURCES}/NfcModule.kt`;

/**
 * The files with LynxImagePicker's camera in them, between
 * `// angular-lynx:image-picker-camera` markers, which only an app with
 * `permissions.camera` keeps.
 */
export const ANDROID_IMAGE_PICKER_CAMERA_MARKED = [
  `${SHELL_SOURCES}/ImagePickerModule.kt`,
  `${SHELL_SOURCES}/MainActivity.kt`,
] as const;

/**
 * The folders FileProvider shares from: the camera's, between
 * `<!-- angular-lynx:image-picker-camera -->` markers, is only in an app
 * with `permissions.camera`.
 */
const FILE_PROVIDER_PATHS = 'app/src/main/res/xml/share_paths.xml';

/**
 * The module behind `LynxGeolocation`, which only `permissions.location`
 * keeps.
 */
export const ANDROID_GEOLOCATION_SOURCE = `${SHELL_SOURCES}/GeolocationModule.kt`;

/**
 * What hears `LynxGeolocation.watchRegion()`'s areas, which only
 * `permissions.locationAlways` keeps.
 */
export const ANDROID_LOCATION_REGION_RECEIVER_SOURCE = `${SHELL_SOURCES}/GeolocationRegionReceiver.kt`;

/**
 * `LynxNotifications`' module, the scheduler and receivers that post its
 * notifications, their channels and the bell they show without
 * `notifications.androidIcon`, which only `permissions.notifications` keeps.
 */
export const ANDROID_NOTIFICATIONS_SOURCES = [
  `${SHELL_SOURCES}/NotificationsModule.kt`,
  `${SHELL_SOURCES}/Notifications.kt`,
  'app/src/main/res/drawable/ic_angular_lynx_notification.xml',
  'app/src/main/res/values/notification_channels.xml',
] as const;

/**
 * `LynxPushNotifications`' module and the Firebase service that hears the
 * pushes, which only `pushNotifications` keeps.
 */
export const ANDROID_PUSH_SOURCE = `${SHELL_SOURCES}/PushModule.kt`;

/**
 * The files whose lines between `// angular-lynx:push-notifications` markers
 * register the push module, pull in Firebase and hand the module the pushes
 * and their taps, which only `pushNotifications` keeps.
 */
export const ANDROID_PUSH_MARKED = [
  APP_BUILD_FILE,
  `${SHELL_SOURCES}/MainActivity.kt`,
  `${SHELL_SOURCES}/NotificationsModule.kt`,
  `${SHELL_SOURCES}/Notifications.kt`,
  `${SHELL_SOURCES}/ShellApplication.kt`,
] as const;

/** Firebase's settings from google-services.json, which Firebase reads. */
const GOOGLE_SERVICES_VALUES = 'app/src/main/res/values/google_services.xml';

/** angular.json's `notifications.channels`, which Notifications.kt reads. */
const NOTIFICATION_CHANNELS =
  'app/src/main/res/values/notification_channels.xml';

/** The bell notifications show without `notifications.androidIcon`. */
const NOTIFICATION_ICON =
  'app/src/main/res/drawable/ic_angular_lynx_notification.xml';

/** Where `notifications.androidIcon` goes in its place. */
const NOTIFICATION_ICON_PNG_DIR = 'app/src/main/res/drawable-nodpi';

/**
 * The foreground service that keeps `LynxGeolocation`'s background watches
 * going, and its notification's icon, which only `backgroundLocation` keeps.
 */
export const ANDROID_LOCATION_SERVICE_SOURCES = [
  `${SHELL_SOURCES}/LocationService.kt`,
  'app/src/main/res/drawable/ic_location_notification.xml',
] as const;

/**
 * The code behind `LynxBackgroundRefresh` and `provideBackgroundRefresh()`,
 * with the job Android runs, which only `backgroundRefresh` keeps.
 */
export const ANDROID_BACKGROUND_REFRESH_SOURCE = `${SHELL_SOURCES}/BackgroundRefreshModule.kt`;

/**
 * The code behind `LynxWatchApp`, and what the watch app finds this one by,
 * which only `watchApp` keeps.
 */
export const ANDROID_WATCH_APP_SOURCES = [
  `${SHELL_SOURCES}/WatchAppModule.kt`,
  `${SHELL_SOURCES}/WatchLink.kt`,
  'app/src/main/res/values/wear.xml',
  'app/src/main/res/raw/angular_lynx_watch_keep.xml',
] as const;

/**
 * What runs the app's page while it's off the screen, which
 * `backgroundRefresh` and `watchApp` each keep.
 */
export const ANDROID_BACKGROUND_PAGE_SOURCE = `${SHELL_SOURCES}/BackgroundPage.kt`;

/**
 * The permission that lets the job come back after the phone restarts,
 * granted at install.
 */
const BACKGROUND_REFRESH_PERMISSIONS = [
  'android.permission.RECEIVE_BOOT_COMPLETED',
] as const;

/**
 * The foreground service that keeps `LynxAudioRecorder` recording in the
 * background, and its notification's icon, which only `backgroundRecording`
 * keeps.
 */
export const ANDROID_RECORDING_SERVICE_SOURCES = [
  `${SHELL_SOURCES}/RecordingService.kt`,
  'app/src/main/res/drawable/ic_recording_notification.xml',
] as const;

/**
 * The permissions the recording service needs, both granted at install:
 * running in the foreground (API 28), and as a microphone service (API 34,
 * which older versions ignore). The microphone itself is `RECORD_AUDIO`,
 * which `permissions.microphone` declares and the recorder asks for.
 */
const BACKGROUND_RECORDING_PERMISSIONS = [
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MICROPHONE',
] as const;

/**
 * The permissions the background watches' service needs, both granted at
 * install: running in the foreground (API 28), and as a location service
 * (API 34, which older versions ignore). The location itself is the
 * "while using the app" permission `permissions.location` declares: a
 * foreground service the app starts on the screen keeps it.
 */
const BACKGROUND_LOCATION_PERMISSIONS = [
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_LOCATION',
] as const;

/**
 * The module behind `LynxTracking`, which only an app with
 * `permissions.tracking` keeps.
 */
export const ANDROID_TRACKING_SOURCE = `${SHELL_SOURCES}/TrackingModule.kt`;

/**
 * The files with lines for the tracking module: MainActivity registers it,
 * and app/build.gradle.kts adds Google Play's advertising ID library.
 */
const ANDROID_TRACKING_MARKED = [
  `${SHELL_SOURCES}/MainActivity.kt`,
  'app/build.gradle.kts',
];

/**
 * The files with lines for the store review module: MainActivity registers
 * it, and app/build.gradle.kts adds Google Play's review library.
 */
/** The module behind `LynxGoogleSignIn`, which only `googleSignIn` keeps. */
export const ANDROID_GOOGLE_SIGN_IN_SOURCE = `${SHELL_SOURCES}/GoogleSignInModule.kt`;

/**
 * The files whose lines between `// angular-lynx:google-sign-in` markers
 * register the Google sign-in module and pull in Credential Manager and
 * Google's ID library, which only `googleSignIn` keeps.
 */
export const ANDROID_GOOGLE_SIGN_IN_MARKED = [
  `${SHELL_SOURCES}/MainActivity.kt`,
  'app/build.gradle.kts',
] as const;

/** res/values/google_sign_in.xml, the web client's ID. */
const GOOGLE_SIGN_IN_STRINGS = 'app/src/main/res/values/google_sign_in.xml';

/** `<map-view>` and the module that announces it, which only `map` keeps. */
export const ANDROID_MAP_SOURCES = [
  `${SHELL_SOURCES}/MapUI.kt`,
  `${SHELL_SOURCES}/MapOverlays.kt`,
  `${SHELL_SOURCES}/MapMoves.kt`,
  `${SHELL_SOURCES}/MapData.kt`,
  `${SHELL_SOURCES}/MapModule.kt`,
] as const;

/**
 * The files whose lines between `// angular-lynx:map` markers register the map
 * and pull in Google's Maps library and the key, which only `map` keeps.
 */
export const ANDROID_MAP_MARKED = [
  `${SHELL_SOURCES}/MainActivity.kt`,
  'app/build.gradle.kts',
] as const;

/**
 * The module behind `LynxReminders` and its Google Tasks reader, which only
 * `permissions.reminders.googleTasks` keeps.
 */
export const ANDROID_GOOGLE_TASKS_SOURCES = [
  `${SHELL_SOURCES}/RemindersModule.kt`,
  `${SHELL_SOURCES}/GoogleTasks.kt`,
] as const;

/**
 * The module behind `LynxSyncedStorage`, the values it keeps on the phone and
 * their copy in Google Drive, which only `syncedStorage` keeps.
 */
export const ANDROID_SYNCED_STORAGE_SOURCES = [
  `${SHELL_SOURCES}/SyncedStorageModule.kt`,
  `${SHELL_SOURCES}/SyncedValues.kt`,
  `${SHELL_SOURCES}/DriveSync.kt`,
] as const;

/**
 * The access to the person's Google services, which
 * `permissions.reminders.googleTasks` and `syncedStorage` each keep.
 */
export const ANDROID_GOOGLE_ACCESS_SOURCES = [
  `${SHELL_SOURCES}/GoogleApi.kt`,
  `${SHELL_SOURCES}/GoogleAccess.kt`,
] as const;

/**
 * The files whose lines between `// angular-lynx:google-access` markers show
 * Google's screen and pull in its authorization library, for the same two.
 */
export const ANDROID_GOOGLE_ACCESS_MARKED = [
  `${SHELL_SOURCES}/MainActivity.kt`,
  'app/build.gradle.kts',
] as const;

/** The module behind `LynxPurchases`, which only `inAppPurchases` keeps. */
export const ANDROID_PURCHASES_SOURCE = `${SHELL_SOURCES}/PurchasesModule.kt`;

/**
 * The files whose lines between `// angular-lynx:in-app-purchases` markers
 * register the purchases module and pull in Play's Billing Library, which
 * only `inAppPurchases` keeps.
 */
export const ANDROID_PURCHASES_MARKED = [
  `${SHELL_SOURCES}/MainActivity.kt`,
  'app/build.gradle.kts',
] as const;

/**
 * The module behind `LynxPay`, the requests it makes Google Pay, and the
 * `<pay-button>` element, which only `pay` keeps.
 */
export const ANDROID_PAY_SOURCES = [
  `${SHELL_SOURCES}/PayModule.kt`,
  `${SHELL_SOURCES}/PayRequests.kt`,
  `${SHELL_SOURCES}/PayButtonUI.kt`,
] as const;

/**
 * The files whose lines between `// angular-lynx:pay` markers register the
 * payment module and button, open Google Pay's sheet, and pull in its
 * library, which only `pay` keeps.
 */
export const ANDROID_PAY_MARKED = [
  `${SHELL_SOURCES}/MainActivity.kt`,
  'app/build.gradle.kts',
] as const;

/**
 * res/raw/angular_lynx_pay.json, angular.json's `pay` for the module and the
 * button. A raw file, so nothing in it needs a string resource's escaping.
 */
export const PAY_CONFIG = 'app/src/main/res/raw/angular_lynx_pay.json';

/** The module behind `LynxGames`, which only `games` keeps. */
export const ANDROID_GAMES_SOURCE = `${SHELL_SOURCES}/GamesModule.kt`;

/**
 * The files whose lines between `// angular-lynx:games` markers register the
 * games module and pull in Google's games library, which only `games` keeps.
 */
export const ANDROID_GAMES_MARKED = [
  `${SHELL_SOURCES}/MainActivity.kt`,
  'app/build.gradle.kts',
] as const;

/** res/values/games.xml, the game's project ID. */
const GAMES_VALUES = 'app/src/main/res/values/games.xml';
/** The achievements' and leaderboards' IDs, which GamesModule reads. */
const GAMES_IDS = 'app/src/main/res/raw/angular_lynx_games.json';

const ANDROID_STORE_REVIEW_MARKED = [
  `${SHELL_SOURCES}/MainActivity.kt`,
  'app/build.gradle.kts',
];

/**
 * The service that keeps `LynxAudioPlayer` playing in the background, which
 * only `backgroundAudio` keeps.
 */
export const ANDROID_AUDIO_PLAYBACK_SERVICE_SOURCE = `${SHELL_SOURCES}/AudioPlaybackService.kt`;

/**
 * The permissions the background service needs, all granted at install:
 * running in the foreground (API 28), as a media player (API 34, which
 * older versions ignore), and keeping the CPU and Wi-Fi awake while it
 * streams with the screen off (ExoPlayer's wake mode).
 */
const BACKGROUND_AUDIO_PERMISSIONS = [
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
  'android.permission.WAKE_LOCK',
] as const;

/** The module behind `LynxMotion`, which only `motion` keeps. */
export const ANDROID_MOTION_SOURCE = `${SHELL_SOURCES}/MotionModule.kt`;

/**
 * The module behind `LynxMotion.steps()` and `stepsBetween()`, which only
 * `permissions.motion` keeps.
 */
export const ANDROID_PEDOMETER_SOURCE = `${SHELL_SOURCES}/PedometerModule.kt`;

/**
 * What reads `LynxMotion.stepsBetween()`'s steps from Health Connect, which
 * only `permissions.stepHistory` keeps.
 */
export const ANDROID_STEP_HISTORY_SOURCE = `${SHELL_SOURCES}/StepHistory.kt`;

/**
 * The module behind `LynxHealth`, and what it reads Health Connect with,
 * which only `permissions.health` with some data Android has keeps.
 */
export const ANDROID_HEALTH_SOURCES = [
  `${SHELL_SOURCES}/HealthModule.kt`,
  `${SHELL_SOURCES}/HealthReader.kt`,
  `${SHELL_SOURCES}/HealthStore.kt`,
] as const;

/** Whether the app is on the screen, for LynxHealth and LynxLiveActivities. */
export const ANDROID_IN_FRONT_SOURCE = `${SHELL_SOURCES}/InFront.kt`;

/** The reasons HealthConnectRationaleActivity shows. */
const HEALTH_CONNECT_STRINGS = `${RESOURCES}/values/health_connect.xml`;

/**
 * What `permissions.stepHistory` and `permissions.health` share: whether the
 * phone has Health Connect, the screen Health Connect opens to show why the
 * app reads from it, and the reasons that screen shows.
 */
export const ANDROID_HEALTH_CONNECT_SOURCES = [
  `${SHELL_SOURCES}/HealthConnect.kt`,
  `${SHELL_SOURCES}/HealthConnectRationaleActivity.kt`,
  HEALTH_CONNECT_STRINGS,
] as const;

/**
 * The files with lines for either, between `// angular-lynx:health-connect`
 * markers: MainActivity asks for Health Connect's permissions, and
 * app/build.gradle.kts adds its client library.
 */
const ANDROID_HEALTH_CONNECT_MARKED = [
  `${SHELL_SOURCES}/MainActivity.kt`,
  'app/build.gradle.kts',
] as const;

/**
 * Why the app reads from Health Connect: `permissions.health`'s reason, when
 * it names some data Android has, and `permissions.stepHistory`'s. None for
 * an app that doesn't. The same words for both are one reason.
 */
const healthConnectReasons = (app: ResolvedApp): readonly string[] => [
  ...new Set(
    [
      app.healthConnectPermissions.length > 0
        ? app.permissions.health
        : undefined,
      app.permissions.stepHistory,
    ].filter((reason) => reason !== undefined),
  ),
];

/**
 * res/values/health_connect.xml: why the app reads from Health Connect,
 * which HealthConnectRationaleActivity shows, a paragraph for each reason.
 */
export const healthConnectStringsXml = (reasons: readonly string[]): string =>
  [
    '<?xml version="1.0" encoding="utf-8"?>',
    "<!-- Written from angular.json's permissions.health and permissions.stepHistory on every build. -->",
    '<resources>',
    `    <string name="angular_lynx_health_connect_reason" formatted="false">${reasons.map(stringResource).join('\\n\\n')}</string>`,
    '</resources>',
    '',
  ].join('\n');

/** Health Connect's app, which Android 9 to 13 install from Google Play. */
const HEALTH_CONNECT_PACKAGE = 'com.google.android.apps.healthdata';

/**
 * Health Connect's client library asks for Android 8 (API 26), above the
 * app's minSdk. HealthConnect.kt checks the version before anything calls it,
 * so the app still installs on Android 7.
 */
export const usesSdkEntries = (app: ResolvedApp): string =>
  healthConnectReasons(app).length > 0
    ? '<uses-sdk tools:overrideLibrary="androidx.health.connect.client" />'
    : '';

/**
 * `permissions.health` and `permissions.stepHistory`: the screen Health
 * Connect opens to say why the app reads from it
 * (HealthConnectRationaleActivity.kt), one for both. Health Connect doesn't
 * ask for its permissions for an app without one. Android 13 and
 * earlier, where Health Connect is an app of its own, open it with
 * `ACTION_SHOW_PERMISSIONS_RATIONALE`; Android 14 and later with
 * `VIEW_PERMISSION_USAGE`, through an alias only the system may start
 * (`START_VIEW_PERMISSION_USAGE`). Both are exported, since Health Connect
 * starts them.
 */
export const healthConnectEntries = (app: ResolvedApp): string =>
  healthConnectReasons(app).length > 0
    ? [
        '<activity',
        '    android:name=".HealthConnectRationaleActivity"',
        '    android:exported="true">',
        '    <intent-filter>',
        '        <action android:name="androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE" />',
        '    </intent-filter>',
        '</activity>',
        '<activity-alias',
        '    android:name=".HealthConnectPermissionUsage"',
        '    android:exported="true"',
        '    android:permission="android.permission.START_VIEW_PERMISSION_USAGE"',
        '    android:targetActivity=".HealthConnectRationaleActivity">',
        '    <intent-filter>',
        '        <action android:name="android.intent.action.VIEW_PERMISSION_USAGE" />',
        '        <category android:name="android.intent.category.HEALTH_PERMISSIONS" />',
        '    </intent-filter>',
        '</activity-alias>',
      ].join('\n')
    : '';

/**
 * The module behind `crypto.getRandomValues()`, which only an app that calls
 * it keeps (NativeFeatures' `secureRandom`).
 */
export const ANDROID_CRYPTO_SOURCE = `${SHELL_SOURCES}/CryptoModule.kt`;

/**
 * The module behind the runtime's `WebSocket`, which only an app that names
 * it keeps (NativeFeatures' `webSocket`).
 */
export const ANDROID_WEBSOCKET_SOURCE = `${SHELL_SOURCES}/WebSocketModule.kt`;

/**
 * The shell's biometrics module, `AngularLynxBiometrics` (LynxBiometrics, and
 * the values LynxSecureStorage keeps behind a fingerprint or a face), which
 * only an app with `permissions.biometrics` keeps.
 */
export const ANDROID_BIOMETRICS_SOURCES = ['BiometricsModule.kt'] as const;

/**
 * The shell's file picker module, `AngularLynxFilePicker` (LynxFilePicker),
 * which only an app with `filePicker` keeps.
 */
export const ANDROID_FILE_PICKER_SOURCES = ['FilePickerModule.kt'] as const;

/**
 * The shell's photo library module, `AngularLynxPhotoLibrary`
 * (LynxPhotoLibrary), which only an app with `permissions.savePhotos` keeps.
 */
export const ANDROID_PHOTO_LIBRARY_SOURCES = ['PhotoLibraryModule.kt'] as const;

/** The prompt's default reason, from `permissions.biometrics`. */
const BIOMETRICS_STRINGS = `${RESOURCES}/values/biometrics.xml`;

/**
 * The files whose lines between `// angular-lynx:biometrics` markers name
 * the module or AndroidX Biometric: MainActivity's registration and the
 * Gradle dependency.
 */
const ANDROID_BIOMETRICS_MARKED = [
  'app/build.gradle.kts',
  `${SHELL_SOURCES}/MainActivity.kt`,
] as const;

/**
 * res/values/biometrics.xml: the reason a biometric prompt shows when the
 * app gives none, angular.json's `permissions.biometrics`.
 */
export const biometricsStringsXml = (reason: string): string =>
  [
    '<?xml version="1.0" encoding="utf-8"?>',
    "<!-- Written from angular.json's permissions.biometrics on every build. -->",
    '<resources>',
    `    <string name="angular_lynx_biometrics_reason" formatted="false">${stringResource(reason)}</string>`,
    '</resources>',
    '',
  ].join('\n');

/** Where the plugins' Kotlin and Java go, a folder per plugin. */
export const ANDROID_PLUGIN_SOURCES = 'app/src/main/java/plugins';

/**
 * Where the plugins' Android resources go, a resource folder per plugin,
 * which the template's build.gradle.kts adds to the app module's.
 */
export const ANDROID_PLUGIN_RESOURCES = 'app/src/main/plugin-res';

/**
 * The shell's `<canvas>`, its `AngularLynxWebGL` module and its contexts, and
 * `<video>`'s readable frames, which only MainActivity's marked lines reach.
 * R8 can't drop them while those lines register them, so they go with the
 * lines.
 */
export const ANDROID_CANVAS_SOURCES = [
  'BitmapPresenter.kt',
  'BitmapRendererContext.kt',
  'Canvas2DContext.kt',
  'Canvas2DOps.kt',
  'CanvasFilter.kt',
  'CanvasUI.kt',
  'VideoFrameTarget.kt',
  'VideoUI.kt',
  'WebGLContext.kt',
  'WebGLModule.kt',
  'WebGLOps.kt',
] as const;

/**
 * The WebGL2 context, which an app that draws only in 2D leaves out, and
 * `WebGLModule.kt`'s lines that make one (issue #847). `VideoFrameTarget.kt`
 * reads a video's frames with an EGL context of its own, for the 2D
 * context's `drawImage()` too, so it stays.
 */
export const ANDROID_WEBGL_SOURCES = [
  'WebGLContext.kt',
  'WebGLOps.kt',
] as const;

/**
 * Escapes a value for a Java properties file. `Properties.load` reads the
 * file as ISO-8859-1, so anything outside ASCII (an app named "Café" or
 * "日記") must be written as `\uXXXX` or Gradle reads mojibake.
 */
export const propertyValue = (value: string) =>
  value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(
      /[^\x20-\x7e]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );

export const properties = (app: ResolvedApp): string =>
  [
    '# Written by @blotch/angular-lynx-native from the builder options in',
    '# angular.json on every build. Edits here are overwritten; change',
    '# angular.json instead (or eject).',
    `applicationId=${app.id}`,
    `versionName=${app.version}`,
    `versionCode=${app.buildNumber}`,
    `appName=${propertyValue(app.name)}`,
    `screenOrientation=${SCREEN_ORIENTATIONS[app.orientation]}`,
    `edgeToEdge=${app.edgeToEdge}`,
    // MainActivity's font scale: the system's, capped at the max (0 for
    // none), or 1 when it's off.
    `textScaling=${app.textScaling.enabled}`,
    `maxTextScale=${app.textScaling.max ?? 0}`,
    // Whether WebSocketModule's handshakes send and store the app's cookies.
    `webSocketCookies=${app.webSocketCookies}`,
    // Google's key for <map-view>, when angular.json has it or the builder has
    // read it from the environment. app/build.gradle.kts reads it.
    ...(app.map?.androidApiKey
      ? [`mapApiKey=${propertyValue(app.map.androidApiKey)}`]
      : []),
    '',
  ].join('\n');

/**
 * The manifest permissions `LynxWifi`'s parts need, all granted at install:
 * reading the network (`WifiManager.getConnectionInfo`, with the location
 * permission `permissions.location` adds) and joining one
 * (`WifiNetworkSuggestion`, and `ConnectivityManager.requestNetwork` for a
 * `WifiNetworkSpecifier`). Both need `ACCESS_NETWORK_STATE` too, which the
 * manifest template declares for every app, since `LynxNetwork` needs it.
 */
const wifiPermissions = (app: ResolvedApp): readonly string[] => [
  ...(app.wifi.readCurrentNetwork
    ? ['android.permission.ACCESS_WIFI_STATE']
    : []),
  ...(app.wifi.join
    ? [
        'android.permission.ACCESS_WIFI_STATE',
        'android.permission.CHANGE_WIFI_STATE',
        'android.permission.CHANGE_NETWORK_STATE',
      ]
    : []),
];

/**
 * The manifest's `<uses-permission>` and `<uses-feature>` lines for the app's
 * permissions and switches. Each feature is optional unless a permission
 * that needs it is set `required`, so Google Play offers the app to devices
 * without the hardware by default.
 */
export const permissionEntries = (app: ResolvedApp): string => {
  const entries = Object.keys(app.permissions).map(
    (permission) => PERMISSION_MAP[permission as keyof typeof PERMISSION_MAP],
  );
  const features = [
    ...new Set([
      ...entries.flatMap((entry) => entry.androidFeatures ?? []),
      ...(app.wifi.join || app.wifi.readCurrentNetwork
        ? ['android.hardware.wifi']
        : []),
    ]),
  ];
  // Hardware two permissions share, such as Bluetooth's and location's
  // location hardware, is required when either permission requires it.
  // resolveAppOptions lets only a permission that needs hardware be required.
  const required = new Set(
    app.requiredHardware.flatMap(
      (permission) => PERMISSION_MAP[permission].androidFeatures!,
    ),
  );
  return [
    ...usesPermissions([
      ...entries.flatMap((entry) => entry.android),
      ...app.healthConnectPermissions,
      ...(app.photosOnAndroid ? PHOTOS_ANDROID_PERMISSIONS : []),
      ...wifiPermissions(app),
      ...(app.backgroundAudio ? BACKGROUND_AUDIO_PERMISSIONS : []),
      ...(app.backgroundLocation ? BACKGROUND_LOCATION_PERMISSIONS : []),
      ...(app.backgroundRecording ? BACKGROUND_RECORDING_PERMISSIONS : []),
      ...(app.backgroundRefresh ? BACKGROUND_REFRESH_PERMISSIONS : []),
      ...(app.liveActivities.length > 0 ? LIVE_ACTIVITY_PERMISSIONS : []),
    ]),
    ...features.map(
      (name) =>
        `<uses-feature android:name="${escapeXml(name)}" android:required="${required.has(name)}" />`,
    ),
  ].join('\n');
};

/**
 * One `<uses-permission>` for each name, in the order the names first come.
 * Two of the app's permissions can need the same Android one: `bluetooth`
 * needs fine location to scan on old Android versions only, and `location`
 * needs it on every version. The one element has to give each what it needs,
 * so it keeps an attribute only when every declaration has it: the highest
 * `maxSdkVersion`, and only the `usesPermissionFlags` they all promise.
 *
 * `usesPermissionFlags` came in Android 12 (codename S), which the app's
 * minSdk predates. Older versions ignore it, and `tools:targetApi` tells
 * Android lint that's intended.
 */
export const usesPermissions = (
  permissions: readonly AndroidPermission[],
): string[] => {
  const declarations = new Map<string, Exclude<AndroidPermission, string>[]>();
  for (const permission of permissions) {
    const declaration =
      typeof permission === 'string' ? { name: permission } : permission;
    declarations.set(declaration.name, [
      ...(declarations.get(declaration.name) ?? []),
      declaration,
    ]);
  }
  return [...declarations].map(([name, all]) => {
    const maxSdkVersions = all.map((each) => each.maxSdkVersion);
    const flags = all
      .map((each) => each.usesPermissionFlags?.split('|') ?? [])
      .reduce((common, each) => common.filter((flag) => each.includes(flag)));
    return [
      '<uses-permission',
      `android:name="${escapeXml(name)}"`,
      ...(maxSdkVersions.every((version) => version !== undefined)
        ? [`android:maxSdkVersion="${Math.max(...maxSdkVersions)}"`]
        : []),
      ...(flags.length > 0
        ? [
            `android:usesPermissionFlags="${escapeXml(flags.join('|'))}"`,
            'tools:targetApi="s"',
          ]
        : []),
      '/>',
    ].join(' ');
  });
};

/**
 * The intent filters for the links that open the app: one for the
 * `deepLinkSchemes`, and one for https links to the `appLinkDomains`.
 *
 * The second is an App Link: `autoVerify` has Android check, when the app is
 * installed, that each domain's assetlinks.json names the app and its
 * signing key (see writeSiteFiles), and then open its links in the app with
 * no chooser. Android 12 and later open an unverified domain's links in the
 * browser. The `<data>` elements of one filter combine, so the scheme goes
 * with every host.
 */
export const deepLinkEntries = (app: ResolvedApp): string =>
  [
    ...(app.deepLinkSchemes.length === 0
      ? []
      : [
          '<intent-filter>',
          ...VIEW_INTENT,
          ...app.deepLinkSchemes.map(
            (scheme) => `    <data android:scheme="${escapeXml(scheme)}" />`,
          ),
          '</intent-filter>',
        ]),
    ...(app.appLinkDomains.length === 0
      ? []
      : [
          '<intent-filter android:autoVerify="true">',
          ...VIEW_INTENT,
          '    <data android:scheme="https" />',
          ...app.appLinkDomains.map(
            (domain) => `    <data android:host="${escapeXml(domain)}" />`,
          ),
          '</intent-filter>',
        ]),
  ].join('\n');

/** `asset_statements`, for `webCredentialDomains`. */
const WEB_CREDENTIALS_STRINGS = 'app/src/main/res/values/web_credentials.xml';

/**
 * The manifest's entry for `webCredentialDomains`: the app's half of the
 * link with its sites, whose saved sign-ins autofill services and
 * Credential Manager then offer in the app (and the app's on the sites).
 * The sites' half is each one's assetlinks.json granting
 * `get_login_creds` back to the app (see writeSiteFiles).
 */
export const webCredentialsEntries = (app: ResolvedApp): string =>
  app.webCredentialDomains.length === 0
    ? ''
    : '<meta-data android:name="asset_statements" android:resource="@string/asset_statements" />';

/**
 * The manifest's entry for `map`: Google's key, which its Maps library stops
 * the app without. app/build.gradle.kts fills in the placeholder, so the key
 * can come from the environment.
 */
export const mapEntries = (app: ResolvedApp): string =>
  app.map
    ? '<meta-data android:name="com.google.android.geo.API_KEY" android:value="${mapApiKey}" />'
    : '';

/**
 * The manifest's entry for `pay`. Google's reference (WalletConstants) calls
 * it the sign that the app uses Google Pay, which a later version of Google
 * Play services will require, so an app released without it would stop taking
 * payments on phones that have updated.
 */
export const payEntries = (app: ResolvedApp): string =>
  app.pay
    ? [
        '<meta-data',
        '    android:name="com.google.android.gms.wallet.api.enabled"',
        '    android:value="true" />',
      ].join('\n')
    : '';

/**
 * res/values/web_credentials.xml: `asset_statements`, the app's Digital
 * Asset Links statements, granting each site's sign-ins
 * (`delegate_permission/common.get_login_creds` to its `web` target). The
 * site's assetlinks.json makes the same grant back to the app. Written out
 * rather than as an `include` of the site's file, which would import
 * whatever that file says, so the site could change what the installed app
 * asserts: here the app names exactly the hosts in angular.json. JSON in a
 * string resource, so its quotes are escaped.
 */
export const webCredentialsStringsXml = (domains: readonly string[]): string =>
  [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!-- Written by @blotch/angular-lynx-native from webCredentialDomains in angular.json. -->',
    '<resources>',
    `    <string name="asset_statements" translatable="false">${stringResource(
      JSON.stringify(
        domains.map((domain) => ({
          relation: ['delegate_permission/common.get_login_creds'],
          target: { namespace: 'web', site: `https://${domain}` },
        })),
      ),
    )}</string>`,
    '</resources>',
    '',
  ].join('\n');

/** The module behind `LynxShareTarget`, which only `shareTarget` keeps. */
export const ANDROID_SHARE_TARGET_SOURCE = `${SHELL_SOURCES}/ShareTargetModule.kt`;

/** `shareTarget.mimeTypes`, which ShareTargetModule reads. */
const SHARE_TARGET_STRINGS = 'app/src/main/res/values/share_target.xml';

/**
 * The intent filters that put the app in other apps' share sheets for
 * `shareTarget.mimeTypes`: one for a share of one thing (`ACTION_SEND`) and
 * one for several (`ACTION_SEND_MULTIPLE`), each with every type.
 *
 * Android shares a link as text: Chrome sends a page's URL as `text/plain`,
 * and few apps send `text/uri-list`. So `text/uri-list` keeps its own type
 * and also takes `text/plain`, and ShareTargetModule hands the app only the shares whose
 * text is one link when `text/plain` itself isn't listed.
 */
export const shareTargetEntries = (app: ResolvedApp): string => {
  if (!app.shareTarget) return '';
  const types = [
    ...new Set(
      app.shareTarget.mimeTypes.flatMap((type) =>
        type === 'text/uri-list' ? ['text/uri-list', 'text/plain'] : [type],
      ),
    ),
  ];
  return ['SEND', 'SEND_MULTIPLE']
    .flatMap((action) => [
      '<intent-filter>',
      `    <action android:name="android.intent.action.${action}" />`,
      '    <category android:name="android.intent.category.DEFAULT" />',
      ...types.map(
        (type) => `    <data android:mimeType="${escapeXml(type)}" />`,
      ),
      '</intent-filter>',
    ])
    .join('\n');
};

/**
 * angular.json's `backgroundAudio`: the Media3 session service that keeps
 * `LynxAudioPlayer` playing in the background (AudioPlaybackService.kt), of
 * the `mediaPlayback` type Android 14 requires of a foreground service. It's
 * not exported: the notification reaches it through its own pending
 * intents, and the lock screen, headphones and cars through the session,
 * so no other app needs to bind to it.
 */
export const backgroundAudioEntries = (app: ResolvedApp): string =>
  app.backgroundAudio
    ? [
        '<service',
        '    android:name=".AudioPlaybackService"',
        '    android:exported="false"',
        '    android:foregroundServiceType="mediaPlayback" />',
      ].join('\n')
    : '';

/**
 * angular.json's `backgroundLocation`: the foreground service of the
 * `location` type that keeps `LynxGeolocation`'s background watches going
 * (LocationService.kt). Not exported: only GeolocationModule starts it.
 * It stops with the task, as the page whose watches it runs goes with it.
 */
export const backgroundLocationEntries = (app: ResolvedApp): string =>
  app.backgroundLocation
    ? [
        '<service',
        '    android:name=".LocationService"',
        '    android:exported="false"',
        '    android:stopWithTask="true"',
        '    android:foregroundServiceType="location" />',
      ].join('\n')
    : '';

/**
 * angular.json's `backgroundRefresh`: the job service Android runs now and
 * then (BackgroundRefreshModule.kt). Only Android itself can start it, which
 * is what BIND_JOB_SERVICE asks of the caller.
 */
export const backgroundRefreshEntries = (app: ResolvedApp): string =>
  app.backgroundRefresh
    ? [
        '<service',
        '    android:name=".BackgroundRefreshService"',
        '    android:exported="false"',
        '    android:permission="android.permission.BIND_JOB_SERVICE" />',
      ].join('\n')
    : '';

/**
 * angular.json's `watchApp`: the service Google Play services calls with what
 * the watch app asks (WatchAppModule.kt). It's exported, since Play services
 * is another app, and Google's library lets no other call it. It hears only
 * what goes to that path, so an app's own native plugin can have another
 * service for its own.
 */
export const watchAppEntries = (app: ResolvedApp): string =>
  app.watchApp
    ? [
        '<service',
        '    android:name=".WatchAppService"',
        '    android:exported="true">',
        '    <intent-filter>',
        '        <action android:name="com.google.android.gms.wearable.REQUEST_RECEIVED" />',
        '        <data',
        '            android:host="*"',
        '            android:path="/angular-lynx/watch/request"',
        '            android:scheme="wear" />',
        '    </intent-filter>',
        '</service>',
      ].join('\n')
    : '';

/**
 * angular.json's `backgroundRecording`: the foreground service of the
 * `microphone` type that keeps `LynxAudioRecorder` recording with the app in
 * the background (RecordingService.kt). Not exported: only
 * AudioRecorderModule starts it. It stops with the task, as the page whose
 * recording it holds goes with it.
 */
export const backgroundRecordingEntries = (app: ResolvedApp): string =>
  app.backgroundRecording
    ? [
        '<service',
        '    android:name=".RecordingService"',
        '    android:exported="false"',
        '    android:stopWithTask="true"',
        '    android:foregroundServiceType="microphone" />',
      ].join('\n')
    : '';

/**
 * angular.json's `permissions.locationAlways`: the receiver Android's
 * proximity alerts reach for `LynxGeolocation.watchRegion()`
 * (GeolocationRegionReceiver.kt). Declared in the manifest rather than
 * registered by the module, so Android 14 and later deliver an area to an
 * app in the background, which they hold back from a receiver the app
 * registered while it's cached. Not exported: the alerts are the app's own
 * pending intents.
 */
export const locationRegionEntries = (app: ResolvedApp): string =>
  app.permissions.locationAlways
    ? '<receiver android:name=".GeolocationRegionReceiver" android:exported="false" />'
    : '';

/**
 * `permissions.notifications`: the receivers that post `LynxNotifications`'
 * notifications (Notifications.kt). The alarms' receiver isn't exported:
 * the alarms are the app's own pending intents. The other is, since the
 * system sends the broadcasts that clear or move the alarms, which only the
 * system can send: a restart, the app being updated, and the clock or the
 * time zone changing.
 */
export const notificationsEntries = (app: ResolvedApp): string =>
  app.notifications
    ? [
        '<receiver android:name=".NotificationAlarmReceiver" android:exported="false" />',
        '<receiver android:name=".NotificationRestoreReceiver" android:exported="true">',
        '    <intent-filter>',
        '        <action android:name="android.intent.action.BOOT_COMPLETED" />',
        '        <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />',
        '        <action android:name="android.intent.action.TIME_SET" />',
        '        <action android:name="android.intent.action.TIMEZONE_CHANGED" />',
        '    </intent-filter>',
        '</receiver>',
      ].join('\n')
    : '';

/**
 * The manifest's entries for `pushNotifications`: the service Firebase
 * hands the pushes to (PushMessagingService), and Firebase's settings. It
 * registers the app by its installation ID, which `register()` needs, and
 * not before the app asks, posts the pushes it shows itself to
 * angular.json's first channel, and draws them with the notifications'
 * icon.
 */
export const pushNotificationsEntries = (app: ResolvedApp): string =>
  app.pushNotifications && app.notifications
    ? [
        '<service android:name=".PushMessagingService" android:exported="false">',
        '    <intent-filter>',
        '        <action android:name="com.google.firebase.MESSAGING_EVENT" />',
        '    </intent-filter>',
        '</service>',
        '<meta-data android:name="firebase_messaging_installation_id_enabled" android:value="true" />',
        '<meta-data android:name="firebase_messaging_auto_init_enabled" android:value="false" />',
        `<meta-data android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="${escapeXml(app.notifications.channels[0]!.id)}" />`,
        '<meta-data android:name="com.google.firebase.messaging.default_notification_icon" android:resource="@drawable/ic_angular_lynx_notification" />',
      ].join('\n')
    : '';

/**
 * The intent filter that has a tap on a push Firebase showed start MainActivity
 * by the name only the app can use (PrivateStart.kt): Firebase names what a tap
 * starts by an action (`PushTap` in PushModule.kt), not by a component.
 * Android starts an activity by an action only if its filter has the default
 * category.
 */
export const pushTapEntries = (app: ResolvedApp): string =>
  app.pushNotifications
    ? [
        '<intent-filter>',
        '    <action android:name="dev.angularlynx.shell.PUSH_TAP" />',
        '    <category android:name="android.intent.category.DEFAULT" />',
        '</intent-filter>',
      ].join('\n')
    : '';

/**
 * res/values/google_services.xml: what Firebase starts itself with, read
 * from `google-services.json` (`file`, for messages) for the client whose
 * package is the app's id, as Google's google-services Gradle plugin writes
 * it. Written here rather than by the plugin, so the shell needs no Gradle
 * plugin, and a file for another package, or one that isn't the Firebase
 * console's, fails with a message that names it. `tools:keep` keeps the
 * values from the resource shrinker, as Firebase looks them up by name.
 */
export const googleServicesXml = (
  json: string,
  file: string,
  appId: string,
): string => {
  const invalid = (why: string) =>
    new NativeConfigError(
      `${file} isn't a google-services.json the Firebase console gives: ${why}. Download it again from the Android app's settings in the Firebase project.`,
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw invalid("it isn't JSON");
  }
  const project = (parsed as { project_info?: Record<string, unknown> })
    ?.project_info;
  const clients = (parsed as { client?: unknown })?.client;
  if (typeof project !== 'object' || project === null) {
    throw invalid('it has no project_info');
  }
  if (!Array.isArray(clients)) throw invalid('it has no client list');
  type Client = {
    client_info?: {
      mobilesdk_app_id?: unknown;
      android_client_info?: { package_name?: unknown };
    };
    api_key?: { current_key?: unknown }[];
  };
  const client = (clients as Client[]).find(
    (entry) => entry?.client_info?.android_client_info?.package_name === appId,
  );
  if (!client) {
    const packages = (clients as Client[])
      .map((entry) => entry?.client_info?.android_client_info?.package_name)
      .filter((name): name is string => typeof name === 'string');
    throw new NativeConfigError(
      `${file} has no Android app with the package name ${appId}, angular.json's appId${packages.length > 0 ? ` (it has ${packages.join(', ')})` : ''}. Add an Android app with that package name to the Firebase project, and download its google-services.json.`,
    );
  }
  // Each resource Firebase reads, with the key the file holds it under.
  const required: [resource: string, key: string, value: unknown][] = [
    ['google_app_id', 'mobilesdk_app_id', client.client_info?.mobilesdk_app_id],
    ['gcm_defaultSenderId', 'project_number', project['project_number']],
    ['google_api_key', 'api_key', client.api_key?.[0]?.current_key],
    ['project_id', 'project_id', project['project_id']],
  ];
  const values: [string, string][] = [];
  for (const [resource, key, value] of required) {
    if (typeof value !== 'string' || !value) {
      throw invalid(`it has no ${key}`);
    }
    values.push([resource, value]);
  }
  const bucket = project['storage_bucket'];
  if (typeof bucket === 'string' && bucket) {
    values.push(['google_storage_bucket', bucket]);
  }
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    // Without the file's name, which may hold `--`, which ends an XML
    // comment, and escapeXml() leaves alone.
    '<!-- Written by @blotch/angular-lynx-native from pushNotifications.android.googleServicesFile in angular.json. -->',
    `<resources xmlns:tools="http://schemas.android.com/tools" tools:keep="${values.map(([name]) => `@string/${name}`).join(',')}">`,
    ...values.map(
      ([name, value]) =>
        `    <string name="${name}" translatable="false">${stringResource(value)}</string>`,
    ),
    '</resources>',
    '',
  ].join('\n');
};

/**
 * res/values/notification_channels.xml: angular.json's
 * `notifications.channels`, for Notifications.kt, as four lists of the same
 * length, an empty description for a channel without one, each escaped
 * as a string resource.
 */
export const notificationChannelsXml = (
  channels: readonly ResolvedNotificationChannel[],
): string => {
  const list = (name: string, values: readonly string[]) => [
    `    <string-array name="angular_lynx_notification_channel_${name}" translatable="false">`,
    ...values.map((value) => `        <item>${stringResource(value)}</item>`),
    '    </string-array>',
  ];
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!-- Written by @blotch/angular-lynx-native from notifications.channels in angular.json. -->',
    '<resources>',
    ...list(
      'ids',
      channels.map((channel) => channel.id),
    ),
    ...list(
      'names',
      channels.map((channel) => channel.name),
    ),
    ...list(
      'levels',
      channels.map((channel) => channel.importance),
    ),
    ...list(
      'descriptions',
      channels.map((channel) => channel.description ?? ''),
    ),
    '</resources>',
    '',
  ].join('\n');
};

/**
 * res/values/google_sign_in.xml: the web OAuth client GoogleSignInModule
 * asks for an ID token for.
 */
export const googleSignInStringsXml = (webClientId: string): string =>
  [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!-- Written by @blotch/angular-lynx-native from googleSignIn in angular.json. -->',
    '<resources>',
    `    <string name="google_sign_in_web_client_id" translatable="false">${escapeXml(webClientId)}</string>`,
    '</resources>',
    '',
  ].join('\n');

/** {@link PAY_CONFIG}: what PayRequests.kt fills Google Pay's requests with. */
export const payConfigJson = (
  { merchantName, country, networks }: ResolvedPay,
  { environment, tokenization }: NonNullable<ResolvedPay['android']>,
): string =>
  `${JSON.stringify(
    { environment, merchantName, country, networks, tokenization },
    null,
    2,
  )}\n`;

/**
 * angular.json's `games`: the game's project ID, which Google's library reads
 * as the app starts. Through a string resource, as Google's guide has it:
 * Android can read digits written in the manifest itself as a number, and one
 * this long would lose its last digits.
 */
export const gamesEntries = (app: ResolvedApp): string =>
  app.games
    ? [
        '<meta-data',
        '    android:name="com.google.android.gms.games.APP_ID"',
        '    android:value="@string/game_services_project_id" />',
      ].join('\n')
    : '';

/** res/values/games.xml: the project ID {@link gamesEntries} names. */
export const gamesXml = (projectId: string): string =>
  [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!-- Written by @blotch/angular-lynx-native from games in angular.json. -->',
    '<resources>',
    `    <string name="game_services_project_id" translatable="false">${projectId}</string>`,
    '</resources>',
    '',
  ].join('\n');

/**
 * res/raw/angular_lynx_games.json: the app's names for its achievements and
 * leaderboards, with the IDs they have in Play Console. JSON rather than a
 * string resource, whose quotes, `@` and `?` Android gives a meaning.
 */
export const gamesJson = ({
  achievements,
  leaderboards,
}: PlatformGames): string =>
  `${JSON.stringify({ achievements, leaderboards }, undefined, 2)}\n`;

/** res/values/share_target.xml: the types the app takes, for ShareTargetModule. */
export const shareTargetStringsXml = (mimeTypes: readonly string[]): string =>
  [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!-- Written by @blotch/angular-lynx-native from shareTarget in angular.json. -->',
    '<resources>',
    '    <string-array name="angular_lynx_share_mime_types" translatable="false">',
    ...mimeTypes.map((type) => `        <item>${escapeXml(type)}</item>`),
    '    </string-array>',
    '</resources>',
    '',
  ].join('\n');

/** What an intent filter for links a browser can follow opens on. */
const VIEW_INTENT = [
  '    <action android:name="android.intent.action.VIEW" />',
  '    <category android:name="android.intent.category.DEFAULT" />',
  '    <category android:name="android.intent.category.BROWSABLE" />',
];

/**
 * The services an app that plays media offers to others, such as a car or a
 * watch: Android's own, and the two of AndroidX Media3.
 */
const MEDIA_SERVICES = [
  'android.media.browse.MediaBrowserService',
  'androidx.media3.session.MediaSessionService',
  'androidx.media3.session.MediaLibraryService',
] as const;

/**
 * The apps LinkingModule's canOpenURL can see from Android 11: those that
 * open a URL with one of the schemes. resolveActivity() finds no other app,
 * though startActivity() still opens one. An app that reads from Health
 * Connect sees its app too, which its client library looks for on Android 9
 * to 13. With `permissions.health`, it also sees the apps with a screen for
 * Health Connect, which is every app that writes to it: HealthModule names
 * the one that recorded a night or a workout, and Android gives the name of
 * only an app this one can see. With `permissions.nowPlaying`, it sees the
 * apps that play media, so LynxNowPlaying can name the one that's playing.
 */
export const queriesEntries = (app: ResolvedApp): string =>
  [
    '<queries>',
    ...app.canOpenURLSchemes.flatMap((scheme) => [
      '    <intent>',
      '        <action android:name="android.intent.action.VIEW" />',
      `        <data android:scheme="${escapeXml(scheme)}" />`,
      '    </intent>',
    ]),
    ...(healthConnectReasons(app).length > 0
      ? [`    <package android:name="${HEALTH_CONNECT_PACKAGE}" />`]
      : []),
    ...(app.healthConnectPermissions.length > 0
      ? [
          '    <intent>',
          '        <action android:name="androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE" />',
          '    </intent>',
          '    <intent>',
          '        <action android:name="android.intent.action.VIEW_PERMISSION_USAGE" />',
          '        <category android:name="android.intent.category.HEALTH_PERMISSIONS" />',
          '    </intent>',
        ]
      : []),
    ...(app.permissions.nowPlaying
      ? MEDIA_SERVICES.flatMap((action) => [
          '    <intent>',
          `        <action android:name="${action}" />`,
          '    </intent>',
        ])
      : []),
    '</queries>',
  ].join('\n');

/**
 * The string resource holding a shortcut's label.
 */
const shortcutLabel = (id: string) => `shortcut_${shortcutIdentifier(id)}`;

/**
 * res/xml/shortcuts.xml: angular.json's `shortcuts` as the app's static
 * shortcuts, the ones in the menu a long press on the app's icon opens.
 * They're there from the moment the app is installed, which the ones an app
 * adds while it runs aren't.
 *
 * Each starts ShortcutActivity with its ID and route, which hands them to
 * MainActivity (see ShortcutActivity.kt for why not directly). A shortcut's
 * intent names its activity in full, with the applicationId as the package,
 * since the manifest's placeholders don't reach other resources.
 */
export const shortcutsXml = (app: ResolvedApp): string =>
  [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!--',
    '  Written by @blotch/angular-lynx-native from the shortcuts in',
    "  angular.json's builder options on every build. Edits here are",
    '  overwritten; change angular.json instead (or eject).',
    '-->',
    '<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">',
    ...app.shortcuts.flatMap((shortcut) => [
      '    <shortcut',
      `        android:shortcutId="${escapeXml(shortcut.id)}"`,
      '        android:enabled="true"',
      // A shortcut without an icon gets an empty circle in the launcher's
      // menu, so each takes the app's.
      '        android:icon="@mipmap/ic_launcher"',
      `        android:shortcutShortLabel="@string/${shortcutLabel(shortcut.id)}">`,
      '        <intent',
      '            android:action="android.intent.action.VIEW"',
      `            android:targetPackage="${escapeXml(app.id)}"`,
      '            android:targetClass="dev.angularlynx.shell.ShortcutActivity">',
      `            <extra android:name="angularLynxShortcutId" android:value="${escapeXml(shortcut.id)}" />`,
      ...(shortcut.route === undefined
        ? []
        : [
            `            <extra android:name="angularLynxShortcutRoute" android:value="${escapeXml(shortcut.route)}" />`,
          ]),
      '        </intent>',
      '    </shortcut>',
    ]),
    '</shortcuts>',
    '',
  ].join('\n');

/**
 * res/values/shortcuts.xml: each shortcut's title, which a shortcut can only
 * take from a string resource.
 */
export const shortcutStringsXml = (app: ResolvedApp): string =>
  [
    '<?xml version="1.0" encoding="utf-8"?>',
    "<!-- Written from angular.json's shortcuts (see xml/shortcuts.xml). -->",
    '<resources>',
    ...app.shortcuts.map(
      (shortcut) =>
        `    <string name="${shortcutLabel(shortcut.id)}" formatted="false">${stringResource(shortcut.title)}</string>`,
    ),
    '</resources>',
    '',
  ].join('\n');

/** The Android SDK, from the environment or the Android Studio default. */
export const findAndroidSdk = (
  env: NodeJS.ProcessEnv = process.env,
): string | undefined => {
  const candidates = [
    env['ANDROID_HOME'],
    env['ANDROID_SDK_ROOT'],
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library/Android/sdk')
      : process.platform === 'win32'
        ? path.join(env['LOCALAPPDATA'] ?? '', 'Android/Sdk')
        : path.join(os.homedir(), 'Android/Sdk'),
  ];
  return candidates.find(
    (candidate): candidate is string => !!candidate && existsSync(candidate),
  );
};
