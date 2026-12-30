import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { androidGenerator } from './android/project.ts';
import {
  EJECT_MARKER,
  copyBundle,
  prepareProject,
  removeLegacyWorkDir,
} from './generate.ts';
import { iosGenerator } from './ios/project.ts';
import { type NativeAppOptions, resolveAppOptions } from './options.ts';
import { decodePng, encodePng } from './png.ts';

let root: string;
let dist: string;
let workDir: string;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-native-'));
  dist = path.join(root, 'dist');
  workDir = path.join(root, '.angular/cache/22.2.2/my-app/lynx-native');
  mkdirSync(path.join(dist, 'static/image'), { recursive: true });
  writeFileSync(path.join(dist, 'main.lynx.bundle'), 'bundle');
  writeFileSync(path.join(dist, 'main.web.bundle'), 'web');
  writeFileSync(path.join(dist, 'static/image/logo.png'), 'png');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const app = (options = {}) =>
  resolveAppOptions(options, { projectName: 'my-app' });

const prepare = (platform: 'ios' | 'android', options = {}) =>
  prepareProject({
    platform,
    generator: platform === 'ios' ? iosGenerator : androidGenerator,
    projectRoot: root,
    workDir,
    app: app(options),
    bundleDir: dist,
    packageVersion: '1.0.0',
  });

describe('prepareProject', () => {
  it('generates the iOS project with the config and the bundle', () => {
    const project = prepare('ios', { appName: 'My App', appId: 'com.a.b' });
    expect(project).toEqual({
      dir: path.join(workDir, 'ios'),
      ejected: false,
      regenerated: true,
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(
      readFileSync(path.join(project.dir, 'Config/App.xcconfig'), 'utf8'),
    ).toContain('PRODUCT_BUNDLE_IDENTIFIER = com.a.b');
    expect(
      readFileSync(
        path.join(project.dir, 'LynxBundle/main.lynx.bundle'),
        'utf8',
      ),
    ).toBe('bundle');
    expect(
      existsSync(path.join(project.dir, 'LynxBundle/static/image/logo.png')),
    ).toBe(true);
    // Generated projects are build output, kept out of the user's git.
    expect(readFileSync(path.join(workDir, '.gitignore'), 'utf8')).toBe('*\n');
  });

  it('generates the Android project with the config and the bundle', () => {
    const project = prepare('android', { appId: 'com.a.b' });
    expect(
      readFileSync(path.join(project.dir, 'angular-lynx.properties'), 'utf8'),
    ).toContain('applicationId=com.a.b');
    expect(
      readFileSync(
        path.join(project.dir, 'app/src/main/assets/main.lynx.bundle'),
        'utf8',
      ),
    ).toBe('bundle');
  });

  it("generates `ng serve --platform`'s development app in its own folder, without the bundle", () => {
    const release = prepare('ios');
    const development = prepareProject({
      platform: 'ios',
      generator: iosGenerator,
      projectRoot: root,
      workDir,
      app: app(),
      bundleDir: undefined,
      packageVersion: '1.0.0',
      development: true,
    });
    expect(development.dir).toBe(path.join(workDir, 'ios-dev'));
    expect(development.regenerated).toBe(true);
    // The same inputs as the release app's.
    expect(development.hash).toBe(release.hash);
    expect(
      existsSync(path.join(development.dir, 'LynxBundle/main.lynx.bundle')),
    ).toBe(false);
    // Only the development app asks to reach the dev server on the local
    // network.
    expect(
      readFileSync(path.join(development.dir, 'App/Info.plist'), 'utf8'),
    ).toContain('NSLocalNetworkUsageDescription');
    expect(
      readFileSync(path.join(release.dir, 'App/Info.plist'), 'utf8'),
    ).not.toContain('NSLocalNetworkUsageDescription');
    // Neither touches the other's project.
    expect(
      existsSync(path.join(release.dir, 'LynxBundle/main.lynx.bundle')),
    ).toBe(true);
  });

  it('reuses the generated project until an input changes', () => {
    prepare('ios');
    const xcconfig = path.join(workDir, 'ios/Config/App.xcconfig');
    writeFileSync(xcconfig, 'edited');
    // Same inputs: the project (and Xcode's incremental state) is kept.
    expect(prepare('ios').regenerated).toBe(false);
    expect(readFileSync(xcconfig, 'utf8')).toBe('edited');
    // A changed option regenerates it.
    expect(prepare('ios', { buildNumber: 2 }).regenerated).toBe(true);
    expect(readFileSync(xcconfig, 'utf8')).toContain(
      'CURRENT_PROJECT_VERSION = 2',
    );
  });

  it('brings the Bluetooth module back once the app asks for Bluetooth, and drops it once it stops', () => {
    for (const [platform, module] of [
      ['ios', 'App/BluetoothModule.swift'],
      ['android', 'app/src/main/java/dev/angularlynx/shell/BluetoothModule.kt'],
    ] as const) {
      const file = path.join(workDir, platform, module);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
      // The permissions are inputs, so the project is generated again from
      // the template, which has the module.
      expect(
        prepare(platform, { permissions: { bluetooth: 'x' } }).regenerated,
      ).toBe(true);
      expect(existsSync(file)).toBe(true);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
    }
  });

  it('brings the store review module back once the app sets storeReview, and drops it once it stops', () => {
    for (const [platform, module] of [
      ['ios', 'App/StoreReviewModule.swift'],
      [
        'android',
        'app/src/main/java/dev/angularlynx/shell/StoreReviewModule.kt',
      ],
    ] as const) {
      const file = path.join(workDir, platform, module);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
      // The options are inputs, so the project is generated again from the
      // template, which has the module.
      expect(prepare(platform, { storeReview: true }).regenerated).toBe(true);
      expect(existsSync(file)).toBe(true);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
    }
  });

  it('brings the Wi-Fi module back once the app sets wifi, regenerates it as its parts change, and drops it once it stops', () => {
    const location = { location: 'Find your Wi-Fi network' };
    for (const [platform, module, readCode] of [
      ['ios', 'App/WifiModule.swift', 'import CoreLocation'],
      [
        'android',
        'app/src/main/java/dev/angularlynx/shell/WifiModule.kt',
        'fun currentNetwork(',
      ],
    ] as const) {
      const file = path.join(workDir, platform, module);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(prepare(platform, { wifi: { join: true } }).regenerated).toBe(
        true,
      );
      expect(readFileSync(file, 'utf8')).not.toContain(readCode);
      expect(
        prepare(platform, {
          permissions: location,
          wifi: { join: true, readCurrentNetwork: true },
        }).regenerated,
      ).toBe(true);
      expect(readFileSync(file, 'utf8')).toContain(readCode);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
    }
  });

  it('brings the tracking module back once the app asks for tracking, and drops it once it stops', () => {
    for (const [platform, module] of [
      ['ios', 'App/TrackingModule.swift'],
      ['android', 'app/src/main/java/dev/angularlynx/shell/TrackingModule.kt'],
    ] as const) {
      const file = path.join(workDir, platform, module);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(
        prepare(platform, { permissions: { tracking: 'Shows you ads' } })
          .regenerated,
      ).toBe(true);
      expect(existsSync(file)).toBe(true);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
    }
  });

  it('brings the map element back once the app sets map, and drops it once it stops', () => {
    for (const [platform, module] of [
      ['ios', 'App/MapView.swift'],
      ['android', 'app/src/main/java/dev/angularlynx/shell/MapUI.kt'],
    ] as const) {
      const file = path.join(workDir, platform, module);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
      const map = { androidApiKey: 'AIza-one' };
      expect(prepare(platform, { map }).regenerated).toBe(true);
      expect(existsSync(file)).toBe(true);
      expect(prepare(platform, { map }).regenerated).toBe(false);
      // Another key is in the next build.
      expect(
        prepare(platform, { map: { androidApiKey: 'AIza-two' } }).regenerated,
      ).toBe(true);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
    }
  });

  it('brings the calendar module back once the app sets calendar, and drops it once it stops', () => {
    for (const [platform, module] of [
      ['ios', 'App/CalendarModule.swift'],
      ['android', 'app/src/main/java/dev/angularlynx/shell/CalendarModule.kt'],
    ] as const) {
      const file = path.join(workDir, platform, module);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(prepare(platform, { calendar: true }).regenerated).toBe(true);
      expect(existsSync(file)).toBe(true);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
    }
  });

  it('brings the wallet passes files back once the app sets walletPasses, and drops them once it stops', () => {
    for (const [platform, sources, names] of [
      ['ios', 'App', ['WalletPassesModule.swift', 'AddToWalletButton.swift']],
      [
        'android',
        'app/src/main/java/dev/angularlynx/shell',
        ['WalletPassesModule.kt', 'AddToWalletButtonUI.kt'],
      ],
    ] as const) {
      const there = () =>
        names.map((name) =>
          existsSync(path.join(workDir, platform, sources, name)),
        );
      expect(prepare(platform).regenerated).toBe(true);
      expect(there()).toEqual([false, false]);
      expect(prepare(platform, { walletPasses: true }).regenerated).toBe(true);
      expect(there()).toEqual([true, true]);
      expect(prepare(platform).regenerated).toBe(true);
      expect(there()).toEqual([false, false]);
    }
  });

  it('brings the geolocation module back once the app asks for location, and drops it once it stops', () => {
    for (const [platform, module] of [
      ['ios', 'App/GeolocationModule.swift'],
      [
        'android',
        'app/src/main/java/dev/angularlynx/shell/GeolocationModule.kt',
      ],
    ] as const) {
      const file = path.join(workDir, platform, module);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(
        prepare(platform, {
          permissions: { location: 'Shows shops near you' },
        }).regenerated,
      ).toBe(true);
      expect(existsSync(file)).toBe(true);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
    }
  });

  it('brings the NFC module back once the app sets permissions.nfc, and drops it once it stops', () => {
    for (const [platform, module] of [
      ['ios', 'App/NfcModule.swift'],
      ['android', 'app/src/main/java/dev/angularlynx/shell/NfcModule.kt'],
    ] as const) {
      const file = path.join(workDir, platform, module);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(
        prepare(platform, { permissions: { nfc: 'Reads cards' } }).regenerated,
      ).toBe(true);
      expect(existsSync(file)).toBe(true);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
    }
  });

  it('brings the audio recorder back once the app sets permissions.microphone, and drops it once it stops', () => {
    for (const [platform, module] of [
      ['ios', 'App/AudioRecorderModule.swift'],
      [
        'android',
        'app/src/main/java/dev/angularlynx/shell/AudioRecorderModule.kt',
      ],
    ] as const) {
      const file = path.join(workDir, platform, module);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(
        prepare(platform, {
          permissions: { microphone: 'Records voice notes' },
        }).regenerated,
      ).toBe(true);
      expect(existsSync(file)).toBe(true);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
    }
  });

  it('brings the background audio service back once the app sets backgroundAudio, and drops it once it stops', () => {
    const file = path.join(
      workDir,
      'android',
      'app/src/main/java/dev/angularlynx/shell/AudioPlaybackService.kt',
    );
    expect(prepare('android').regenerated).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(prepare('android', { backgroundAudio: true }).regenerated).toBe(
      true,
    );
    expect(existsSync(file)).toBe(true);
    expect(prepare('android').regenerated).toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  it('brings the contacts reading module back once the app sets permissions.contacts, and drops it once it stops', () => {
    for (const [platform, module] of [
      ['ios', 'App/ContactsModule.swift'],
      ['android', 'app/src/main/java/dev/angularlynx/shell/ContactsModule.kt'],
    ] as const) {
      const file = path.join(workDir, platform, module);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(
        prepare(platform, {
          permissions: { contacts: 'Finds your friends' },
        }).regenerated,
      ).toBe(true);
      expect(existsSync(file)).toBe(true);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
    }
  });

  it('brings the Apple Music module back once the app sets permissions.appleMusic, and drops it once it stops', () => {
    const file = path.join(workDir, 'ios', 'App/AppleMusicModule.swift');
    expect(prepare('ios').regenerated).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(
      prepare('ios', { permissions: { appleMusic: 'Shows your song' } })
        .regenerated,
    ).toBe(true);
    expect(existsSync(file)).toBe(true);
    expect(prepare('ios').regenerated).toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  it('brings the now-playing module back once the app sets permissions.nowPlaying, and drops it once it stops', () => {
    for (const [platform, source] of [
      ['ios', 'App/AppleMusicModule.swift'],
      [
        'android',
        'app/src/main/java/dev/angularlynx/shell/NowPlayingModule.kt',
      ],
    ] as const) {
      const file = path.join(workDir, platform, source);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(
        prepare(platform, { permissions: { nowPlaying: 'Shows your song' } })
          .regenerated,
      ).toBe(true);
      expect(existsSync(file)).toBe(true);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
    }
  });

  it('brings the photo albums module back once the app sets permissions.photos, and drops it once it stops', () => {
    const file = path.join(workDir, 'ios', 'App/PhotoAlbumsModule.swift');
    expect(prepare('ios').regenerated).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(
      prepare('ios', { permissions: { photos: 'Shows your album' } })
        .regenerated,
    ).toBe(true);
    expect(existsSync(file)).toBe(true);
    expect(prepare('ios').regenerated).toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  it('brings the reminders module back once the app sets permissions.reminders, and drops it once it stops', () => {
    const file = path.join(workDir, 'ios', 'App/RemindersModule.swift');
    expect(prepare('ios').regenerated).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(
      prepare('ios', { permissions: { reminders: 'Shows what is due' } })
        .regenerated,
    ).toBe(true);
    expect(existsSync(file)).toBe(true);
    expect(prepare('ios').regenerated).toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  it("brings Android's reminders module back once the app sets googleTasks, and drops it once it stops", () => {
    const file = path.join(
      workDir,
      'android',
      'app/src/main/java/dev/angularlynx/shell/RemindersModule.kt',
    );
    const reason = 'Shows what is due';
    expect(prepare('android').regenerated).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(
      prepare('android', {
        permissions: { reminders: { reason, googleTasks: true } },
      }).regenerated,
    ).toBe(true);
    expect(existsSync(file)).toBe(true);
    prepare('android', { permissions: { reminders: reason } });
    expect(existsSync(file)).toBe(false);
  });

  it('brings the synced storage back once the app sets syncedStorage, and drops it once it stops', () => {
    const files = {
      ios: ['App/SyncedStorageModule.swift', 'Config/App.entitlements'],
      android: ['SyncedStorageModule.kt', 'GoogleAccess.kt'].map(
        (file) => `app/src/main/java/dev/angularlynx/shell/${file}`,
      ),
    };
    for (const platform of ['ios', 'android'] as const) {
      const kept = () =>
        files[platform].map((file) =>
          existsSync(path.join(workDir, platform, file)),
        );
      expect(prepare(platform).regenerated).toBe(true);
      expect(kept()).toEqual([false, false]);
      expect(prepare(platform, { syncedStorage: true }).regenerated).toBe(true);
      expect(kept()).toEqual([true, true]);
      expect(prepare(platform).regenerated).toBe(true);
      expect(kept()).toEqual([false, false]);
    }
  });

  it('brings the health module and its entitlement back once the app sets permissions.health, and drops them once it stops', () => {
    const files = ['App/HealthModule.swift', 'Config/App.entitlements'].map(
      (file) => path.join(workDir, 'ios', file),
    );
    expect(prepare('ios').regenerated).toBe(true);
    expect(files.some((file) => existsSync(file))).toBe(false);
    expect(
      prepare('ios', { permissions: { health: 'Shows your steps' } })
        .regenerated,
    ).toBe(true);
    expect(files.every((file) => existsSync(file))).toBe(true);
    expect(prepare('ios').regenerated).toBe(true);
    expect(files.some((file) => existsSync(file))).toBe(false);
  });

  it('brings the home module and its entitlement back once the app sets permissions.appleHome, and drops them once it stops', () => {
    const files = ['App/AppleHomeModule.swift', 'Config/App.entitlements'].map(
      (file) => path.join(workDir, 'ios', file),
    );
    expect(prepare('ios').regenerated).toBe(true);
    expect(files.some((file) => existsSync(file))).toBe(false);
    expect(
      prepare('ios', { permissions: { appleHome: 'Shows your rooms' } })
        .regenerated,
    ).toBe(true);
    expect(files.every((file) => existsSync(file))).toBe(true);
    expect(prepare('ios').regenerated).toBe(true);
    expect(files.some((file) => existsSync(file))).toBe(false);
  });

  it('brings the weather module and its entitlement back once the app sets weather, and drops them once it stops', () => {
    const files = ['App/WeatherModule.swift', 'Config/App.entitlements'].map(
      (file) => path.join(workDir, 'ios', file),
    );
    expect(prepare('ios').regenerated).toBe(true);
    expect(files.some((file) => existsSync(file))).toBe(false);
    expect(prepare('ios', { weather: true }).regenerated).toBe(true);
    expect(files.every((file) => existsSync(file))).toBe(true);
    expect(prepare('ios').regenerated).toBe(true);
    expect(files.some((file) => existsSync(file))).toBe(false);
  });

  it('brings the Sign in with Apple module and its entitlement back once the app sets signInWithApple, and drops them once it stops', () => {
    const module = path.join(workDir, 'ios', 'App/AppleSignInModule.swift');
    const entitlements = path.join(workDir, 'ios', 'Config/App.entitlements');
    expect(prepare('ios').regenerated).toBe(true);
    expect([existsSync(module), existsSync(entitlements)]).toEqual([
      false,
      false,
    ]);
    expect(prepare('ios', { signInWithApple: true }).regenerated).toBe(true);
    expect([existsSync(module), existsSync(entitlements)]).toEqual([
      true,
      true,
    ]);
    expect(prepare('ios').regenerated).toBe(true);
    expect([existsSync(module), existsSync(entitlements)]).toEqual([
      false,
      false,
    ]);
  });

  it('brings the payment files back once the app sets pay, and drops them once it stops', () => {
    const pay = {
      country: 'GB',
      ios: { merchantId: 'merchant.com.example.shop' },
      android: { environment: 'test', tokenization: { gateway: 'example' } },
    } as const;
    for (const [platform, names] of [
      ['ios', ['App/PayModule.swift', 'Config/App.entitlements']],
      [
        'android',
        [
          'app/src/main/java/dev/angularlynx/shell/PayModule.kt',
          'app/src/main/res/raw/angular_lynx_pay.json',
        ],
      ],
    ] as const) {
      const files = names.map((name) => path.join(workDir, platform, name));
      const there = () => files.map((file) => existsSync(file));
      expect(prepare(platform).regenerated).toBe(true);
      expect(there()).toEqual([false, false]);
      expect(prepare(platform, { pay }).regenerated).toBe(true);
      expect(there()).toEqual([true, true]);
      expect(prepare(platform).regenerated).toBe(true);
      expect(there()).toEqual([false, false]);
    }
  });

  it('brings the games module back once the app sets games, and drops it once it stops', () => {
    const games = {
      android: { projectId: '123456789012' },
      achievements: { win: { ios: 'win', android: 'CgkI' } },
    };
    for (const [platform, module] of [
      ['ios', 'App/GamesModule.swift'],
      ['android', 'app/src/main/java/dev/angularlynx/shell/GamesModule.kt'],
    ] as const) {
      const file = path.join(workDir, platform, module);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(prepare(platform, { games }).regenerated).toBe(true);
      expect(existsSync(file)).toBe(true);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
    }
  });

  it("generates nothing for games without the IDs of the store it's built for", () => {
    expect(() => prepare('android', { games: true })).toThrow(
      /games needs android\.projectId to build for Android/,
    );
    expect(() =>
      prepare('ios', { games: { achievements: { win: { android: 'CgkI' } } } }),
    ).toThrow(/games\.achievements\.win needs ios to build for iOS/);
    expect(existsSync(path.join(workDir, 'android'))).toBe(false);
    expect(existsSync(path.join(workDir, 'ios'))).toBe(false);
    expect(prepare('ios', { games: true }).regenerated).toBe(true);
  });

  it('brings the motion module back once the app sets motion, and drops it once it stops', () => {
    for (const [platform, module] of [
      ['ios', 'App/MotionModule.swift'],
      ['android', 'app/src/main/java/dev/angularlynx/shell/MotionModule.kt'],
    ] as const) {
      const file = path.join(workDir, platform, module);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(prepare(platform, { motion: true }).regenerated).toBe(true);
      expect(existsSync(file)).toBe(true);
      expect(prepare(platform).regenerated).toBe(true);
      expect(existsSync(file)).toBe(false);
    }
  });

  it('leaves out the canvas code for an app that never draws, and puts it back when it does', () => {
    const generate = (canvas: boolean) =>
      prepareProject({
        platform: 'ios',
        generator: iosGenerator,
        projectRoot: root,
        workDir,
        app: app(),
        bundleDir: dist,
        packageVersion: '1.0.0',
        features: {
          canvas,
          webgl: canvas,
          secureRandom: true,
          webSocket: true,
        },
      });
    const webGL = path.join(workDir, 'ios/App/AngularLynxWebGL.m');
    const withCanvas = generate(true);
    expect(existsSync(webGL)).toBe(true);
    // Everything is the default: the same project as with the canvas.
    expect(prepare('ios').hash).toBe(withCanvas.hash);

    const withoutCanvas = generate(false);
    expect(withoutCanvas.regenerated).toBe(true);
    expect(withoutCanvas.hash).not.toBe(withCanvas.hash);
    expect(existsSync(webGL)).toBe(false);

    expect(generate(true).regenerated).toBe(true);
    expect(existsSync(webGL)).toBe(true);
  });

  it('leaves out the WebGL2 context for an app that draws only in 2D, and puts it back when it draws in 3D', () => {
    const generate = (webgl: boolean) =>
      prepareProject({
        platform: 'ios',
        generator: iosGenerator,
        projectRoot: root,
        workDir,
        app: app(),
        bundleDir: dist,
        packageVersion: '1.0.0',
        features: { canvas: true, webgl, secureRandom: true, webSocket: true },
      });
    const module = path.join(workDir, 'ios/App/AngularLynxWebGL.m');
    const context = path.join(workDir, 'ios/App/AngularLynxWebGLContext.m');
    const with3D = generate(true);
    expect(existsSync(context)).toBe(true);

    const only2D = generate(false);
    expect(only2D.regenerated).toBe(true);
    expect(only2D.hash).not.toBe(with3D.hash);
    expect(existsSync(module)).toBe(true);
    expect(existsSync(context)).toBe(false);

    expect(generate(true).regenerated).toBe(true);
    expect(existsSync(context)).toBe(true);
  });

  // Generating the Android icons resizes 1024 px images, which a CI runner
  // measuring coverage can take several seconds over: about 11 s usually, but
  // a slow runner took 55 s. The work is fixed, so the timeout only has to
  // catch a hang, and is set well clear of a slow run.
  it(
    "regenerates the Android icon when an icon image's content changes",
    { timeout: 120_000 },
    () => {
      const solid = (file: string, color: readonly number[], alpha = 255) =>
        writeFileSync(
          path.join(root, file),
          encodePng({
            width: 1024,
            height: 1024,
            // One pixel repeated: fill() is fast where a per-byte callback
            // is slow under coverage.
            data: new Uint8Array(
              new Uint32Array(1024 * 1024).fill(
                new Uint32Array(
                  Uint8Array.from([...color.slice(0, 3), alpha]).buffer,
                )[0]!,
              ).buffer,
            ),
          }),
        );
      const options = {
        icon: 'icon.png',
        android: {
          adaptiveIcon: { foreground: 'fg.png', background: '#123456' },
        },
      };
      solid('icon.png', [255, 0, 0]);
      solid('fg.png', [0, 255, 0]);
      const legacy = path.join(
        workDir,
        'android/app/src/main/res/mipmap-mdpi/ic_launcher.png',
      );
      const foreground = path.join(
        workDir,
        'android/app/src/main/res/mipmap-mdpi/ic_launcher_foreground.png',
      );
      const pixel = (file: string) => [
        ...decodePng(readFileSync(file)).data.subarray(0, 4),
      ];

      expect(prepare('android', options).regenerated).toBe(true);
      expect(pixel(legacy)).toEqual([255, 0, 0, 255]);
      expect(prepare('android', options).regenerated).toBe(false);

      // Same file names, new pictures.
      solid('icon.png', [0, 0, 255]);
      expect(prepare('android', options).regenerated).toBe(true);
      expect(pixel(legacy)).toEqual([0, 0, 255, 255]);
      solid('fg.png', [0, 0, 0], 0);
      expect(prepare('android', options).regenerated).toBe(true);
      expect(pixel(foreground)).toEqual([0, 0, 0, 0]);

      // The Android layers aren't iOS inputs.
      expect(prepare('ios', options).regenerated).toBe(true);
      solid('fg.png', [0, 255, 0]);
      expect(prepare('ios', options).regenerated).toBe(false);
    },
  );

  it("regenerates the splash when a splash image's content changes", () => {
    const image = (file: string, width: number) =>
      writeFileSync(
        path.join(root, file),
        encodePng({
          width,
          height: width,
          data: new Uint8Array(width * width * 4),
        }),
      );
    const options = {
      splash: {
        image: 'splash.png',
        imageWidth: 10,
        dark: { image: 'splash-dark.png' },
      },
    };
    const launchImage = path.join(
      workDir,
      'ios/App/Assets.xcassets/LaunchImage.imageset/LaunchImage@3x.png',
    );
    image('splash.png', 30);
    image('splash-dark.png', 30);
    expect(prepare('ios', options).regenerated).toBe(true);
    expect(existsSync(launchImage)).toBe(true);
    expect(prepare('ios', options).regenerated).toBe(false);

    // Same file names, new pictures.
    image('splash.png', 60);
    expect(prepare('ios', options).regenerated).toBe(true);
    image('splash-dark.png', 60);
    expect(prepare('ios', options).regenerated).toBe(true);
  });

  it("regenerates Android's project when the notification icon's content changes, and not iOS's", () => {
    const icon = (width: number) =>
      writeFileSync(
        path.join(root, 'bell.png'),
        encodePng({
          width,
          height: width,
          data: new Uint8Array(width * width * 4),
        }),
      );
    const options = {
      permissions: { notifications: 'Reminds you' },
      notifications: { androidIcon: 'bell.png' },
    };
    icon(24);
    expect(prepare('android', options).regenerated).toBe(true);
    expect(prepare('ios', options).regenerated).toBe(true);
    expect(prepare('android', options).regenerated).toBe(false);

    // Same file name, a new picture, which only Android draws.
    icon(48);
    expect(prepare('android', options).regenerated).toBe(true);
    expect(prepare('ios', options).regenerated).toBe(false);
  });

  it("regenerates Android's project when google-services.json's content changes, and not iOS's", () => {
    const firebase = (projectId: string) =>
      writeFileSync(
        path.join(root, 'google-services.json'),
        JSON.stringify({
          project_info: { project_number: '42', project_id: projectId },
          client: [
            {
              client_info: {
                mobilesdk_app_id: '1:42:android:abc',
                android_client_info: { package_name: 'com.example.myapp' },
              },
              api_key: [{ current_key: 'AIza-key' }],
            },
          ],
        }),
      );
    const options = {
      appId: 'com.example.myapp',
      permissions: { notifications: 'Tells you when a message arrives' },
      pushNotifications: true,
    };
    firebase('chat');
    expect(prepare('android', options).regenerated).toBe(true);
    expect(prepare('ios', options).regenerated).toBe(true);
    expect(prepare('android', options).regenerated).toBe(false);

    // A new download of the file, which only Android reads.
    firebase('chat-prod');
    expect(prepare('android', options).regenerated).toBe(true);
    expect(prepare('ios', options).regenerated).toBe(false);
  });

  describe('live activities', () => {
    const folder = () => path.join(root, 'live/delivery');
    const write = (name: string, source: string) => {
      mkdirSync(folder(), { recursive: true });
      writeFileSync(path.join(folder(), name), source);
    };
    const activity = (more = '') =>
      write('Delivery.swift', `struct DeliveryActivity: Widget {}${more}`);
    const options: NativeAppOptions = {
      liveActivities: [{ kind: 'delivery', swift: 'live/delivery' }],
    };
    const copy = (dir: string) =>
      path.join(
        dir,
        'WidgetKitExtension/LiveActivities/delivery/Delivery.swift',
      );

    it('update their Swift alone when it changes, and the project when a file comes or goes', () => {
      activity();
      const first = prepare('ios', options);
      expect(first.regenerated).toBe(true);
      expect(prepare('ios', options).regenerated).toBe(false);
      expect(prepare('ios', options).pluginsUpdated).toBeUndefined();

      activity(' // edited');
      const edited = prepare('ios', options);
      expect(edited).toMatchObject({
        regenerated: false,
        pluginsUpdated: true,
      });
      expect(edited.hash).not.toBe(first.hash);
      expect(readFileSync(copy(edited.dir), 'utf8')).toContain('// edited');

      // The Xcode project names them.
      write('Map.swift', 'struct DeliveryMap {}');
      expect(prepare('ios', options).regenerated).toBe(true);
      rmSync(path.join(folder(), 'Map.swift'));
      expect(prepare('ios', options).regenerated).toBe(true);
    });

    it('keep the last project when the Swift has gone', () => {
      activity();
      const { dir } = prepare('ios', options);
      rmSync(folder(), { recursive: true });
      expect(() => prepare('ios', options)).toThrow(
        /liveActivities "delivery" has its Swift in live\/delivery, which is not a folder/,
      );
      expect(existsSync(copy(dir))).toBe(true);
    });

    it('ask each platform only for what it needs', () => {
      // No Swift for Android, and no notifications for iOS.
      expect(() => prepare('android', options)).toThrow(
        /liveActivities needs permissions\.notifications too to build for Android/,
      );
      const both = {
        ...options,
        permissions: { notifications: 'Shows where your order is' },
      };
      const { dir } = prepare('android', both);
      expect(existsSync(dir)).toBe(true);
      activity();
      expect(prepare('android', both).regenerated).toBe(false);
      expect(prepare('ios', options).regenerated).toBe(true);
    });
  });

  describe('native plugins', () => {
    const writePlugin = (swift = 'final class GreeterModule {}') => {
      const plugin = path.join(root, 'native/greeter');
      mkdirSync(path.join(plugin, 'ios/Views'), { recursive: true });
      mkdirSync(path.join(plugin, 'android/com/example'), { recursive: true });
      writeFileSync(path.join(plugin, 'ios/GreeterModule.swift'), swift);
      writeFileSync(
        path.join(plugin, 'ios/Views/NativeSwitch.swift'),
        'final class NativeSwitch {}',
      );
      writeFileSync(
        path.join(plugin, 'android/com/example/GreeterModule.kt'),
        'package com.example\nclass GreeterModule',
      );
    };
    const greeter = {
      path: 'native/greeter',
      ios: {
        modules: { Greeter: 'GreeterModule' },
        elements: { 'native-switch': 'NativeSwitch' },
      },
      android: {
        packageName: 'com.example',
        modules: { Greeter: 'GreeterModule' },
      },
    };
    const options = { nativePlugins: [greeter] };

    it("copies the plugins' Swift into App/ and registers it", () => {
      writePlugin();
      const project = prepare('ios', options);
      expect(
        readFileSync(
          path.join(project.dir, 'App/Plugins/greeter/GreeterModule.swift'),
          'utf8',
        ),
      ).toBe('final class GreeterModule {}');
      expect(
        existsSync(
          path.join(
            project.dir,
            'App/Plugins/greeter/Views/NativeSwitch.swift',
          ),
        ),
      ).toBe(true);
      const registry = readFileSync(
        path.join(project.dir, 'App/AngularLynxPlugins.swift'),
        'utf8',
      );
      expect(registry).toContain(
        'config.register(GreeterModule.self, withName: "Greeter", param: pluginHost)',
      );
      expect(registry).toContain(
        'config.registerUI(NativeSwitch.self, withName: "native-switch")',
      );
    });

    it("copies the plugins' Kotlin under src/main/java and registers it", () => {
      writePlugin();
      const project = prepare('android', options);
      expect(
        readFileSync(
          path.join(
            project.dir,
            'app/src/main/java/plugins/greeter/com/example/GreeterModule.kt',
          ),
          'utf8',
        ),
      ).toBe('package com.example\nclass GreeterModule');
      expect(
        readFileSync(
          path.join(
            project.dir,
            'app/src/main/java/dev/angularlynx/shell/AngularLynxPlugins.kt',
          ),
          'utf8',
        ),
      ).toContain(
        'builder.registerModule("Greeter", com.example.GreeterModule::class.java, activity)',
      );
    });

    it("copies the plugins' Android resources to a resource folder of their own", () => {
      writePlugin();
      const res = path.join(root, 'native/greeter/android/res/values-night');
      mkdirSync(res, { recursive: true });
      writeFileSync(
        path.join(res, 'colors.xml'),
        '<resources><color name="greeter_tone">#fff</color></resources>',
      );
      const project = prepare('android', options);
      expect(
        readFileSync(
          path.join(
            project.dir,
            'app/src/main/plugin-res/greeter/values-night/colors.xml',
          ),
          'utf8',
        ),
      ).toContain('greeter_tone');
      // Not with the Kotlin, where Gradle reads no resources.
      expect(
        existsSync(
          path.join(project.dir, 'app/src/main/java/plugins/greeter/res'),
        ),
      ).toBe(false);
      expect(
        readFileSync(path.join(project.dir, 'app/build.gradle.kts'), 'utf8'),
      ).toContain('file("src/main/plugin-res")');

      // One of the shell's names is refused, rather than failing in Gradle.
      writeFileSync(
        path.join(res, 'colors.xml'),
        '<resources><color name="window_background">#fff</color></resources>',
      );
      expect(() => prepare('android', options)).toThrow(
        /defines the color window_background, which the shell defines too \(src\/main\/res\/values-night\/colors\.xml\)/,
      );
    });

    it("lists the plugins' Maven dependencies and repositories for Gradle, and none once they're gone", () => {
      writePlugin();
      const withLibraries = {
        nativePlugins: [
          {
            ...greeter,
            android: {
              ...greeter.android,
              dependencies: ['com.squareup.retrofit2:retrofit:2.11.0'],
              repositories: ['https://maven.example.com/releases'],
            },
          },
        ],
      };
      const project = prepare('android', withLibraries);
      const read = (file: string) =>
        readFileSync(path.join(project.dir, file), 'utf8');
      expect(read('app/plugin-dependencies.txt')).toBe(
        'com.squareup.retrofit2:retrofit:2.11.0\n',
      );
      expect(read('plugin-repositories.txt')).toBe(
        'https://maven.example.com/releases\n',
      );
      // The Gradle files read the lists, and hold the shell's own libraries
      // and the groups it takes at one version when a plugin brings any:
      // refusing newer versions, as `strictly` would downgrade what a
      // library asks for through its own dependencies.
      const gradle = read('app/build.gradle.kts');
      expect(gradle).toContain('file("plugin-dependencies.txt")');
      expect(gradle).toContain('reject("(${library.version},)")');
      expect(gradle).toContain(
        'belongsTo("${id.group}:angular-lynx-shell-hold:${id.version}", true)',
      );
      expect(gradle).not.toContain('strictly(');
      expect(read('settings.gradle.kts')).toContain(
        'rootDir.resolve("plugin-repositories.txt")',
      );

      // Taken out of angular.json, they go from the project too.
      prepare('android', options);
      expect(read('app/plugin-dependencies.txt')).toBe('');
      expect(read('plugin-repositories.txt')).toBe('');
    });

    it("refuses an iOS asset of the same name as one of the shell's", () => {
      writePlugin();
      const color = path.join(
        root,
        'native/greeter/ios/Greeter.xcassets/LaunchBackground.colorset',
      );
      mkdirSync(color, { recursive: true });
      writeFileSync(path.join(color, 'Contents.json'), '{}');
      expect(() => prepare('ios', options)).toThrow(
        /names the asset LaunchBackground, which the shell names too \(Assets\.xcassets\/LaunchBackground\.colorset\)/,
      );
    });

    it("updates only the plugins when a plugin's file changes", () => {
      writePlugin();
      const first = prepare('ios', options);
      // Build state the project keeps while it's reused, as Xcode's would.
      writeFileSync(path.join(first.dir, 'kept'), '');
      expect(prepare('ios', options)).toMatchObject({
        regenerated: false,
        hash: first.hash,
      });
      expect(prepare('ios', options).pluginsUpdated).toBeUndefined();

      writePlugin('final class GreeterModule { let edited = true }');
      const edited = prepare('ios', options);
      expect(edited).toMatchObject({
        regenerated: false,
        pluginsUpdated: true,
      });
      // A development build of the old plugins isn't reused.
      expect(edited.hash).not.toBe(first.hash);
      expect(existsSync(path.join(first.dir, 'kept'))).toBe(true);
      expect(
        readFileSync(
          path.join(edited.dir, 'App/Plugins/greeter/GreeterModule.swift'),
          'utf8',
        ),
      ).toContain('edited');

      // A file the plugin no longer has leaves the project with it.
      rmSync(path.join(root, 'native/greeter/ios/Views'), { recursive: true });
      const removed = prepare('ios', options);
      expect(removed.pluginsUpdated).toBe(true);
      expect(
        existsSync(path.join(removed.dir, 'App/Plugins/greeter/Views')),
      ).toBe(false);
    });

    it("writes the plugins again after a write that failed, whatever the plugins' files are then", () => {
      writePlugin();
      const first = prepare('ios', options);

      // A write that fails once it has deleted the last copy, as a copy that
      // can't read a file would.
      writePlugin('final class GreeterModule { let edited = true }');
      const failing = {
        ...iosGenerator,
        writePlugins: (dir: string) => {
          rmSync(path.join(dir, 'App/Plugins'), { recursive: true });
          throw new Error('copy failed');
        },
      };
      expect(() =>
        prepareProject({
          platform: 'ios',
          generator: failing,
          projectRoot: root,
          workDir,
          app: app(options),
          bundleDir: dist,
          packageVersion: '1.0.0',
        }),
      ).toThrow('copy failed');

      // Back to the files the project last had its plugins from.
      writePlugin();
      expect(prepare('ios', options)).toMatchObject({
        pluginsUpdated: true,
        hash: first.hash,
      });
      expect(
        existsSync(
          path.join(first.dir, 'App/Plugins/greeter/GreeterModule.swift'),
        ),
      ).toBe(true);
    });

    it("generates the iOS project again when a plugin's Swift packages change, and links them", () => {
      const ios = path.join(root, 'native/greeter/ios');
      mkdirSync(ios, { recursive: true });
      writeFileSync(
        path.join(ios, 'GreeterModule.swift'),
        'final class GreeterModule {}',
      );
      const kit = {
        url: 'https://github.com/example/Kit',
        version: '1.2.0',
        products: ['Kit'],
      };
      const project = (dir: string) =>
        readFileSync(path.join(dir, 'App.xcodeproj/project.pbxproj'), 'utf8');

      const plain = prepare('ios', {
        nativePlugins: [{ path: 'native/greeter' }],
      });
      expect(project(plain.dir)).not.toContain('XCRemoteSwiftPackageReference');

      const linked = prepare('ios', {
        nativePlugins: [{ path: 'native/greeter', ios: { packages: [kit] } }],
      });
      expect(linked.regenerated).toBe(true);
      expect(project(linked.dir)).toContain(
        'repositoryURL = "https://github.com/example/Kit";',
      );

      const moved = prepare('ios', {
        nativePlugins: [
          {
            path: 'native/greeter',
            ios: { packages: [{ ...kit, version: '1.3.0' }] },
          },
        ],
      });
      expect(moved.regenerated).toBe(true);
      expect(project(moved.dir)).toContain('version = "1.3.0";');
      expect(project(moved.dir)).not.toContain('version = "1.2.0";');

      const dropped = prepare('ios', {
        nativePlugins: [{ path: 'native/greeter' }],
      });
      expect(dropped.regenerated).toBe(true);
      expect(project(dropped.dir)).not.toContain(
        'XCRemoteSwiftPackageReference',
      );
    });

    it("tells a file's end from the next file's path", () => {
      const ios = path.join(root, 'native/greeter/ios');
      mkdirSync(ios, { recursive: true });
      writeFileSync(
        path.join(ios, 'A.swift'),
        ['hello', 'native/greeter/ios/B.swift'].join(''),
      );
      const bare = { nativePlugins: [{ path: 'native/greeter' }] };
      prepare('ios', bare);

      // The same bytes in a row, as two files.
      writeFileSync(path.join(ios, 'A.swift'), 'hello');
      writeFileSync(path.join(ios, 'B.swift'), '');
      expect(prepare('ios', bare).pluginsUpdated).toBe(true);
    });

    it("checks a plugin against the shell's sources an app keeps, fresh or not", () => {
      // Without storeReview, the shell's StoreReviewModule.swift is left out.
      writePlugin();
      writeFileSync(
        path.join(root, 'native/greeter/ios/Views/Review.swift'),
        'final class StoreReviewModule {}',
      );
      const fresh = prepare('ios', options);
      expect(fresh.regenerated).toBe(true);
      expect(
        existsSync(path.join(fresh.dir, 'App/StoreReviewModule.swift')),
      ).toBe(false);
      writePlugin('final class GreeterModule { let edited = true }');
      expect(prepare('ios', options).pluginsUpdated).toBe(true);

      expect(() => prepare('ios', { ...options, storeReview: true })).toThrow(
        'The native plugin file greeter/Views/Review.swift declares StoreReviewModule, which the shell declares too',
      );
    });

    it("checks a plugin's resources against the shell's an app keeps", () => {
      // Without permissions.biometrics, the shell's values/biometrics.xml is
      // left out with the module.
      writePlugin();
      const res = path.join(root, 'native/greeter/android/res/values');
      mkdirSync(res, { recursive: true });
      writeFileSync(
        path.join(res, 'strings.xml'),
        '<resources><string name="angular_lynx_biometrics_reason">Hi</string></resources>',
      );
      expect(prepare('android', options).regenerated).toBe(true);
      expect(() =>
        prepare('android', {
          ...options,
          permissions: { biometrics: 'Unlock' },
        }),
      ).toThrow(
        'defines the string angular_lynx_biometrics_reason, which the shell defines too',
      );
    });

    it('checks the resources again when a plugin gains an empty folder', () => {
      writePlugin();
      mkdirSync(path.join(root, 'native/greeter/android/res/values'), {
        recursive: true,
      });
      expect(prepare('android', options).regenerated).toBe(true);
      // No file changes, but a folder Android reads no resources from does.
      mkdirSync(path.join(root, 'native/greeter/android/res/images'));
      expect(() => prepare('android', options)).toThrow(
        'is not a folder Android reads resources from',
      );
    });

    it("refuses a plugin's Swift file of the same name as one of the shell's", () => {
      writePlugin();
      writeFileSync(
        path.join(root, 'native/greeter/ios/Views/AppDelegate.swift'),
        'final class GreeterAppDelegate {}',
      );
      expect(() => prepare('ios', options)).toThrow(
        "The native plugin file greeter/Views/AppDelegate.swift has the name of the shell's App/AppDelegate.swift",
      );
    });

    it("updates only the plugins when an entry's registration changes", () => {
      writePlugin();
      const first = prepare('ios', options);
      writeFileSync(path.join(first.dir, 'kept'), '');

      // In angular.json now, not a file in the plugin: an edit to it is still
      // the plugins', which Xcode's other state outlives.
      const edited = prepare('ios', {
        nativePlugins: [
          { ...greeter, ios: { modules: { Hello: 'GreeterModule' } } },
        ],
      });
      expect(edited).toMatchObject({
        regenerated: false,
        pluginsUpdated: true,
      });
      expect(edited.hash).not.toBe(first.hash);
      expect(existsSync(path.join(first.dir, 'kept'))).toBe(true);
      const registry = readFileSync(
        path.join(edited.dir, 'App/AngularLynxPlugins.swift'),
        'utf8',
      );
      expect(registry).toContain('withName: "Hello"');
      expect(registry).not.toContain('NativeSwitch');
    });

    it('fails before generating anything for a plugin folder that does not exist', () => {
      expect(() =>
        prepare('android', { nativePlugins: [{ path: 'native/empty' }] }),
      ).toThrow('nativePlugins entry "native/empty" is not a folder');
      expect(existsSync(path.join(workDir, 'android'))).toBe(false);
    });

    it('fails before generating anything for a plugin that still has an angular-lynx-plugin.json', () => {
      writePlugin();
      writeFileSync(
        path.join(root, 'native/greeter/angular-lynx-plugin.json'),
        '{}',
      );
      expect(() => prepare('ios', options)).toThrow(
        'has an angular-lynx-plugin.json, which is no longer read',
      );
      expect(existsSync(path.join(workDir, 'ios'))).toBe(false);
    });
  });

  it('copies a fresh bundle into a reused project', () => {
    prepare('ios');
    writeFileSync(path.join(dist, 'main.lynx.bundle'), 'bundle 2');
    prepare('ios');
    expect(
      readFileSync(
        path.join(workDir, 'ios/LynxBundle/main.lynx.bundle'),
        'utf8',
      ),
    ).toBe('bundle 2');
  });

  it("updates only the watch app's files, and its target when that changes", () => {
    const folder = path.join(root, 'native/watch/ios');
    mkdirSync(folder, { recursive: true });
    const write = (name: string, contents: string) =>
      writeFileSync(path.join(folder, name), contents);
    const options = { watchApp: { path: 'native/watch' } };
    write('CookApp.swift', '@main struct CookApp {}');
    const first = prepare('ios', options);
    expect(prepare('ios', options)).toEqual({ ...first, regenerated: false });

    // Its files need nothing of the Xcode project, which keeps its state.
    write('CookApp.swift', '@main struct CookApp { let edited = true }');
    write('Phone.swift', 'final class Phone {}');
    const edited = prepare('ios', options);
    expect(edited).toMatchObject({ regenerated: false, pluginsUpdated: true });
    expect(edited.hash).not.toBe(first.hash);
    expect(
      readFileSync(path.join(first.dir, 'WatchApp/CookApp.swift'), 'utf8'),
    ).toContain('edited');
    expect(existsSync(path.join(first.dir, 'WatchApp/Phone.swift'))).toBe(true);

    // The target names an Info.plist.
    write('Info.plist', '<plist><dict></dict></plist>');
    expect(prepare('ios', options).regenerated).toBe(true);

    // A folder it can't be built from leaves the last project as it was.
    rmSync(folder, { recursive: true });
    expect(() => prepare('ios', options)).toThrow(
      'native/watch, which watchApp names, has no ios folder',
    );
    expect(existsSync(path.join(first.dir, 'WatchApp/Phone.swift'))).toBe(true);
  });

  it("updates only the Wear OS app's files, and its module when there's one", () => {
    const folder = path.join(root, 'native/watch/android');
    mkdirSync(folder, { recursive: true });
    const write = (name: string, contents: string) =>
      writeFileSync(path.join(folder, name), contents);
    const options = { watchApp: { path: 'native/watch' } };
    write('AndroidManifest.xml', '<manifest><application /></manifest>');
    write('Phone.kt', 'package com.example.cook');
    const first = prepare('android', options);
    expect(prepare('android', options)).toEqual({
      ...first,
      regenerated: false,
    });

    write('Phone.kt', 'package com.example.kitchen');
    const edited = prepare('android', options);
    expect(edited).toMatchObject({ regenerated: false, pluginsUpdated: true });
    expect(edited.hash).not.toBe(first.hash);
    expect(
      readFileSync(path.join(first.dir, 'watch/watch-app.properties'), 'utf8'),
    ).toContain('namespace=com.example.kitchen\n');

    // A folder it can't be built from leaves the last project as it was.
    rmSync(path.join(folder, 'Phone.kt'));
    expect(() => prepare('android', options)).toThrow('has no Kotlin in it');
    expect(existsSync(path.join(first.dir, 'watch'))).toBe(true);

    // Without one, the project has no module for it.
    rmSync(folder, { recursive: true });
    mkdirSync(path.join(root, 'native/watch/ios'));
    expect(prepare('android', options).regenerated).toBe(true);
    expect(existsSync(path.join(first.dir, 'watch'))).toBe(false);
  });

  it('builds an ejected project as it is', () => {
    const ejected = path.join(root, 'ios');
    mkdirSync(ejected);
    writeFileSync(path.join(ejected, EJECT_MARKER), '');
    expect(prepare('ios')).toEqual({
      dir: ejected,
      ejected: true,
      regenerated: false,
    });
    expect(existsSync(path.join(ejected, 'LynxBundle/main.lynx.bundle'))).toBe(
      true,
    );
    expect(existsSync(workDir)).toBe(false);
  });

  it("doesn't mistake an unrelated ios/ folder for an ejected project", () => {
    mkdirSync(path.join(root, 'ios'));
    expect(prepare('ios').ejected).toBe(false);
  });
});

describe('removeLegacyWorkDir', () => {
  const legacy = () => path.join(root, '.angular-lynx');

  it('removes the folder older versions generated projects into', () => {
    mkdirSync(path.join(legacy(), 'native/ios'), { recursive: true });
    writeFileSync(path.join(legacy(), '.gitignore'), '*\n');
    const log = vi.fn();
    removeLegacyWorkDir(root, log);
    expect(existsSync(legacy())).toBe(false);
    expect(log).toHaveBeenCalledOnce();
  });

  it("leaves an .angular-lynx/ folder it didn't write", () => {
    mkdirSync(legacy());
    writeFileSync(path.join(legacy(), '.gitignore'), 'notes.md\n');
    removeLegacyWorkDir(root, vi.fn());
    expect(existsSync(legacy())).toBe(true);
  });

  it('does nothing without the folder', () => {
    const log = vi.fn();
    removeLegacyWorkDir(root, log);
    expect(log).not.toHaveBeenCalled();
  });
});

describe('copyBundle', () => {
  it('copies the native bundle but not the web bundle or platform output', () => {
    mkdirSync(path.join(dist, 'ios'));
    mkdirSync(path.join(dist, 'android'));
    mkdirSync(path.join(dist, '.rsbuild'));
    const to = path.join(root, 'out');
    mkdirSync(to);
    writeFileSync(path.join(to, 'stale.lynx.bundle'), 'old');
    copyBundle(dist, to);
    expect(
      [
        'main.lynx.bundle',
        'static/image/logo.png',
        'main.web.bundle',
        'ios',
        'android',
        '.rsbuild',
        'stale.lynx.bundle',
      ].map((file) => existsSync(path.join(to, file))),
    ).toEqual([true, true, false, false, false, false, false]);
  });

  it('fails clearly when dist/ has no Lynx bundle', () => {
    rmSync(path.join(dist, 'main.lynx.bundle'));
    expect(() => copyBundle(dist, path.join(root, 'out'))).toThrow(
      /has no main.lynx.bundle/,
    );
  });
});
