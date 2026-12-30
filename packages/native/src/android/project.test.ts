import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TEMPLATES_DIR } from '../generate.ts';
import { type NativeAppOptions, resolveAppOptions } from '../options.ts';
import { encodePng } from '../png.ts';
import {
  ANDROID_BIOMETRICS_SOURCES,
  ANDROID_FILE_PICKER_SOURCES,
  ANDROID_BARCODE_SCANNER_SOURCE,
  ANDROID_CANVAS_SOURCES,
  ANDROID_STORE_REVIEW_SOURCE,
  ANDROID_SYNCED_STORAGE_SOURCES,
  ANDROID_PURCHASES_SOURCE,
  ANDROID_MAP_MARKED,
  ANDROID_MAP_SOURCES,
  ANDROID_GAMES_MARKED,
  ANDROID_GAMES_SOURCE,
  ANDROID_PURCHASES_MARKED,
  ANDROID_PAY_SOURCES,
  ANDROID_PAY_MARKED,
  PAY_CONFIG,
  ANDROID_WALLET_PASSES_MARKED,
  ANDROID_WALLET_PASSES_SOURCES,
  ANDROID_TAKES_TOUCHES_SOURCE,
  ANDROID_GOOGLE_SIGN_IN_SOURCE,
  ANDROID_GOOGLE_SIGN_IN_MARKED,
  ANDROID_GOOGLE_ACCESS_MARKED,
  ANDROID_GOOGLE_ACCESS_SOURCES,
  ANDROID_GOOGLE_TASKS_SOURCES,
  googleSignInStringsXml,
  ANDROID_CALENDAR_SOURCE,
  ANDROID_SHARE_TARGET_SOURCE,
  ANDROID_TRACKING_SOURCE,
  ANDROID_NFC_SOURCE,
  ANDROID_NOW_PLAYING_SOURCES,
  ANDROID_IMAGE_PICKER_CAMERA_MARKED,
  ANDROID_AUDIO_RECORDER_SOURCE,
  ANDROID_CONTACTS_SOURCE,
  ANDROID_WIFI_SOURCE,
  ANDROID_GEOLOCATION_SOURCE,
  ANDROID_AUDIO_PLAYBACK_SERVICE_SOURCE,
  ANDROID_MOTION_SOURCE,
  ANDROID_PEDOMETER_SOURCE,
  ANDROID_STEP_HISTORY_SOURCE,
  ANDROID_HEALTH_CONNECT_SOURCES,
  ANDROID_HEALTH_SOURCES,
  ANDROID_CRYPTO_SOURCE,
  ANDROID_WEBSOCKET_SOURCE,
  ANDROID_WEBGL_SOURCES,
  ANDROID_NOTIFICATIONS_SOURCES,
  ANDROID_PUSH_MARKED,
  ANDROID_PUSH_SOURCE,
  androidGenerator,
  googleServicesXml,
  pushNotificationsEntries,
  biometricsStringsXml,
  ANDROID_PHOTO_ALBUMS_SOURCES,
  ANDROID_PHOTO_LIBRARY_SOURCES,
  deepLinkEntries,
  findAndroidSdk,
  permissionEntries,
  properties,
  queriesEntries,
  propertyValue,
  backgroundAudioEntries,
  backgroundLocationEntries,
  backgroundRefreshEntries,
  backgroundRecordingEntries,
  watchAppEntries,
  ANDROID_RECORDING_SERVICE_SOURCES,
  locationRegionEntries,
  notificationChannelsXml,
  notificationsEntries,
  nowPlayingStringsXml,
  ANDROID_LOCATION_REGION_RECEIVER_SOURCE,
  ANDROID_BACKGROUND_REFRESH_SOURCE,
  ANDROID_BACKGROUND_PAGE_SOURCE,
  ANDROID_WATCH_APP_SOURCES,
  ANDROID_LOCATION_SERVICE_SOURCES,
  shareTargetEntries,
  shareTargetStringsXml,
  shortcutStringsXml,
  shortcutsXml,
  healthConnectStringsXml,
  usesPermissions,
  webCredentialsEntries,
  webCredentialsStringsXml,
} from './project.ts';

const app = (options = {}) =>
  resolveAppOptions(options, { projectName: 'my-app' });

/**
 * A google-services.json as the Firebase console gives it, for one Android
 * app with the package name `packageName`.
 */
const googleServicesJson = (packageName: string, app = 'abc') =>
  JSON.stringify({
    project_info: {
      project_number: '42',
      project_id: 'chat-app',
      storage_bucket: 'chat-app.appspot.com',
    },
    client: [
      {
        client_info: {
          mobilesdk_app_id: `1:42:android:${app}`,
          android_client_info: { package_name: packageName },
        },
        oauth_client: [],
        api_key: [{ current_key: 'AIza-key' }],
        services: { appinvite_service: { other_platform_oauth_client: [] } },
      },
    ],
    configuration_version: '1',
  });

describe('properties', () => {
  it('writes the identity build.gradle.kts reads', () => {
    expect(
      properties(
        app({
          appId: 'com.example.app',
          version: '1.2.0',
          buildNumber: 42,
          appName: 'My App',
          orientation: 'landscape',
        }),
      ),
    ).toContain(
      [
        'applicationId=com.example.app',
        'versionName=1.2.0',
        'versionCode=42',
        'appName=My App',
        'screenOrientation=sensorLandscape',
        'edgeToEdge=true',
        'textScaling=true',
        'maxTextScale=0',
        'webSocketCookies=true',
      ].join('\n'),
    );
  });

  it('tells the shell to keep the page inside the safe area', () => {
    expect(properties(app({ edgeToEdge: false }))).toContain(
      'edgeToEdge=false',
    );
  });

  it("tells the shell the text scale's cap, or that it's off", () => {
    expect(properties(app({ textScaling: { max: 1.6 } }))).toContain(
      'textScaling=true\nmaxTextScale=1.6',
    );
    expect(properties(app({ textScaling: false }))).toContain(
      'textScaling=false\nmaxTextScale=0',
    );
  });

  // Read by WebSocketModule, which sends and stores the app's cookies with
  // a handshake unless it's false, as on iOS.
  it("tells the socket module to leave the app's cookies out with webSocketCookies false", () => {
    expect(properties(app({ webSocketCookies: false }))).toContain(
      'webSocketCookies=false',
    );
  });

  it('escapes what Properties.load would misread', () => {
    expect(propertyValue('Café 日記 \\ a\nb')).toBe(
      'Caf\\u00e9 \\u65e5\\u8a18 \\\\ a\\nb',
    );
  });
});

describe('permissionEntries', () => {
  it('declares each permission once, and its hardware as optional', () => {
    expect(
      permissionEntries(app({ permissions: { camera: 'x', location: 'y' } })),
    ).toBe(
      [
        '<uses-permission android:name="android.permission.CAMERA" />',
        '<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />',
        '<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />',
        '<uses-feature android:name="android.hardware.camera" android:required="false" />',
        '<uses-feature android:name="android.hardware.location" android:required="false" />',
      ].join('\n'),
    );
    expect(permissionEntries(app())).toBe('');
  });

  it('declares AD_ID for tracking', () => {
    expect(
      permissionEntries(app({ permissions: { tracking: 'Shows you ads' } })),
    ).toBe(
      '<uses-permission android:name="com.google.android.gms.permission.AD_ID" />',
    );
  });

  // Google Play still offers the app to a phone without NFC, where LynxNfc
  // says unsupported.
  it('declares NFC, and the NFC feature as not required, for nfc', () => {
    expect(
      permissionEntries(app({ permissions: { nfc: 'Reads cards' } })),
    ).toBe(
      [
        '<uses-permission android:name="android.permission.NFC" />',
        '<uses-feature android:name="android.hardware.nfc" android:required="false" />',
      ].join('\n'),
    );
  });

  // Google Play still offers the app to a phone without a step counter,
  // where LynxMotion.steps() errors unavailable.
  it('declares ACTIVITY_RECOGNITION, and the step counter as not required, for motion', () => {
    expect(
      permissionEntries(
        app({ motion: true, permissions: { motion: 'Counts your steps' } }),
      ),
    ).toBe(
      [
        '<uses-permission android:name="android.permission.ACTIVITY_RECOGNITION" />',
        '<uses-feature android:name="android.hardware.sensor.stepcounter" android:required="false" />',
      ].join('\n'),
    );
  });

  it('declares USE_BIOMETRIC for biometrics', () => {
    expect(
      permissionEntries(app({ permissions: { biometrics: 'Unlock' } })),
    ).toBe(
      '<uses-permission android:name="android.permission.USE_BIOMETRIC" />',
    );
  });

  it('declares Bluetooth with the permissions each Android version asks for, and the hardware they imply as optional', () => {
    expect(permissionEntries(app({ permissions: { bluetooth: 'x' } }))).toBe(
      [
        '<uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />',
        '<uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />',
        '<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" android:maxSdkVersion="30" />',
        '<uses-permission android:name="android.permission.BLUETOOTH_SCAN" android:usesPermissionFlags="neverForLocation" tools:targetApi="s" />',
        '<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />',
        '<uses-feature android:name="android.hardware.bluetooth_le" android:required="false" />',
        '<uses-feature android:name="android.hardware.bluetooth" android:required="false" />',
        '<uses-feature android:name="android.hardware.location" android:required="false" />',
      ].join('\n'),
    );
  });

  it('requires the hardware of a permission set required, all of it, and no other', () => {
    const entries = permissionEntries(
      app({
        permissions: {
          bluetooth: { reason: 'x', required: true },
          camera: 'y',
        },
      }),
    );
    for (const feature of ['bluetooth_le', 'bluetooth', 'location']) {
      expect(entries).toContain(
        `<uses-feature android:name="android.hardware.${feature}" android:required="true" />`,
      );
    }
    expect(entries).toContain(
      '<uses-feature android:name="android.hardware.camera" android:required="false" />',
    );
  });

  it('requires hardware two permissions share when either requires it', () => {
    for (const permissions of [
      { bluetooth: { reason: 'x', required: true }, location: 'y' },
      { bluetooth: 'x', location: { reason: 'y', required: true } },
    ]) {
      const entries = permissionEntries(app({ permissions }));
      expect(entries).toContain(
        '<uses-feature android:name="android.hardware.location" android:required="true" />',
      );
      expect(entries.match(/"android\.hardware\.location"/g)).toHaveLength(1);
    }
  });

  it("keeps location on every Android version for an app that asks for it besides Bluetooth's", () => {
    for (const permissions of [
      { bluetooth: 'x', location: 'y' },
      { location: 'y', bluetooth: 'x' },
    ]) {
      const entries = permissionEntries(app({ permissions }));
      expect(entries).toContain(
        '<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />',
      );
      expect(entries.match(/ACCESS_FINE_LOCATION/g)).toHaveLength(1);
      expect(entries.match(/"android\.hardware\.location"/g)).toHaveLength(1);
    }
  });
});

describe('usesPermissions', () => {
  it('keeps an attribute only when every declaration of the name has it', () => {
    expect(
      usesPermissions([
        { name: 'a', maxSdkVersion: 28 },
        { name: 'b', usesPermissionFlags: 'x|y' },
        { name: 'a', maxSdkVersion: 30 },
        { name: 'b', usesPermissionFlags: 'y|z' },
        { name: 'c', maxSdkVersion: 30, usesPermissionFlags: 'x' },
        'c',
        { name: 'd', usesPermissionFlags: 'x' },
        { name: 'd', usesPermissionFlags: 'y' },
      ]),
    ).toEqual([
      '<uses-permission android:name="a" android:maxSdkVersion="30" />',
      '<uses-permission android:name="b" android:usesPermissionFlags="y" tools:targetApi="s" />',
      '<uses-permission android:name="c" />',
      '<uses-permission android:name="d" />',
    ]);
  });

  it('escapes names and flags', () => {
    expect(
      usesPermissions([{ name: 'a"b', usesPermissionFlags: '<x>' }]),
    ).toEqual([
      '<uses-permission android:name="a&quot;b" android:usesPermissionFlags="&lt;x&gt;" tools:targetApi="s" />',
    ]);
  });
});

describe('permissionEntries and the photo library', () => {
  it('declares nothing for the reason to read photos alone', () => {
    // Google Play reviews an app that declares READ_MEDIA_IMAGES, so an app
    // that reads the photos only on iOS never does.
    for (const photos of [
      'x',
      { reason: 'x' },
      { reason: 'x', android: false },
    ]) {
      expect(permissionEntries(app({ permissions: { photos } }))).toBe('');
    }
  });

  it("declares each Android version's photo permission with photos.android, and never the videos' or where a photo was taken", () => {
    const entries = permissionEntries(
      app({ permissions: { photos: { reason: 'x', android: true } } }),
    );

    expect(entries).toBe(
      [
        '<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />',
        '<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />',
        '<uses-permission android:name="android.permission.READ_MEDIA_VISUAL_USER_SELECTED" />',
      ].join('\n'),
    );
  });

  it('keeps the storage permission up to Android 12 in an app that saves photos too', () => {
    const entries = permissionEntries(
      app({
        permissions: {
          savePhotos: 'y',
          photos: { reason: 'x', android: true },
        },
      }),
    );

    expect(entries).toContain(
      '<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />',
    );
    expect(entries.match(/READ_EXTERNAL_STORAGE/g)).toHaveLength(1);
  });

  it('declares the storage permissions for savePhotos, up to Android 9 only', () => {
    // Android 7 to 9 need them to add to MediaStore (issue #968): WRITE, and
    // READ, without which Android 8 and 9 don't mount storage writable; from
    // Android 10 an app adds its own media without either.
    expect(
      permissionEntries(app({ permissions: { photos: 'x', savePhotos: 'y' } })),
    ).toBe(
      [
        '<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="28" />',
        '<uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" />',
      ].join('\n'),
    );
  });
});

describe('androidGenerator and the photo library', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-android-'));
    cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const shell = path.join('app/src/main/java/dev/angularlynx/shell');
  const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');

  it('keeps the module and its registration for an app with savePhotos', () => {
    const withSave = app({ permissions: { savePhotos: 'Save your edits' } });
    androidGenerator.configure(dir, withSave, dir);
    androidGenerator.leaveOut(
      dir,
      { canvas: true, webgl: true, secureRandom: true, webSocket: true },
      withSave,
    );
    for (const file of ANDROID_PHOTO_LIBRARY_SOURCES) {
      expect(existsSync(path.join(dir, shell, file))).toBe(true);
    }
    expect(read(`${shell}/MainActivity.kt`)).toContain(
      'registerModule(PhotoLibraryModule.NAME, PhotoLibraryModule::class.java, permissionHost)',
    );
  });

  it('takes them out of an app without savePhotos', () => {
    androidGenerator.configure(dir, app(), dir);
    androidGenerator.leaveOut(
      dir,
      { canvas: true, webgl: true, secureRandom: true, webSocket: true },
      app(),
    );
    for (const file of ANDROID_PHOTO_LIBRARY_SOURCES) {
      expect(existsSync(path.join(dir, shell, file))).toBe(false);
    }
    const activity = read(`${shell}/MainActivity.kt`);
    expect(activity).not.toContain('angular-lynx:photo-library');
    expect(activity).toContain('registerModule(ShareModule.NAME');
    for (const file of readdirSync(path.join(dir, shell))) {
      const source = read(path.join(shell, file))
        .replace(/\/\/.*$/gm, '')
        .replace(/\/\*[\s\S]*?\*\//g, '');
      expect(source, file).not.toMatch(/\bPhotoLibraryModule\b/);
    }
  });
});

describe('biometricsStringsXml', () => {
  it('holds the reason as a string resource', () => {
    expect(biometricsStringsXml("Unlock Dad's notes & more")).toContain(
      '<string name="angular_lynx_biometrics_reason" formatted="false">Unlock Dad\\\'s notes &amp; more</string>',
    );
  });
});

describe('healthConnectStringsXml', () => {
  it("keeps a reason's percent signs out of the resource compiler's format checks", () => {
    // The resource compiler fails a formatted <string> with two non-positional % in it.
    expect(
      healthConnectStringsXml(['Shows 50% of your goal and 100% of yesterday']),
    ).toContain(
      '<string name="angular_lynx_health_connect_reason" formatted="false">Shows 50% of your goal and 100% of yesterday</string>',
    );
  });

  it('gives each reason a paragraph of its own', () => {
    expect(
      healthConnectStringsXml(["Shows last night's sleep", 'Shows your steps']),
    ).toContain(">Shows last night\\'s sleep\\n\\nShows your steps</string>");
  });
});

describe('androidGenerator and biometrics', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-android-'));
    cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const shell = path.join('app/src/main/java/dev/angularlynx/shell');
  const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
  const strings = 'app/src/main/res/values/biometrics.xml';

  it('keeps the module, AndroidX Biometric and its registration, with the reason', () => {
    const withBiometrics = app({
      permissions: { biometrics: 'Unlock your notes' },
    });
    androidGenerator.configure(dir, withBiometrics, dir);
    androidGenerator.leaveOut(
      dir,
      { canvas: true, webgl: true, secureRandom: true, webSocket: true },
      withBiometrics,
    );
    for (const file of ANDROID_BIOMETRICS_SOURCES) {
      expect(existsSync(path.join(dir, shell, file))).toBe(true);
    }
    expect(read(`${shell}/MainActivity.kt`)).toContain(
      'registerModule(BiometricsModule.NAME',
    );
    expect(read('app/build.gradle.kts')).toContain('androidx.biometric');
    expect(read(strings)).toContain('>Unlock your notes</string>');
    expect(read('app/src/main/AndroidManifest.xml')).toContain(
      'android.permission.USE_BIOMETRIC',
    );
  });

  it('takes them all out of an app without biometrics', () => {
    androidGenerator.configure(dir, app(), dir);
    androidGenerator.leaveOut(
      dir,
      { canvas: true, webgl: true, secureRandom: true, webSocket: true },
      app(),
    );
    for (const file of ANDROID_BIOMETRICS_SOURCES) {
      expect(existsSync(path.join(dir, shell, file))).toBe(false);
    }
    expect(existsSync(path.join(dir, strings))).toBe(false);
    const activity = read(`${shell}/MainActivity.kt`);
    expect(activity).not.toContain('angular-lynx:biometrics');
    expect(activity).not.toContain('registerModule(BiometricsModule');
    // The modules around them stay.
    expect(activity).toContain('registerModule(ShareModule.NAME');
    expect(read('app/build.gradle.kts')).not.toMatch(
      /androidx\.biometric|angular-lynx:biometrics/,
    );
    expect(read('app/build.gradle.kts')).toContain('androidx.exifinterface');
    // Nothing left names what went.
    for (const file of readdirSync(path.join(dir, shell))) {
      const source = read(path.join(shell, file))
        .replace(/\/\/.*$/gm, '')
        .replace(/\/\*[\s\S]*?\*\//g, '');
      expect(source, file).not.toMatch(
        /\bBiometricsModule\b|androidx\.biometric|angular_lynx_biometrics_reason/,
      );
    }
  });
});

describe('androidGenerator and the file picker', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-android-'));
    cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const shell = path.join('app/src/main/java/dev/angularlynx/shell');
  const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');

  it('keeps the module, its launcher and its registration in an app with filePicker', () => {
    const withFiles = app({ filePicker: true });
    androidGenerator.configure(dir, withFiles, dir);
    androidGenerator.leaveOut(
      dir,
      { canvas: true, webgl: true, secureRandom: true, webSocket: true },
      withFiles,
    );
    for (const file of ANDROID_FILE_PICKER_SOURCES) {
      expect(existsSync(path.join(dir, shell, file))).toBe(true);
    }
    const activity = read(`${shell}/MainActivity.kt`);
    expect(activity).toContain('registerModule(FilePickerModule.NAME');
    expect(activity).toContain('FilePickerModule.Host');
  });

  // Issue #1161: Android may recreate the activity while the document
  // picker or the save screen is open, as #1141 handles for the Photo Picker.
  it('keeps what a recreated activity gets from the picker or the save screen', () => {
    const withFiles = app({ filePicker: true });
    androidGenerator.configure(dir, withFiles, dir);
    androidGenerator.leaveOut(
      dir,
      { canvas: true, webgl: true, secureRandom: true, webSocket: true },
      withFiles,
    );
    const activity = read(`${shell}/MainActivity.kt`);
    const module = read(`${shell}/FilePickerModule.kt`);

    // One at a time, including one an activity Android has since recreated
    // opened, whose result would come to this launcher's callback.
    expect(activity).toContain(
      'if (documentRequest != null || lostDocumentRequest != null) return false',
    );
    // A save opens its screen from the worker once its bytes are copied, and
    // the activity may have ended by then: a destroyed one's launcher throws.
    expect(activity).toContain('if (isFinishing || isDestroyed) return false');
    // The request is kept in the saved state, and the result that reaches a
    // recreated activity goes to the module.
    expect(activity).toContain(
      '(documentRequest ?: lostDocumentRequest)?.save(outState)',
    );
    expect(activity).toContain(
      'FilePickerModule.keepLost(this, lost, result.resultCode, result.data)',
    );
    // Only a pick's recover() waits for the result: a save is written
    // without the runtime.
    expect(activity).toMatch(
      /lostDocumentRequest = FilePickerModule\.Request\.restore\(savedInstanceState\)\?\.also \{\s*if \(!it\.isSave\) FilePickerModule\.expectLost\(\)/,
    );
    expect(activity).toMatch(
      /if \(savedInstanceState == null\) FilePickerModule\.forgetLost\(\)/,
    );
    expect(activity).toContain(
      'FilePickerModule.deleteUnusedSaves(this, lostDocumentRequest?.saving)',
    );
    expect(activity).toMatch(
      /override fun onDestroy\(\) \{[\s\S]*?lostDocumentRequest\?\.let \{ FilePickerModule\.lostLeft\(it, isFinishing\) \}[\s\S]*?if \(isFinishing\) FilePickerModule\.forgetLost\(\)[\s\S]*?super\.onDestroy\(\)/,
    );

    expect(module).toContain('fun recover(');
    // Picked documents are kept as their URIs and read only for recover(),
    // so an app that never asks for them doesn't read them.
    const keepLost = /fun keepLost\([\s\S]*?\n {8}\}/.exec(module)?.[0];
    expect(keepLost).toContain('Picked(app, uris, request.maxBytes)');
    expect(keepLost).not.toMatch(/\bread\(/);
    // A lost save writes the bytes it kept in the cache where the person
    // chose, and lets the file go.
    expect(keepLost).toMatch(
      /writeSaved\(app, file, uri\)[\s}]*file\?\.delete\(\)/,
    );
    // The bytes are kept on the worker that writes them, through a file
    // renamed once it's whole, and the save screen opens only after that,
    // so a process Android ends while it's open has the copy.
    expect(module).toMatch(
      /val saving = savingFile\(mContext\)\s*worker\.execute \{\s*val kept = stash\(saving, bytes\)\s*start\(intent, Request\(isSave = true, saving = saving\.path\.takeIf \{ kept \}\)/,
    );
    expect(module).toMatch(
      /part\.writeBytes\(bytes\)\s*if \(part\.renameTo\(file\)\) return true/,
    );
    // A runtime that ends stops waiting, so the documents go to a live one,
    // and the check and the answer are one step its destroy() can't come
    // between, as in ImagePickerModule.
    expect(module).toMatch(
      /override fun destroy\(\) \{\s*synchronized\(this\) \{ destroyed = true \}[\s\S]*?lostWaiting\.removeAll \{ it\.owner === this \}[\s\S]*?super\.destroy\(\)/,
    );
    expect(module).toMatch(
      /fun answer\(answer: JavaOnlyMap\): Boolean =\s*synchronized\(owner\) \{/,
    );
    expect(module).toMatch(
      /fun settleLost\(found: Picked\?\) =\s*worker\.execute \{\s*lostExpected = false\s*replaceLost\(found\)\s*handOver\(\)/,
    );
    expect(module).toMatch(/const val LOST_FOR_MS = /);
    // Opening the picker or the save screen drops what an older request kept.
    expect(module).toMatch(/if \(opened\) \{\s*forgetLost\(\)/);
    const handOver = /private fun handOver\(\) \{[\s\S]*?\n {8}\}/.exec(
      module,
    )?.[0];
    expect(handOver).toContain(
      'val inTime = lostWaiting.filter { it.asked - found.at < LOST_FOR_MS }',
    );
    expect(handOver).toMatch(
      /val taker = inTime\.firstOrNull \{ it\.answer\(answer\) \}[\s\S]*?lostWaiting\.remove\(taker\)\s*replaceLost\(null\)[\s\S]*?lostWaiting\.forEach \{ it\.answer\(canceled\(\)\) \}/,
    );
    // A recreated activity that finishes before its save's result came lets
    // the bytes go; one Android recreates again keeps them for its successor.
    expect(module).toMatch(
      /fun lostLeft\(request: Request, finishing: Boolean\) \{\s*if \(finishing\) request\.saving\?\.let \{ path -> worker\.execute \{ File\(path\)\.delete\(\) \} \}\s*if \(!request\.isSave\) settleLost\(null\)/,
    );
  });

  it('takes them all out of an app without filePicker', () => {
    androidGenerator.configure(dir, app(), dir);
    androidGenerator.leaveOut(
      dir,
      { canvas: true, webgl: true, secureRandom: true, webSocket: true },
      app(),
    );
    for (const file of ANDROID_FILE_PICKER_SOURCES) {
      expect(existsSync(path.join(dir, shell, file))).toBe(false);
    }
    const activity = read(`${shell}/MainActivity.kt`);
    expect(activity).not.toContain('angular-lynx:file-picker');
    // The Photo Picker's launcher, beside it, stays.
    expect(activity).toContain('registerModule(ImagePickerModule.NAME');
    for (const file of readdirSync(path.join(dir, shell))) {
      const source = read(path.join(shell, file))
        .replace(/\/\/.*$/gm, '')
        .replace(/\/\*[\s\S]*?\*\//g, '');
      expect(source, file).not.toMatch(
        /\bFilePickerModule\b|filePickerHost|documentLauncher|documentRequest/,
      );
    }
  });
});

describe('deepLinkEntries', () => {
  it('writes one VIEW intent filter for all schemes', () => {
    expect(deepLinkEntries(app({ deepLinkSchemes: ['a', 'b'] }))).toBe(
      [
        '<intent-filter>',
        '    <action android:name="android.intent.action.VIEW" />',
        '    <category android:name="android.intent.category.DEFAULT" />',
        '    <category android:name="android.intent.category.BROWSABLE" />',
        '    <data android:scheme="a" />',
        '    <data android:scheme="b" />',
        '</intent-filter>',
      ].join('\n'),
    );
    expect(deepLinkEntries(app())).toBe('');
  });

  it('writes a verified https filter for the app link domains', () => {
    expect(
      deepLinkEntries(
        app({
          deepLinkSchemes: ['a'],
          appLinkDomains: ['example.com', '*.example.com'],
        }),
      ),
    ).toBe(
      [
        '<intent-filter>',
        '    <action android:name="android.intent.action.VIEW" />',
        '    <category android:name="android.intent.category.DEFAULT" />',
        '    <category android:name="android.intent.category.BROWSABLE" />',
        '    <data android:scheme="a" />',
        '</intent-filter>',
        '<intent-filter android:autoVerify="true">',
        '    <action android:name="android.intent.action.VIEW" />',
        '    <category android:name="android.intent.category.DEFAULT" />',
        '    <category android:name="android.intent.category.BROWSABLE" />',
        '    <data android:scheme="https" />',
        '    <data android:host="example.com" />',
        '    <data android:host="*.example.com" />',
        '</intent-filter>',
      ].join('\n'),
    );
    // Without schemes, the app links' filter alone.
    expect(
      deepLinkEntries(app({ appLinkDomains: ['example.com'] })).startsWith(
        '<intent-filter android:autoVerify="true">',
      ),
    ).toBe(true);
  });
});

describe('webCredentialsEntries', () => {
  it("points the manifest at the sites' statements", () => {
    expect(
      webCredentialsEntries(app({ webCredentialDomains: ['example.com'] })),
    ).toBe(
      '<meta-data android:name="asset_statements" android:resource="@string/asset_statements" />',
    );
  });

  it('adds nothing without web credential domains', () => {
    expect(webCredentialsEntries(app())).toBe('');
  });
});

describe('webCredentialsStringsXml', () => {
  // The statements themselves, not an include of each site's file: an
  // include would import whatever the site's file says, so the site could
  // change what the installed app asserts. Written here, the app names
  // exactly the hosts in angular.json.
  it('grants each site the sign-ins, quoted as a string resource', () => {
    const xml = webCredentialsStringsXml([
      'example.com',
      'accounts.example.net',
    ]);
    expect(xml).toContain(
      '<string name="asset_statements" translatable="false">[{\\"relation\\":[\\"delegate_permission/common.get_login_creds\\"],\\"target\\":{\\"namespace\\":\\"web\\",\\"site\\":\\"https://example.com\\"}},',
    );
    expect(xml).not.toContain('include');
    // What Android reads once the resource compiler has taken the quoting
    // off: a Digital Asset Links statement list.
    const value = /translatable="false">(.*)<\/string>/.exec(xml)![1]!;
    expect(JSON.parse(value.replaceAll('\\"', '"'))).toEqual(
      ['https://example.com', 'https://accounts.example.net'].map((site) => ({
        relation: ['delegate_permission/common.get_login_creds'],
        target: { namespace: 'web', site },
      })),
    );
  });
});

describe('queriesEntries', () => {
  it('asks about the apps that open each scheme', () => {
    const entries = queriesEntries(app({ canOpenURLSchemes: ['whatsapp'] }));
    expect(entries.startsWith('<queries>\n')).toBe(true);
    expect(entries.endsWith('\n</queries>')).toBe(true);
    expect(entries).toContain(
      [
        '    <intent>',
        '        <action android:name="android.intent.action.VIEW" />',
        '        <data android:scheme="whatsapp" />',
        '    </intent>',
      ].join('\n'),
    );
    expect(entries.match(/<intent>/g)).toHaveLength(6);
  });
});

describe('shortcutsXml', () => {
  const shortcuts = app({
    appId: 'com.example.app',
    shortcuts: [
      { id: 'refresh', title: 'Refresh' },
      {
        id: 'show-photos',
        title: 'Show "my" photos',
        route: '/photos?a=1&b=2',
      },
    ],
  });

  it('points each shortcut at the trampoline activity, with its ID and route', () => {
    expect(shortcutsXml(shortcuts)).toContain(
      [
        '    <shortcut',
        '        android:shortcutId="refresh"',
        '        android:enabled="true"',
        '        android:icon="@mipmap/ic_launcher"',
        '        android:shortcutShortLabel="@string/shortcut_refresh">',
        '        <intent',
        '            android:action="android.intent.action.VIEW"',
        '            android:targetPackage="com.example.app"',
        '            android:targetClass="dev.angularlynx.shell.ShortcutActivity">',
        '            <extra android:name="angularLynxShortcutId" android:value="refresh" />',
        '        </intent>',
        '    </shortcut>',
      ].join('\n'),
    );
    expect(shortcutsXml(shortcuts)).toContain(
      [
        // A hyphen can't be in a resource's name.
        '        android:shortcutShortLabel="@string/shortcut_show_photos">',
        '        <intent',
        '            android:action="android.intent.action.VIEW"',
        '            android:targetPackage="com.example.app"',
        '            android:targetClass="dev.angularlynx.shell.ShortcutActivity">',
        '            <extra android:name="angularLynxShortcutId" android:value="show-photos" />',
        '            <extra android:name="angularLynxShortcutRoute" android:value="/photos?a=1&amp;b=2" />',
      ].join('\n'),
    );
  });

  it('keeps each title in a string resource, which is all a shortcut takes', () => {
    expect(shortcutStringsXml(shortcuts)).toContain(
      [
        '<resources>',
        '    <string name="shortcut_refresh" formatted="false">Refresh</string>',
        '    <string name="shortcut_show_photos" formatted="false">Show \\"my\\" photos</string>',
        '</resources>',
      ].join('\n'),
    );
  });
});

describe('androidGenerator', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-android-'));
    cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('fills the real template', () => {
    androidGenerator.configure(
      dir,
      app({ permissions: { camera: 'x' }, deepLinkSchemes: ['myapp'] }),
      dir,
    );
    const manifest = readFileSync(
      path.join(dir, 'app/src/main/AndroidManifest.xml'),
      'utf8',
    );
    expect(manifest).toContain('android.permission.CAMERA');
    expect(manifest).toContain('<data android:scheme="myapp" />');
    // <queries> belongs to <manifest>, not to <application>.
    expect(manifest.indexOf('<queries>')).toBeLessThan(
      manifest.indexOf('<application'),
    );
    expect(manifest).toContain('<data android:scheme="mailto" />');
    expect(statSync(path.join(dir, 'gradlew')).mode & 0o111).not.toBe(0);
    expect(androidGenerator.bundleDir(dir)).toBe(
      path.join(dir, 'app/src/main/assets'),
    );
  });

  it("leaves the shell's unit tests and their libraries out of every app's project", () => {
    const tests = path.join(dir, 'app/src/test');
    const gradle = path.join(dir, 'app/build.gradle.kts');
    const features = {
      canvas: true,
      webgl: true,
      secureRandom: true,
      webSocket: true,
    };
    expect(existsSync(tests)).toBe(true);
    expect(readFileSync(gradle, 'utf8')).toContain('testImplementation(');

    androidGenerator.configure(dir, app(), dir);
    androidGenerator.leaveOut(dir, features, app());

    expect(existsSync(tests)).toBe(false);
    const kept = readFileSync(gradle, 'utf8');
    expect(kept).not.toContain('testImplementation(');
    expect(kept).not.toContain('angular-lynx:unit-tests');

    // The published template, which has no tests to take out.
    rmSync(dir, { recursive: true, force: true });
    cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
    rmSync(tests, { recursive: true });
    androidGenerator.configure(dir, app(), dir);
    androidGenerator.leaveOut(dir, features, app());
    expect(readFileSync(gradle, 'utf8')).not.toContain('testImplementation(');
  });

  it("declares Bluetooth's permissions in a manifest that knows the tools namespace", () => {
    androidGenerator.configure(
      dir,
      app({ permissions: { bluetooth: 'x' } }),
      dir,
    );
    const manifest = readFileSync(
      path.join(dir, 'app/src/main/AndroidManifest.xml'),
      'utf8',
    );
    expect(manifest).toContain(
      'xmlns:tools="http://schemas.android.com/tools"',
    );
    expect(manifest).toContain('tools:targetApi="s"');
    expect(manifest).toContain('android.hardware.bluetooth_le');
  });

  it('keeps the Bluetooth module only in an app that asks for Bluetooth', () => {
    const module = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/BluetoothModule.kt',
    );
    writeFileSync(module, 'class BluetoothModule');
    androidGenerator.configure(
      dir,
      app({ permissions: { bluetooth: 'x' } }),
      dir,
    );
    expect(readFileSync(module, 'utf8')).toBe('class BluetoothModule');

    androidGenerator.configure(dir, app({ permissions: { camera: 'x' } }), dir);
    expect(existsSync(module)).toBe(false);
    // Nothing left to remove.
    expect(() => androidGenerator.configure(dir, app(), dir)).not.toThrow();
  });

  it('keeps the crypto module and its registration only in an app that calls getRandomValues', () => {
    const module = path.join(dir, ANDROID_CRYPTO_SOURCE);
    const activity = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
    );
    /**
     * Generates from a fresh copy of the template, as prepareProject does.
     */
    const generate = (secureRandom: boolean) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app();
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom, webSocket: true },
        resolved,
      );
    };

    generate(true);
    expect(existsSync(module)).toBe(true);
    expect(readFileSync(module, 'utf8')).toContain('SecureRandom()');
    expect(readFileSync(activity, 'utf8')).toContain(
      'registerModule(CryptoModule.NAME',
    );

    generate(false);
    expect(existsSync(module)).toBe(false);
    const kept = readFileSync(activity, 'utf8');
    expect(kept).not.toContain('CryptoModule');
    expect(kept).not.toContain('angular-lynx:secure-random');
    // The modules around it stay.
    expect(kept).toContain('registerModule(AssetsModule.NAME');
    expect(kept).toContain('setEnableMTSModule(true)');
  });

  it('keeps the socket module and its registration only in an app that names WebSocket', () => {
    const module = path.join(dir, ANDROID_WEBSOCKET_SOURCE);
    const activity = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
    );
    /**
     * Generates from a fresh copy of the template, as prepareProject does.
     */
    const generate = (webSocket: boolean) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app();
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket },
        resolved,
      );
    };

    generate(true);
    expect(existsSync(module)).toBe(true);
    const source = readFileSync(module, 'utf8');
    expect(source).toContain('const val NAME = "AngularLynxWebSocket"');
    expect(source).toContain('"angularLynxWebSocket"');
    expect(readFileSync(activity, 'utf8')).toContain(
      'registerModule(WebSocketModule.NAME',
    );

    generate(false);
    expect(existsSync(module)).toBe(false);
    const kept = readFileSync(activity, 'utf8');
    expect(kept).not.toContain('WebSocketModule');
    expect(kept).not.toContain('angular-lynx:websocket');
    // The modules around it stay.
    expect(kept).toContain('registerModule(CryptoModule.NAME');
    expect(kept).toContain('setEnableMTSModule(true)');
  });

  it("gives a socket 240 seconds to open from connect(), and cancels one that hasn't opened when the page goes", () => {
    // The emulator shows the timing (see #1511); this keeps the shape that
    // makes it hold. OkHttp's call timeout starts only once its dispatcher
    // runs the call, which a socket queued behind 64 open ones never reaches,
    // and before a socket opens OkHttp only queues a close(), so destroy()
    // must cancel it or it outlives the page against a silent server.
    const source = readFileSync(
      path.join(TEMPLATES_DIR, 'android', ANDROID_WEBSOCKET_SOURCE),
      'utf8',
    );
    expect(source).not.toContain('.callTimeout(');
    expect(source).toContain('private const val OPEN_WAIT_SECONDS = 240L');
    expect(source).toMatch(
      /fun connect\([\s\S]*deadlines\.postDelayed\(deadline, TimeUnit\.SECONDS\.toMillis\(OPEN_WAIT_SECONDS\)\)/,
    );
    const destroy = /override fun destroy\(\) \{[\s\S]*?\n {4}\}/.exec(
      source,
    )?.[0];
    expect(destroy).toContain('deadlines.removeCallbacksAndMessages(null)');
    expect(destroy).toContain(
      'if (it.opened) it.webSocket.close(GOING_AWAY, null) else it.webSocket.cancel()',
    );
  });

  it('keeps the background audio service, declared with its permissions, only in an app with backgroundAudio', () => {
    const service = path.join(dir, ANDROID_AUDIO_PLAYBACK_SERVICE_SOURCE);
    const manifestPath = path.join(dir, 'app/src/main/AndroidManifest.xml');
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ backgroundAudio: true });
    expect(existsSync(service)).toBe(true);
    const manifest = readFileSync(manifestPath, 'utf8');
    for (const permission of [
      'FOREGROUND_SERVICE',
      'FOREGROUND_SERVICE_MEDIA_PLAYBACK',
      'WAKE_LOCK',
    ]) {
      expect(manifest).toContain(
        `<uses-permission android:name="android.permission.${permission}" />`,
      );
    }
    // The service belongs to <application>, and the permissions to
    // <manifest>.
    expect(
      manifest.indexOf('android:name=".AudioPlaybackService"'),
    ).toBeGreaterThan(manifest.indexOf('<application'));
    expect(manifest.indexOf('FOREGROUND_SERVICE')).toBeLessThan(
      manifest.indexOf('<application'),
    );

    generate({});
    expect(existsSync(service)).toBe(false);
    const without = readFileSync(manifestPath, 'utf8');
    expect(without).not.toContain('android:name=".AudioPlaybackService"');
    expect(without).not.toContain('FOREGROUND_SERVICE');
    expect(without).not.toContain('WAKE_LOCK');
    // The player itself is in every app.
    expect(
      readFileSync(
        path.join(
          dir,
          'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
        ),
        'utf8',
      ),
    ).toContain('registerModule(AudioPlayerModule.NAME');
  });

  it('keeps the motion module and its registration only in an app with motion', () => {
    const module = path.join(dir, ANDROID_MOTION_SOURCE);
    const activity = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
    );
    /**
     * Generates from a fresh copy of the template, as prepareProject does.
     */
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ motion: true });
    expect(existsSync(module)).toBe(true);
    expect(readFileSync(activity, 'utf8')).toContain(
      'registerModule(MotionModule.NAME',
    );

    generate({});
    expect(existsSync(module)).toBe(false);
    const kept = readFileSync(activity, 'utf8');
    expect(kept).not.toContain('MotionModule::class');
    expect(kept).not.toContain('angular-lynx:motion');
    // The canvas's marked lines are another feature's, kept with the canvas.
    expect(kept).toContain('// angular-lynx:canvas');
  });

  it('keeps the step counter and its registration only in an app with permissions.motion', () => {
    const module = path.join(dir, ANDROID_PEDOMETER_SOURCE);
    const activity = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
    );
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ motion: true, permissions: { motion: 'Counts your steps' } });
    expect(existsSync(module)).toBe(true);
    expect(readFileSync(activity, 'utf8')).toContain(
      'registerModule(PedometerModule.NAME, PedometerModule::class.java, permissionHost)',
    );

    // The sensors alone, which need no permission.
    generate({ motion: true });
    expect(existsSync(module)).toBe(false);
    const kept = readFileSync(activity, 'utf8');
    expect(kept).not.toContain('PedometerModule');
    expect(kept).not.toContain('angular-lynx:pedometer');
    expect(kept).toContain('registerModule(MotionModule.NAME');
  });

  describe('and Health Connect', () => {
    const activity = 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt';
    const buildFile = 'app/build.gradle.kts';
    const manifest = 'app/src/main/AndroidManifest.xml';
    const reasons = 'app/src/main/res/values/health_connect.xml';
    const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
    const has = (files: readonly string[]) =>
      files.map((file) => existsSync(path.join(dir, file)));
    const count = (text: string, part: string) => text.split(part).length - 1;

    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    /**
     * What an app that reads from Health Connect has once, whatever for.
     */
    const expectOneHealthConnect = () => {
      expect(has(ANDROID_HEALTH_CONNECT_SOURCES)).not.toContain(false);
      // The activity lends PermissionRequests Health Connect's screen, which
      // then shows it one request at a time with Android's prompt (the
      // shell's PermissionRequestsTest).
      expect(
        count(
          read(activity),
          'healthPrompt = { names -> healthPermissionPrompt.launch(names) }',
        ),
      ).toBe(1);
      expect(
        count(read(buildFile), 'androidx.health.connect:connect-client:'),
      ).toBe(1);
      const declared = read(manifest);
      for (const once of [
        '<uses-permission android:name="android.permission.health.READ_STEPS" />',
        '<uses-sdk tools:overrideLibrary="androidx.health.connect.client" />',
        '<package android:name="com.google.android.apps.healthdata" />',
        'android:name=".HealthConnectRationaleActivity"',
        'android:name=".HealthConnectPermissionUsage"',
      ]) {
        expect(count(declared, once), once).toBe(1);
      }
      expect(declared).toContain(
        '<action android:name="androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE" />',
      );
      expect(declared).toContain(
        '<category android:name="android.intent.category.HEALTH_PERMISSIONS" />',
      );
    };

    /**
     * An app that reads nothing from it has nothing of it.
     */
    const expectNoHealthConnect = () => {
      expect(has(ANDROID_HEALTH_CONNECT_SOURCES)).not.toContain(true);
      expect(has(ANDROID_HEALTH_SOURCES)).not.toContain(true);
      expect(has([ANDROID_STEP_HISTORY_SOURCE])).toEqual([false]);
      // The comments on the lines that are left may still name it.
      expect(read(activity)).not.toContain('healthPrompt');
      expect(read(activity)).not.toContain('HealthModule.NAME');
      expect(read(activity)).not.toMatch(/angular-lynx:health/);
      expect(read(buildFile)).not.toContain('androidx.health');
      expect(read(buildFile)).not.toMatch(/angular-lynx:health/);
      const declared = read(manifest);
      expect(declared).not.toContain('permission.health');
      expect(declared).not.toContain('uses-sdk tools');
      expect(declared).not.toContain('healthdata');
      expect(declared).not.toContain('ACTION_SHOW_PERMISSIONS_RATIONALE');
      expect(declared).not.toContain('.HealthConnectRationaleActivity"');
    };

    it('reads the step history only in an app with permissions.stepHistory', () => {
      generate({
        motion: true,
        permissions: {
          motion: 'Counts your steps',
          stepHistory: "Shows today's steps: https://example.com/privacy",
        },
      });
      expectOneHealthConnect();
      expect(has([ANDROID_STEP_HISTORY_SOURCE])).toEqual([true]);
      expect(read(reasons)).toContain(
        '<string name="angular_lynx_health_connect_reason" formatted="false">Shows today\\\'s steps: https://example.com/privacy</string>',
      );
      const pedometer = read(ANDROID_PEDOMETER_SOURCE);
      expect(pedometer).toContain('history.read(start, end, host)');
      expect(pedometer).not.toContain('The step counter keeps no history');
      expect(pedometer).not.toMatch(/^\s*\/\/ angular-lynx:no-step-history$/m);

      // LynxHealth has nothing in it, nor does it see the apps that write.
      expect(has(ANDROID_HEALTH_SOURCES)).not.toContain(true);
      expect(read(activity)).not.toContain('HealthModule.NAME');
      expect(read(activity)).not.toMatch(/\/\/ angular-lynx:health$/m);
      expect(count(read(manifest), 'ACTION_SHOW_PERMISSIONS_RATIONALE')).toBe(
        1,
      );
    });

    it('reads health data only in an app that names some in permissions.health', () => {
      generate({
        permissions: {
          health: {
            reason: "Shows last night's sleep",
            data: ['steps', 'sleep'],
          },
        },
      });
      expectOneHealthConnect();
      expect(has(ANDROID_HEALTH_SOURCES)).not.toContain(false);
      expect(read(activity)).toContain('registerModule(HealthModule.NAME');
      expect(read(reasons)).toContain(">Shows last night\\'s sleep</string>");
      const declared = read(manifest);
      expect(declared).toContain(
        '<uses-permission android:name="android.permission.health.READ_SLEEP" />',
      );
      // Only what it names.
      expect(count(declared, 'android.permission.health.')).toBe(2);
      // The apps that recorded it, whose names it gives.
      expect(count(declared, 'ACTION_SHOW_PERMISSIONS_RATIONALE')).toBe(2);

      // The step counter and its history are other options'.
      expect(has([ANDROID_STEP_HISTORY_SOURCE])).toEqual([false]);
      expect(has([ANDROID_PEDOMETER_SOURCE])).toEqual([false]);
      expect(read(activity)).not.toContain('PedometerModule');
    });

    it('shares one library, one screen and one permission between the two', () => {
      const permissions = {
        motion: 'Counts your steps',
        stepHistory: 'Shows your steps',
        health: { reason: 'Shows your sleep', data: ['steps', 'sleep'] },
      };
      generate({ motion: true, permissions });
      expectOneHealthConnect();
      expect(has(ANDROID_HEALTH_SOURCES)).not.toContain(false);
      expect(has([ANDROID_STEP_HISTORY_SOURCE])).toEqual([true]);
      expect(read(reasons)).toContain(
        '>Shows your sleep\\n\\nShows your steps</string>',
      );

      // The same words for both are said once.
      generate({
        motion: true,
        permissions: { ...permissions, stepHistory: 'Shows your sleep' },
      });
      expect(read(reasons)).toContain('>Shows your sleep</string>');
    });

    it.each([
      ['no permission for it', { motion: true }],
      [
        // Counting from now alone, which needs no Health Connect.
        'the step counter alone',
        { motion: true, permissions: { motion: 'Counts your steps' } },
      ],
      [
        'a reason to read health data and no data',
        { permissions: { health: 'Shows your sleep' } },
      ],
      [
        'only health data that Android lacks',
        {
          permissions: {
            health: { reason: 'Shows your rings', data: ['activityRings'] },
          },
        },
      ],
    ])('leaves it all out of an app with %s', (_, options) => {
      generate(options);
      expectNoHealthConnect();
    });

    it('answers that there is no step history in an app that only counts', () => {
      generate({ motion: true, permissions: { motion: 'Counts your steps' } });
      const counter = read(ANDROID_PEDOMETER_SOURCE);
      expect(counter).not.toContain('history.read');
      expect(counter).not.toContain('StepHistory(');
      expect(counter).toContain('The step counter keeps no history');
      expect(counter).not.toMatch(/^\s*\/\/ angular-lynx:step-history$/m);
      expect(read(activity)).toContain('registerModule(PedometerModule.NAME');
    });
  });

  it('keeps the now-playing module and its notification listener only in an app with permissions.nowPlaying', () => {
    const activity = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
    );
    const generate = (permissions: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app({ permissions });
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
      return readFileSync(
        path.join(dir, 'app/src/main/AndroidManifest.xml'),
        'utf8',
      );
    };

    const manifest = generate({ nowPlaying: "Shows what's on" });
    for (const file of ANDROID_NOW_PLAYING_SOURCES) {
      expect(existsSync(path.join(dir, file))).toBe(true);
    }
    expect(readFileSync(activity, 'utf8')).toContain(
      'registerModule(NowPlayingModule.NAME',
    );
    // The person reads the reason beside the switch in Settings.
    expect(manifest).toContain(
      'android:label="@string/angular_lynx_now_playing_reason"',
    );
    expect(
      readFileSync(
        path.join(dir, 'app/src/main/res/values/now_playing.xml'),
        'utf8',
      ),
    ).toBe(nowPlayingStringsXml("Shows what's on"));
    expect(nowPlayingStringsXml("Shows what's on")).toContain(
      `<string name="angular_lynx_now_playing_reason" formatted="false">Shows what\\'s on</string>`,
    );
    // Only the system may start the listener, and it gives it no kind of
    // notification.
    expect(manifest).toMatch(
      /android:name="\.NowPlayingListenerService"\s+android:exported="false"/,
    );
    expect(manifest).toContain(
      'android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE"',
    );
    expect(manifest).toMatch(
      /default_autobind_listenerservice"\s+android:value="false"/,
    );
    expect(manifest).toMatch(
      /disabled_filter_types"\s+android:value="conversations\|alerting\|ongoing\|silent"/,
    );
    // So the app can name the one that's playing.
    expect(manifest).toContain(
      '<action android:name="android.media.browse.MediaBrowserService" />',
    );

    // Notification access never comes with the Music app's permission, which
    // apps had before there was a listener.
    for (const permissions of [{}, { appleMusic: 'Shows your song' }]) {
      const plain = generate(permissions);
      for (const file of ANDROID_NOW_PLAYING_SOURCES) {
        expect(existsSync(path.join(dir, file))).toBe(false);
      }
      expect(readFileSync(activity, 'utf8')).not.toMatch(
        /NowPlaying|angular-lynx:now-playing/,
      );
      expect(plain).not.toContain('.NowPlayingListenerService"');
      expect(plain).not.toContain('BIND_NOTIFICATION_LISTENER_SERVICE');
      expect(plain).not.toContain('MediaBrowserService');
    }
  });

  it("keeps the barcode scanner's module and library only with the camera permission", () => {
    const module = path.join(dir, ANDROID_BARCODE_SCANNER_SOURCE);
    const buildFile = path.join(dir, 'app/build.gradle.kts');
    // In the template, so a renamed file can't stay in every app unnoticed.
    expect(existsSync(module)).toBe(true);
    androidGenerator.configure(dir, app({ permissions: { camera: 'x' } }), dir);
    expect(existsSync(module)).toBe(true);
    expect(readFileSync(buildFile, 'utf8')).toContain(
      'play-services-code-scanner',
    );

    androidGenerator.configure(dir, app(), dir);
    expect(existsSync(module)).toBe(false);
    const gradle = readFileSync(buildFile, 'utf8');
    expect(gradle).not.toContain('play-services-code-scanner');
    expect(gradle).not.toContain('angular-lynx:barcode-scanner');
    // Configuring the same copy again leaves it as it is.
    androidGenerator.configure(dir, app(), dir);
    expect(readFileSync(buildFile, 'utf8')).toBe(gradle);
    // MainActivity looks the module up by name, so it builds without it.
    const activity = readFileSync(
      path.join(dir, 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt'),
      'utf8',
    );
    expect(activity).toContain('"dev.angularlynx.shell.BarcodeScannerModule"');
    expect(activity).not.toContain('BarcodeScannerModule::class');
  });

  it('keeps the Google sign-in module, its registration, its client and Credential Manager only in an app with googleSignIn', () => {
    const module = path.join(dir, ANDROID_GOOGLE_SIGN_IN_SOURCE);
    const strings = path.join(
      dir,
      'app/src/main/res/values/google_sign_in.xml',
    );
    const activity = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
    );
    const gradle = path.join(dir, 'app/build.gradle.kts');
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    // Android reads only the web client: an app built for it alone needs no
    // iOS client.
    generate({
      googleSignIn: { webClientId: '1234-web.apps.googleusercontent.com' },
    });
    expect(existsSync(module)).toBe(true);
    expect(readFileSync(strings, 'utf8')).toBe(
      googleSignInStringsXml('1234-web.apps.googleusercontent.com'),
    );
    expect(readFileSync(strings, 'utf8')).toContain(
      '<string name="google_sign_in_web_client_id" translatable="false">1234-web.apps.googleusercontent.com</string>',
    );
    expect(readFileSync(activity, 'utf8')).toContain(
      'registerModule(GoogleSignInModule.NAME',
    );
    expect(readFileSync(gradle, 'utf8')).toContain(
      'androidx.credentials:credentials:',
    );
    expect(readFileSync(gradle, 'utf8')).toContain(
      'com.google.android.libraries.identity.googleid:googleid:',
    );

    generate({});
    expect(existsSync(module)).toBe(false);
    expect(existsSync(strings)).toBe(false);
    for (const file of ANDROID_GOOGLE_SIGN_IN_MARKED) {
      expect(readFileSync(path.join(dir, file), 'utf8')).not.toContain(
        'angular-lynx:google-sign-in',
      );
    }
    expect(readFileSync(activity, 'utf8')).not.toContain('GoogleSignInModule');
    expect(readFileSync(gradle, 'utf8')).not.toMatch(/credentials|googleid/);
  });

  describe('map', () => {
    const activity = 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt';
    const gradle = 'app/build.gradle.kts';
    const manifest = 'app/src/main/AndroidManifest.xml';
    const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    it("keeps the map element, its registration, Google's library and the key in an app with map", () => {
      generate({ map: { androidApiKey: 'AIza-key' } });
      for (const file of ANDROID_MAP_SOURCES) {
        expect(existsSync(path.join(dir, file)), file).toBe(true);
      }
      expect(read(activity)).toContain('registerModule(MapModule.NAME');
      expect(read(activity)).toContain('addBehavior(MapUI.behavior(');
      expect(read(gradle)).toContain(
        'com.google.android.gms:play-services-maps:',
      );
      // Gradle fills in the key, from the environment or these properties.
      expect(read(gradle)).toContain('gradleProperty("angularLynxMapApiKey")');
      expect(read(gradle)).toContain('appConfig.getProperty("mapApiKey")');
      expect(read(manifest)).toContain(
        '<meta-data android:name="com.google.android.geo.API_KEY" android:value="${mapApiKey}" />',
      );
      expect(read('angular-lynx.properties')).toContain(
        '\nmapApiKey=AIza-key\n',
      );
    });

    it("leaves a key that's in the environment out of the project", () => {
      generate({ map: { androidApiKeyEnv: 'MAPS_KEY' } });
      expect(read(manifest)).toContain('com.google.android.geo.API_KEY');
      expect(read('angular-lynx.properties')).not.toContain('mapApiKey');
    });

    it('leaves all of it out of an app without map', () => {
      generate({ permissions: { location: 'Shows shops near you' } });
      for (const file of ANDROID_MAP_SOURCES) {
        expect(existsSync(path.join(dir, file)), file).toBe(false);
      }
      for (const file of ANDROID_MAP_MARKED) {
        expect(read(file)).not.toContain('angular-lynx:map');
      }
      expect(read(activity)).not.toMatch(/\bMap(UI|Module)\b/);
      expect(read(gradle)).not.toMatch(/play-services-maps:|mapApiKey"\]/);
      expect(read(manifest)).not.toContain('geo.API_KEY');
      expect(read('angular-lynx.properties')).not.toContain('mapApiKey');
    });

    it("opens nothing of Google's own on a marker tap, as on iOS", () => {
      generate({ map: { androidApiKey: 'AIza-key' } });
      const kotlin = read(ANDROID_MAP_SOURCES[0]);
      const onMarkerTap =
        /setOnMarkerClickListener \{ marker ->\n([\s\S]*?)\n {8}\}/.exec(
          kotlin,
        )?.[1];
      expect(onMarkerTap).toContain('send("markertap"');
      // Any other answer has Google's map open its bubble with the title and
      // move the marker to the middle.
      expect(onMarkerTap).toMatch(/\n {12}true$/);
      expect(kotlin).not.toContain('showInfoWindow');
    });

    // MapOverlaysTest.kt checks that these get to Google's map from there. An
    // element that left them out would look like one whose key Google refused.
    it('hands the markers, the lines and the map to what draws them', () => {
      generate({ map: { androidApiKey: 'AIza-key' } });
      const kotlin = read(ANDROID_MAP_SOURCES[0]);
      expect(kotlin).toMatch(
        /@LynxProp\(name = "markers"\)\n.*\n\s+overlays\.setMarkers\(value\)/,
      );
      expect(kotlin).toMatch(
        /@LynxProp\(name = "lines"\)\n.*\n\s+overlays\.setLines\(value\)/,
      );
      const ready = /private fun ready\(([\s\S]*?)\n {4}\}/.exec(kotlin)?.[1];
      expect(ready).toMatch(/\n {8}overlays\.map = map\n {8}update\(\)\n/);
    });

    // As above, for MapMovesTest.kt and where the app sends the map.
    it('hands the camera, the methods, the map and its size to what moves it', () => {
      generate({ map: { androidApiKey: 'AIza-key' } });
      const kotlin = read(ANDROID_MAP_SOURCES[0]);
      const body = (name: string) =>
        new RegExp(`fun ${name}\\(([\\s\\S]*?)\\n {4}\\}`).exec(kotlin)?.[1];
      expect(body('setCamera')).toMatch(/\n {8}moves\.show\(next\)$/);
      for (const method of ['moveCamera', 'fitCoordinates']) {
        expect(body(method)).toMatch(
          new RegExp(`\\n {8}moves\\.${method}\\(params, callback\\)$`),
        );
      }
      expect(body('ready')).toMatch(
        /\n {8}moves\.map = map\n {8}runWaiting\(\)$/,
      );
      expect(body('runWaiting')).toContain('if (!moves.run()) return');
      // The map gets its size after Google hands it over, or before.
      expect(body('start')).toMatch(
        /addOnLayoutChangeListener \{.*-> runWaiting\(\) \}/,
      );
    });

    it('looks for the person only in an app with permissions.location', () => {
      const map = { androidApiKey: 'AIza-key' };
      generate({ map, permissions: { location: 'Shows shops near you' } });
      expect(read(ANDROID_MAP_SOURCES[0])).toContain('isMyLocationEnabled');
      generate({ map });
      expect(read(ANDROID_MAP_SOURCES[0])).not.toMatch(
        /isMyLocationEnabled|ACCESS_\w+_LOCATION|"show-location"|angular-lynx:/,
      );
      // Nor does the map bring a permission of its own.
      expect(read(manifest)).not.toContain('LOCATION"');
    });
  });

  it("keeps the payment module, its button, its settings and Google Pay's library only in an app with pay", () => {
    const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
    const activity = 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt';
    const manifest = 'app/src/main/AndroidManifest.xml';
    const files = [...ANDROID_PAY_SOURCES, PAY_CONFIG];
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    // Android reads only its own half: an app built for it alone needs no
    // Apple merchant ID.
    const tokenization = { gateway: 'example', gatewayMerchantId: 'shop-1' };
    generate({
      pay: {
        merchantName: "Salt & Son's",
        country: 'GB',
        android: { environment: 'test', tokenization },
      },
    });
    for (const file of files) {
      expect(existsSync(path.join(dir, file))).toBe(true);
    }
    expect(JSON.parse(read(PAY_CONFIG))).toEqual({
      environment: 'test',
      merchantName: "Salt & Son's",
      country: 'GB',
      networks: ['amex', 'mastercard', 'visa'],
      tokenization,
    });
    expect(read(activity)).toContain('registerModule(PayModule.NAME');
    expect(read(activity)).toContain('PayButtonUI.behavior()');
    expect(read('app/build.gradle.kts')).toContain('play-services-wallet:');
    expect(read(manifest)).toMatch(
      /<meta-data\s+android:name="com\.google\.android\.gms\.wallet\.api\.enabled"\s+android:value="true" \/>/,
    );

    generate({});
    for (const file of files) {
      expect(existsSync(path.join(dir, file))).toBe(false);
    }
    for (const file of ANDROID_PAY_MARKED) {
      expect(read(file)).not.toContain('angular-lynx:pay');
    }
    expect(read(activity)).not.toMatch(/Pay(Sheet|Module|ButtonUI)/);
    expect(read('app/build.gradle.kts')).not.toContain('play-services-wallet');
    expect(read(manifest)).not.toContain('wallet');
  });

  // A build doesn't show it: TalkBack and a keyboard press Google's button
  // whatever Lynx thinks, so one the app has turned off would still pay.
  it("sends the pay button's tap only where Lynx would", () => {
    expect(
      readFileSync(
        path.join(
          TEMPLATES_DIR,
          'android/app/src/main/java/dev/angularlynx/shell/PayButtonUI.kt',
        ),
        'utf8',
      ),
    ).toMatch(/fun sendTap\(\) \{\s+if \(!takesTouches\(\)\) return\n/);
  });

  // Without it an app with either button doesn't build, and an app with
  // neither has no use for it.
  it('keeps the check the pay and wallet buttons share in an app with either', () => {
    const pay = {
      country: 'GB',
      android: {
        environment: 'test',
        tokenization: { gateway: 'example', gatewayMerchantId: 'shop-1' },
      },
    };
    for (const [options, kept] of [
      [{}, false],
      [{ pay }, true],
      [{ walletPasses: true }, true],
      [{ pay, walletPasses: true }, true],
    ] as const) {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
      expect(
        existsSync(path.join(dir, ANDROID_TAKES_TOUCHES_SOURCE)),
        `with ${Object.keys(options).join(' and ') || 'neither'}`,
      ).toBe(kept);
    }
  });

  it('refuses to build for Android with pay but no Google Pay settings', () => {
    expect(() =>
      androidGenerator.configure(
        dir,
        app({
          pay: { country: 'GB', ios: { merchantId: 'merchant.com.example' } },
        }),
        dir,
      ),
    ).toThrow(
      /^pay needs android to build for Android: .* e\.g\. "android": \{ "environment": "test", "tokenization": \{/,
    );
  });

  it("keeps Google's authorization library and the code that asks for the reminders module and the synced storage, each of which only its option keeps", () => {
    const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
    const generate = (options: NativeAppOptions) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
      const activity = read(ANDROID_GOOGLE_ACCESS_MARKED[0]);
      const kept = (files: readonly string[]) =>
        files.map((file) => existsSync(path.join(dir, file)));
      return {
        reminders: [
          ...kept(ANDROID_GOOGLE_TASKS_SOURCES),
          activity.includes(
            'registerModule(RemindersModule.NAME, RemindersModule::class.java, googleConsent)',
          ),
        ],
        storage: [
          ...kept(ANDROID_SYNCED_STORAGE_SOURCES),
          activity.includes(
            'registerModule(SyncedStorageModule.NAME, SyncedStorageModule::class.java, googleConsent)',
          ),
        ],
        google: [
          ...kept(ANDROID_GOOGLE_ACCESS_SOURCES),
          activity.includes('googleConsent = GoogleConsent(this)'),
          read('app/build.gradle.kts').includes(
            'com.google.android.gms:play-services-auth:',
          ),
        ],
      };
    };
    const reason = 'Shows what is due today';
    const readsTasks = {
      permissions: { reminders: { reason, googleTasks: true } },
    };
    const all = (length: number, kept: boolean) =>
      Array.from({ length }, () => kept);

    for (const [options, reminders, storage] of [
      [readsTasks, true, false],
      [{ syncedStorage: true }, false, true],
      [{ ...readsTasks, syncedStorage: true }, true, true],
    ] as const) {
      expect(generate(options)).toEqual({
        reminders: all(3, reminders),
        storage: all(4, storage),
        google: all(4, true),
      });
      // Google asks the person itself, so Android has no permission to
      // declare.
      expect(read('app/src/main/AndroidManifest.xml')).not.toMatch(
        /REMINDERS|TASKS|DRIVE|GET_ACCOUNTS/,
      );
    }

    // The reason alone is what an app that only reads them on iOS has.
    for (const options of [
      { permissions: { reminders: reason } },
      { permissions: { reminders: { reason } } },
      { permissions: { reminders: { reason, googleTasks: false } } },
      { syncedStorage: false },
      {},
    ]) {
      expect(generate(options)).toEqual({
        reminders: all(3, false),
        storage: all(4, false),
        google: all(4, false),
      });
      for (const file of ANDROID_GOOGLE_ACCESS_MARKED) {
        expect(read(file)).not.toMatch(
          /google-tasks|google-access|synced-storage|GoogleConsent|RemindersModule|SyncedStorageModule|play-services-auth/,
        );
      }
    }
  });

  it("keeps the purchases module, its registration and Play's Billing Library only in an app with inAppPurchases", () => {
    const module = path.join(dir, ANDROID_PURCHASES_SOURCE);
    const activity = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
    );
    const gradle = path.join(dir, 'app/build.gradle.kts');
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ inAppPurchases: { storeKitConfig: 'src/Products.storekit' } });
    expect(existsSync(module)).toBe(true);
    expect(readFileSync(activity, 'utf8')).toContain(
      'registerModule(PurchasesModule.NAME',
    );
    expect(readFileSync(gradle, 'utf8')).toContain(
      'com.android.billingclient:billing:',
    );

    generate({});
    expect(existsSync(module)).toBe(false);
    for (const file of ANDROID_PURCHASES_MARKED) {
      expect(readFileSync(path.join(dir, file), 'utf8')).not.toContain(
        'angular-lynx:in-app-purchases',
      );
    }
    expect(readFileSync(activity, 'utf8')).not.toContain('PurchasesModule');
    // The library declares BILLING, which Play reads as selling through it.
    expect(readFileSync(gradle, 'utf8')).not.toContain('billingclient');
  });

  it("keeps the games module, its registration, its IDs and Google's games library only in an app with games", () => {
    const shown = (file: string) => readFileSync(path.join(dir, file), 'utf8');
    const activity = 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt';
    const manifest = 'app/src/main/AndroidManifest.xml';
    const values = 'app/src/main/res/values/games.xml';
    const ids = 'app/src/main/res/raw/angular_lynx_games.json';
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({
      games: {
        android: { projectId: '123456789012' },
        achievements: {
          'first-win': { ios: 'first_win', android: 'CgkI-1' },
          collector: { android: 'CgkI-2', steps: 50 },
        },
        leaderboards: { 'best-lap': { android: 'CgkI-3', score: 'time' } },
      },
    });
    expect(shown(ANDROID_GAMES_SOURCE)).toContain('class GamesModule');
    expect(shown(activity)).toContain('registerModule(GamesModule.NAME');
    expect(shown('app/build.gradle.kts')).toContain(
      'com.google.android.gms:play-services-games-v2:',
    );
    // A string resource: Android can read digits in the manifest as a number,
    // which loses the last ones of an ID this long.
    expect(shown(manifest)).toMatch(
      /android:name="com\.google\.android\.gms\.games\.APP_ID"\s+android:value="@string\/game_services_project_id"/,
    );
    expect(shown(values)).toContain(
      '<string name="game_services_project_id" translatable="false">123456789012</string>',
    );
    expect(JSON.parse(shown(ids))).toEqual({
      achievements: {
        'first-win': { id: 'CgkI-1' },
        collector: { id: 'CgkI-2', steps: 50 },
      },
      leaderboards: { 'best-lap': { id: 'CgkI-3', score: 'time' } },
    });

    generate({});
    for (const file of [ANDROID_GAMES_SOURCE, values, ids]) {
      expect(existsSync(path.join(dir, file)), file).toBe(false);
    }
    for (const file of ANDROID_GAMES_MARKED) {
      expect(shown(file)).not.toContain('angular-lynx:games');
    }
    expect(shown(activity)).not.toContain('GamesModule');
    // The library signs the person in by itself, whatever the app calls.
    expect(shown('app/build.gradle.kts')).not.toContain('play-services-games');
    expect(shown(manifest)).not.toContain('gms.games');
  });

  it("keeps the store review module, its registration and Play's review library only in an app with storeReview", () => {
    const module = path.join(dir, ANDROID_STORE_REVIEW_SOURCE);
    const activity = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
    );
    const gradle = path.join(dir, 'app/build.gradle.kts');
    /**
     * Generates from a fresh copy of the template, as prepareProject does.
     */
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ storeReview: true });
    expect(existsSync(module)).toBe(true);
    expect(readFileSync(activity, 'utf8')).toContain(
      'registerModule(StoreReviewModule.NAME',
    );
    expect(readFileSync(gradle, 'utf8')).toContain(
      'com.google.android.play:review:',
    );

    generate({});
    expect(existsSync(module)).toBe(false);
    const kept = readFileSync(activity, 'utf8');
    expect(kept).not.toContain('StoreReviewModule::class');
    expect(kept).not.toContain('angular-lynx:store-review');
    expect(readFileSync(gradle, 'utf8')).not.toContain(
      'com.google.android.play',
    );
    // The canvas's marked lines are another feature's, kept with the canvas.
    expect(kept).toContain('// angular-lynx:canvas');
  });

  it('keeps the tracking module, its registration and the advertising ID library only in an app with permissions.tracking', () => {
    const module = path.join(dir, ANDROID_TRACKING_SOURCE);
    const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
    const activity = 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt';
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ permissions: { tracking: 'Shows you ads' } });
    expect(existsSync(module)).toBe(true);
    expect(read(activity)).toContain('registerModule(TrackingModule.NAME');
    expect(read('app/build.gradle.kts')).toContain(
      'play-services-ads-identifier',
    );
    expect(read('app/src/main/AndroidManifest.xml')).toContain(
      'com.google.android.gms.permission.AD_ID',
    );

    generate({});
    expect(existsSync(module)).toBe(false);
    expect(read(activity)).not.toMatch(/TrackingModule|angular-lynx:tracking/);
    expect(read(activity)).toContain('// angular-lynx:canvas');
    expect(read('app/build.gradle.kts')).not.toMatch(
      /play-services-ads-identifier|angular-lynx:tracking/,
    );
    expect(read('app/src/main/AndroidManifest.xml')).not.toContain('AD_ID');
  });

  it('keeps the Wi-Fi module, its registration and its permissions only in an app with wifi, and only the parts it turns on', () => {
    const module = path.join(dir, ANDROID_WIFI_SOURCE);
    const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
    const activity = 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt';
    const manifest = 'app/src/main/AndroidManifest.xml';
    const location = { location: 'Find your Wi-Fi network' };
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({
      permissions: location,
      wifi: { join: true, readCurrentNetwork: true },
    });
    expect(read(ANDROID_WIFI_SOURCE)).toContain('fun currentNetwork(');
    expect(read(ANDROID_WIFI_SOURCE)).toContain('fun join(');
    // With the activity's permission prompt, which a read asks for the
    // location through (issue #990).
    expect(read(activity)).toContain(
      'registerModule(WifiModule.NAME, WifiModule::class.java, permissionHost)',
    );
    for (const permission of [
      'ACCESS_WIFI_STATE',
      'CHANGE_WIFI_STATE',
      'ACCESS_NETWORK_STATE',
      'CHANGE_NETWORK_STATE',
      'ACCESS_FINE_LOCATION',
    ]) {
      expect(read(manifest)).toContain(`android.permission.${permission}"`);
    }
    // Once, though both parts need it, and the network state once, though
    // the template declares it for LynxNetwork too.
    expect(read(manifest).match(/ACCESS_WIFI_STATE/g)).toHaveLength(1);
    expect(
      read(manifest).match(/"android\.permission\.ACCESS_NETWORK_STATE"/g),
    ).toHaveLength(1);
    expect(read(manifest)).toContain(
      '<uses-feature android:name="android.hardware.wifi" android:required="false" />',
    );

    // Joining only: no location code, which needs a permission it hasn't.
    generate({ wifi: { join: true } });
    const joinOnly = read(ANDROID_WIFI_SOURCE);
    expect(joinOnly).toContain('fun join(');
    expect(joinOnly).not.toMatch(
      /fun currentNetwork|LocationManager\b|Manifest\.permission|as\? PermissionHost|^\s*\/\/ angular-lynx:wifi-read/m,
    );
    // It still gives up the networks it joined when Lynx lets it go.
    expect(joinOnly).toMatch(/override fun destroy\(\)[\s\S]*request\.release/);
    expect(read(manifest)).toContain('CHANGE_WIFI_STATE');
    expect(read(manifest)).not.toContain('LOCATION');

    // Reading only: nothing that changes the phone's networks.
    generate({ permissions: location, wifi: { readCurrentNetwork: true } });
    const readOnly = read(ANDROID_WIFI_SOURCE);
    expect(readOnly).toContain('fun currentNetwork(');
    expect(readOnly).not.toMatch(
      /fun join|fun leave|WifiNetworkSpecifier\.Builder|requests\.clear|^\s*\/\/ angular-lynx:wifi-join/m,
    );
    expect(readOnly).toContain('names = LOCATION_PERMISSIONS');
    expect(read(manifest)).toContain('ACCESS_WIFI_STATE');
    expect(read(manifest)).not.toMatch(
      /CHANGE_WIFI_STATE|CHANGE_NETWORK_STATE/,
    );

    generate({});
    expect(existsSync(module)).toBe(false);
    expect(read(activity)).not.toMatch(/WifiModule|angular-lynx:wifi/);
    expect(read(activity)).toContain('// angular-lynx:canvas');
    expect(read(manifest)).not.toMatch(
      /WIFI|CHANGE_NETWORK_STATE|hardware\.wifi/,
    );
    // Every app reads whether the phone is online (LynxNetwork).
    expect(read(manifest)).toContain(
      '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />',
    );
  });

  it('keeps the calendar module, its launcher and its registration only in an app with calendar', () => {
    const module = path.join(dir, ANDROID_CALENDAR_SOURCE);
    const activity = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
    );
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ calendar: true });
    expect(existsSync(module)).toBe(true);
    const withCalendar = readFileSync(activity, 'utf8');
    expect(withCalendar).toContain('registerModule(CalendarModule.NAME');
    expect(withCalendar).toContain('CalendarModule.Host');

    generate({});
    expect(existsSync(module)).toBe(false);
    const kept = readFileSync(activity, 'utf8');
    expect(kept).not.toContain('CalendarModule');
    expect(kept).not.toContain('angular-lynx:calendar');
    expect(kept).toContain('// angular-lynx:canvas');
  });

  it("keeps the wallet passes module, its button and Google's libraries only in an app with walletPasses", () => {
    const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
      return ANDROID_WALLET_PASSES_SOURCES.map((file) =>
        existsSync(path.join(dir, file)),
      );
    };
    const [activity, gradle] = ANDROID_WALLET_PASSES_MARKED;
    const rootGradle = 'build.gradle.kts';

    expect(generate({ walletPasses: true })).toEqual([true, true]);
    expect(read(activity)).toContain('registerModule(WalletPassesModule.NAME');
    expect(read(activity)).toContain('AddToWalletButtonUI.behavior()');
    // Google's sheet answers here and nowhere else, so without the line no
    // add() would ever end.
    expect(read(activity)).toContain('passSheet.onResult(');
    expect(read(gradle)).toContain('play-services-pay');
    // Google's button is a Compose one, which only the compiler plugin can
    // call. Its version is in the root build file.
    expect(read(gradle)).toContain('id("org.jetbrains.kotlin.plugin.compose")');
    expect(read(rootGradle)).toMatch(
      /id\("org\.jetbrains\.kotlin\.plugin\.compose"\) version "[\d.]+" apply false/,
    );
    // Google Play would leave out the languages filed under another's code.
    expect(read(gradle)).toContain('enableSplit = false');

    expect(generate({})).toEqual([false, false]);
    expect(read(activity)).not.toMatch(
      /angular-lynx:wallet-passes|WalletPasses|passSheet|AddToWallet/,
    );
    expect(read(gradle)).not.toMatch(
      /angular-lynx:wallet-passes|play-services-pay|compose|enableSplit/,
    );
    expect(read(rootGradle)).not.toMatch(
      /angular-lynx:compose|plugin\.compose/,
    );
    expect(read(activity)).toContain('// angular-lynx:canvas');
  });

  // A build doesn't show it: TalkBack and a keyboard press Google's button
  // whatever Lynx thinks, so one the app has turned off would open the wallet.
  it("sends the wallet button's tap only where Lynx would", () => {
    expect(
      readFileSync(
        path.join(
          TEMPLATES_DIR,
          'android/app/src/main/java/dev/angularlynx/shell/AddToWalletButtonUI.kt',
        ),
        'utf8',
      ),
    ).toMatch(/fun sendTap\(\) \{\s+if \(!takesTouches\(\)\) return\n/);
  });

  // WalletButtonFrame asks for some languages by the wrong codes this version
  // files its pictures under. A later one has them right (Google's repository
  // does), and the wrong codes would then show the button in English.
  it("has the version of Google's button whose languages WalletButtonFrame knows", () => {
    expect(
      readFileSync(
        path.join(TEMPLATES_DIR, 'android/app/build.gradle.kts'),
        'utf8',
      ),
      "Check PICTURE_LANGUAGES in AddToWalletButtonUI.kt against the new version's drawable folders, then change the version here.",
    ).toContain('compose-wallet-button:0.1.0-beta01"');
  });

  it("keeps only the calendar access code, and declares the calendar's permissions, an app's permissions ask for", () => {
    const module = path.join(dir, ANDROID_CALENDAR_SOURCE);
    const generate = (permissions: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app({ calendar: true, permissions });
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
      const source = readFileSync(module, 'utf8');
      const manifest = readFileSync(
        path.join(dir, 'app/src/main/AndroidManifest.xml'),
        'utf8',
      );
      return {
        save: source.includes('fun saveEvent('),
        read: source.includes('fun events('),
        readsEvents: source.includes('readsEvents = true'),
        permissions: ['READ_CALENDAR', 'WRITE_CALENDAR'].filter((name) =>
          manifest.includes(`android.permission.${name}"`),
        ),
      };
    };
    expect(generate({})).toEqual({
      save: false,
      read: false,
      readsEvents: false,
      permissions: [],
    });
    expect(generate({ calendar: 'Shows your free times' })).toEqual({
      save: true,
      read: true,
      readsEvents: true,
      permissions: ['READ_CALENDAR', 'WRITE_CALENDAR'],
    });
    // Android's provider lets only an app that reads the calendar find one
    // to save into.
    expect(generate({ calendarWriteOnly: 'Saves your tickets' })).toEqual({
      save: true,
      read: false,
      readsEvents: false,
      permissions: ['READ_CALENDAR', 'WRITE_CALENDAR'],
    });
  });

  it('links the app to its sites for saved sign-ins only in an app with webCredentialDomains', () => {
    const strings = path.join(
      dir,
      'app/src/main/res/values/web_credentials.xml',
    );
    const manifest = path.join(dir, 'app/src/main/AndroidManifest.xml');
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      androidGenerator.configure(dir, app(options), dir);
    };

    generate({ webCredentialDomains: ['example.com'] });
    expect(readFileSync(strings, 'utf8')).toBe(
      webCredentialsStringsXml(['example.com']),
    );
    // Under <application>, where Android looks for it, not the activity.
    const written = readFileSync(manifest, 'utf8');
    const meta = written.indexOf('android:name="asset_statements"');
    expect(meta).toBeGreaterThan(written.indexOf('</activity>'));
    expect(meta).toBeLessThan(written.indexOf('</application>'));

    generate({});
    expect(existsSync(strings)).toBe(false);
    expect(readFileSync(manifest, 'utf8')).not.toContain('asset_statements');
  });

  it('puts the app in share sheets, with its module and types, only in an app with shareTarget', () => {
    const module = path.join(dir, ANDROID_SHARE_TARGET_SOURCE);
    const strings = path.join(dir, 'app/src/main/res/values/share_target.xml');
    const manifest = path.join(dir, 'app/src/main/AndroidManifest.xml');
    const activity = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
    );
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ shareTarget: { mimeTypes: ['image/*', 'text/uri-list'] } });
    expect(existsSync(module)).toBe(true);
    expect(readFileSync(strings, 'utf8')).toBe(
      shareTargetStringsXml(['image/*', 'text/uri-list']),
    );
    expect(readFileSync(manifest, 'utf8')).toContain(
      'android.intent.action.SEND_MULTIPLE',
    );
    const withShares = readFileSync(activity, 'utf8');
    expect(withShares).toContain('registerModule(ShareTargetModule.NAME');
    expect(withShares).toContain(
      'ShareTargetModule.receive(this, intent, isStart = ',
    );
    // SharedAddressTest.kt has which addresses it takes, and SharedFilesTest.kt
    // that a file its app can't give is left out. What the JVM's tests can't
    // try, as they have no intents: each address is asked about before
    // anything reads it, and only readFile, which SharedFiles calls, reads.
    const target = readFileSync(module, 'utf8');
    expect(target).toMatch(
      /private fun readFile\([\s\S]*?\): SharedFile\? \{\s*if \(!isAnotherApps\(context, uri\)\) \{[^}]*\breturn null\s*\}\s*if \(!senderReads\(uri\)\) \{[^}]*\breturn null\s*\}/,
    );
    expect(target).toMatch(
      /SharedFiles\.given\(\s*streams,[^)]*\) \},\s*\) \{ uri ->\s*readFile\(activity, uri, senderReads, accepted, remaining\)/,
    );
    // SharesReadTest.kt has that a share arrives while an earlier one is still
    // read, given a thread for each.
    expect(target).toContain(
      'SharesRead<JavaOnlyMap>(Executors.newCachedThreadPool())',
    );
    // And that an entry of the share that isn't an address is left out.
    expect(target).toContain(
      'return streams.orEmpty().filterIsInstance<Uri>()',
    );
    expect(target.match(/\breadFile\(/g)).toHaveLength(2);
    expect(target.match(/\bdisplayName\(/g)).toHaveLength(2);
    expect(target.match(/\.(?:getType|openInputStream)\(uri\)/g)).toEqual([
      '.getType(uri)',
      '.openInputStream(uri)',
    ]);

    generate({});
    expect(existsSync(module)).toBe(false);
    expect(existsSync(strings)).toBe(false);
    expect(readFileSync(manifest, 'utf8')).not.toContain(
      'android.intent.action.SEND',
    );
    const kept = readFileSync(activity, 'utf8');
    expect(kept).not.toContain('ShareTargetModule');
    expect(kept).not.toContain('angular-lynx:share-target');
    expect(kept).toContain('// angular-lynx:canvas');
  });

  it('keeps the NFC module and its registration only in an app with permissions.nfc', () => {
    const module = path.join(dir, ANDROID_NFC_SOURCE);
    const activity = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
    );
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ permissions: { nfc: 'Reads cards' } });
    expect(existsSync(module)).toBe(true);
    expect(readFileSync(activity, 'utf8')).toContain(
      'registerModule(NfcModule.NAME',
    );

    generate({});
    expect(existsSync(module)).toBe(false);
    const kept = readFileSync(activity, 'utf8');
    expect(kept).not.toContain('NfcModule');
    expect(kept).not.toContain('angular-lynx:nfc');
    expect(kept).toContain('// angular-lynx:canvas');
  });

  it("keeps LynxImagePicker's camera only in an app with permissions.camera", () => {
    const module = path.join(dir, ANDROID_IMAGE_PICKER_CAMERA_MARKED[0]);
    const activity = path.join(dir, ANDROID_IMAGE_PICKER_CAMERA_MARKED[1]);
    const paths = path.join(dir, 'app/src/main/res/xml/share_paths.xml');
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ permissions: { camera: 'Takes a photo of the receipt' } });
    expect(readFileSync(module, 'utf8')).toContain('fun takePhoto(');
    expect(readFileSync(activity, 'utf8')).toContain(
      'ActivityResultContracts.TakePicture()',
    );
    // One of the two at a time, including one an activity Android has since
    // recreated opened.
    expect(readFileSync(activity, 'utf8')).toContain(
      'if (imageRequest != null || lostImageRequest != null) return false',
    );
    // A photo taken while Android recreated the activity is kept for
    // recover(), and photos nothing will read are deleted.
    expect(readFileSync(activity, 'utf8')).toContain(
      'ImagePickerModule.keepLostPhoto(lost, taken)',
    );
    expect(readFileSync(activity, 'utf8')).toContain(
      'ImagePickerModule.deleteUnusedPhotos(',
    );
    const withCamera = readFileSync(module, 'utf8');
    // The camera's file is kept, not read, until recover() asks for it.
    expect(withCamera).toContain('settleLost(Taken(file, request))');
    // The photos to delete are listed when the activity starts, so a photo
    // the camera writes after that isn't one of them, and deleted on the
    // worker, which owns what's kept.
    expect(withCamera).toMatch(
      /val listed = cameraFolder\([^\n]*\.listFiles\(\)[\s\S]{0,200}\n\s*worker\.execute \{[\s\S]{0,200}listed\.filter/,
    );
    // The cleanup leaves the file of whatever is kept, however long it has
    // been kept: a recover() that asked in time may be waiting for it behind
    // a read, and handOver(), not the cleanup, decides whether it's too old.
    expect(withCamera).toContain(
      'val kept = setOfNotNull(keep, lostKept?.photo)',
    );
    expect(withCamera).not.toMatch(/fun fresh\(|fresh\(\)/);
    // A photo taken with the camera while nothing went missing replaces what
    // an older request kept, as a pick does.
    expect(withCamera).toMatch(
      /host\.takePicture\([\s\S]*?if \(opened\) forgetLost\(\) else callback\.invoke\(failed\(/,
    );
    expect(readFileSync(paths, 'utf8')).toContain('angular-lynx-camera/');

    generate({});
    const kept = readFileSync(module, 'utf8');
    expect(kept).not.toMatch(
      /fun takePhoto|Manifest\.permission|FileProvider\.|\/\/ angular-lynx:image-picker-camera/,
    );
    // The library picker stays, with what keeps its result when Android
    // recreates the activity.
    expect(kept).toContain('fun pick(');
    expect(kept).toContain('fun recover(');
    expect(kept).not.toMatch(/keepLostPhoto|deleteUnusedPhotos|class Taken/);
    // A picked image is kept as its URI and read only for recover(), so an
    // app that never asks for it doesn't read it.
    const keepLost = /fun keepLost\([\s\S]*?\n {8}\}/.exec(kept)?.[0];
    expect(keepLost).toContain(
      'Picked(context.applicationContext, it, request)',
    );
    expect(keepLost).not.toMatch(/prepare\(|worker\./);
    // A runtime that ends stops waiting, so the photo goes to a live one,
    // and the check and the answer are one step its destroy() can't come
    // between.
    expect(kept).toMatch(
      /override fun destroy\(\) \{\s*synchronized\(this\) \{ destroyed = true \}[\s\S]*?lostWaiting\.removeAll \{ it\.owner === this \}[\s\S]*?super\.destroy\(\)/,
    );
    expect(kept).toMatch(
      /fun answer\(answer: JavaOnlyMap\): Boolean =\s*synchronized\(owner\) \{/,
    );
    // One owner, the worker, holds what's kept and who's waiting: no lock,
    // generation or reading flag to keep in step.
    expect(kept).not.toMatch(/synchronized\(lost\)|lostGeneration|lostReading/);
    expect(kept).toMatch(
      /fun expectLost\(\) =\s*worker\.execute \{\s*lostExpected = true\s*replaceLost\(null\)/,
    );
    expect(kept).toMatch(
      /fun settleLost\(found: Lost\?\) =\s*worker\.execute \{\s*lostExpected = false\s*replaceLost\(found\)\s*handOver\(\)/,
    );
    expect(kept).toMatch(/const val LOST_FOR_MS = /);
    // An ordinary pick replaces what an older request kept, so a later
    // recover() can't get the earlier photo.
    expect(kept).toMatch(
      /host\.pickImage\([\s\S]*?if \(opened\) forgetLost\(\) else callback\.invoke\(failed\(/,
    );
    expect(kept).toMatch(
      /fun forgetLost\(\) = worker\.execute \{ replaceLost\(null\) \}/,
    );
    // The photo goes to the first runtime still running; only then are the
    // others told there's none, and when every one has ended, it's kept for
    // the next to ask, still checked for freshness when that one does.
    const handOver = /private fun handOver\(\) \{[\s\S]*?\n {8}\}/.exec(
      kept,
    )?.[0];
    expect(handOver).toMatch(
      /val taker = inTime\.firstOrNull \{ it\.answer\(answer\) \}[\s\S]*?lostWaiting\.remove\(taker\)\s*replaceLost\(null\)[\s\S]*?lostWaiting\.forEach \{ it\.answer\(canceled\(\)\) \}/,
    );
    // How long it's kept is measured to when each recover() asked, not to
    // when the worker gets to it behind a photo being read, so one that
    // asked in time gets the photo however long it waited its turn.
    expect(kept).toMatch(
      /class Waiter\([\s\S]{0,200}val asked = SystemClock\.elapsedRealtime\(\)/,
    );
    expect(handOver).toContain(
      'val inTime = lostWaiting.filter { it.asked - found.at < LOST_FOR_MS }',
    );
    expect(handOver).not.toContain('fresh()');
    const activityKept = readFileSync(activity, 'utf8');
    expect(activityKept).not.toMatch(
      /TakePicture|takePicture|keepLostPhoto|deleteUnusedPhotos|\/\/ angular-lynx:image-picker-camera/,
    );
    expect(activityKept).toContain('override fun pickImage(');
    expect(activityKept).toContain(
      'ImagePickerModule.keepLost(this, lost, uri)',
    );
    expect(activityKept).toContain('?.save(outState)');
    // A recreated activity keeps waiting for its result until it comes or
    // the activity ends: Android hands the result to the activity that
    // asked for it whenever the picker or the camera closes, and being the
    // top resumed activity is focus, which in multi-window it can have while
    // the camera is still open in the other pane.
    expect(activityKept).not.toMatch(/noImageLost|nothingLost/);
    expect(activityKept).not.toMatch(
      /onTopResumedActivityChanged[^}]*lostImageRequest/,
    );
    // A recreated activity that ends before its result comes stops
    // recover() waiting for it; its camera file goes only when the activity
    // won't be recreated to wait for it again.
    expect(activityKept).toMatch(
      /override fun onDestroy\(\) \{[\s\S]*?lostImageRequest\?\.let \{ ImagePickerModule\.lostLeft\(it, isFinishing\) \}[\s\S]*?super\.onDestroy\(\)/,
    );
    // A result that came and that no runtime has taken goes only to the
    // activity Android recreates in place of the one it reached: it's
    // retired when that activity finishes, and when the app starts afresh,
    // so a later launch in the same process can't recover() it.
    expect(activityKept).toMatch(
      /override fun onDestroy\(\) \{[\s\S]*?if \(isFinishing\) ImagePickerModule\.forgetLost\(\)[\s\S]*?super\.onDestroy\(\)/,
    );
    expect(activityKept).toMatch(
      /if \(savedInstanceState == null\) ImagePickerModule\.forgetLost\(\)/,
    );
    expect(kept).not.toContain('private fun forgetLost');
    expect(kept).toMatch(
      /fun lostLeft\(request: Request, finishing: Boolean\) \{\s*if \(finishing\) request\.photo\?\.let \{ path -> worker\.execute \{ File\(path\)\.delete\(\) \} \}\s*settleLost\(null\)/,
    );
    const pathsKept = readFileSync(paths, 'utf8');
    expect(pathsKept).not.toContain('angular-lynx-camera/');
    expect(pathsKept).toContain('angular-lynx-share/');
  });

  it('keeps the background refresh, its job and its permission only in an app with backgroundRefresh', () => {
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
      const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
      return {
        module: existsSync(path.join(dir, ANDROID_BACKGROUND_REFRESH_SOURCE)),
        activity: read(
          'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
        ),
        manifest: read('app/src/main/AndroidManifest.xml'),
      };
    };
    const permission =
      '<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />';

    const on = generate({ backgroundRefresh: true });
    expect(on.module).toBe(true);
    expect(on.activity).toContain('registerModule(BackgroundRefreshModule');
    expect(on.manifest).toContain(permission);
    expect(on.manifest).toContain('android:name=".BackgroundRefreshService"');

    const off = generate({});
    expect(off.module).toBe(false);
    expect(off.activity).not.toContain('BackgroundRefresh');
    expect(off.manifest).not.toContain(permission);
    expect(off.manifest).not.toContain('BackgroundRefreshService');
  });

  it('keeps what talks to the watch only in an app with watchApp', () => {
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
      const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
      return {
        files: ANDROID_WATCH_APP_SOURCES.filter((file) =>
          existsSync(path.join(dir, file)),
        ),
        page: existsSync(path.join(dir, ANDROID_BACKGROUND_PAGE_SOURCE)),
        activity: read(
          'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
        ),
        manifest: read('app/src/main/AndroidManifest.xml'),
        gradle: read('app/build.gradle.kts'),
      };
    };
    const library = 'com.google.android.gms:play-services-wearable:';
    const setPage = 'BackgroundPage.page = BackgroundPage.Page(lynxView)';

    const on = generate({ watchApp: true });
    expect(on.files).toEqual(ANDROID_WATCH_APP_SOURCES);
    expect(on.page).toBe(true);
    expect(on.activity).toContain('registerModule(WatchAppModule.NAME');
    expect(on.activity).toContain('WatchApp.open(this)');
    expect(on.activity).toContain('WatchApp.close(this)');
    expect(on.activity).toContain(setPage);
    // The page is shared with the refreshes, and the rest of theirs isn't.
    expect(on.activity).not.toContain('BackgroundRefresh');
    expect(on.manifest).toContain('android:name=".WatchAppService"');
    expect(on.gradle).toContain(library);

    const off = generate({});
    expect(off.files).toEqual([]);
    expect(off.page).toBe(false);
    expect(off.activity).not.toMatch(/WatchApp|BackgroundPage/);
    expect(off.manifest).not.toContain('WatchAppService');
    expect(off.gradle).not.toContain(library);

    const refresh = generate({ backgroundRefresh: true });
    expect(refresh.files).toEqual([]);
    expect(refresh.page).toBe(true);
    expect(refresh.activity).toContain(setPage);
    expect(refresh.activity).not.toContain('WatchApp');
  });

  it('keeps the location service, its icon and its permissions only in an app with backgroundLocation', () => {
    const manifestPath = path.join(dir, 'app/src/main/AndroidManifest.xml');
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app({
        permissions: { location: 'Follows your run' },
        ...options,
      });
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ backgroundLocation: true });
    for (const file of ANDROID_LOCATION_SERVICE_SOURCES) {
      expect(existsSync(path.join(dir, file))).toBe(true);
    }
    const manifest = readFileSync(manifestPath, 'utf8');
    for (const permission of [
      'FOREGROUND_SERVICE',
      'FOREGROUND_SERVICE_LOCATION',
    ]) {
      expect(manifest).toContain(
        `<uses-permission android:name="android.permission.${permission}" />`,
      );
    }
    expect(manifest.indexOf('android:name=".LocationService"')).toBeGreaterThan(
      manifest.indexOf('<application'),
    );
    // A foreground service keeps the "while using" location: no
    // background location, which Google Play reviews.
    expect(manifest).not.toContain('ACCESS_BACKGROUND_LOCATION');

    // With background audio too, FOREGROUND_SERVICE is declared once.
    generate({ backgroundLocation: true, backgroundAudio: true });
    expect(
      readFileSync(manifestPath, 'utf8').match(
        /android\.permission\.FOREGROUND_SERVICE"/g,
      ),
    ).toHaveLength(1);

    generate({});
    for (const file of ANDROID_LOCATION_SERVICE_SOURCES) {
      expect(existsSync(path.join(dir, file))).toBe(false);
    }
    const without = readFileSync(manifestPath, 'utf8');
    expect(without).not.toContain('android:name=".LocationService"');
    expect(without).not.toContain('FOREGROUND_SERVICE');
  });

  it('keeps the recording service, its icon and its permissions only in an app with backgroundRecording', () => {
    const manifestPath = path.join(dir, 'app/src/main/AndroidManifest.xml');
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app({
        permissions: { microphone: 'Records your meetings' },
        ...options,
      });
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ backgroundRecording: true });
    for (const file of ANDROID_RECORDING_SERVICE_SOURCES) {
      expect(existsSync(path.join(dir, file))).toBe(true);
    }
    const manifest = readFileSync(manifestPath, 'utf8');
    for (const permission of [
      'FOREGROUND_SERVICE',
      'FOREGROUND_SERVICE_MICROPHONE',
      'RECORD_AUDIO',
    ]) {
      expect(manifest).toContain(
        `<uses-permission android:name="android.permission.${permission}" />`,
      );
    }
    expect(
      manifest.indexOf('android:name=".RecordingService"'),
    ).toBeGreaterThan(manifest.indexOf('<application'));

    // With the other background services too, FOREGROUND_SERVICE is
    // declared once.
    generate({
      backgroundRecording: true,
      backgroundAudio: true,
      backgroundLocation: true,
      permissions: {
        microphone: 'Records your meetings',
        location: 'Follows your run',
      },
    });
    expect(
      readFileSync(manifestPath, 'utf8').match(
        /android\.permission\.FOREGROUND_SERVICE"/g,
      ),
    ).toHaveLength(1);

    generate({});
    for (const file of ANDROID_RECORDING_SERVICE_SOURCES) {
      expect(existsSync(path.join(dir, file))).toBe(false);
    }
    const without = readFileSync(manifestPath, 'utf8');
    expect(without).not.toContain('android:name=".RecordingService"');
    expect(without).not.toContain('FOREGROUND_SERVICE');
    // The recorder stays: it records while the app is on the screen.
    expect(existsSync(path.join(dir, ANDROID_AUDIO_RECORDER_SOURCE))).toBe(
      true,
    );
  });

  it('keeps the Always and area code, its receiver and ACCESS_BACKGROUND_LOCATION only in an app with permissions.locationAlways', () => {
    const manifestPath = path.join(dir, 'app/src/main/AndroidManifest.xml');
    const receiver = path.join(dir, ANDROID_LOCATION_REGION_RECEIVER_SOURCE);
    const module = path.join(dir, ANDROID_GEOLOCATION_SOURCE);
    const generate = (permissions: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app({ permissions });
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ location: 'Shops', locationAlways: 'Arrivals' });
    expect(existsSync(receiver)).toBe(true);
    const manifest = readFileSync(manifestPath, 'utf8');
    expect(manifest).toContain(
      '<uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION" />',
    );
    expect(
      manifest.indexOf('android:name=".GeolocationRegionReceiver"'),
    ).toBeGreaterThan(manifest.indexOf('<application'));
    const kept = readFileSync(module, 'utf8');
    expect(kept).toContain('fun startRegionWatch(');
    expect(kept).toContain('GeolocationRegionReceiver.pendingIntent(');

    generate({ location: 'Shops' });
    expect(existsSync(receiver)).toBe(false);
    const without = readFileSync(manifestPath, 'utf8');
    expect(without).not.toContain('ACCESS_BACKGROUND_LOCATION');
    expect(without).not.toContain('android:name=".GeolocationRegionReceiver"');
    const stripped = readFileSync(module, 'utf8');
    expect(stripped).not.toContain('fun startRegionWatch(');
    expect(stripped).not.toContain('GeolocationRegionReceiver');
    expect(stripped).not.toMatch(/^\s*\/\/ \/?angular-lynx:location-always$/m);
    // What "while using the app" allows stays.
    expect(stripped).toContain('fun startWatch(');

    // Without the module, there are no markers to take out.
    generate({});
    expect(existsSync(receiver)).toBe(false);
    expect(existsSync(module)).toBe(false);
  });

  it('keeps the geolocation module, its registration and the location permissions only in an app with permissions.location', () => {
    const module = path.join(dir, ANDROID_GEOLOCATION_SOURCE);
    const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
    const activity = 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt';
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ permissions: { location: 'Shows shops near you' } });
    expect(existsSync(module)).toBe(true);
    // It asks through the activity's permission prompt.
    expect(read(activity)).toContain(
      'registerModule(GeolocationModule.NAME, GeolocationModule::class.java, permissionHost)',
    );
    expect(read('app/src/main/AndroidManifest.xml')).toContain(
      'android.permission.ACCESS_COARSE_LOCATION',
    );

    generate({});
    expect(existsSync(module)).toBe(false);
    expect(read(activity)).not.toMatch(
      /GeolocationModule|angular-lynx:geolocation/,
    );
    expect(read(activity)).toContain('// angular-lynx:canvas');
    expect(read('app/src/main/AndroidManifest.xml')).not.toContain('LOCATION');
  });

  it('keeps the audio recorder and its registration only in an app with permissions.microphone', () => {
    const module = path.join(dir, ANDROID_AUDIO_RECORDER_SOURCE);
    const activity = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
    );
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ permissions: { microphone: 'Records voice notes' } });
    expect(existsSync(module)).toBe(true);
    const activitySource = readFileSync(activity, 'utf8');
    expect(activitySource).toContain(
      'registerModule(AudioRecorderModule.NAME, AudioRecorderModule::class.java, permissionHost)',
    );
    expect(
      readFileSync(path.join(dir, 'app/src/main/AndroidManifest.xml'), 'utf8'),
    ).toContain('android.permission.RECORD_AUDIO');

    generate({});
    expect(existsSync(module)).toBe(false);
    const kept = readFileSync(activity, 'utf8');
    expect(kept).not.toContain('AudioRecorderModule');
    expect(kept).not.toContain('angular-lynx:audio-recorder');
    expect(kept).toContain('// angular-lynx:canvas');
  });

  it('keeps the contacts reading module and its registration only in an app with permissions.contacts, and the picker in every app', () => {
    const module = path.join(dir, ANDROID_CONTACTS_SOURCE);
    const picker = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/ContactPickerModule.kt',
    );
    const activity = path.join(
      dir,
      'app/src/main/java/dev/angularlynx/shell/MainActivity.kt',
    );
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({ permissions: { contacts: 'Finds your friends' } });
    expect(existsSync(module)).toBe(true);
    expect(readFileSync(activity, 'utf8')).toContain(
      'registerModule(ContactsModule.NAME, ContactsModule::class.java, permissionHost)',
    );
    expect(
      readFileSync(path.join(dir, 'app/src/main/AndroidManifest.xml'), 'utf8'),
    ).toContain('android.permission.READ_CONTACTS');

    generate({});
    expect(existsSync(module)).toBe(false);
    expect(existsSync(picker)).toBe(true);
    const kept = readFileSync(activity, 'utf8');
    expect(kept).not.toContain('ContactsModule');
    expect(kept).not.toContain('angular-lynx:contacts');
    expect(kept).toContain(
      'registerModule(ContactPickerModule.NAME, ContactPickerModule::class.java, contactPickerHost)',
    );
    expect(
      readFileSync(path.join(dir, 'app/src/main/AndroidManifest.xml'), 'utf8'),
    ).not.toContain('READ_CONTACTS');
  });

  it('keeps the photo albums module, its registration and its permissions only in an app with permissions.photos.android', () => {
    const activity = 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt';
    const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
      return {
        sources: ANDROID_PHOTO_ALBUMS_SOURCES.filter((file) =>
          existsSync(path.join(dir, file)),
        ),
        // What the image picker shares with it.
        shared: existsSync(
          path.join(
            dir,
            'app/src/main/java/dev/angularlynx/shell/ScaledJpeg.kt',
          ),
        ),
        activity: read(activity),
        manifest: read('app/src/main/AndroidManifest.xml'),
      };
    };

    const on = generate({
      permissions: { photos: { reason: 'Shows your album', android: true } },
    });
    expect(on.sources).toEqual(ANDROID_PHOTO_ALBUMS_SOURCES);
    expect(on.shared).toBe(true);
    // With the activity's prompt, or it couldn't ask for the photos.
    expect(on.activity).toContain(
      'registerModule(PhotoAlbumsModule.NAME, PhotoAlbumsModule::class.java, permissionHost)',
    );
    expect(on.manifest).toContain('READ_MEDIA_IMAGES');
    expect(on.manifest).not.toContain('READ_MEDIA_VIDEO');
    expect(on.manifest).not.toContain('ACCESS_MEDIA_LOCATION');

    // An app that set the reason for iOS alone has none of it.
    for (const options of [
      {},
      { permissions: { photos: 'Shows your album' } },
    ]) {
      const off = generate(options);
      expect(off.sources).toEqual([]);
      expect(off.shared).toBe(true);
      expect(off.activity).not.toContain('PhotoAlbumsModule');
      expect(off.activity).not.toContain('angular-lynx:photo-albums');
      expect(off.manifest).not.toContain('READ_MEDIA');
      expect(off.manifest).not.toContain('READ_EXTERNAL_STORAGE');
    }
  });

  it('keeps the notifications module, its receivers, channels and icon only in an app with permissions.notifications', () => {
    const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
    const activity = 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt';
    const manifest = 'app/src/main/AndroidManifest.xml';
    const channels = 'app/src/main/res/values/notification_channels.xml';
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      const resolved = app(options);
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };

    generate({
      permissions: { notifications: 'Reminds you' },
      notifications: { channels: [{ id: 'reminders', name: 'Reminders' }] },
    });
    for (const file of ANDROID_NOTIFICATIONS_SOURCES) {
      expect(existsSync(path.join(dir, file))).toBe(true);
    }
    // It asks through the activity's permission prompt, and hears the taps
    // that start the app and those that reach it while it runs.
    expect(read(activity)).toContain(
      'registerModule(NotificationsModule.NAME, NotificationsModule::class.java, permissionHost)',
    );
    expect(read(activity)).toContain('NotificationsModule.tapped(intent)');
    expect(read(activity)).toContain(
      'lynxView.sendGlobalEvent(NotificationsModule.EVENT, JavaOnlyArray())',
    );
    expect(read(manifest)).toContain(
      '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
    );
    expect(read(manifest)).toContain(
      '<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />',
    );
    expect(
      read(manifest).indexOf('android:name=".NotificationAlarmReceiver"'),
    ).toBeGreaterThan(read(manifest).indexOf('<application'));
    expect(read(channels)).toContain('<item>reminders</item>');

    generate({});
    for (const file of ANDROID_NOTIFICATIONS_SOURCES) {
      expect(existsSync(path.join(dir, file))).toBe(false);
    }
    expect(read(activity)).not.toMatch(
      /NotificationsModule|angular-lynx:notifications/,
    );
    expect(read(activity)).toContain('ShortcutsModule.run(intent)');
    expect(read(manifest)).not.toMatch(
      /POST_NOTIFICATIONS|RECEIVE_BOOT_COMPLETED|NotificationAlarmReceiver|NotificationRestoreReceiver/,
    );
  });

  it('keeps the push module, Firebase and the lines that hand them the pushes only in an app with pushNotifications', () => {
    const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
    const manifest = 'app/src/main/AndroidManifest.xml';
    const values = 'app/src/main/res/values/google_services.xml';
    const generate = (options: object) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
      writeFileSync(
        path.join(dir, 'google-services.json'),
        googleServicesJson('com.example.chat'),
      );
      const resolved = app({ appId: 'com.example.chat', ...options });
      androidGenerator.configure(dir, resolved, dir);
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: true, secureRandom: true, webSocket: true },
        resolved,
      );
    };
    /**
     * A file's code, without its comments, which may name what the code
     * around them is for.
     */
    const code = (file: string) =>
      read(file)
        .replace(/<!--[\s\S]*?-->/g, '')
        .split('\n')
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
        .join('\n');
    /**
     * The project's files whose code names Firebase or the push module.
     */
    const pushCode = () =>
      [
        ...ANDROID_PUSH_MARKED,
        ANDROID_PUSH_SOURCE,
        manifest,
        'app/src/main/java/dev/angularlynx/shell/ShortcutsModule.kt',
      ]
        .filter((file) => existsSync(path.join(dir, file)))
        .filter((file) =>
          /firebase|PushModule|PushMessagingService|EXTRA_PUSH/i.test(
            code(file),
          ),
        )
        .sort();

    generate({
      pushNotifications: true,
      permissions: { notifications: 'News' },
    });
    expect(pushCode()).toEqual(
      [...ANDROID_PUSH_MARKED, ANDROID_PUSH_SOURCE, manifest].sort(),
    );
    expect(read('app/build.gradle.kts')).toMatch(
      /implementation\("com\.google\.firebase:firebase-messaging:[\d.]+"\)/,
    );
    expect(read(manifest)).toContain(
      '<service android:name=".PushMessagingService" android:exported="false">',
    );
    expect(
      read(manifest).indexOf('android:name=".PushMessagingService"'),
    ).toBeGreaterThan(read(manifest).indexOf('<application'));
    expect(read(values)).toContain(
      '<string name="google_app_id" translatable="false">1:42:android:abc</string>',
    );

    // With notifications but without push, and without either: no Firebase
    // and no push code, nor its settings.
    for (const options of [{ permissions: { notifications: 'News' } }, {}]) {
      generate(options);
      expect(pushCode()).toEqual([]);
      expect(existsSync(path.join(dir, values))).toBe(false);
    }
  });

  it("fails for a missing google-services.json, naming the app's package", () => {
    expect(() =>
      androidGenerator.configure(
        dir,
        app({
          appId: 'com.example.chat',
          pushNotifications: {
            android: { googleServicesFile: 'firebase/app.json' },
          },
          permissions: { notifications: 'News' },
        }),
        dir,
      ),
    ).toThrow(
      /needs Firebase's firebase\/app\.json for Android.*package name com\.example\.chat/,
    );
  });

  it("puts notifications.androidIcon in place of the bell, at the screen's own size", () => {
    const bell = path.join(
      dir,
      'app/src/main/res/drawable/ic_angular_lynx_notification.xml',
    );
    const png = path.join(
      dir,
      'app/src/main/res/drawable-nodpi/ic_angular_lynx_notification.png',
    );
    const icon = encodePng({
      width: 96,
      height: 96,
      data: new Uint8Array(96 * 96 * 4),
    });
    writeFileSync(path.join(dir, 'bell.png'), icon);
    androidGenerator.configure(
      dir,
      app({
        permissions: { notifications: 'Reminds you' },
        notifications: { androidIcon: 'bell.png' },
      }),
      dir,
    );
    expect(existsSync(bell)).toBe(false);
    expect(readFileSync(png)).toEqual(icon);

    // A file that isn't a PNG fails the build, before Gradle would.
    rmSync(dir, { recursive: true, force: true });
    cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
    writeFileSync(path.join(dir, 'bell.png'), 'not a png');
    expect(() =>
      androidGenerator.configure(
        dir,
        app({
          permissions: { notifications: 'Reminds you' },
          notifications: { androidIcon: 'bell.png' },
        }),
        dir,
      ),
    ).toThrow(/is not a PNG file/);
    expect(existsSync(bell)).toBe(true);
  });

  it("writes the shortcuts' resources, which the launcher activity points Android to", () => {
    const xml = path.join(dir, 'app/src/main/res/xml/shortcuts.xml');
    const strings = path.join(dir, 'app/src/main/res/values/shortcuts.xml');
    androidGenerator.configure(dir, app(), dir);
    // The template's empty list, which the manifest still refers to.
    expect(readFileSync(xml, 'utf8')).not.toContain('<shortcut ');
    expect(existsSync(strings)).toBe(false);

    androidGenerator.configure(
      dir,
      app({ shortcuts: [{ id: 'refresh', title: 'Refresh' }] }),
      dir,
    );
    expect(readFileSync(xml, 'utf8')).toContain('android:shortcutId="refresh"');
    expect(readFileSync(strings, 'utf8')).toContain(
      '<string name="shortcut_refresh" formatted="false">Refresh</string>',
    );
    const manifest = readFileSync(
      path.join(dir, 'app/src/main/AndroidManifest.xml'),
      'utf8',
    );
    expect(manifest).toContain('android:resource="@xml/shortcuts"');
    // Its own task, or Android would end the open app to start a shortcut.
    expect(manifest).toMatch(
      /android:name="\.ShortcutActivity"[^>]*android:taskAffinity=""/,
    );
  });

  it("gives plugins an element that keeps its children's touches outside the LynxView", () => {
    androidGenerator.configure(dir, app(), dir);
    // LynxView's dispatchTouchEvent hit-tests from the page's root, so a
    // child moved into a BottomSheetDialog drew but got no taps. The element
    // moves its own view into a frame that dispatches from the element, as
    // Lynx's <overlay> does for its dialog, and lays the children out, which
    // the LynxView's layout pass no longer reaches.
    const kotlin = readFileSync(
      path.join(
        dir,
        'app/src/main/java/dev/angularlynx/shell/HostElementUI.kt',
      ),
      'utf8',
    );
    expect(kotlin).toContain(
      'open class HostElementUI(context: LynxContext) : UIView(context)',
    );
    expect(kotlin).toContain('fun showChildren(container: ViewGroup)');
    expect(kotlin).toContain('fun returnChildren()');
    expect(kotlin).toContain('HostedTouchEventDispatcher(host.lynxContext)');
    expect(kotlin).toContain(
      'dispatchOnPage(ev) { dispatcher.onTouchEvent(ev, host) }',
    );
    expect(kotlin).toContain('host.layoutChildren()');
    expect(kotlin).toContain('override fun handleLayout()');
    const back = kotlin.slice(kotlin.indexOf('fun returnChildren()'));
    // Not Lynx's insertView(), which counts the siblings whose views are
    // shown elsewhere too, and throws once that's past the views the parent
    // holds: after the sibling before it whose view is there.
    expect(back.slice(0, back.indexOf('\n    }'))).not.toContain(
      'parent.insertView(this)',
    );
    expect(kotlin).toContain(
      'if (drawParent is UIGroup<*>) addAmongAttached(placed, outer, drawParent.view)',
    );
    // A <scroll-view>'s addView() puts its children in a layout of its own,
    // so the view goes in beside the sibling's, wherever that is inside the
    // parent's view.
    expect(kotlin).toContain('holder != null && holder.isIn(container)');
    expect(kotlin).toContain(
      'holder.addView(view, holder.indexOfChild(sibling) + 1)',
    );
    // A flattened parent has no view: Lynx put the element's in the draw
    // parent's (LynxUIOwner.insertIntoDrawList), so it goes back there.
    expect(kotlin).toContain(
      'if (parent?.isFlatten == true) parent.drawParent else parent',
    );
  });

  it("takes a hosted element's box-shadow and outline along into its container", () => {
    androidGenerator.configure(dir, app(), dir);
    // Lynx draws an element's box-shadow and outline in the view of the
    // UIShadowProxy it wraps the element in, which holds the element's view:
    // moving only the element's view left them on the page. With a proxy, its
    // view goes into the frame and back instead.
    const kotlin = readFileSync(
      path.join(
        dir,
        'app/src/main/java/dev/angularlynx/shell/HostElementUI.kt',
      ),
      'utf8',
    );
    expect(kotlin).toContain('get() = shadowProxy?.view ?: mView');
    const show = kotlin.slice(kotlin.indexOf('fun showChildren('));
    expect(show.slice(0, show.indexOf('\n    }'))).toContain(
      'hosted.addView(outer, FrameLayout.LayoutParams(width, height))',
    );
    // On the way back the proxy goes in the element's place among the
    // parent's children, and is laid out again to fill its parent's view.
    const back = kotlin.slice(kotlin.indexOf('fun returnChildren()'));
    const returned = back.slice(0, back.indexOf('\n    }'));
    expect(returned).toContain('val placed: LynxBaseUI = proxy ?: this');
    // A shadow given while it's in the frame wraps the element in a new proxy
    // whose view Lynx puts on the page: adding it again there threw.
    expect(returned).toContain(
      '(outer.parent as? ViewGroup)?.removeView(outer)',
    );
    expect(returned).not.toContain('hosted.removeView(outer)');
    expect(returned).toContain('proxy?.view?.scrollTo(0, 0)');
    expect(returned).toContain('proxy?.layout()');
    // The proxy draws the shadow around the element's place on the page, so
    // in the frame its view covers the element's frame and is scrolled by
    // that place, and the element's stays at that place inside it: at the
    // frame's top left. Not moved up and left: with a negative place the
    // proxy's view started inside the element, and a native control in that
    // strip got no touches.
    const layout = kotlin.slice(kotlin.indexOf('private fun layOutInFrame()'));
    expect(layout).toContain('proxy.view.layout(0, 0, width, height)');
    expect(layout).toContain('proxy.view.scrollTo(left, top)');
    expect(layout).not.toContain('-left, -top');
    expect(layout).toContain(
      'mView.layout(left, top, left + width, top + height)',
    );
    expect(kotlin).toContain('host.outerView.layoutParams');
  });

  it("cancels a hosted child's tap when a scroll-view outside the LynxView starts scrolling", () => {
    androidGenerator.configure(dir, app(), dir);
    // A scroll-view that starts scrolling tells the LynxContext, which tells
    // only the dispatcher it holds: the frame's own never heard, and a short
    // drag in a sheet's list also tapped the row. While a touch in the frame
    // lasts, the frame's dispatcher is the context's, passing each call on to
    // the one it replaced, so the LynxView's and another host's hear it too.
    const kotlin = readFileSync(
      path.join(
        dir,
        'app/src/main/java/dev/angularlynx/shell/HostElementUI.kt',
      ),
      'utf8',
    );
    const dispatcher = kotlin.slice(
      kotlin.indexOf('private class HostedTouchEventDispatcher'),
    );
    expect(dispatcher).toContain('TouchEventDispatcher(context.lynxUIOwner)');
    for (const call of [
      'onGestureRecognized()',
      'onGestureRecognized(ui)',
      'onGestureRecognized(sign)',
      'onPropsChanged(ui)',
      'reset()',
    ]) {
      expect(dispatcher).toContain(`super.${call}\n`);
      expect(dispatcher).toContain(`below?.${call}\n`);
    }
    expect(dispatcher).toContain(
      'super.isTouchMoving() || below?.isTouchMoving() == true',
    );
    // It takes itself out of the chain wherever it is, since two frames'
    // touches can end in either order, rather than putting back what it
    // found, which may be a dispatcher whose touch has ended.
    const end = dispatcher.slice(dispatcher.indexOf('fun endTouch()'));
    expect(end).toContain('context.touchEventDispatcher = next');
    expect(end).toContain('above.below = next');
    // It's the context's from DOWN, and leaves on UP or CANCEL even if the
    // dispatch throws, or when the window goes without either.
    const frame = kotlin.slice(
      kotlin.indexOf('override fun dispatchTouchEvent'),
      kotlin.indexOf('private class HostedTouchEventDispatcher'),
    );
    expect(frame).toMatch(
      /action == MotionEvent\.ACTION_DOWN\) \{[^}]*dispatcher\.beginTouch\(\)/,
    );
    expect(frame).toMatch(
      /\} finally \{[^}]*ACTION_CANCEL\) \{\s*dispatcher\.endTouch\(\)/,
    );
    expect(frame).toMatch(
      /override fun onDetachedFromWindow\(\) \{\s*dispatcher\.endTouch\(\)/,
    );
    // A DOWN neither Lynx nor a view in the frame takes sends the frame no
    // UP or CANCEL, so it leaves then.
    expect(frame).toContain(
      'if (!handled && action == MotionEvent.ACTION_DOWN) dispatcher.endTouch()',
    );
  });

  it("gives a hosted child's touches their places on the page and in the child", () => {
    androidGenerator.configure(dir, app(), dir);
    // The frame's coordinates are the element's own, but Lynx sends the
    // event's as pageX and pageY, and takes the target's place on the page
    // away from them for x and y: pageX was measured from the element, and x
    // was off by the element's place. The frame maps the event onto the page
    // as Lynx measures it, and the element hit-tests with the touch mapped
    // back to the frame meanwhile, so the touch still reaches the right child.
    const kotlin = readFileSync(
      path.join(
        dir,
        'app/src/main/java/dev/angularlynx/shell/HostElementUI.kt',
      ),
      'utf8',
    );
    const onPage = kotlin.slice(
      kotlin.indexOf('private inline fun <T> dispatchOnPage('),
    );
    const body = onPage.slice(0, onPage.indexOf('\n\n'));
    expect(body).toContain(
      'if (!toPage.invert(toFrame)) return@withWindowShift block()',
    );
    expect(body).toContain('host.pageToFrame = toFrame');
    expect(body).toContain('ev.transform(toPage)');
    // Mapped back, even if the dispatch throws: the views in the frame get
    // the event next, in the frame's coordinates.
    expect(body).toMatch(
      /\} finally \{\s*ev\.transform\(toFrame\)\s*host\.pageToFrame = null/,
    );
    // Measured through the views, as Lynx measures a target's place for x
    // and y, so taking a child's away leaves the touch's place in the child.
    // From the frame, not the element: Lynx puts an element's transform on
    // its view, which moves it inside the frame, and the element's place
    // counted that twice. The whole matrix, not just the frame's place: in a
    // container that scales the frame, the child's place is in the page's
    // units.
    const toPage = kotlin.slice(kotlin.indexOf('private fun frameToPage()'));
    for (const point of [
      'PointF(0f, 0f)',
      'PointF(1f, 0f)',
      'PointF(0f, 1f)',
    ]) {
      expect(toPage).toContain(
        `ViewHelper.convertPointFromViewToAnother(this, page, ${point})`,
      );
    }
    expect(kotlin).not.toContain('convertRectFromUIToRootUI');
    expect(kotlin).not.toContain('ev.offsetLocation(');
    expect(kotlin).toContain(
      'dispatchOnPage(ev) { dispatcher.blockNativeEvent(ev) }',
    );
    // It measures the slide from where the DOWN it was given went down.
    expect(kotlin).toContain(
      'dispatchOnPage(ev) { dispatcher.consumeSlideEvent(ev) }',
    );
    // Only while the frame dispatches: the page's dispatcher hit-tests the
    // element from its parent, in the element's own coordinates.
    expect(kotlin).toContain(
      'override fun hitTest(x: Float, y: Float, ignoreUserInteraction: Boolean): EventTarget',
    );
    expect(kotlin).toContain(
      'val toFrame = pageToFrame ?: return super.hitTest(x, y, ignoreUserInteraction)',
    );
    expect(kotlin).toContain('toFrame.mapPoints(point)');
  });

  it("adds the hosted frame's window place to a touch, for a window that doesn't fill the screen", () => {
    androidGenerator.configure(dir, app(), dir);
    // Lynx's ViewHelper goes from one window's views to another's without
    // the windows' places on the screen, so in a PopupWindow pageX and pageY
    // were off by the window's place (issue #1105). Moving the touch alone
    // would put x and y off instead, since Lynx measures the target the same
    // way: the frame's matrix carries the place while the frame dispatches,
    // so Lynx measures both through it.
    const kotlin = readFileSync(
      path.join(
        dir,
        'app/src/main/java/dev/angularlynx/shell/HostElementUI.kt',
      ),
      'utf8',
    );
    expect(kotlin).toContain(
      'override fun getMatrix(): Matrix = measuredMatrix ?: super.getMatrix()',
    );
    const onPage = kotlin.slice(
      kotlin.indexOf('private inline fun <T> dispatchOnPage('),
    );
    const body = onPage.slice(0, onPage.indexOf('\n\n'));
    // Set before frameToPage() measures the frame, so the touch and its
    // target both get the place.
    expect(body).toMatch(/withWindowShift \{\s*val toPage = frameToPage\(\)/);
    // Put back even if the dispatch throws.
    expect(kotlin).toMatch(
      /val outer = measuredMatrix\s*measuredMatrix = windowShift\(\)\s*try \{\s*return block\(\)\s*\} finally \{\s*measuredMatrix = outer/,
    );
    // Lynx fires a long press later, from a copy of the moved DOWN, and
    // measures its target again then: without the place, its x and y were
    // off by it.
    expect(kotlin).toContain(
      'HostedTouchEventDispatcher(host.lynxContext) { block -> withWindowShift(block) }',
    );
    expect(kotlin).toContain(
      'override fun fireLongpress(e: MotionEvent) {\n            measureInFrame { super.fireLongpress(e) }',
    );
    const shift = kotlin.slice(kotlin.indexOf('private fun windowShift()'));
    // In the LynxView's own window, Lynx measures right without it.
    expect(shift).toContain('if (root === pageRoot) return null');
    // The frame's window less the LynxView's: Lynx took the frame's root for
    // the LynxView's, so the frame's window's place is what it left out. The
    // other way round would double the error rather than undo it.
    expect(shift).toMatch(
      /val here = windowOrigin\(root\)\s*val there = windowOrigin\(pageRoot\)\s*val shift = floatArrayOf\(here\.x - there\.x, here\.y - there\.y\)/,
    );
    // Taken back through the views above the frame, in case one scales it.
    expect(shift).toContain('rootToParent.mapVectors(shift)');
    // The root's own matrix too, when the frame sits right in the root:
    // ViewHelper hands a point from the root to itself back unchanged, but
    // Lynx's way up from the frame goes through that matrix.
    expect(shift).toMatch(
      /if \(parentView === root\) \{[^}]*parentToRoot\.set\(root\.matrix\)/,
    );
    expect(shift).toContain(
      'return Matrix(super.getMatrix()).apply { postTranslate(shift[0], shift[1]) }',
    );
    // The window's place, not the root view's, whose own transform Lynx
    // already counts on its way up.
    expect(kotlin).toContain('root.getLocationOnScreen(onScreen)');
    expect(kotlin).toContain('root.getLocationInWindow(inWindow)');
  });

  it("leaves Lynx's INFO lines out of a release build's Android log", () => {
    androidGenerator.configure(dir, app(), dir);
    const application = readFileSync(
      path.join(
        dir,
        'app/src/main/java/dev/angularlynx/shell/ShellApplication.kt',
      ),
      'utf8',
    );
    // Lynx's release libraries log every touch, flush, layout and module
    // call at INFO, each a JNI call into android.util.Log on the engine
    // thread. Only a build that isn't debuggable leaves them out: the debug
    // build `ng serve --platform android` installs keeps them.
    expect(application).toMatch(
      /if \(\(applicationInfo\.flags and ApplicationInfo\.FLAG_DEBUGGABLE\) == 0\) \{\s+LLog\.setMinimumLoggingLevel\(LLog\.WARN\)\s+\}/,
    );
    // After init, which loads Lynx's native library: before it, the call
    // does nothing.
    expect(application.indexOf('LynxEnv.inst().init(')).toBeGreaterThan(-1);
    expect(
      application.indexOf('LLog.setMinimumLoggingLevel(LLog.WARN)'),
    ).toBeGreaterThan(application.indexOf('LynxEnv.inst().init('));
  });

  it('hides the splash screen ahead of the frames its check cancels', () => {
    androidGenerator.configure(dir, app(), dir);
    const module = readFileSync(
      path.join(dir, 'app/src/main/java/dev/angularlynx/shell/ShellModule.kt'),
      'utf8',
    );
    // An asynchronous message, which the sync barrier each canceled frame
    // schedules doesn't hold back: an ordinary one waited a frame more.
    expect(module).toContain(
      'private val beforeNextFrame = HandlerCompat.createAsync(Looper.getMainLooper())',
    );
    expect(module).toContain(
      'beforeNextFrame.post { host.hideSplashScreen() }',
    );
  });

  it("gives Lynx the color scheme, the app's own choice over the phone's", () => {
    androidGenerator.configure(dir, app(), dir);
    const shell = (file: string) =>
      readFileSync(
        path.join(dir, 'app/src/main/java/dev/angularlynx/shell', file),
        'utf8',
      );
    const activity = shell('MainActivity.kt');
    // From the first frame, for the media queries Lynx evaluates itself.
    expect(activity).toContain('setColorScheme(builtColorScheme)');
    // On every switch, and after a load, which gives the new engine the
    // scheme the LynxView was built with.
    expect(activity).toMatch(
      /override fun onConfigurationChanged[\s\S]*?applyColorScheme\(newConfig\)/,
    );
    expect(activity).toMatch(
      /override fun onLoadSuccess\(\) \{[\s\S]*?appliedColorScheme = builtColorScheme\s+applyColorScheme\(/,
    );
    expect(activity).toContain('colorSchemeOverride?.let { return it }');
    expect(activity).toContain('lynxView.updateColorScheme(scheme)');
    // A reload starts from the phone's again, as the runtime does.
    expect(activity).toMatch(
      /DevServer\.register\(this\) \{\s+colorSchemeOverride = null/,
    );
    // Lynx takes it only on the UI thread.
    expect(shell('ShellModule.kt')).toContain(
      'main.post { host.setColorScheme(scheme) }',
    );
  });

  it('gives the system bars the scheme the page is drawn in', () => {
    androidGenerator.configure(dir, app(), dir);
    const activity = readFileSync(
      path.join(dir, 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt'),
      'utf8',
    );
    // Every scheme Lynx is given goes to the window first, even one Lynx
    // already has: a reload leaves the window as it was.
    expect(activity).toMatch(
      /private fun applyColorScheme\(config: Configuration\) \{\s+val scheme = colorScheme\(config\)\s+updateWindowAppearance\(scheme\)\s+if \(scheme == appliedColorScheme\) return/,
    );
    // Again once the splash screen is removed, which before Android 13 sets
    // the bars back to the theme's, whatever the window was last given.
    expect(activity).toMatch(
      /splash\.remove\(\)\s+(\/\/.*\s+)*windowColorScheme = null\s+updateWindowAppearance\(colorScheme\(resources\.configuration\)\)/,
    );
    // From before the first frame, in the phone's scheme.
    expect(activity).toMatch(
      /updateWindowAppearance\(colorScheme\(resources\.configuration\), launching = true\)\s+(\/\/.*\s+)*super\.onCreate/,
    );
    // The icons, and the navigation bar's scrim, from the page's scheme
    // rather than the phone's, worked out when asked: androidx runs the
    // first call's setup again on every configuration change.
    expect(activity).toContain(
      'val dark = { res: Resources -> colorScheme(res.configuration) == LynxColorScheme.DARK }',
    );
    expect(activity).toContain(
      'statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT, dark)',
    );
    expect(activity).toContain(
      'navigationBarStyle = SystemBarStyle.auto(LIGHT_SCRIM, DARK_SCRIM, dark)',
    );
    // The background behind the bars with "edgeToEdge": false, too.
    expect(activity).toContain(
      'window.setBackgroundDrawable(ColorDrawable(windowBackground(scheme == LynxColorScheme.DARK)))',
    );
    // Nothing else sets them from the phone's scheme.
    const code = activity.replace(/\/\/.*$/gm, '');
    expect(code.match(/enableEdgeToEdge\(/g)?.length).toBe(1);
  });

  it("keeps Android's focus highlight off the page", () => {
    androidGenerator.configure(dir, app(), dir);
    const activity = readFileSync(
      path.join(dir, 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt'),
      'utf8',
    );
    // Out of touch mode (after any key press) the focused LynxView would
    // otherwise be drawn under a 12% black, darkening every color (#362).
    expect(activity).toContain('lynxView.defaultFocusHighlightEnabled = false');
  });

  it('tells Lynx and the app the window and LynxView sizes before the LynxView is measured at them', () => {
    androidGenerator.configure(dir, app(), dir);
    const activity = readFileSync(
      path.join(dir, 'app/src/main/java/dev/angularlynx/shell/MainActivity.kt'),
      'utf8',
    );
    // A fold, a rotation or a split-screen resize measures the container,
    // which fills the window, before the LynxView: it hands both sizes on
    // first.
    const measure = activity.slice(
      activity.indexOf('override fun onMeasure('),
      activity.indexOf('container.addView'),
    );
    expect(measure).toContain('updateSizes(');
    expect(measure.indexOf('updateSizes(')).toBeLessThan(
      measure.indexOf('super.onMeasure('),
    );
    // In Lynx's foldable guide's order: the window's size, which rpx follows
    // and which lays nothing out by itself, then the viewport, then the
    // global props. Nothing when neither size changed.
    const update = activity.slice(activity.indexOf('private fun updateSizes('));
    const body = update.slice(0, update.indexOf('\n    }'));
    expect(body).toMatch(
      /if \(window == windowSize && viewport == viewportSize\) return/,
    );
    const metrics = body.indexOf(
      'lynxView.updateScreenMetrics(window.width, window.height)',
    );
    const viewport = body.indexOf('lynxView.updateViewport(');
    const props = body.indexOf('sendGlobalProps()');
    expect(metrics).toBeGreaterThan(-1);
    expect(viewport).toBeGreaterThan(metrics);
    expect(props).toBeGreaterThan(viewport);
    // LynxViewport reads them in dp.
    for (const [key, axis] of [
      ['screenWidth', 'width'],
      ['screenHeight', 'height'],
      ['viewportWidth', 'width'],
      ['viewportHeight', 'height'],
    ]) {
      expect(activity).toMatch(
        new RegExp(`props\\["${key}"\\] = it\\.${axis} / density`),
      );
    }
  });
});

describe('findAndroidSdk', () => {
  it('prefers ANDROID_HOME, then ANDROID_SDK_ROOT', () => {
    const sdk = mkdtempSync(path.join(os.tmpdir(), 'sdk-'));
    try {
      expect(findAndroidSdk({ ANDROID_HOME: sdk })).toBe(sdk);
      expect(
        findAndroidSdk({ ANDROID_HOME: '/missing', ANDROID_SDK_ROOT: sdk }),
      ).toBe(sdk);
    } finally {
      rmSync(sdk, { recursive: true });
    }
  });

  it('falls back to the Android Studio default location', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'home-'));
    const original = process.env['HOME'];
    process.env['HOME'] = home;
    try {
      const studio =
        process.platform === 'darwin'
          ? path.join(home, 'Library/Android/sdk')
          : path.join(home, 'Android/Sdk');
      expect(findAndroidSdk({})).toBeUndefined();
      mkdirSync(studio, { recursive: true });
      expect(findAndroidSdk({})).toBe(studio);
    } finally {
      process.env['HOME'] = original;
      rmSync(home, { recursive: true });
    }
  });
});

describe('androidGenerator.leaveOut', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-android-'));
    cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const shell = (main = 'main') =>
    path.join(dir, `app/src/${main}/java/dev/angularlynx/shell`);
  // The optional modules an app turns on keep their MainActivity lines, so
  // those don't change with the canvas's.
  const withEveryModule = app({
    permissions: {
      camera: 'Takes a photo',
      biometrics: 'Unlock',
      tracking: 'Shows you ads',
      nfc: 'Reads cards',
      savePhotos: 'Save',
      microphone: 'Records voice notes',
      contacts: 'Finds your friends',
      nowPlaying: 'Shows your song',
      photos: { reason: 'x', android: true },
      reminders: { reason: 'Shows what is due today', googleTasks: true },
      location: 'Shows shops near you',
      notifications: 'Reminds you',
      motion: 'Counts your steps',
      stepHistory: 'Shows your steps today',
      health: { reason: 'Shows your sleep', data: ['sleep'] },
    },
    filePicker: true,
    backgroundRefresh: true,
    syncedStorage: true,
    widgets: [{ id: 'walk', name: 'Walk', sizes: ['small'] }],
    liveActivities: [{ kind: 'timer' }],
    watchApp: true,
    storeReview: true,
    inAppPurchases: true,
    map: { androidApiKey: 'AIza-key' },
    pay: {
      country: 'GB',
      android: { environment: 'test', tokenization: { gateway: 'example' } },
    },
    games: { android: { projectId: '123456789012' } },
    googleSignIn: { webClientId: '1234-web.apps.googleusercontent.com' },
    calendar: true,
    walletPasses: true,
    shareTarget: { mimeTypes: ['text/plain'] },
    wifi: { join: true },
    motion: true,
    backgroundAudio: true,
    pushNotifications: true,
  });
  const mainActivity = () =>
    readFileSync(path.join(shell(), 'MainActivity.kt'), 'utf8');

  it('keeps everything for an app that draws', () => {
    const before = mainActivity();
    androidGenerator.leaveOut(
      dir,
      { canvas: true, webgl: true, secureRandom: true, webSocket: true },
      withEveryModule,
    );
    expect(mainActivity()).toBe(before);
    for (const file of ANDROID_CANVAS_SOURCES) {
      expect(existsSync(path.join(shell(), file))).toBe(true);
    }
  });

  it('takes out the canvas sources and the lines that register them', () => {
    androidGenerator.leaveOut(
      dir,
      { canvas: false, webgl: false, secureRandom: true, webSocket: true },
      withEveryModule,
    );
    for (const file of ANDROID_CANVAS_SOURCES) {
      expect(existsSync(path.join(shell(), file))).toBe(false);
    }
    expect(mainActivity()).not.toContain('angular-lynx:canvas');
    // The modules and elements around them stay.
    expect(mainActivity()).toContain('registerModule(AssetsModule.NAME');
    expect(mainActivity()).toContain(
      'addBehaviors(XElementBehaviors().create())',
    );
  });

  it('leaves no file that needs what it took out', () => {
    // Every name the files taken out declare at their top level (a class, an
    // object, a function, a value), which another file of the package could
    // use: AssetsModule.kt used WebGLModule.kt's wordsFromBytes() until it
    // moved to ModuleBytes.kt.
    const declared = new Set<string>();
    for (const file of ANDROID_CANVAS_SOURCES) {
      const source = readFileSync(path.join(shell(), file), 'utf8');
      for (const [, name] of source.matchAll(
        /^(?:(?:internal|public|abstract|open|data|sealed|enum|const)\s+)*(?:class|interface|object|fun|val|var)\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?(\w+)/gm,
      )) {
        declared.add(name!);
      }
    }
    expect(declared).toContain('bitmapOf');
    expect(declared).toContain('CanvasRegistry');
    androidGenerator.leaveOut(
      dir,
      { canvas: false, webgl: false, secureRandom: true, webSocket: true },
      withEveryModule,
    );
    const names = new RegExp(`\\b(${[...declared].join('|')})\\b`);
    for (const main of ['main', 'debug', 'release']) {
      for (const file of readdirSync(shell(main))) {
        const source = readFileSync(path.join(shell(main), file), 'utf8')
          // What a comment names isn't code.
          .replace(/\/\/.*$/gm, '')
          .replace(/\/\*[\s\S]*?\*\//g, '');
        expect(source.match(names)?.[0], file).toBeUndefined();
      }
    }
  });

  describe('for an app that draws only in 2D', () => {
    const module = () =>
      readFileSync(path.join(shell(), 'WebGLModule.kt'), 'utf8');

    it('takes out the WebGL2 context, and keeps the rest of the canvas and its registration', () => {
      const before = mainActivity();
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: false, secureRandom: true, webSocket: true },
        withEveryModule,
      );
      for (const file of ANDROID_WEBGL_SOURCES) {
        expect(existsSync(path.join(shell(), file)), file).toBe(false);
      }
      for (const file of ANDROID_CANVAS_SOURCES.filter(
        (file) => !(ANDROID_WEBGL_SOURCES as readonly string[]).includes(file),
      )) {
        expect(existsSync(path.join(shell(), file)), file).toBe(true);
      }
      expect(mainActivity()).toBe(before);
    });

    it("takes the module's WebGL2 methods out, and keeps its 2D and image methods", () => {
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: false, secureRandom: true, webSocket: true },
        withEveryModule,
      );
      const source = module();
      expect(source).not.toMatch(/^\s*\/\/ \/?angular-lynx:webgl$/m);
      expect(source).not.toMatch(
        /fun (create|run|destroy|encodeImage)\(contextId/,
      );
      expect(source).toContain('fun create2D(');
      expect(source).toContain('fun decodeImage(');
      expect(source).toContain('fun videoSize(');
      expect(source).toContain('override fun destroy()');
      expect(source).toContain('private fun encodeFailed(');
    });

    it('leaves no code that needs the WebGL2 context', () => {
      const declared = new Set<string>();
      for (const file of ANDROID_WEBGL_SOURCES) {
        const source = readFileSync(path.join(shell(), file), 'utf8');
        for (const [, name] of source.matchAll(
          /^(?:(?:internal|public|abstract|open|data|sealed|enum|const)\s+)*(?:class|interface|object|fun|val|var)\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?(\w+)/gm,
        )) {
          declared.add(name!);
        }
      }
      expect(declared).toContain('WebGLContext');
      expect(declared).toContain('WebGLOps');
      // Declared in WebGLModule.kt for the WebGL2 context alone, and taken
      // out with its lines.
      declared.add('DrawingBufferPixels');
      androidGenerator.leaveOut(
        dir,
        { canvas: true, webgl: false, secureRandom: true, webSocket: true },
        withEveryModule,
      );
      const names = new RegExp(`\\b(${[...declared].join('|')})\\b`);
      for (const main of ['main', 'debug', 'release']) {
        for (const file of readdirSync(shell(main))) {
          const source = readFileSync(path.join(shell(main), file), 'utf8')
            .replace(/\/\/.*$/gm, '')
            .replace(/\/\*[\s\S]*?\*\//g, '');
          expect(source.match(names)?.[0], file).toBeUndefined();
        }
      }
    });
  });
});

describe('shareTargetEntries', () => {
  it('writes nothing for an app that is not a share target', () => {
    expect(shareTargetEntries(app())).toBe('');
  });

  it('takes each type for one thing and for several, and links as the text Android shares them as', () => {
    expect(
      shareTargetEntries(
        app({
          shareTarget: {
            mimeTypes: ['text/uri-list', 'image/*', 'text/plain'],
          },
        }),
      ),
    ).toBe(
      ['SEND', 'SEND_MULTIPLE']
        .flatMap((action) => [
          '<intent-filter>',
          `    <action android:name="android.intent.action.${action}" />`,
          '    <category android:name="android.intent.category.DEFAULT" />',
          '    <data android:mimeType="text/uri-list" />',
          '    <data android:mimeType="text/plain" />',
          '    <data android:mimeType="image/*" />',
          '</intent-filter>',
        ])
        .join('\n'),
    );
  });
});

describe('backgroundAudioEntries', () => {
  it('writes nothing for an app without backgroundAudio', () => {
    expect(backgroundAudioEntries(app())).toBe('');
  });

  it('declares the media playback service, not exported', () => {
    expect(backgroundAudioEntries(app({ backgroundAudio: true }))).toBe(
      [
        '<service',
        '    android:name=".AudioPlaybackService"',
        '    android:exported="false"',
        '    android:foregroundServiceType="mediaPlayback" />',
      ].join('\n'),
    );
  });
});

describe('backgroundRecordingEntries', () => {
  it('writes nothing for an app without backgroundRecording', () => {
    expect(backgroundRecordingEntries(app())).toBe('');
  });

  it('declares the recording service, not exported, stopping with the task', () => {
    expect(
      backgroundRecordingEntries(
        app({
          backgroundRecording: true,
          permissions: { microphone: 'Records your meetings' },
        }),
      ),
    ).toBe(
      [
        '<service',
        '    android:name=".RecordingService"',
        '    android:exported="false"',
        '    android:stopWithTask="true"',
        '    android:foregroundServiceType="microphone" />',
      ].join('\n'),
    );
  });
});

describe('backgroundLocationEntries', () => {
  it('writes nothing for an app without backgroundLocation', () => {
    expect(backgroundLocationEntries(app())).toBe('');
  });

  it('declares the location service, not exported, stopping with the task', () => {
    expect(
      backgroundLocationEntries(
        app({
          backgroundLocation: true,
          permissions: { location: 'Follows your run' },
        }),
      ),
    ).toBe(
      [
        '<service',
        '    android:name=".LocationService"',
        '    android:exported="false"',
        '    android:stopWithTask="true"',
        '    android:foregroundServiceType="location" />',
      ].join('\n'),
    );
  });
});

describe('backgroundRefreshEntries', () => {
  it('writes nothing for an app without backgroundRefresh', () => {
    expect(backgroundRefreshEntries(app())).toBe('');
  });

  it('declares the job, which only Android can start', () => {
    expect(backgroundRefreshEntries(app({ backgroundRefresh: true }))).toBe(
      [
        '<service',
        '    android:name=".BackgroundRefreshService"',
        '    android:exported="false"',
        '    android:permission="android.permission.BIND_JOB_SERVICE" />',
      ].join('\n'),
    );
  });
});

describe('watchAppEntries', () => {
  it('writes nothing for an app without watchApp', () => {
    expect(watchAppEntries(app())).toBe('');
  });

  it('declares the service for what the watch asks, and that alone', () => {
    const entries = watchAppEntries(app({ watchApp: true }));
    expect(entries).toContain('android:name=".WatchAppService"');
    expect(entries).toContain(
      'com.google.android.gms.wearable.REQUEST_RECEIVED',
    );
    // The path the shell answers at.
    const [, path_] = /android:path="([^"]+)"/.exec(entries)!;
    expect(
      readFileSync(
        path.join(TEMPLATES_DIR, 'android', ANDROID_WATCH_APP_SOURCES[1]),
        'utf8',
      ),
    ).toContain(`const val WATCH_REQUEST = "${path_}"`);
  });

  it("keeps the capability's list, which only Google Play services reads, from the resource shrinker", () => {
    const [, , values, keep] = ANDROID_WATCH_APP_SOURCES.map((file) =>
      readFileSync(path.join(TEMPLATES_DIR, 'android', file), 'utf8'),
    );
    expect(values).toContain('<string-array name="android_wear_capabilities"');
    expect(values).toContain('<item>angular_lynx_phone</item>');
    expect(keep).toContain('tools:keep="@array/android_wear_capabilities"');
  });
});

describe('locationRegionEntries', () => {
  it('writes nothing for an app without permissions.locationAlways', () => {
    expect(
      locationRegionEntries(app({ permissions: { location: 'Shops' } })),
    ).toBe('');
  });

  it('declares the area receiver, not exported', () => {
    expect(
      locationRegionEntries(
        app({
          permissions: { location: 'Shops', locationAlways: 'Arrivals' },
        }),
      ),
    ).toBe(
      '<receiver android:name=".GeolocationRegionReceiver" android:exported="false" />',
    );
  });
});

describe('notificationsEntries', () => {
  it('writes nothing for an app without permissions.notifications', () => {
    expect(notificationsEntries(app())).toBe('');
  });

  it('declares the alarm receiver, not exported, and the one that restores the alarms', () => {
    const entries = notificationsEntries(
      app({ permissions: { notifications: 'Reminds you' } }),
    );
    expect(entries).toContain(
      '<receiver android:name=".NotificationAlarmReceiver" android:exported="false" />',
    );
    expect(entries).toContain(
      '<receiver android:name=".NotificationRestoreReceiver" android:exported="true">',
    );
    for (const action of [
      'BOOT_COMPLETED',
      'MY_PACKAGE_REPLACED',
      'TIME_SET',
      'TIMEZONE_CHANGED',
    ]) {
      expect(entries).toContain(
        `<action android:name="android.intent.action.${action}" />`,
      );
    }
  });
});

describe('pushNotificationsEntries', () => {
  it('writes nothing for an app without pushNotifications', () => {
    expect(
      pushNotificationsEntries(app({ permissions: { notifications: 'News' } })),
    ).toBe('');
  });

  it("declares Firebase's service, registers by installation ID and not before the app asks, and posts to the first channel with the notifications' icon", () => {
    const entries = pushNotificationsEntries(
      app({
        pushNotifications: true,
        permissions: { notifications: 'News' },
        notifications: {
          channels: [
            { id: 'messages', name: 'Messages' },
            { id: 'news', name: 'News' },
          ],
        },
      }),
    );
    expect(entries).toBe(
      [
        '<service android:name=".PushMessagingService" android:exported="false">',
        '    <intent-filter>',
        '        <action android:name="com.google.firebase.MESSAGING_EVENT" />',
        '    </intent-filter>',
        '</service>',
        '<meta-data android:name="firebase_messaging_installation_id_enabled" android:value="true" />',
        '<meta-data android:name="firebase_messaging_auto_init_enabled" android:value="false" />',
        '<meta-data android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="messages" />',
        '<meta-data android:name="com.google.firebase.messaging.default_notification_icon" android:resource="@drawable/ic_angular_lynx_notification" />',
      ].join('\n'),
    );
  });
});

describe('googleServicesXml', () => {
  it("writes the app's client's values, as Google's plugin would, kept from the shrinker", () => {
    expect(
      googleServicesXml(
        googleServicesJson('com.example.chat'),
        'google-services.json',
        'com.example.chat',
      ),
    ).toBe(
      [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<!-- Written by @blotch/angular-lynx-native from pushNotifications.android.googleServicesFile in angular.json. -->',
        '<resources xmlns:tools="http://schemas.android.com/tools" tools:keep="@string/google_app_id,@string/gcm_defaultSenderId,@string/google_api_key,@string/project_id,@string/google_storage_bucket">',
        '    <string name="google_app_id" translatable="false">1:42:android:abc</string>',
        '    <string name="gcm_defaultSenderId" translatable="false">42</string>',
        '    <string name="google_api_key" translatable="false">AIza-key</string>',
        '    <string name="project_id" translatable="false">chat-app</string>',
        '    <string name="google_storage_bucket" translatable="false">chat-app.appspot.com</string>',
        '</resources>',
        '',
      ].join('\n'),
    );
  });

  it("keeps the file's name, which may hold --, out of the XML comment", () => {
    const xml = googleServicesXml(
      googleServicesJson('com.example.chat'),
      'firebase/google-services--prod.json',
      'com.example.chat',
    );
    // XML forbids -- inside a comment, so the Android build would reject
    // the resources.
    for (const [, comment] of xml.matchAll(/<!--([\s\S]*?)-->/g)) {
      expect(comment).not.toContain('--');
    }
  });

  it('picks the client for the app among several, and leaves out a bucket the project has none of', () => {
    const json = JSON.parse(googleServicesJson('com.example.other'));
    json.client.push(
      JSON.parse(googleServicesJson('com.example.chat', 'def')).client[0],
    );
    delete json.project_info.storage_bucket;
    const xml = googleServicesXml(
      JSON.stringify(json),
      'google-services.json',
      'com.example.chat',
    );
    expect(xml).toContain('>1:42:android:def<');
    expect(xml).not.toContain('google_storage_bucket');
  });

  it('fails for a file without a client for the app, naming the packages it has', () => {
    expect(() =>
      googleServicesXml(
        googleServicesJson('com.example.other'),
        'google-services.json',
        'com.example.chat',
      ),
    ).toThrow(
      "google-services.json has no Android app with the package name com.example.chat, angular.json's appId (it has com.example.other).",
    );
    expect(() =>
      googleServicesXml(
        JSON.stringify({ project_info: {}, client: [{}] }),
        'google-services.json',
        'com.example.chat',
      ),
    ).toThrow(/package name com\.example\.chat, angular.json's appId\. Add/);
  });

  it("fails for a file that isn't the Firebase console's, saying what it lacks", () => {
    const fails = (json: string) => () =>
      googleServicesXml(json, 'firebase.json', 'com.example.chat');
    expect(fails('{')).toThrow(
      "firebase.json isn't a google-services.json the Firebase console gives: it isn't JSON.",
    );
    expect(fails('null')).toThrow(/it has no project_info/);
    expect(fails('{"project_info":{}}')).toThrow(/it has no client list/);
    /** googleServicesJson()'s file, with the fields these cases take out. */
    type Fixture = {
      project_info: { project_number?: string; project_id: string };
      client: [
        {
          client_info: { mobilesdk_app_id?: string };
          api_key: { current_key: string }[];
        },
      ];
    };
    for (const [key, change] of [
      [
        'mobilesdk_app_id',
        (json: Fixture) => delete json.client[0].client_info.mobilesdk_app_id,
      ],
      [
        'project_number',
        (json: Fixture) => delete json.project_info.project_number,
      ],
      ['api_key', (json: Fixture) => (json.client[0].api_key = [])],
      ['project_id', (json: Fixture) => (json.project_info.project_id = '')],
    ] as const) {
      const json = JSON.parse(
        googleServicesJson('com.example.chat'),
      ) as Fixture;
      change(json);
      expect(fails(JSON.stringify(json))).toThrow(`it has no ${key}.`);
    }
  });
});

describe('notificationChannelsXml', () => {
  it('lists each channel across the four arrays, escaped, with an empty description for one without', () => {
    const xml = notificationChannelsXml([
      { id: 'reminders', name: "Kid's & pets", importance: 'high' },
      {
        id: 'news',
        name: 'News',
        importance: 'low',
        description: '@daily <digest>',
      },
    ]);
    expect(xml).toContain(
      [
        '    <string-array name="angular_lynx_notification_channel_ids" translatable="false">',
        '        <item>reminders</item>',
        '        <item>news</item>',
        '    </string-array>',
        '    <string-array name="angular_lynx_notification_channel_names" translatable="false">',
        "        <item>Kid\\'s &amp; pets</item>",
        '        <item>News</item>',
        '    </string-array>',
        '    <string-array name="angular_lynx_notification_channel_levels" translatable="false">',
        '        <item>high</item>',
        '        <item>low</item>',
        '    </string-array>',
        '    <string-array name="angular_lynx_notification_channel_descriptions" translatable="false">',
        '        <item></item>',
        '        <item>\\@daily &lt;digest&gt;</item>',
        '    </string-array>',
      ].join('\n'),
    );
  });

  it("matches the template's, which an app without channels gets", () => {
    const template = readFileSync(
      path.join(
        TEMPLATES_DIR,
        'android/app/src/main/res/values/notification_channels.xml',
      ),
      'utf8',
    );
    const items = (xml: string) =>
      xml.match(/<string-array[\s\S]*?<\/resources>/)![0];
    expect(items(template)).toBe(
      items(
        notificationChannelsXml(
          app({ permissions: { notifications: 'Reminds you' } }).notifications!
            .channels,
        ),
      ),
    );
  });
});

describe('shareTargetStringsXml', () => {
  it('lists the types for ShareTargetModule, escaped', () => {
    expect(shareTargetStringsXml(['image/*', 'application/x&y'])).toContain(
      [
        '    <string-array name="angular_lynx_share_mime_types" translatable="false">',
        '        <item>image/*</item>',
        '        <item>application/x&amp;y</item>',
        '    </string-array>',
      ].join('\n'),
    );
  });
});

describe('EdgeToEdgeOverlay', () => {
  const overlay = () =>
    readFileSync(
      path.join(
        TEMPLATES_DIR,
        'android/app/src/main/java/dev/angularlynx/shell/EdgeToEdgeOverlay.kt',
      ),
      'utf8',
    );

  // With predictive back (enableOnBackInvokedCallback), Android 13 and later
  // send back to the overlay Dialog's OnBackInvokedCallback, never as the
  // KEYCODE_BACK XElement listens for, and the Dialog cancels itself: the
  // sheet vanished without its animation and `requestclose` never came, so
  // the app still thought it open and couldn't open it again.
  it('hands the back gesture to the overlay as requestclose, ahead of the Dialog', () => {
    const source = overlay();
    expect(source).toContain(
      'onBackInvokedDispatcher.registerOnBackInvokedCallback(',
    );
    expect(source).toContain('OnBackInvokedDispatcher.PRIORITY_OVERLAY');
    expect(source).toMatch(/LynxDetailEvent\(sign, "requestclose"\)/);
    // Only where the callback exists: below Android 13 the key still comes.
    expect(source).toContain('Build.VERSION_CODES.TIRAMISU');
  });

  // XElement hides an overlay by dismissing its Dialog, which takes its
  // window off the screen, and the back callbacks with it (issue #1293).
  // Registered once, back reached the overlay only the first time it was
  // open: from the second, the Dialog's own callback, which it registers on
  // every show, made it vanish without requestclose.
  it('registers the back callback each time the overlay shows, and drops it as the overlay hides', () => {
    const source = overlay();
    expect(source).toMatch(
      /override fun onViewAttachedToWindow\(view: View\) \{\s*window\.onBackInvokedDispatcher\.registerOnBackInvokedCallback\(\s*OnBackInvokedDispatcher\.PRIORITY_OVERLAY,\s*requestClose,/,
    );
    expect(source).toMatch(
      /override fun onViewDetachedFromWindow\(view: View\) \{\s*window\.onBackInvokedDispatcher\.unregisterOnBackInvokedCallback\(requestClose\)/,
    );
    expect(source).toContain(
      'window.decorView.addOnAttachStateChangeListener(',
    );
  });
});

describe('EngineThreadHint', () => {
  const shell = (file: string) =>
    readFileSync(
      path.join(
        TEMPLATES_DIR,
        'android/app/src/main/java/dev/angularlynx/shell',
        file,
      ),
      'utf8',
    );

  // Lynx's engine thread works in bursts, which Android's scheduler starts
  // on a slow core: on a Pixel 9 Pro Fold a push took 44 ms from the tap's
  // handler to the page's first render without the session and 22 ms with it.
  it("keeps a performance hint session for Lynx's engine thread, reported over its target", () => {
    const source = shell('EngineThreadHint.kt');
    // Lynx's own name for the thread, which the session's ids are found by.
    expect(source).toContain('const val ENGINE_THREAD_NAME = "Lynx_TASM"');
    expect(source).toContain('File("/proc/self/task")');
    expect(source).toContain(
      'manager.createHintSession(threads, TARGET_NANOS)',
    );
    expect(source).toContain(
      'session.reportActualWorkDuration(REPORTED_NANOS)',
    );
    expect(source).toContain('const val REPORTED_NANOS = 2 * TARGET_NANOS');
    // A move reports no more often than the system reads reports.
    expect(source).toContain(
      'MotionEvent.ACTION_MOVE -> if (now - reportedAt < moveInterval) return',
    );
  });

  // Looking for the thread reads every thread's name in /proc on the UI
  // thread: if Lynx ever names it differently, a touch mustn't pay for that
  // each time.
  it('looks for a missing engine thread again no more than once a second', () => {
    const source = shell('EngineThreadHint.kt');
    expect(source).toContain('const val SEARCH_INTERVAL_MILLIS = 1_000L');
    const guard = source.indexOf(
      'if (missedAt?.let { now - it < SEARCH_INTERVAL_MILLIS } == true) return null',
    );
    expect(guard).toBeGreaterThan(-1);
    // The guard must come before the scan, or every touch would scan again.
    expect(source.indexOf('val threads = engineThreads()')).toBeGreaterThan(
      guard,
    );
    expect(source).toMatch(
      /if \(threads\.isEmpty\(\)\) \{\s+missedAt = now\s+return null/,
    );
  });

  it('reports each touch before Lynx gets it, on Android 12 and later, and ends with the activity', () => {
    const activity = shell('MainActivity.kt');
    expect(activity).toMatch(
      /override fun dispatchTouchEvent\(event: MotionEvent\): Boolean \{[^}]*engineThreadHint\?\.touched\(event\)\s+return super\.dispatchTouchEvent\(event\)/,
    );
    // PerformanceHintManager is API 31.
    expect(activity).toMatch(
      /if \(Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.S\) \{\s+engineThreadHint = EngineThreadHint\(this\)/,
    );
    expect(shell('EngineThreadHint.kt')).toContain(
      '@RequiresApi(Build.VERSION_CODES.S)',
    );
    expect(activity).toContain('engineThreadHint?.close()');
  });
});

// Issue #1740. ScreenReaderCatchUpTest.kt checks what it does when it's
// told these things, and the E2E's Layer 6 the elements it readies.
describe('the Android shell, when TalkBack starts with a page open', () => {
  const shell = (file: string) =>
    readFileSync(
      path.join(
        TEMPLATES_DIR,
        'android/app/src/main/java/dev/angularlynx/shell',
        file,
      ),
      'utf8',
    );

  it('listens before the page loads, and stops with it and the activity', () => {
    const activity = shell('MainActivity.kt');
    const created = activity.indexOf(
      'screenReaderCatchUp = ScreenReaderCatchUp.of(this, lynxView)',
    );
    expect(created).toBeGreaterThan(-1);
    // The first load is the last in the file: the other is a reload's.
    expect(activity.lastIndexOf('renderTemplateUrl(')).toBeGreaterThan(created);
    // Each load, so the last page's elements aren't looked for in the next's.
    expect(activity).toMatch(
      /override fun onPageStart\(url: String\?\) = runOnUiThread \{\s+screenReaderCatchUp\?\.pageStarted\(\)\s+\}/,
    );
    const closed = activity.indexOf('screenReaderCatchUp?.close()');
    expect(closed).toBeGreaterThan(activity.indexOf('fun onDestroy()'));
    expect(activity.indexOf('lynxView.destroy()')).toBeGreaterThan(closed);
  });

  it('hears of touch exploration until it stops listening', () => {
    const source = shell('ScreenReaderCatchUp.kt');
    expect(source).toMatch(
      /manager\.addTouchExplorationStateChangeListener\(listener\)\s+return \{ manager\.removeTouchExplorationStateChangeListener\(listener\) \}/,
    );
    // On the UI thread, where Lynx changes its elements.
    expect(source).toContain('Handler(Looper.getMainLooper())');
  });
});
