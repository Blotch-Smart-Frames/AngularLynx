import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { ANDROID_CANVAS_SOURCES } from './android/project.ts';
import { renderEjectedProject } from './eject.ts';
import { type NativeFeatures } from './features.ts';
import { EJECT_MARKER } from './generate.ts';
import { IOS_CANVAS_SOURCES } from './ios/project.ts';
import type { NativeAppOptions } from './options.ts';

const render = (
  platform: 'ios' | 'android',
  features?: NativeFeatures,
  options: Omit<NativeAppOptions, 'appId'> = {},
) =>
  renderEjectedProject({
    platform,
    projectRoot: '/project',
    projectName: 'my-app',
    app: { appId: 'com.example.ejected', ...options },
    generatorVersion: '1.2.3',
    ...(features && { features }),
  });

const ANDROID_SHELL_SOURCES = 'app/src/main/java/dev/angularlynx/shell';

describe('renderEjectedProject', () => {
  it("hands over the plugins' files and their registration", () => {
    const projectRoot = mkdtempSync(
      path.join(os.tmpdir(), 'angular-lynx-eject-'),
    );
    try {
      const plugin = path.join(projectRoot, 'native/greeter');
      mkdirSync(path.join(plugin, 'ios'), { recursive: true });
      writeFileSync(
        path.join(plugin, 'ios/GreeterModule.swift'),
        'final class GreeterModule {}',
      );
      const files = renderEjectedProject({
        platform: 'ios',
        projectRoot,
        projectName: 'my-app',
        app: {
          nativePlugins: [
            {
              path: 'native/greeter',
              ios: { modules: { Greeter: 'GreeterModule' } },
            },
          ],
        },
        generatorVersion: '1.2.3',
      });
      expect(
        files.get('App/Plugins/greeter/GreeterModule.swift')?.toString(),
      ).toBe('final class GreeterModule {}');
      expect(files.get('App/AngularLynxPlugins.swift')?.toString()).toContain(
        'config.register(GreeterModule.self, withName: "Greeter", param: pluginHost)',
      );
    } finally {
      rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it('renders the configured iOS project with the eject marker', () => {
    const files = render('ios');
    expect(files.get('Config/App.xcconfig')?.toString()).toContain(
      'PRODUCT_BUNDLE_IDENTIFIER = com.example.ejected',
    );
    expect(files.has('App.xcodeproj/project.pbxproj')).toBe(true);
    expect(files.get(EJECT_MARKER)?.toString()).toContain(
      'Ejected from @blotch/angular-lynx-native 1.2.3.',
    );
    // npm never packs .gitignore, so eject writes its own.
    expect(files.get('.gitignore')?.toString()).toContain('Frameworks');
  });

  it('renders the configured Android project, binary files included', () => {
    const files = render('android');
    expect(files.get('angular-lynx.properties')?.toString()).toContain(
      'applicationId=com.example.ejected',
    );
    // A jar is a zip: it must come through byte for byte.
    expect(
      files.get('gradle/wrapper/gradle-wrapper.jar')?.subarray(0, 2).toString(),
    ).toBe('PK');
    expect(files.get('.gitignore')?.toString()).toContain('local.properties');
    expect(files.has('local.properties')).toBe(false);
  });

  // angular.json no longer applies to an ejected project, so one ejected
  // without Bluetooth gets no module to add the permission to later.
  it('has the Bluetooth module only when the app asks for Bluetooth', () => {
    for (const [platform, module] of [
      ['ios', 'App/BluetoothModule.swift'],
      ['android', 'app/src/main/java/dev/angularlynx/shell/BluetoothModule.kt'],
    ] as const) {
      expect(render(platform).has(module)).toBe(false);
      expect(
        render(platform, undefined, { permissions: { bluetooth: 'x' } }).has(
          module,
        ),
      ).toBe(true);
    }
  });

  it('keeps the canvas, WebGL and ANGLE by default, for the user to grow', () => {
    const ios = render('ios');
    for (const file of IOS_CANVAS_SOURCES)
      expect(ios.has(file), file).toBe(true);
    expect(ios.get('App.xcodeproj/project.pbxproj')?.toString()).toContain(
      'libEGL.xcframework',
    );
    const android = render('android');
    for (const file of ANDROID_CANVAS_SOURCES) {
      expect(android.has(`${ANDROID_SHELL_SOURCES}/${file}`), file).toBe(true);
    }
  });

  // The benchmark's ReactLynx iOS app is built from an ejected project, so
  // without this its shell carried the canvas and ANGLE that the AngularLynx
  // app's generated shell leaves out (issue #858).
  it('leaves out what `features` says the app never uses, as a generated project does', () => {
    const none = {
      canvas: false,
      webgl: false,
      secureRandom: true,
      webSocket: true,
    };
    const ios = render('ios', none);
    for (const file of IOS_CANVAS_SOURCES) {
      expect(ios.has(file), file).toBe(false);
    }
    const project = ios.get('App.xcodeproj/project.pbxproj')?.toString();
    expect(project).not.toMatch(/libEGL|libGLESv2/);
    expect(project).toContain('Lynx.xcframework in Embed Frameworks');
    expect(ios.has(EJECT_MARKER)).toBe(true);

    const android = render('android', none);
    for (const file of ANDROID_CANVAS_SOURCES) {
      expect(android.has(`${ANDROID_SHELL_SOURCES}/${file}`), file).toBe(false);
    }
    expect(
      android.get(`${ANDROID_SHELL_SOURCES}/MainActivity.kt`)?.toString(),
    ).not.toContain('angular-lynx:canvas');
  });

  // angular.json no longer applies to an ejected project, so one ejected
  // without filePicker has no module to turn on later: it's added by hand,
  // from the template.
  it('has the file picker module only when the app sets filePicker', () => {
    for (const [platform, module] of [
      ['ios', 'App/FilePickerModule.swift'],
      ['android', `${ANDROID_SHELL_SOURCES}/FilePickerModule.kt`],
    ] as const) {
      expect(render(platform).has(module)).toBe(false);
      expect(
        render(platform, undefined, { filePicker: true }).has(module),
      ).toBe(true);
    }
  });

  // angular.json no longer applies to an ejected project, so one ejected
  // without storeReview has no module to turn on later: it's added by hand,
  // from the template.
  it('has the store review module only when the app sets storeReview', () => {
    for (const [platform, module] of [
      ['ios', 'App/StoreReviewModule.swift'],
      ['android', `${ANDROID_SHELL_SOURCES}/StoreReviewModule.kt`],
    ] as const) {
      expect(render(platform).has(module)).toBe(false);
      expect(
        render(platform, undefined, { storeReview: true }).has(module),
      ).toBe(true);
    }
  });

  it('has the Wi-Fi module only when the app sets wifi', () => {
    for (const [platform, module] of [
      ['ios', 'App/WifiModule.swift'],
      ['android', `${ANDROID_SHELL_SOURCES}/WifiModule.kt`],
    ] as const) {
      expect(render(platform).has(module)).toBe(false);
      expect(
        render(platform, undefined, { wifi: { join: true } }).has(module),
      ).toBe(true);
    }
  });

  it('has the tracking module only when the app asks for tracking', () => {
    for (const [platform, module] of [
      ['ios', 'App/TrackingModule.swift'],
      ['android', `${ANDROID_SHELL_SOURCES}/TrackingModule.kt`],
    ] as const) {
      expect(render(platform).has(module)).toBe(false);
      expect(
        render(platform, undefined, {
          permissions: { tracking: 'Shows you ads' },
        }).has(module),
      ).toBe(true);
    }
  });

  it('has the calendar module only when the app sets calendar', () => {
    for (const [platform, module] of [
      ['ios', 'App/CalendarModule.swift'],
      ['android', `${ANDROID_SHELL_SOURCES}/CalendarModule.kt`],
    ] as const) {
      expect(render(platform).has(module)).toBe(false);
      expect(render(platform, undefined, { calendar: true }).has(module)).toBe(
        true,
      );
    }
  });

  it('has the wallet passes module and its button only when the app sets walletPasses', () => {
    for (const [platform, files] of [
      ['ios', ['App/WalletPassesModule.swift', 'App/AddToWalletButton.swift']],
      [
        'android',
        [
          `${ANDROID_SHELL_SOURCES}/WalletPassesModule.kt`,
          `${ANDROID_SHELL_SOURCES}/AddToWalletButtonUI.kt`,
        ],
      ],
    ] as const) {
      const without = render(platform);
      const offering = render(platform, undefined, { walletPasses: true });
      expect(files.map((file) => without.has(file))).toEqual([false, false]);
      expect(files.map((file) => offering.has(file))).toEqual([true, true]);
    }
  });

  it('has the share target module, and on iOS the Share Extension, only when the app sets shareTarget', () => {
    const shareTarget = { mimeTypes: ['image/*'] };
    for (const [platform, module] of [
      ['ios', 'App/ShareTargetModule.swift'],
      ['android', `${ANDROID_SHELL_SOURCES}/ShareTargetModule.kt`],
    ] as const) {
      expect(render(platform).has(module)).toBe(false);
      expect(render(platform, undefined, { shareTarget }).has(module)).toBe(
        true,
      );
    }
    expect(render('ios').has('ShareExtension/ShareViewController.swift')).toBe(
      false,
    );
    const sharing = render('ios', undefined, { shareTarget });
    expect(sharing.has('ShareExtension/ShareViewController.swift')).toBe(true);
    expect(sharing.get('App.xcodeproj/project.pbxproj')?.toString()).toContain(
      'ShareExtension.appex',
    );
  });

  it('has the widgets, and what draws them, only when the app lists some', () => {
    const widgets = [{ id: 'walk', name: 'Walk', sizes: ['small'] }] as const;
    for (const [platform, files] of [
      [
        'ios',
        [
          'App/WidgetsModule.swift',
          'WidgetKitExtension/WidgetProvider.swift',
          'WidgetKitExtension/ProtectedWidgetKitExtensionBundle.swift',
        ],
      ],
      [
        'android',
        [
          `${ANDROID_SHELL_SOURCES}/WidgetsModule.kt`,
          'app/src/main/res/layout/angular_lynx_widget.xml',
          'app/src/main/res/xml/angular_lynx_app_widget_walk.xml',
        ],
      ],
    ] as const) {
      const without = render(platform);
      const project = render(platform, undefined, { widgets });
      for (const file of files) {
        expect(without.has(file), file).toBe(false);
        expect(project.has(file), file).toBe(true);
      }
    }
  });

  it('has the live activities, and what draws them, only when the app lists some', () => {
    const permissions = { notifications: 'Shows your timer' };
    for (const [platform, files] of [
      [
        'ios',
        [
          'App/LiveActivitiesModule.swift',
          'App/AngularLynxLiveActivities.swift',
          'WidgetKitExtension/LiveActivityDrawing.swift',
        ],
      ],
      [
        'android',
        [
          `${ANDROID_SHELL_SOURCES}/LiveActivitiesModule.kt`,
          `${ANDROID_SHELL_SOURCES}/AngularLynxLiveActivities.kt`,
        ],
      ],
    ] as const) {
      const without = render(platform, undefined, { permissions });
      const project = render(platform, undefined, {
        permissions,
        liveActivities: [{ kind: 'timer' }],
      });
      for (const file of files) {
        expect(without.has(file), file).toBe(false);
        expect(project.has(file), file).toBe(true);
      }
    }
  });

  it('has the geolocation module only when the app asks for location', () => {
    for (const [platform, module] of [
      ['ios', 'App/GeolocationModule.swift'],
      ['android', `${ANDROID_SHELL_SOURCES}/GeolocationModule.kt`],
    ] as const) {
      expect(render(platform).has(module)).toBe(false);
      expect(
        render(platform, undefined, {
          permissions: { location: 'Shows shops near you' },
        }).has(module),
      ).toBe(true);
    }
  });

  it('has the NFC module only when the app sets permissions.nfc', () => {
    for (const [platform, module] of [
      ['ios', 'App/NfcModule.swift'],
      ['android', `${ANDROID_SHELL_SOURCES}/NfcModule.kt`],
    ] as const) {
      expect(render(platform).has(module)).toBe(false);
      expect(
        render(platform, undefined, {
          permissions: { nfc: 'Reads cards' },
        }).has(module),
      ).toBe(true);
    }
  });

  it('has the audio recorder only when the app sets permissions.microphone', () => {
    for (const [platform, module] of [
      ['ios', 'App/AudioRecorderModule.swift'],
      ['android', `${ANDROID_SHELL_SOURCES}/AudioRecorderModule.kt`],
    ] as const) {
      expect(render(platform).has(module)).toBe(false);
      expect(
        render(platform, undefined, {
          permissions: { microphone: 'Records voice notes' },
        }).has(module),
      ).toBe(true);
    }
  });

  it('has the background audio service only when the app sets backgroundAudio, and the player always', () => {
    const service = `${ANDROID_SHELL_SOURCES}/AudioPlaybackService.kt`;
    const player = `${ANDROID_SHELL_SOURCES}/AudioPlayerModule.kt`;
    const without = render('android');
    expect(without.has(service)).toBe(false);
    expect(without.has(player)).toBe(true);
    expect(render('ios').has('App/AudioPlayerModule.swift')).toBe(true);
    expect(
      render('android', undefined, { backgroundAudio: true }).has(service),
    ).toBe(true);
  });

  it('has the contacts reading module only when the app sets permissions.contacts, and the picker always', () => {
    for (const [platform, module, picker] of [
      ['ios', 'App/ContactsModule.swift', 'App/ContactPickerModule.swift'],
      [
        'android',
        `${ANDROID_SHELL_SOURCES}/ContactsModule.kt`,
        `${ANDROID_SHELL_SOURCES}/ContactPickerModule.kt`,
      ],
    ] as const) {
      const without = render(platform);
      expect(without.has(module)).toBe(false);
      expect(without.has(picker)).toBe(true);
      expect(
        render(platform, undefined, {
          permissions: { contacts: 'Finds your friends' },
        }).has(module),
      ).toBe(true);
    }
  });

  // Android has no Music app of the system's own, so its shell has no module.
  it('has the Apple Music module only when the app sets permissions.appleMusic', () => {
    const module = 'App/AppleMusicModule.swift';
    expect(render('ios').has(module)).toBe(false);
    expect(
      render('ios', undefined, {
        permissions: { appleMusic: 'Shows your song' },
      }).has(module),
    ).toBe(true);
  });

  it('has what LynxNowPlaying reads with only when the app sets permissions.nowPlaying', () => {
    const shell = 'app/src/main/java/dev/angularlynx/shell';
    for (const [platform, files] of [
      ['ios', ['App/AppleMusicModule.swift']],
      [
        'android',
        [
          `${shell}/NowPlayingModule.kt`,
          `${shell}/NowPlayingArtwork.kt`,
          `${shell}/PlayingSession.kt`,
          'app/src/main/res/values/now_playing.xml',
        ],
      ],
    ] as const) {
      const without = render(platform);
      const kept = render(platform, undefined, {
        permissions: { nowPlaying: 'Shows your song' },
      });
      for (const file of files) {
        expect(without.has(file)).toBe(false);
        expect(kept.has(file)).toBe(true);
      }
    }
  });

  // The reason alone turns it on only on iOS: Google Play reviews an app
  // that asks to read the photos.
  it('has the photo albums module only when the app sets permissions.photos, and on Android only with its android', () => {
    const ios = 'App/PhotoAlbumsModule.swift';
    const android =
      'app/src/main/java/dev/angularlynx/shell/PhotoAlbumsModule.kt';
    const photos = 'Shows your album';
    expect(render('ios').has(ios)).toBe(false);
    expect(render('ios', undefined, { permissions: { photos } }).has(ios)).toBe(
      true,
    );
    expect(
      render('android', undefined, { permissions: { photos } }).has(android),
    ).toBe(false);
    const onBoth = {
      permissions: { photos: { reason: photos, android: true } },
    };
    expect(render('ios', undefined, onBoth).has(ios)).toBe(true);
    expect(render('android', undefined, onBoth).has(android)).toBe(true);
  });

  it('has the reminders module only when the app sets permissions.reminders, and on Android with googleTasks', () => {
    const ios = 'App/RemindersModule.swift';
    const android = `${ANDROID_SHELL_SOURCES}/RemindersModule.kt`;
    const reason = 'Shows what is due';
    for (const [reminders, onIos, onAndroid] of [
      [undefined, false, false],
      [reason, true, false],
      [{ reason, googleTasks: true }, true, true],
    ] as const) {
      const options = reminders && { permissions: { reminders } };
      expect(render('ios', undefined, options).has(ios)).toBe(onIos);
      expect(render('android', undefined, options).has(android)).toBe(
        onAndroid,
      );
    }
  });

  it('has the health module and its entitlement only when the app sets permissions.health', () => {
    const module = 'App/HealthModule.swift';
    const ejected = render('ios');
    expect(ejected.has(module)).toBe(false);
    expect(ejected.has('Config/App.entitlements')).toBe(false);
    const withHealth = render('ios', undefined, {
      permissions: { health: 'Shows your steps' },
    });
    expect(withHealth.has(module)).toBe(true);
    expect(withHealth.has('Config/App.entitlements')).toBe(true);

    // Android's needs the data too, whose permissions it declares.
    const android = 'app/src/main/java/dev/angularlynx/shell/HealthModule.kt';
    const reason = 'Shows your steps';
    expect(render('android').has(android)).toBe(false);
    expect(
      render('android', undefined, { permissions: { health: reason } }).has(
        android,
      ),
    ).toBe(false);
    expect(
      render('android', undefined, {
        permissions: { health: { reason, data: ['steps'] } },
      }).has(android),
    ).toBe(true);
  });

  // HomeKit is iOS's alone, so Android's shell has no module.
  it('has the home module and its entitlement only when the app sets permissions.appleHome', () => {
    const module = 'App/AppleHomeModule.swift';
    const ejected = render('ios');
    expect(ejected.has(module)).toBe(false);
    expect(ejected.has('Config/App.entitlements')).toBe(false);
    const withHome = render('ios', undefined, {
      permissions: { appleHome: 'Shows your rooms' },
    });
    expect(withHome.has(module)).toBe(true);
    expect(withHome.has('Config/App.entitlements')).toBe(true);
  });

  it('has the weather module and its entitlement only when the app sets weather', () => {
    const module = 'App/WeatherModule.swift';
    const ejected = render('ios');
    expect(ejected.has(module)).toBe(false);
    expect(ejected.has('Config/App.entitlements')).toBe(false);
    const withWeather = render('ios', undefined, { weather: true });
    expect(withWeather.has(module)).toBe(true);
    expect(withWeather.get('Config/App.entitlements')?.toString()).toContain(
      '<key>com.apple.developer.weatherkit</key>',
    );
    // Android asks over the web, from the app's own code.
    expect(render('android', undefined, { weather: true })).toEqual(
      render('android'),
    );
  });

  // Sign in with Apple is iOS's alone: the Android shell has no module.
  it('has the Sign in with Apple module and its entitlement only when the app sets signInWithApple', () => {
    const ejected = render('ios');
    expect(ejected.has('App/AppleSignInModule.swift')).toBe(false);
    expect(ejected.has('App/AppleSignInButton.swift')).toBe(false);
    expect(ejected.has('Config/App.entitlements')).toBe(false);
    const signingIn = render('ios', undefined, { signInWithApple: true });
    expect(signingIn.has('App/AppleSignInModule.swift')).toBe(true);
    expect(signingIn.has('App/AppleSignInButton.swift')).toBe(true);
    expect(signingIn.get('Config/App.entitlements')?.toString()).toContain(
      '<key>com.apple.developer.applesignin</key>',
    );
  });

  // An ejected project without pay takes no payments, and its iOS app signs
  // for none.
  it('has the payment module and its button only when the app sets pay', () => {
    const pay = {
      country: 'GB',
      ios: { merchantId: 'merchant.com.example.shop' },
      android: {
        environment: 'test',
        tokenization: { gateway: 'example' },
      },
    } as const;
    for (const [platform, files] of [
      [
        'ios',
        [
          'App/PayModule.swift',
          'App/PayButton.swift',
          'Config/App.entitlements',
        ],
      ],
      [
        'android',
        [
          `${ANDROID_SHELL_SOURCES}/PayModule.kt`,
          `${ANDROID_SHELL_SOURCES}/PayButtonUI.kt`,
          'app/src/main/res/raw/angular_lynx_pay.json',
        ],
      ],
    ] as const) {
      const without = render(platform);
      const paying = render(platform, undefined, { pay });
      expect(files.map((file) => without.has(file))).toEqual([
        false,
        false,
        false,
      ]);
      expect(files.map((file) => paying.has(file))).toEqual([true, true, true]);
    }
  });

  it('has the games module, with the IDs it reads, only when the app sets games', () => {
    const games = {
      android: { projectId: '123456789012' },
      leaderboards: { score: { ios: 'high_score', android: 'CgkI' } },
    };
    expect(render('ios').has('App/GamesModule.swift')).toBe(false);
    const ios = render('ios', undefined, { games });
    expect(ios.has('App/GamesModule.swift')).toBe(true);
    expect(ios.get('Config/App.entitlements')?.toString()).toContain(
      '<key>com.apple.developer.game-center</key>',
    );
    const module = `${ANDROID_SHELL_SOURCES}/GamesModule.kt`;
    const ids = 'app/src/main/res/raw/angular_lynx_games.json';
    expect(render('android').has(module)).toBe(false);
    expect(render('android').has(ids)).toBe(false);
    const android = render('android', undefined, { games });
    expect(android.has(module)).toBe(true);
    expect(android.get(ids)?.toString()).toContain('"id": "CgkI"');
  });

  // As with storeReview: an ejected project without motion has no module to
  // turn on later.
  it('has the map element only when the app sets map, and never the key from the environment', () => {
    for (const [platform, file] of [
      ['ios', 'App/MapView.swift'],
      ['android', `${ANDROID_SHELL_SOURCES}/MapUI.kt`],
    ] as const) {
      expect(render(platform).has(file)).toBe(false);
      expect(render(platform, undefined, { map: true }).has(file)).toBe(true);
    }
    vi.stubEnv('MAPS_KEY', 'AIza-from-the-environment');
    try {
      const files = render('android', undefined, {
        map: { androidApiKeyEnv: 'MAPS_KEY' },
      });
      for (const [file, contents] of files) {
        expect(contents.includes('AIza-from-the-environment'), file).toBe(
          false,
        );
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('has the motion module only when the app sets motion', () => {
    for (const [platform, module] of [
      ['ios', 'App/MotionModule.swift'],
      ['android', `${ANDROID_SHELL_SOURCES}/MotionModule.kt`],
    ] as const) {
      expect(render(platform).has(module)).toBe(false);
      expect(render(platform, undefined, { motion: true }).has(module)).toBe(
        true,
      );
    }
  });

  it('hands over the privacy manifest, with the reasons of the modules it keeps, for the user to grow', () => {
    const manifest = (options: Omit<NativeAppOptions, 'appId'> = {}) =>
      render('ios', undefined, options)
        .get('App/PrivacyInfo.xcprivacy')
        ?.toString();
    expect(manifest()).toContain('NSPrivacyAccessedAPICategoryUserDefaults');
    expect(manifest()).not.toContain(
      'NSPrivacyAccessedAPICategorySystemBootTime',
    );
    expect(manifest({ motion: true })).toContain(
      'NSPrivacyAccessedAPICategorySystemBootTime',
    );
    expect(render('android').has('App/PrivacyInfo.xcprivacy')).toBe(false);
  });
});
