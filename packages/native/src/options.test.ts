import { describe, expect, it } from 'vitest';

import {
  androidGames,
  androidLiveActivities,
  type HealthOptions,
  iosGames,
  type NativeAppOptions,
  NativeConfigError,
  type NativePluginOptions,
  WIDGET_SCHEME,
  compact,
  resolveAppOptions,
  reversedGoogleClientId,
  withMapKey,
} from './options.ts';
import { PERMISSION_MAP } from './permissions.ts';

const defaults = { projectName: 'my-app', packageVersion: '0.0.0' };

describe('resolveAppOptions', () => {
  it('derives every value from the project when nothing is set', () => {
    expect(resolveAppOptions({}, defaults)).toEqual({
      name: 'my-app',
      id: 'com.example.myapp',
      version: '1.0.0',
      buildNumber: 1,
      orientation: 'portrait',
      edgeToEdge: true,
      textScaling: { enabled: true },
      permissions: {},
      requiredHardware: [],
      healthConnectPermissions: [],
      photosOnAndroid: false,
      googleTasks: false,
      preciseLocation: undefined,
      filePicker: false,
      fileSharing: false,
      webSocketCookies: true,
      storeReview: false,
      calendar: false,
      walletPasses: false,
      notifications: undefined,
      signInWithApple: false,
      games: undefined,
      shareTarget: undefined,
      wifi: { join: false, readCurrentNetwork: false },
      motion: false,
      backgroundAudio: false,
      backgroundLocation: false,
      backgroundRecording: false,
      backgroundRefresh: false,
      syncedStorage: false,
      watchApp: false,
      weather: false,
      deepLinkSchemes: [],
      appLinkDomains: [],
      webCredentialDomains: [],
      canOpenURLSchemes: ['http', 'https', 'mailto', 'tel', 'sms'],
      trackingDomains: [],
      shortcuts: [],
      widgets: [],
      liveActivities: [],
      icon: undefined,
      splash: {
        ios: { light: {}, dark: {} },
        android: { light: {}, dark: {} },
      },
      productName: 'myapp',
      nativePlugins: [],
      artifactName: 'my-app',
      ios: {},
      android: {},
    });
  });

  it('keeps the native plugins as listed, and rejects anything but entries with a path', () => {
    const greeter = { path: 'native/greeter', ios: {} };
    // As listed: compact() would drop ios: {}, which takes ios/ as the
    // sources, where no ios adds nothing.
    expect(
      resolveAppOptions({ nativePlugins: [greeter] }, defaults).nativePlugins,
    ).toEqual([greeter]);
    const list = (nativePlugins: unknown) => () =>
      resolveAppOptions(
        { nativePlugins: nativePlugins as NativePluginOptions[] },
        defaults,
      );
    expect(list('native/greeter')).toThrow(
      new NativeConfigError(
        'nativePlugins must list the app\'s plugins, e.g. [{ "path": "native/greeter", "ios": { "modules": { "Greeter": "GreeterModule" } } }].',
      ),
    );
    // Read as given: compact() drops an empty object, which would then pass
    // as no plugins rather than be rejected.
    expect(list({})).toThrow("nativePlugins must list the app's plugins");
    // The folder alone, as the list was while each plugin had a file
    // describing it.
    expect(list(['native/greeter'])).toThrow(
      'nativePlugins entry "native/greeter" is a folder alone. Give each plugin as an object with its folder as path',
    );
    for (const entry of [null, [], {}, { path: '' }, { path: 1 }]) {
      expect(list([entry])).toThrow(
        'nativePlugins must give each plugin as an object with its folder, relative to the project root, as path',
      );
    }
  });

  it('uses package.json version unless it is the 0.0.0 from ng new', () => {
    expect(
      resolveAppOptions({}, { ...defaults, packageVersion: '2.3.1' }).version,
    ).toBe('2.3.1');
    expect(
      resolveAppOptions({}, { ...defaults, packageVersion: '2.0.0-beta.1' })
        .version,
    ).toBe('1.0.0');
  });

  it('turns the app name into a product name and an artifact name', () => {
    const app = resolveAppOptions({ appName: '  My Cool App!  ' }, defaults);
    expect(app.name).toBe('My Cool App!');
    expect(app.productName).toBe('MyCoolApp');
    expect(app.artifactName).toBe('my-cool-app');
  });

  it('falls back to App/app when the name has no letters or digits', () => {
    const app = resolveAppOptions({ appName: '日記' }, defaults);
    expect(app.productName).toBe('App');
    expect(app.artifactName).toBe('app');
  });

  it('starts a default ID segment with a letter', () => {
    expect(resolveAppOptions({}, { projectName: '2048' }).id).toBe(
      'com.example.app2048',
    );
  });

  it.each([
    ['com.example.my_app', 'underscores'],
    ['com.example.my-app', 'hyphens'],
    ['myapp', 'a single segment'],
    ['com.1example.app', 'a segment starting with a digit'],
  ])('rejects the app ID %s (%s)', (appId) => {
    expect(() => resolveAppOptions({ appId }, defaults)).toThrow(
      NativeConfigError,
    );
  });

  it.each(['1.2.3.4', 'v1', '1.0-beta'])(
    'rejects the version %s',
    (version) => {
      expect(() => resolveAppOptions({ version }, defaults)).toThrow(/version/);
    },
  );

  it.each([0, 1.5, 2_100_000_001])(
    'rejects the build number %s',
    (buildNumber) => {
      expect(() => resolveAppOptions({ buildNumber }, defaults)).toThrow(
        /buildNumber/,
      );
    },
  );

  it('rejects an empty app name', () => {
    expect(() => resolveAppOptions({ appName: ' ' }, defaults)).toThrow(
      /appName/,
    );
  });

  it('takes each permission the generators know, with its reason', () => {
    const permissions = Object.fromEntries(
      Object.keys(PERMISSION_MAP).map((permission) => [permission, 'Why']),
    );
    // The calendar's are for LynxCalendar's module, which `calendar` keeps,
    // and motion's for LynxMotion's, which `motion` keeps.
    expect(
      resolveAppOptions({ permissions, calendar: true, motion: true }, defaults)
        .permissions,
    ).toEqual(permissions);
  });

  it('rejects permissions.motion without motion, whose module counts the steps', () => {
    expect(() =>
      resolveAppOptions({ permissions: { motion: 'Why' } }, defaults),
    ).toThrow(
      new NativeConfigError(
        'permissions.motion needs "motion": true too: LynxMotion counts the steps, and its native module is only in an app that turns it on.',
      ),
    );
    expect(
      resolveAppOptions(
        { permissions: { motion: 'Why' }, motion: true },
        defaults,
      ).permissions.motion,
    ).toBe('Why');
  });

  describe('permissions.health', () => {
    const health = (value: unknown) =>
      resolveAppOptions(
        { permissions: { health: value as HealthOptions } },
        { projectName: 'my-app' },
      );

    it('is a reason alone, which reads nothing on Android', () => {
      for (const value of [
        'Shows your steps',
        { reason: 'Shows your steps' },
      ]) {
        const app = health(value);
        expect(app.permissions.health).toBe('Shows your steps');
        expect(app.healthConnectPermissions).toEqual([]);
      }
    });

    it("declares Health Connect's permission for each kind of data", () => {
      const app = health({
        reason: 'Shows your day',
        // Both the exercise sessions', and one only iOS has.
        data: ['steps', 'exerciseTime', 'workouts', 'activityRings'],
      });
      expect(app.permissions.health).toBe('Shows your day');
      expect(app.healthConnectPermissions).toEqual([
        'android.permission.health.READ_STEPS',
        'android.permission.health.READ_EXERCISE',
      ]);
    });

    it('declares its history and its reads in the background only when set', () => {
      const reason = 'Shows your sleep';
      expect(
        health({
          reason,
          data: ['sleep'],
          history: true,
          background: true,
        }).healthConnectPermissions,
      ).toEqual([
        'android.permission.health.READ_SLEEP',
        'android.permission.health.READ_HEALTH_DATA_HISTORY',
        'android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND',
      ]);
      expect(
        health({ reason, data: ['sleep'], history: false, background: false })
          .healthConnectPermissions,
      ).toEqual(['android.permission.health.READ_SLEEP']);
      // Angular CLI fills in what angular.json leaves out.
      expect(
        health({
          reason,
          data: ['sleep'],
          history: undefined,
          types: undefined,
        }).healthConnectPermissions,
      ).toEqual(['android.permission.health.READ_SLEEP']);
      expect(
        health({ reason: undefined, data: undefined }).healthConnectPermissions,
      ).toEqual([]);
      // Nothing to read, and so no more of it.
      expect(
        health({ reason, data: ['standTime'], history: true })
          .healthConnectPermissions,
      ).toEqual([]);
    });

    it.each([
      [{ data: ['steps'] }, 'permissions.health needs the reason'],
      [{ reason: ' ', data: ['steps'] }, 'permissions.health needs the reason'],
      [
        { reason: 'Why', types: ['steps'] },
        'Unknown permissions.health option "types". Supported: reason, data, history, background.',
      ],
      [
        { reason: 'Why', data: [] },
        'permissions.health.data must list what the app reads on Android',
      ],
      [
        { reason: 'Why', data: 'steps' },
        'permissions.health.data must list what the app reads on Android',
      ],
      [
        { reason: 'Why', data: {} },
        'permissions.health.data must list what the app reads on Android',
      ],
      [
        { reason: 'Why', data: ['steps'], background: {} },
        'permissions.health.background',
      ],
      [
        { reason: 'Why', data: ['step'] },
        'Unknown permissions.health.data "step". Supported: steps, distance,',
      ],
      [
        { reason: 'Why', data: ['steps'], history: 'yes' },
        'permissions.health.history',
      ],
      [
        { reason: 'Why', background: true },
        'permissions.health.history and permissions.health.background need permissions.health.data too',
      ],
    ])('rejects %j', (value, message) => {
      expect(() => health(value)).toThrow(message);
    });
  });

  it('rejects permissions.stepHistory without permissions.motion, whose module reads it', () => {
    expect(() =>
      resolveAppOptions(
        { permissions: { stepHistory: 'Why' }, motion: true },
        defaults,
      ),
    ).toThrow(
      new NativeConfigError(
        'permissions.stepHistory needs permissions.motion too: LynxMotion.stepsBetween() reads the history through the step counter, and iOS asks for Motion & Fitness with that reason. Add it, e.g. "permissions": { "motion": "Counts your steps on a walk", "stepHistory": "Shows the steps you took today" }.',
      ),
    );
    expect(
      resolveAppOptions(
        {
          permissions: { motion: 'Why', stepHistory: 'History' },
          motion: true,
        },
        defaults,
      ).permissions.stepHistory,
    ).toBe('History');
  });

  it("rejects a calendar permission without calendar, whose module it's for", () => {
    for (const permission of ['calendar', 'calendarWriteOnly']) {
      expect(() =>
        resolveAppOptions({ permissions: { [permission]: 'Why' } }, defaults),
      ).toThrow(
        new NativeConfigError(
          `permissions.${permission} needs "calendar": true too: LynxCalendar's module, which reads and saves the events, is only in an app that turns it on.`,
        ),
      );
      expect(
        resolveAppOptions(
          { permissions: { [permission]: 'Why' }, calendar: true },
          defaults,
        ).calendar,
      ).toBe(true);
    }
  });

  describe('permissions.reminders', () => {
    const resolve = (reminders: unknown) =>
      resolveAppOptions(
        { permissions: { reminders } } as NativeAppOptions,
        defaults,
      );
    const reason = 'Shows what is due today';

    it('reads Google Tasks on Android only when googleTasks says so', () => {
      for (const [reminders, googleTasks] of [
        [reason, false],
        [{ reason }, false],
        [{ reason, googleTasks: undefined }, false],
        [{ reason, googleTasks: false }, false],
        [{ reason, googleTasks: true }, true],
      ] as const) {
        const app = resolve(reminders);
        expect(app.permissions).toEqual({ reminders: reason });
        expect(app.googleTasks).toBe(googleTasks);
      }
      const without = resolveAppOptions({}, defaults);
      expect(without.permissions).toEqual({});
      expect(without.googleTasks).toBe(false);
    });

    it('takes what Angular CLI fills in as left out', () => {
      const app = resolve({ reason: undefined, googleTasks: undefined });
      expect(app.permissions).toEqual({});
      expect(app.googleTasks).toBe(false);
      expect(resolve({ reason, required: undefined }).googleTasks).toBe(false);
    });

    it('needs the reason, which iOS shows, with googleTasks too', () => {
      for (const reminders of [
        '',
        true,
        { googleTasks: true },
        { reason: ' ', googleTasks: true },
      ]) {
        expect(() => resolve(reminders)).toThrow(
          new NativeConfigError(
            'permissions.reminders needs the reason shown to the user, e.g. "Scan receipts".',
          ),
        );
      }
    });

    it('rejects a googleTasks that is not a boolean, and options it has none of', () => {
      expect(() => resolve({ reason, googleTasks: 'false' })).toThrow(
        /permissions\.reminders\.googleTasks "false" is not valid/,
      );
      expect(() => resolve({ reason, googleTasks: {} })).toThrow(
        /permissions\.reminders\.googleTasks \{\} is not valid/,
      );
      for (const required of [true, {}]) {
        expect(() => resolve({ reason, required })).toThrow(
          new NativeConfigError(
            'Unknown permissions.reminders option "required". Supported: reason, googleTasks.',
          ),
        );
      }
    });
  });

  describe('notifications', () => {
    const permissions = { notifications: 'Reminds you when your timer ends' };
    const resolve = (notifications: unknown) =>
      resolveAppOptions(
        { permissions, notifications } as NativeAppOptions,
        defaults,
      ).notifications;
    const rejects = (notifications: unknown, message: string | RegExp) =>
      expect(() => resolve(notifications)).toThrow(message);

    it('has no notifications without the permission, whose module posts them', () => {
      expect(resolveAppOptions({}, defaults).notifications).toBeUndefined();
      for (const notifications of [
        { channels: [{ id: 'reminders', name: 'Reminders' }] },
        { androidIcon: 'src/assets/bell.png' },
        { androidIcon: 'src/assets/bell.png', channels: [] },
      ]) {
        expect(() =>
          resolveAppOptions({ notifications } as NativeAppOptions, defaults),
        ).toThrow(
          new NativeConfigError(
            'notifications needs permissions.notifications too: LynxNotifications\' module, which posts the notifications, is only in an app that asks for the permission. Add it, e.g. "permissions": { "notifications": "Reminds you when your timer ends" }.',
          ),
        );
      }
    });

    it('builds an app without notifications from the options Angular CLI fills in', () => {
      // Angular CLI gives the unset object its properties, and the array
      // among them an empty list: `notifications` arrives as this even in an
      // app whose angular.json leaves it out.
      expect(
        resolveAppOptions(
          {
            permissions: { bluetooth: 'Finds your frame' },
            notifications: { androidIcon: undefined, channels: [] },
          } as NativeAppOptions,
          defaults,
        ).notifications,
      ).toBeUndefined();
    });

    it('gives an app with the permission the default channel', () => {
      const channels = [
        { id: 'default', name: 'Notifications', importance: 'default' },
      ];
      expect(resolve(undefined)).toEqual({ channels });
      expect(resolve({})).toEqual({ channels });
      expect(resolve({ channels: [] })).toEqual({ channels });
    });

    it('keeps the icon and the channels, with their default importance', () => {
      expect(
        resolve({
          androidIcon: 'src/assets/bell.PNG',
          channels: [
            { id: 'reminders', name: ' Reminders ', importance: 'high' },
            { id: 'news_2', name: 'News', description: ' What is new ' },
            { id: 'quiet', name: 'Quiet', description: ' ' },
          ],
        }),
      ).toEqual({
        androidIcon: 'src/assets/bell.PNG',
        channels: [
          { id: 'reminders', name: 'Reminders', importance: 'high' },
          {
            id: 'news_2',
            name: 'News',
            importance: 'default',
            description: 'What is new',
          },
          { id: 'quiet', name: 'Quiet', importance: 'default' },
        ],
      });
    });

    it('rejects what Android or the module could not take', () => {
      rejects('yes', /notifications "yes" is not valid/);
      rejects([], /notifications \[\] is not valid/);
      rejects({ sound: true }, 'Unknown notifications option "sound"');
      rejects(
        { androidIcon: 'bell.svg' },
        /androidIcon "bell.svg" is not a PNG/,
      );
      rejects({ androidIcon: 3 }, /androidIcon "3" is not a PNG/);
      rejects({ channels: 'reminders' }, /channels must list the channels/);
      rejects({ channels: [{ name: 'X' }] }, /channels\[0\].id "undefined"/);
      rejects({ channels: [null] }, /channels\[0\].id "undefined"/);
      rejects(
        { channels: [{ id: '1st', name: 'X' }] },
        /channels\[0\].id "1st" is not valid/,
      );
      rejects(
        {
          channels: [
            { id: 'a', name: 'A' },
            { id: 'a', name: 'B' },
          ],
        },
        'two channels with the id "a"',
      );
      rejects({ channels: [{ id: 'a' }] }, /"a" needs a name on one line/);
      rejects(
        { channels: [{ id: 'a', name: 'A\nB' }] },
        /"a" needs a name on one line/,
      );
      rejects(
        { channels: [{ id: 'a', name: 'A', importance: 'urgent' }] },
        'has the importance "urgent". Use min, low, default, high.',
      );
      rejects(
        { channels: [{ id: 'a', name: 'A', description: 4 }] },
        /description that isn't text on one line/,
      );
    });
  });

  describe('pushNotifications', () => {
    const permissions = { notifications: 'Tells you when a message arrives' };
    const resolve = (pushNotifications: unknown) =>
      resolveAppOptions(
        { permissions, pushNotifications } as NativeAppOptions,
        defaults,
      ).pushNotifications;
    const rejects = (pushNotifications: unknown, message: string | RegExp) =>
      expect(() => resolve(pushNotifications)).toThrow(message);
    const defaultsOn = {
      ios: { environment: 'development' },
      android: { googleServicesFile: 'google-services.json' },
    };

    it('is off unless set, or set false', () => {
      expect(resolveAppOptions({}, defaults).pushNotifications).toBeUndefined();
      expect(resolve(undefined)).toBeUndefined();
      expect(resolve(false)).toBeUndefined();
    });

    it('turns on with its defaults for true or an empty object, and keeps what it sets', () => {
      expect(resolve(true)).toEqual(defaultsOn);
      // compact() would drop the empty object, which reads as on here.
      expect(resolve({})).toEqual(defaultsOn);
      // Angular CLI fills the properties the schema declares as undefined.
      expect(
        resolve({
          ios: { environment: undefined },
          android: { googleServicesFile: undefined },
        }),
      ).toEqual(defaultsOn);
      expect(
        resolve({
          ios: { environment: 'production' },
          android: { googleServicesFile: 'firebase/google-services.json' },
        }),
      ).toEqual({
        ios: { environment: 'production' },
        android: { googleServicesFile: 'firebase/google-services.json' },
      });
    });

    it('needs permissions.notifications, which the pushes show and are tapped through', () => {
      expect(() =>
        resolveAppOptions({ pushNotifications: true }, defaults),
      ).toThrow(
        new NativeConfigError(
          'pushNotifications needs permissions.notifications too: a push shows as a notification, which LynxPushNotifications asks the person to allow, and its tap goes through LynxNotifications\' module. Add it, e.g. "permissions": { "notifications": "Tells you when a message arrives" }.',
        ),
      );
    });

    it("rejects what it can't read, naming the option", () => {
      rejects('yes', /pushNotifications "yes" is not valid\. Use true, false/);
      rejects(null, /pushNotifications null is not valid/);
      rejects([], /pushNotifications \[\] is not valid/);
      rejects(
        { web: {} },
        'Unknown pushNotifications option "web". Supported: ios, android.',
      );
      rejects(
        { ios: 'production' },
        /pushNotifications\.ios "production" is not valid/,
      );
      rejects({ android: [] }, /pushNotifications\.android \[\] is not valid/);
      rejects(
        { ios: { team: 'x' } },
        'Unknown pushNotifications.ios option "team". Supported: environment.',
      );
      rejects(
        { ios: { environment: 'sandbox' } },
        'pushNotifications.ios.environment "sandbox" is not valid. Use development or production.',
      );
      rejects(
        { android: { googleServicesFile: 'google-services.plist' } },
        /googleServicesFile "google-services\.plist" is not a JSON file/,
      );
      rejects(
        { android: { googleServicesFile: 3 } },
        /googleServicesFile "3" is not a JSON file/,
      );
    });
  });

  describe('pay', () => {
    const IOS = { merchantId: 'merchant.com.example.shop' };
    const ANDROID = {
      environment: 'test',
      tokenization: { gateway: 'example', gatewayMerchantId: 'shop-1' },
    };
    const resolve = (pay: unknown) =>
      resolveAppOptions({ pay } as NativeAppOptions, defaults).pay;
    const rejects = (pay: unknown, message: string | RegExp) =>
      expect(() => resolve(pay)).toThrow(message);
    const withAndroid = (android: unknown) => ({ country: 'GB', android });

    it('is off unless set, or set false', () => {
      expect(resolveAppOptions({}, defaults).pay).toBeUndefined();
      expect(resolve(undefined)).toBeUndefined();
      expect(resolve(false)).toBeUndefined();
    });

    it("pays the app by its name, with every provider's networks, unless told", () => {
      expect(resolve({ country: 'GB', ios: IOS, android: ANDROID })).toEqual({
        merchantName: 'my-app',
        country: 'GB',
        networks: ['amex', 'mastercard', 'visa'],
        ios: IOS,
        android: ANDROID,
      });
      expect(
        resolve({
          merchantName: 'Example Shop',
          country: 'JP',
          networks: ['jcb', 'visa', 'jcb'],
        }),
      ).toEqual({
        merchantName: 'Example Shop',
        country: 'JP',
        networks: ['jcb', 'visa'],
      });
    });

    // Angular CLI fills the properties the schema declares as undefined.
    it('reads what Angular CLI fills in as left out', () => {
      expect(
        resolve({
          merchantName: undefined,
          country: 'GB',
          networks: undefined,
          ios: { merchantId: undefined },
          android: { environment: undefined, tokenization: undefined },
        }),
      ).toEqual({
        merchantName: 'my-app',
        country: 'GB',
        networks: ['amex', 'mastercard', 'visa'],
      });
    });

    it('takes a gateway that names its parameters its own way, or a public key', () => {
      for (const tokenization of [
        { gateway: 'other', 'other:version': '1', 'other:key': 'k' },
        { publicKey: 'BO39Rh43UGXMQy5PAWWe7UGWd2a9YRjNLPEEVe+zWIbdIgALcDcnY=' },
      ]) {
        const android = { environment: 'production', tokenization };
        expect(resolve(withAndroid(android))?.android).toEqual(android);
      }
    });

    it("rejects what it can't read, naming the option", () => {
      rejects(true, /^pay true is not valid\. Use an object, e\.g\. "pay": \{/);
      rejects(null, /^pay null is not valid/);
      rejects([], /^pay \[\] is not valid/);
      // As with googleSignIn, an empty object is a mistake to report.
      rejects({}, /^pay\.country undefined is not valid/);
      rejects({ country: 'gb' }, /^pay\.country "gb" is not valid/);
      rejects({ country: 'GBR' }, /^pay\.country "GBR" is not valid/);
      rejects(
        { country: 'GB', currency: 'GBP' },
        'Unknown pay option "currency". Supported: merchantName, country, networks, ios, android.',
      );
      for (const merchantName of ['', ' ', 3]) {
        rejects({ country: 'GB', merchantName }, /^pay\.merchantName /);
      }
      for (const networks of [[], 'visa', ['visa', 'maestro']]) {
        rejects(
          { country: 'GB', networks },
          /^pay\.networks .* is not valid\. List the card networks .*: amex, discover, interac, jcb, mastercard, visa\./,
        );
      }
    });

    it('rejects a merchant ID that is not one', () => {
      const withIos = (ios: unknown) => ({ country: 'GB', ios });
      rejects(withIos('merchant.com.example'), /^pay\.ios "merchant/);
      rejects(
        withIos({ merchantID: 'merchant.com.example' }),
        'Unknown pay.ios option "merchantID". Supported: merchantId.',
      );
      for (const merchantId of ['com.example.shop', 'merchant.', 3]) {
        rejects(
          withIos({ merchantId }),
          /^pay\.ios\.merchantId .* is not an Apple merchant ID/,
        );
      }
    });

    it('rejects Google Pay settings that would open no sheet, or the wrong one', () => {
      rejects(withAndroid(null), /^pay\.android null is not valid/);
      rejects(
        withAndroid({ ...ANDROID, merchantId: '1' }),
        'Unknown pay.android option "merchantId". Supported: environment, tokenization.',
      );
      // No default: neither is safe to guess.
      rejects(
        withAndroid({ tokenization: ANDROID.tokenization }),
        /^pay\.android\.environment undefined is not valid\. Use "test"/,
      );
      rejects(
        withAndroid({ ...ANDROID, environment: 'TEST' }),
        /^pay\.android\.environment "TEST" is not valid/,
      );
      for (const tokenization of [
        undefined,
        null,
        'example',
        ['gateway'],
        {},
        { gatewayMerchantId: 'shop-1' },
        { gateway: '' },
        { gateway: 'example', gatewayMerchantId: 7 },
        { gateway: 'example', publicKey: 'key' },
      ]) {
        rejects(
          withAndroid({ environment: 'test', tokenization }),
          /^pay\.android\.tokenization .* is not valid\. Copy the tokenization parameters/,
        );
      }
    });
  });

  describe('googleSignIn', () => {
    const WEB = '1234-web.apps.googleusercontent.com';
    const IOS = '1234-ios.apps.googleusercontent.com';
    const resolve = (googleSignIn: unknown) =>
      resolveAppOptions({ googleSignIn } as NativeAppOptions, defaults)
        .googleSignIn;
    const rejects = (googleSignIn: unknown, message: string | RegExp) =>
      expect(() => resolve(googleSignIn)).toThrow(message);

    it('is off unless set, or set false', () => {
      expect(resolveAppOptions({}, defaults).googleSignIn).toBeUndefined();
      expect(resolve(undefined)).toBeUndefined();
      expect(resolve(false)).toBeUndefined();
    });

    it('keeps the client IDs', () => {
      expect(resolve({ webClientId: WEB, iosClientId: IOS })).toEqual({
        webClientId: WEB,
        iosClientId: IOS,
      });
      // An app built for Android alone needs no iOS client, and Angular CLI
      // fills the properties the schema declares as undefined.
      expect(resolve({ webClientId: WEB, iosClientId: undefined })).toEqual({
        webClientId: WEB,
      });
    });

    it("rejects what it can't read, naming the option", () => {
      rejects(true, /googleSignIn true is not valid\. Use an object/);
      rejects(null, /googleSignIn null is not valid/);
      rejects([], /googleSignIn \[\] is not valid/);
      // compact() would drop the empty object, which would read as off.
      rejects({}, /googleSignIn needs webClientId/);
      rejects({ iosClientId: IOS }, /googleSignIn needs webClientId/);
      rejects(
        { webClientId: WEB, androidClientId: 'x' },
        'Unknown googleSignIn option "androidClientId". Supported: webClientId, iosClientId.',
      );
      rejects(
        { webClientId: 'a-client-secret' },
        /googleSignIn\.webClientId "a-client-secret" is not a Google OAuth client ID/,
      );
      rejects(
        { webClientId: WEB, iosClientId: 3 },
        /googleSignIn\.iosClientId 3 is not a Google OAuth client ID/,
      );
      rejects(
        {
          webClientId: WEB,
          iosClientId: 'com.googleusercontent.apps.1234-ios',
        },
        /googleSignIn\.iosClientId "com\.googleusercontent\.apps\.1234-ios" is not a Google OAuth client ID/,
      );
    });

    it("reverses the iOS client's ID into the URL scheme Google returns with", () => {
      expect(reversedGoogleClientId(IOS)).toBe(
        'com.googleusercontent.apps.1234-ios',
      );
    });
  });

  describe('map', () => {
    const resolve = (map: unknown) =>
      resolveAppOptions({ map } as NativeAppOptions, defaults).map;
    const rejects = (map: unknown, message: string | RegExp) =>
      expect(() => resolve(map)).toThrow(message);

    it('is off unless set, or set false', () => {
      expect(resolveAppOptions({}, defaults).map).toBeUndefined();
      expect(resolve(undefined)).toBeUndefined();
      expect(resolve(false)).toBeUndefined();
    });

    it('turns on for true or an object, and keeps the key or its name', () => {
      expect(resolve(true)).toEqual({});
      expect(resolve({})).toEqual({});
      expect(resolve({ androidApiKey: 'AIza-Sy_1' })).toEqual({
        androidApiKey: 'AIza-Sy_1',
      });
      // Angular CLI fills the properties the schema declares as undefined.
      expect(
        resolve({ androidApiKey: undefined, androidApiKeyEnv: 'MAPS_KEY' }),
      ).toEqual({ androidApiKeyEnv: 'MAPS_KEY' });
    });

    it("rejects what it can't read, naming the option", () => {
      rejects('AIza', /map "AIza" is not valid\. Use true, false/);
      rejects(null, /map null is not valid/);
      rejects([], /map \[\] is not valid/);
      rejects(
        { apiKey: 'AIza' },
        'Unknown map option "apiKey". Supported: androidApiKey, androidApiKeyEnv.',
      );
      rejects(
        { androidApiKey: 'AIza', androidApiKeyEnv: 'MAPS_KEY' },
        /map has both androidApiKey and androidApiKeyEnv/,
      );
      rejects({ androidApiKeyEnv: 3 }, /map\.androidApiKeyEnv 3 is not valid/);
      rejects(
        { androidApiKeyEnv: '' },
        /map\.androidApiKeyEnv "" is not valid/,
      );
    });

    it('rejects a key no key looks like, without repeating it', () => {
      for (const key of ['', 'AIza Sy', 'AIza\n', '$MAPS_KEY', 3]) {
        rejects(
          { androidApiKey: key },
          /^map\.androidApiKey is not an API key: it has a character none has, or is empty\./,
        );
      }
    });
  });

  describe('withMapKey', () => {
    const app = (map?: unknown) =>
      resolveAppOptions(
        { appId: 'com.example.shops', map } as NativeAppOptions,
        defaults,
      );

    it('leaves an app without a map, or with its key, as it is', () => {
      const none = app();
      expect(withMapKey(none, {})).toBe(none);
      const keyed = app({ androidApiKey: 'AIza' });
      expect(withMapKey(keyed, {})).toBe(keyed);
    });

    it('reads the key from the environment', () => {
      const named = app({ androidApiKeyEnv: 'MAPS_KEY' });
      expect(withMapKey(named, { MAPS_KEY: 'AIza' })).toEqual({
        ...named,
        map: { androidApiKey: 'AIza' },
      });
    });

    it("fails the build without a key, which Google's map doesn't", () => {
      expect(() => withMapKey(app(true), {})).toThrow(
        /map needs a Google Maps API key to build for Android.*restrict it to this app \(com\.example\.shops\).*iOS shows Apple's map, which needs no key/,
      );
      const named = app({ androidApiKeyEnv: 'MAPS_KEY' });
      expect(() => withMapKey(named, {})).toThrow(
        "map.androidApiKeyEnv names MAPS_KEY, which isn't set in the environment.",
      );
      expect(() => withMapKey(named, { MAPS_KEY: 'a secret' })).toThrow(
        /^map\.androidApiKeyEnv names MAPS_KEY, whose value is not an API key: it has a character none has\.$/,
      );
    });
  });

  describe('inAppPurchases', () => {
    const resolve = (inAppPurchases: unknown) =>
      resolveAppOptions({ inAppPurchases } as NativeAppOptions, defaults)
        .inAppPurchases;
    const rejects = (inAppPurchases: unknown, message: string | RegExp) =>
      expect(() => resolve(inAppPurchases)).toThrow(message);

    it('is off unless set, or set false', () => {
      expect(resolveAppOptions({}, defaults).inAppPurchases).toBeUndefined();
      expect(resolve(undefined)).toBeUndefined();
      expect(resolve(false)).toBeUndefined();
    });

    it('turns on for true or an object, and keeps the StoreKit configuration', () => {
      expect(resolve(true)).toEqual({});
      // compact() would drop the empty object, which reads as on here.
      expect(resolve({})).toEqual({});
      // Angular CLI fills the properties the schema declares as undefined.
      expect(resolve({ storeKitConfig: undefined })).toEqual({});
      expect(resolve({ storeKitConfig: 'src/Products.storekit' })).toEqual({
        storeKitConfig: 'src/Products.storekit',
      });
    });

    it("rejects what it can't read, naming the option", () => {
      rejects('yes', /inAppPurchases "yes" is not valid\. Use true, false/);
      rejects(null, /inAppPurchases null is not valid/);
      rejects([], /inAppPurchases \[\] is not valid/);
      rejects(
        { products: [] },
        'Unknown inAppPurchases option "products". Supported: storeKitConfig.',
      );
      rejects(
        { storeKitConfig: 'src/Products.json' },
        /inAppPurchases\.storeKitConfig "src\/Products\.json" is not a StoreKit configuration file/,
      );
      rejects(
        { storeKitConfig: 3 },
        /inAppPurchases\.storeKitConfig 3 is not a StoreKit configuration file/,
      );
    });
  });

  describe('games', () => {
    const resolve = (games: unknown) =>
      resolveAppOptions({ games } as NativeAppOptions, defaults);
    const rejects = (games: unknown, message: string | RegExp) =>
      expect(() => resolve(games)).toThrow(message);
    const both = {
      android: { projectId: '123456789012' },
      achievements: {
        'first-win': { ios: 'first_win', android: 'CgkI-1' },
        collector: { ios: 'collector', android: 'CgkI-2', steps: 50 },
      },
      leaderboards: {
        'high-score': { ios: 'high_score', android: 'CgkI-3' },
        'best-lap': { ios: 'best_lap', android: 'CgkI-4', score: 'time' },
      },
    };

    it('is off unless set, or set false', () => {
      expect(resolveAppOptions({}, defaults).games).toBeUndefined();
      expect(resolve(undefined).games).toBeUndefined();
      expect(resolve(false).games).toBeUndefined();
      expect(iosGames(resolve(false))).toBeUndefined();
      expect(androidGames(resolve(false))).toBeUndefined();
    });

    it('signs in on iOS alone for true, and says what Android needs', () => {
      const app = resolve(true);
      expect(iosGames(app)).toEqual({ achievements: {}, leaderboards: {} });
      expect(() => androidGames(app)).toThrow(
        /games needs android\.projectId to build for Android: the number Play Console shows .*"games": \{ "android": \{ "projectId": "123456789012" \}/,
      );
    });

    it("gives each platform its own store's IDs", () => {
      const app = resolve(both);
      expect(iosGames(app)).toEqual({
        achievements: {
          'first-win': { id: 'first_win' },
          collector: { id: 'collector', steps: 50 },
        },
        leaderboards: {
          'high-score': { id: 'high_score', score: 'number' },
          'best-lap': { id: 'best_lap', score: 'time' },
        },
      });
      expect(androidGames(app)).toEqual({
        projectId: '123456789012',
        achievements: {
          'first-win': { id: 'CgkI-1' },
          collector: { id: 'CgkI-2', steps: 50 },
        },
        leaderboards: {
          'high-score': { id: 'CgkI-3', score: 'number' },
          'best-lap': { id: 'CgkI-4', score: 'time' },
        },
      });
    });

    it("needs nothing of the store it isn't built for", () => {
      const ios = resolve({
        achievements: { win: { ios: 'win' } },
        leaderboards: { score: { ios: 'score' } },
      });
      expect(iosGames(ios)?.achievements).toEqual({ win: { id: 'win' } });
      const android = resolve({
        android: { projectId: '1' },
        achievements: { win: { android: 'CgkI' } },
      });
      expect(androidGames(android)?.achievements).toEqual({
        win: { id: 'CgkI' },
      });
      expect(() => iosGames(android)).toThrow(
        'games.achievements.win needs ios to build for iOS: the ID it has in App Store Connect.',
      );
      expect(() =>
        androidGames(
          resolve({
            android: { projectId: '1' },
            leaderboards: { score: { ios: 'score' } },
          }),
        ),
      ).toThrow(
        'games.leaderboards.score needs android to build for Android: the ID Play Console gave it.',
      );
    });

    it('reads what Angular CLI fills in as undefined as left out', () => {
      expect(
        resolve({
          android: undefined,
          achievements: { win: { ios: 'win', android: undefined } },
          leaderboards: undefined,
        }).games,
      ).toEqual({ achievements: { win: { ios: 'win' } }, leaderboards: {} });
    });

    it.each([
      ['{}', {}],
      // As Angular CLI hands `{}` over.
      ['{}', { android: undefined, achievements: undefined }],
      ['[]', []],
      ['null', null],
      ['"yes"', 'yes'],
      ['1', 1],
    ])('rejects %s, naming what to use', (shown, games) => {
      rejects(games, `games ${shown} is not valid. Use an object, e.g. {`);
    });

    it.each(['android', 'achievements', 'leaderboards'])(
      'rejects an empty %s',
      (key) => {
        for (const empty of [{}, null, [], 'x']) {
          rejects(
            { ...both, [key]: empty },
            `games.${key} ${JSON.stringify(empty)} is not valid. `,
          );
        }
      },
    );

    it.each(['achievements', 'leaderboards'])(
      'rejects an entry of %s without a store ID or a name',
      (key) => {
        rejects({ [key]: { win: {} } }, `games.${key}.win {} is not valid.`);
        rejects(
          { [key]: { win: 'win' } },
          `games.${key}.win "win" is not valid. Use an object of its ID in each store`,
        );
        rejects(
          { [key]: { ' ': { ios: 'win' } } },
          `games.${key} has an entry without a name.`,
        );
      },
    );

    it('rejects options it does not know', () => {
      rejects(
        { projectId: '1' },
        'Unknown games option "projectId". Supported: android, achievements, leaderboards.',
      );
      rejects(
        { android: { appId: '1' } },
        'Unknown games.android option "appId". Supported: projectId.',
      );
      rejects(
        { achievements: { win: { ios: 'win', score: 'time' } } },
        'Unknown games.achievements.win option "score". Supported: ios, android, steps.',
      );
      rejects(
        { leaderboards: { score: { ios: 'score', steps: 5 } } },
        'Unknown games.leaderboards.score option "steps". Supported: ios, android, score.',
      );
    });

    it.each([123456789012, '', '12 34', 'my-game'])(
      'rejects the project ID %s',
      (projectId) => {
        rejects(
          { android: { projectId } },
          `games.android.projectId ${JSON.stringify(projectId)} is not valid. Use the number Play Console shows`,
        );
      },
    );

    it.each([1, 0, -5, 2.5, 10_001, '50', null])(
      'rejects %s steps',
      (steps) => {
        rejects(
          { achievements: { win: { ios: 'win', steps } } },
          `games.achievements.win.steps ${JSON.stringify(steps)} is not valid. Use a whole number from 2 to 10000`,
        );
      },
    );

    it('rejects a score that is neither a number nor a time', () => {
      rejects(
        { leaderboards: { lap: { ios: 'lap', score: 'money' } } },
        'games.leaderboards.lap.score "money" is not valid. Use "number", or "time"',
      );
    });

    it('rejects what is no ID in the stores', () => {
      rejects(
        { achievements: { win: { ios: 3 } } },
        'games.achievements.win.ios 3 is not an ID. Copy it from App Store Connect.',
      );
      rejects(
        { leaderboards: { lap: { android: 'Cgk I' } } },
        'games.leaderboards.lap.android "Cgk I" is not an ID. Copy it from Play Console.',
      );
      rejects(
        { achievements: { win: { ios: 'a'.repeat(101) } } },
        "games.achievements.win.ios has 101 characters. App Store Connect's IDs have at most 100.",
      );
      expect(
        resolve({ achievements: { win: { android: 'a'.repeat(101) } } }).games,
      ).toBeDefined();
    });

    it('rejects two of a kind with one ID', () => {
      rejects(
        { achievements: { win: { ios: 'win' }, again: { ios: 'win' } } },
        'games.achievements.win and games.achievements.again have the same ios ID, "win". Each needs its own.',
      );
      // The stores keep the two kinds, and each other's IDs, apart.
      expect(
        resolve({
          achievements: { win: { ios: 'win', android: 'win' } },
          leaderboards: { win: { ios: 'win' } },
        }).games,
      ).toBeDefined();
    });
  });

  it('rejects unknown permissions and permissions without a reason', () => {
    expect(() =>
      resolveAppOptions({ permissions: { telepathy: 'x' } as never }, defaults),
    ).toThrow(/Unknown permission "telepathy"/);
    expect(() =>
      resolveAppOptions({ permissions: { camera: ' ' } }, defaults),
    ).toThrow(/permissions.camera/);
    expect(() =>
      resolveAppOptions({ permissions: { camera: null } as never }, defaults),
    ).toThrow(/permissions.camera needs the reason/);
    expect(() =>
      resolveAppOptions(
        { permissions: { camera: { required: true } } as never },
        defaults,
      ),
    ).toThrow(/permissions.camera needs the reason/);
  });

  it('takes a reason with required, and requires the hardware only of the permissions that set it', () => {
    const app = resolveAppOptions(
      {
        permissions: {
          bluetooth: { reason: 'Finds your frame', required: true },
          camera: { reason: 'Scans receipts', required: false },
          microphone: { reason: 'Records notes' },
          location: 'Shows the shops near you',
        },
      },
      defaults,
    );
    expect(app.permissions).toEqual({
      bluetooth: 'Finds your frame',
      camera: 'Scans receipts',
      microphone: 'Records notes',
      location: 'Shows the shops near you',
    });
    expect(app.requiredHardware).toEqual(['bluetooth']);
    expect(
      resolveAppOptions({ permissions: { camera: 'Why' } }, defaults)
        .requiredHardware,
    ).toEqual([]);
  });

  it('leaves out a permission Angular CLI fills with an empty object, as it does each one the schema lets be an object', () => {
    expect(
      resolveAppOptions(
        { permissions: { camera: {} as never, bluetooth: 'Finds your frame' } },
        defaults,
      ).permissions,
    ).toEqual({ bluetooth: 'Finds your frame' });
  });

  it('rejects required on a permission that needs no hardware, and a required that is not true or false', () => {
    expect(() =>
      resolveAppOptions(
        { permissions: { contacts: { reason: 'Why', required: true } } },
        defaults,
      ),
    ).toThrow(
      /permissions\.contacts can't be required: it needs no hardware for Google Play or the App Store to look for\. Only camera, microphone, location, bluetooth, nfc, motion take "required"/,
    );
    expect(() =>
      resolveAppOptions(
        {
          permissions: {
            camera: { reason: 'Why', required: 'false' as never },
          },
        },
        defaults,
      ),
    ).toThrow(
      'permissions.camera.required "false" is not valid. Use true to offer the app on Google Play and the App Store only to devices with the hardware it needs, or false.',
    );
  });

  it('names only Google Play in the invalid required error for motion, which has no App Store requirement', () => {
    expect(() =>
      resolveAppOptions(
        {
          motion: true,
          permissions: { motion: { reason: 'Why', required: 1 as never } },
        },
        defaults,
      ),
    ).toThrow(
      'permissions.motion.required 1 is not valid. Use true to offer the app on Google Play only to devices with the hardware it needs, or false.',
    );
  });

  it('reads the photos on Android only when permissions.photos.android asks for it', () => {
    const resolve = (photos: unknown) => {
      const { permissions, photosOnAndroid } = resolveAppOptions(
        { permissions: { photos } } as NativeAppOptions,
        defaults,
      );
      return { reason: permissions.photos, photosOnAndroid };
    };

    // The reason alone, as an app that only reads them on iOS has set it.
    expect(resolve('Why')).toEqual({ reason: 'Why', photosOnAndroid: false });
    expect(resolve({ reason: 'Why' })).toEqual({
      reason: 'Why',
      photosOnAndroid: false,
    });
    expect(resolve({ reason: 'Why', required: false })).toEqual({
      reason: 'Why',
      photosOnAndroid: false,
    });
    expect(resolve({ reason: 'Why', android: false })).toEqual({
      reason: 'Why',
      photosOnAndroid: false,
    });
    expect(resolve({ reason: 'Why', android: true })).toEqual({
      reason: 'Why',
      photosOnAndroid: true,
    });
    // Angular CLI fills in what angular.json leaves out.
    expect(
      resolve({ reason: 'Why', android: undefined, other: undefined }),
    ).toEqual({ reason: 'Why', photosOnAndroid: false });
    expect(resolve({ reason: undefined, android: undefined })).toEqual({
      reason: undefined,
      photosOnAndroid: false,
    });
  });

  it('rejects a permissions.photos without a reason, with an android that is not true or false, or with a key it does not know', () => {
    const resolve = (photos: unknown) => () =>
      resolveAppOptions(
        { permissions: { photos } } as NativeAppOptions,
        defaults,
      );

    expect(resolve({ android: true })).toThrow(
      /permissions\.photos needs the reason/,
    );
    expect(resolve({ reason: 'Why', android: 'true' })).toThrow(
      'permissions.photos.android "true" is not valid. Use true to read the phone\'s photos on Android too, which Google Play reviews, or false.',
    );
    expect(resolve({ reason: 'Why', android: {} })).toThrow(
      'permissions.photos.android {} is not valid.',
    );
    expect(resolve({ reason: 'Why', Android: true })).toThrow(
      "permissions.photos.Android isn't an option. Supported: reason, android.",
    );
  });

  it('adds the schemes canOpenURL asks about after the ones always there, each once', () => {
    expect(
      resolveAppOptions(
        { canOpenURLSchemes: ['WhatsApp', 'whatsapp', 'HTTPS', 'instagram'] },
        defaults,
      ).canOpenURLSchemes,
    ).toEqual([
      'http',
      'https',
      'mailto',
      'tel',
      'sms',
      'whatsapp',
      'instagram',
    ]);
  });

  it('rejects a canOpenURL scheme that is not a scheme', () => {
    expect(() =>
      resolveAppOptions({ canOpenURLSchemes: ['whatsapp://'] }, defaults),
    ).toThrow(
      'canOpenURLSchemes entry "whatsapp://" is not a valid URL scheme. Give the scheme alone, without "://", e.g. "whatsapp".',
    );
  });

  it('rejects more canOpenURL schemes than iOS reads', () => {
    const schemes = (count: number) =>
      Array.from({ length: count }, (_, index) => `app${index}`);
    expect(
      resolveAppOptions({ canOpenURLSchemes: schemes(45) }, defaults)
        .canOpenURLSchemes,
    ).toHaveLength(50);
    expect(() =>
      resolveAppOptions({ canOpenURLSchemes: schemes(46) }, defaults),
    ).toThrow(
      'canOpenURLSchemes lists 51 schemes with the 5 always there (http, https, mailto, tel, sms). iOS reads no more than 50.',
    );
  });

  it('rejects invalid URL schemes', () => {
    expect(() =>
      resolveAppOptions({ deepLinkSchemes: ['my app'] }, defaults),
    ).toThrow(/deepLinkSchemes/);
    expect(
      resolveAppOptions({ deepLinkSchemes: ['my-app+x.y'] }, defaults)
        .deepLinkSchemes,
    ).toEqual(['my-app+x.y']);
  });

  it('keeps each app link domain once, in lowercase', () => {
    expect(
      resolveAppOptions(
        {
          appLinkDomains: [
            'Example.com',
            'example.com',
            '*.example.com',
            'shop.example.co.uk',
          ],
        },
        defaults,
      ).appLinkDomains,
    ).toEqual(['example.com', '*.example.com', 'shop.example.co.uk']);
  });

  it.each([
    'https://example.com',
    'example.com/orders',
    'example.com:8443',
    'localhost',
    'example.*.com',
    '-example.com',
    'example..com',
  ])('rejects the app link domain %s', (domain) => {
    expect(() =>
      resolveAppOptions({ appLinkDomains: [domain] }, defaults),
    ).toThrow(
      `appLinkDomains entry "${domain}" is not a domain. Give the host name alone, without https:// or a path, e.g. "example.com", or "*.example.com" for its subdomains.`,
    );
  });

  it('keeps each web credential domain once, in lowercase', () => {
    expect(
      resolveAppOptions(
        {
          webCredentialDomains: [
            'Example.com',
            'example.com',
            'accounts.example.co.uk',
          ],
        },
        defaults,
      ).webCredentialDomains,
    ).toEqual(['example.com', 'accounts.example.co.uk']);
  });

  // Android's Digital Asset Links don't match subdomains, and the app's
  // asset_statements includes each site's file by its URL, so a wildcard
  // can't mean on Android what it means on iOS.
  it.each([
    'https://example.com',
    'example.com/login',
    'example.com:8443',
    'localhost',
    '*.example.com',
    'example..com',
  ])('rejects the web credential domain %s', (domain) => {
    expect(() =>
      resolveAppOptions({ webCredentialDomains: [domain] }, defaults),
    ).toThrow(
      `webCredentialDomains entry "${domain}" is not a domain. Give the host name alone, without https://, a path or "*.", e.g. "example.com": a password is shared with one site, not its subdomains.`,
    );
  });

  it('keeps each tracking domain once, in lowercase', () => {
    expect(
      resolveAppOptions(
        {
          permissions: { tracking: 'Shows you ads that match your interests' },
          trackingDomains: [
            'Ads.example.com',
            'ads.example.com',
            'metrics.example.co.uk',
          ],
        },
        defaults,
      ).trackingDomains,
    ).toEqual(['ads.example.com', 'metrics.example.co.uk']);
  });

  it.each([
    'https://ads.example.com',
    'ads.example.com/track',
    'ads.example.com:8443',
    '*.example.com',
    'localhost',
    'example..com',
  ])('rejects the tracking domain %s', (domain) => {
    expect(() =>
      resolveAppOptions(
        {
          permissions: { tracking: 'Shows you ads that match your interests' },
          trackingDomains: [domain],
        },
        defaults,
      ),
    ).toThrow(
      `trackingDomains entry "${domain}" is not a domain. Give the host name alone, without https://, a path or "*.", e.g. "ads.example.com".`,
    );
  });

  it('needs permissions.tracking for trackingDomains, but not for an empty list', () => {
    expect(() =>
      resolveAppOptions({ trackingDomains: ['ads.example.com'] }, defaults),
    ).toThrow(
      'trackingDomains needs permissions.tracking too: iOS blocks requests to these domains until the person allows tracking, which the app asks with LynxTracking. Add the reason iOS shows, e.g. "permissions": { "tracking": "Shows you ads that match your interests" }.',
    );
    expect(
      resolveAppOptions({ trackingDomains: [] }, defaults).trackingDomains,
    ).toEqual([]);
  });

  it('gives a shortcut a phrase from its title, and keeps the ones it has', () => {
    expect(
      resolveAppOptions(
        {
          shortcuts: [
            { id: 'refresh', title: '  Refresh  ' },
            {
              id: 'show-photos',
              title: 'Show photos',
              phrases: [' Show photos in {appName} ', 'Open {appName} photos'],
              route: '/photos',
              symbol: 'photo.on.rectangle',
            },
          ],
        },
        defaults,
      ).shortcuts,
    ).toEqual([
      { id: 'refresh', title: 'Refresh', phrases: ['Refresh in {appName}'] },
      {
        id: 'show-photos',
        title: 'Show photos',
        phrases: ['Show photos in {appName}', 'Open {appName} photos'],
        route: '/photos',
        symbol: 'photo.on.rectangle',
      },
    ]);
  });

  describe('liveActivities', () => {
    const app = (options: object) =>
      resolveAppOptions(options as never, defaults);
    const activities = (value: unknown) =>
      app({ liveActivities: value }).liveActivities;

    it('name the Swift of each after its kind', () => {
      expect(
        activities([
          { kind: 'timer' },
          { kind: 'order-status', swift: 'live/order', channel: 'orders' },
        ]),
      ).toEqual([
        { kind: 'timer', name: 'Timer' },
        {
          kind: 'order-status',
          name: 'OrderStatus',
          swift: 'live/order',
          channel: 'orders',
        },
      ]);
    });

    it('are none without the option, or with an empty list', () => {
      expect(activities(undefined)).toEqual([]);
      expect(activities([])).toEqual([]);
    });

    it.each([
      [{}, /liveActivities must list the app's kinds of live activity/],
      [true, /liveActivities must list/],
      [[null], /liveActivities\[0\]\.kind "undefined" is not valid/],
      [[{}], /liveActivities\[0\]\.kind "undefined" is not valid/],
      [
        [{ kind: 'timer' }, { kind: '2nd' }],
        /liveActivities\[1\]\.kind "2nd" is not valid/,
      ],
      [
        [{ kind: 'timer', name: 'Timer' }],
        /liveActivities "timer" has an unknown option "name"\. Supported: kind, swift, channel\./,
      ],
      [
        [{ kind: 'activity' }],
        /can't have the kind "activity": Apple's ActivityKit/,
      ],
      [
        [{ kind: 'order-status' }, { kind: 'orderStatus' }],
        /has two entries of the kind "orderStatus"/,
      ],
      [
        [{ kind: 'timer', swift: {} }],
        /liveActivities "timer" has the swift \{\}\. Use the path of a folder of Swift/,
      ],
      [
        [{ kind: 'timer', channel: ' ' }],
        /liveActivities "timer" has the channel " "\. Use the id of one of notifications\.channels/,
      ],
    ])('refuse %j', (value, message) => {
      expect(() => activities(value)).toThrow(message);
    });

    it("keep the scheme of a tap to themselves, as the widgets' is", () => {
      const deepLinkSchemes = ['AngularLynx-Widget'];
      expect(() =>
        app({ deepLinkSchemes, liveActivities: [{ kind: 'timer' }] }),
      ).toThrow(
        `deepLinkSchemes can't have "AngularLynx-Widget" in an app with live activities`,
      );
      expect(app({ deepLinkSchemes }).deepLinkSchemes).toEqual(deepLinkSchemes);
    });

    describe('on Android', () => {
      const channels = [
        { id: 'general', name: 'General' },
        { id: 'orders', name: 'Orders' },
        { id: 'tips', name: 'Tips', importance: 'min' },
      ];
      const onAndroid = (channel?: string) =>
        androidLiveActivities(
          app({
            liveActivities: [{ kind: 'timer', channel }],
            permissions: { notifications: 'Shows your timer' },
            notifications: { channels },
          }),
        );

      it('are each in a channel', () => {
        expect(onAndroid()).toEqual([{ kind: 'timer', channel: 'general' }]);
        expect(onAndroid('orders')).toEqual([
          { kind: 'timer', channel: 'orders' },
        ]);
        expect(androidLiveActivities(app({}))).toEqual([]);
      });

      it('need notifications, and a channel that Android shows', () => {
        expect(() =>
          androidLiveActivities(app({ liveActivities: [{ kind: 'timer' }] })),
        ).toThrow(/liveActivities needs permissions\.notifications too/);
        expect(() => onAndroid('news')).toThrow(
          /has the channel "news", which notifications\.channels doesn't list\. It has "general", "orders", "tips"\./,
        );
        expect(() => onAndroid('tips')).toThrow(
          /is in the channel "tips", whose importance is "min"/,
        );
      });
    });
  });

  describe('widgets', () => {
    const widget = { id: 'walk', name: "Today's walk", sizes: ['small'] };
    const widgets = (value: unknown) =>
      resolveAppOptions({ widgets: value } as never, defaults).widgets;

    it("are hidden while the phone is locked unless they're set not to be", () => {
      expect(
        widgets([
          { ...widget, name: ' Walk ', description: ' How far you walked ' },
          {
            id: 'weather',
            name: 'Weather',
            description: '  ',
            sizes: ['large', 'small'],
            showWhenLocked: true,
          },
        ]),
      ).toEqual([
        {
          id: 'walk',
          name: 'Walk',
          description: 'How far you walked',
          sizes: ['small'],
          showWhenLocked: false,
        },
        {
          id: 'weather',
          name: 'Weather',
          sizes: ['large', 'small'],
          showWhenLocked: true,
        },
      ]);
    });

    it("refuse the scheme of a widget's tap as one of the app's own", () => {
      const widgets = [{ id: 'walk', name: 'Walk', sizes: ['small'] as const }];
      const resolve = (deepLinkSchemes: string[], app: object) =>
        resolveAppOptions({ deepLinkSchemes, ...app }, defaults);
      expect(() => resolve(['notes', WIDGET_SCHEME], { widgets })).toThrow(
        /deepLinkSchemes can't have "angularlynx-widget"/,
      );
      // iOS doesn't tell capitals apart.
      expect(() => resolve(['AngularLynx-Widget'], { widgets })).toThrow(
        /deepLinkSchemes can't have "AngularLynx-Widget"/,
      );
      expect(resolve(['notes'], { widgets }).deepLinkSchemes).toEqual([
        'notes',
      ]);
      // Without widgets nothing listens for it.
      expect(resolve([WIDGET_SCHEME], {}).deepLinkSchemes).toEqual([
        WIDGET_SCHEME,
      ]);
    });

    it('take what Angular CLI fills in for what angular.json leaves out', () => {
      expect(widgets(undefined)).toEqual([]);
      expect(
        widgets([
          { ...widget, description: undefined, showWhenLocked: undefined },
        ]),
      ).toEqual([{ ...widget, showWhenLocked: false }]);
    });

    it('are at most ten', () => {
      const many = Array.from({ length: 11 }, (_, index) => ({
        ...widget,
        id: `walk${index}`,
      }));
      expect(() => widgets(many)).toThrow(
        'widgets lists 11. An app can have no more than 10.',
      );
      expect(widgets(many.slice(1))).toHaveLength(10);
    });

    it.each([
      ['a list', widget, /^widgets must list the app's widgets/],
      ['more than {}', {}, /^widgets must list the app's widgets/],
      ['more than null', null, /^widgets must list the app's widgets/],
      ['an ID without a space', [{ ...widget, id: 'my walk' }], /"my walk"/],
      ['an ID', [{}], /^widgets\[0\]\.id "undefined" is not valid/],
      [
        'an ID of its own',
        [
          { ...widget, id: 'my-walk' },
          { ...widget, id: 'My_Walk' },
        ],
        /two entries with the id "My_Walk"/,
      ],
      ['a name', [{ ...widget, name: ' ' }], /"walk" needs a name/],
      ['one line of name', [{ ...widget, name: 'a\nb' }], /needs a name/],
      ['text as its name', [{ ...widget, name: 4 }], /needs a name/],
      [
        'one line of description',
        [{ ...widget, description: 'a\nb' }],
        /a description that isn't text on one line/,
      ],
      ['text', [{ ...widget, description: 4 }], /a description that isn't/],
      ['sizes', [{ ...widget, sizes: undefined }], /has the sizes undefined/],
      ['a size', [{ ...widget, sizes: [] }], /has the sizes \[\]/],
      ['each size once', [{ ...widget, sizes: ['small', 'small'] }], /once/],
      ['sizes there are', [{ ...widget, sizes: ['tiny'] }], /\["tiny"\]/],
      [
        'a switch',
        [{ ...widget, showWhenLocked: 'false' }],
        /widgets "walk" showWhenLocked "false" is not valid/,
      ],
      [
        'a switch that is not {}',
        [{ ...widget, showWhenLocked: {} }],
        /widgets "walk" showWhenLocked {} is not valid/,
      ],
      ['more than {} for text', [{ ...widget, description: {} }], /isn't text/],
    ])('need %s', (_what, value, message) => {
      expect(() => widgets(value)).toThrow(message);
    });
  });

  it('rejects more shortcuts than iOS takes', () => {
    const shortcuts = Array.from({ length: 11 }, (_, index) => ({
      id: `shortcut${index}`,
      title: `Shortcut ${index}`,
    }));
    expect(() => resolveAppOptions({ shortcuts }, defaults)).toThrow(
      'shortcuts lists 11. iOS takes no more than 10 from an app.',
    );
    expect(
      resolveAppOptions({ shortcuts: shortcuts.slice(1) }, defaults).shortcuts,
    ).toHaveLength(10);
  });

  it.each([
    ['show photos', 'a space'],
    ['1st', 'a digit first'],
    ['', 'nothing'],
    [undefined, 'no ID at all'],
  ])('rejects the shortcut ID %j: %s', (id, _why) => {
    expect(() =>
      resolveAppOptions(
        { shortcuts: [{ id, title: 'Show photos' }] } as never,
        defaults,
      ),
    ).toThrow(/shortcuts\[0\]\.id .* is not valid/);
  });

  it('rejects two shortcuts whose IDs name the same Swift type and Android resource', () => {
    for (const ids of [
      ['refresh', 'refresh'],
      ['show-photos', 'show_photos'],
      ['refresh', 'Refresh'],
    ]) {
      expect(() =>
        resolveAppOptions(
          { shortcuts: ids.map((id) => ({ id, title: id })) },
          defaults,
        ),
      ).toThrow(/two entries with the id/);
    }
  });

  it('rejects a shortcut without a title on one line', () => {
    for (const title of ['', '   ', 'Show\nphotos', undefined]) {
      expect(() =>
        resolveAppOptions(
          { shortcuts: [{ id: 'photos', title }] } as never,
          defaults,
        ),
      ).toThrow('shortcuts "photos" needs a title on one line');
    }
  });

  it("rejects a phrase that doesn't name the app, which Siri wouldn't listen for", () => {
    for (const phrase of ['Show my photos', 'Show\n{appName}', 42]) {
      expect(() =>
        resolveAppOptions(
          {
            shortcuts: [
              { id: 'photos', title: 'Show photos', phrases: [phrase] },
            ],
          } as never,
          defaults,
        ),
      ).toThrow(/doesn't name the app/);
    }
  });

  it('rejects an empty list of phrases, and a phrase two shortcuts share', () => {
    expect(() =>
      resolveAppOptions(
        { shortcuts: [{ id: 'photos', title: 'Show photos', phrases: [] }] },
        defaults,
      ),
    ).toThrow('shortcuts "photos" has no phrases');
    expect(() =>
      resolveAppOptions(
        {
          shortcuts: [
            { id: 'photos', title: 'Photos', phrases: ['Open {appName}'] },
            { id: 'albums', title: 'Albums', phrases: ['open {appName}'] },
          ],
        },
        defaults,
      ),
    ).toThrow('shortcuts has the phrase "open {appName}" twice');
  });

  it('rejects a route that is not a path, and a symbol that is not an SF Symbol name', () => {
    for (const route of ['photos', 'https://example.com', 7]) {
      expect(() =>
        resolveAppOptions(
          { shortcuts: [{ id: 'photos', title: 'Photos', route }] } as never,
          defaults,
        ),
      ).toThrow(/has the route .* starting with "\/"/);
    }
    for (const symbol of ['photo on rectangle', 'photo..fill', 7]) {
      expect(() =>
        resolveAppOptions(
          { shortcuts: [{ id: 'photos', title: 'Photos', symbol }] } as never,
          defaults,
        ),
      ).toThrow(/is not an SF Symbol's name/);
    }
  });

  it("names an empty shortcut entry, which Angular CLI's undefined keys leave", () => {
    expect(() =>
      resolveAppOptions(
        { shortcuts: [{ id: undefined, title: undefined }] } as never,
        defaults,
      ),
    ).toThrow(/shortcuts\[0\]\.id/);
  });

  it('accepts an adaptive icon with a color or a PNG background', () => {
    for (const background of ['#111111', '#fff', 'bg.PNG']) {
      expect(
        resolveAppOptions(
          {
            icon: 'icon.png',
            android: { adaptiveIcon: { foreground: 'fg.png', background } },
          },
          defaults,
        ).android.adaptiveIcon,
      ).toEqual({ foreground: 'fg.png', background });
    }
  });

  it.each([
    [{ foreground: 'fg.png' }, /needs both a foreground/],
    [{ background: '#111111' }, /needs both a foreground/],
    [{ foreground: 'fg.png', background: '#1111' }, /neither a color/],
    [{ foreground: 'fg.png', background: 'navy' }, /neither a color/],
    [{ foreground: 'fg.png', background: 'bg.jpg' }, /neither a color/],
  ])('rejects the adaptive icon %j', (adaptiveIcon, message) => {
    expect(() =>
      resolveAppOptions(
        { icon: 'icon.png', android: { adaptiveIcon } },
        defaults,
      ),
    ).toThrow(message);
  });

  it('needs icon for the flat icon when the adaptive icon is set', () => {
    expect(() =>
      resolveAppOptions(
        {
          android: {
            adaptiveIcon: { foreground: 'fg.png', background: '#111111' },
          },
        },
        defaults,
      ),
    ).toThrow(
      new NativeConfigError(
        'android.adaptiveIcon needs icon too: Android 7 shows the flat icon made from it.',
      ),
    );
  });

  describe('splash', () => {
    const splash = (options: object) => {
      const { ios, android } = resolveAppOptions(
        { splash: options },
        defaults,
      ).splash;
      // Without a platform's own, both are the shared splash.
      expect(android).toEqual(ios);
      return ios;
    };

    it('gives dark mode the light image and color it leaves out', () => {
      expect(
        splash({
          image: 'splash.png',
          imageWidth: 200,
          backgroundColor: '#FFFFFF',
        }),
      ).toEqual({
        imageWidth: 200,
        light: { image: 'splash.png', backgroundColor: '#FFFFFF' },
        dark: { image: 'splash.png', backgroundColor: '#FFFFFF' },
      });
      expect(
        splash({
          image: 'splash.png',
          imageWidth: 200,
          backgroundColor: '#fff',
          dark: { image: 'splash-dark.png', backgroundColor: '#09090B' },
        }),
      ).toEqual({
        imageWidth: 200,
        light: { image: 'splash.png', backgroundColor: '#fff' },
        dark: { image: 'splash-dark.png', backgroundColor: '#09090B' },
      });
    });

    it('takes a color alone, for either mode', () => {
      expect(splash({ dark: { backgroundColor: '#000' } })).toEqual({
        light: { image: undefined, backgroundColor: undefined },
        dark: { image: undefined, backgroundColor: '#000' },
      });
    });

    it.each([
      [
        { image: 'splash.jpg', imageWidth: 100 },
        'splash.image "splash.jpg" is not a PNG file',
      ],
      [
        { image: 'a.png', imageWidth: 100, dark: { image: 'a.svg' } },
        'splash.dark.image "a.svg" is not a PNG file',
      ],
      [
        { backgroundColor: 'white' },
        'splash.backgroundColor "white" is not a color',
      ],
      [
        { dark: { backgroundColor: '#12345' } },
        'splash.dark.backgroundColor "#12345" is not a color',
      ],
      [
        { dark: { image: 'dark.png' } },
        'splash.dark.image needs splash.image too',
      ],
      [{ image: 'a.png' }, 'splash.imageWidth is missing'],
      [{ image: 'a.png', imageWidth: 0 }, 'splash.imageWidth 0 is not valid'],
      [
        { image: 'a.png', imageWidth: '200' },
        'splash.imageWidth 200 is not valid',
      ],
      [{ imageWidth: 200 }, 'splash.imageWidth needs splash.image'],
    ])('rejects %j', (options, message) => {
      expect(() => splash(options)).toThrow(message);
    });

    it("gives a platform its own values over the shared splash's", () => {
      const { ios, android } = resolveAppOptions(
        {
          splash: {
            image: 'logo.png',
            imageWidth: 150,
            backgroundColor: '#f7f9fb',
            dark: { backgroundColor: '#121820' },
          },
          android: {
            splash: {
              image: 'icon.png',
              imageWidth: 120,
              backgroundColor: '#009DD1',
              dark: { image: 'mark.png' },
            },
          },
        },
        defaults,
      ).splash;
      expect(ios).toEqual({
        imageWidth: 150,
        light: { image: 'logo.png', backgroundColor: '#f7f9fb' },
        dark: { image: 'logo.png', backgroundColor: '#121820' },
      });
      // Each value Android sets replaces the shared one, dark mode's too;
      // the rest it takes from the shared splash.
      expect(android).toEqual({
        imageWidth: 120,
        light: { image: 'icon.png', backgroundColor: '#009DD1' },
        dark: { image: 'mark.png', backgroundColor: '#121820' },
      });
    });

    it("pairs a shared imageWidth with each platform's own image", () => {
      const { ios, android } = resolveAppOptions(
        {
          splash: { imageWidth: 150 },
          ios: { splash: { image: 'logo.png' } },
          android: { splash: { image: 'icon.png' } },
        },
        defaults,
      ).splash;
      expect(ios.imageWidth).toBe(150);
      expect(ios.light.image).toBe('logo.png');
      expect(android.light.image).toBe('icon.png');
      // A platform that takes the shared splash as it is gets it checked.
      expect(() =>
        resolveAppOptions(
          {
            splash: { imageWidth: 150 },
            android: { splash: { image: 'icon.png' } },
          },
          defaults,
        ),
      ).toThrow('splash.imageWidth needs splash.image');
    });

    it("takes a platform's splash without a shared one", () => {
      const { ios, android } = resolveAppOptions(
        { ios: { splash: { backgroundColor: '#000' } } },
        defaults,
      ).splash;
      expect(ios.light.backgroundColor).toBe('#000');
      expect(android.light.backgroundColor).toBeUndefined();
    });

    it.each([
      [
        { ios: { splash: { image: 'a.jpg', imageWidth: 100 } } },
        'ios.splash.image "a.jpg" is not a PNG file',
      ],
      [
        { android: { splash: { image: 'a.png' } } },
        'android.splash.imageWidth is missing',
      ],
      [
        {
          splash: { backgroundColor: 'white' },
          android: { splash: { backgroundColor: '#000' } },
        },
        'splash.backgroundColor "white" is not a color',
      ],
    ])("names the platform's option in %j", (options, message) => {
      expect(() => resolveAppOptions(options as never, defaults)).toThrow(
        message,
      );
    });
  });

  it('turns text scaling off, or caps it', () => {
    const textScaling = (value: unknown) =>
      resolveAppOptions({ textScaling: value } as never, defaults).textScaling;
    expect(textScaling(true)).toEqual({ enabled: true });
    expect(textScaling(false)).toEqual({ enabled: false });
    expect(textScaling({})).toEqual({ enabled: true });
    expect(textScaling({ max: 1.6 })).toEqual({ enabled: true, max: 1.6 });
    expect(textScaling({ max: 1 })).toEqual({ enabled: true, max: 1 });
  });

  // Below 1 the default text would shrink.
  it.each([0.9, 0, -1, Number.POSITIVE_INFINITY, '1.5'])(
    'rejects a text scale cap of %s',
    (max) => {
      expect(() =>
        resolveAppOptions({ textScaling: { max } } as never, defaults),
      ).toThrow(/textScaling\.max .* is not valid/);
    },
  );

  it.each(['filePicker', 'fileSharing', 'signInWithApple'] as const)(
    'turns %s on only when it is true',
    (name) => {
      const resolve = (value: unknown) =>
        resolveAppOptions({ [name]: value } as never, defaults)[name];
      expect(resolve(undefined)).toBe(false);
      expect(resolve(false)).toBe(false);
      expect(resolve(true)).toBe(true);
    },
  );

  // On by default, as a browser's handshake carries the host's cookies:
  // only false turns them off.
  it('sends the cookies with a WebSocket handshake unless webSocketCookies is false', () => {
    const resolve = (value: unknown) =>
      resolveAppOptions({ webSocketCookies: value } as never, defaults)
        .webSocketCookies;
    expect(resolve(undefined)).toBe(true);
    expect(resolve(true)).toBe(true);
    expect(resolve(false)).toBe(false);
  });

  // The generators keep the module, or the Info.plist keys, for anything
  // truthy, so "false" would ship them.
  it.each([
    ['filePicker', 'false'],
    ['filePicker', 1],
    ['fileSharing', 'true'],
    ['signInWithApple', 'false'],
    ['signInWithApple', {}],
    ['fileSharing', {}],
    ['webSocketCookies', 'false'],
  ])('rejects %s %j', (name, value) => {
    expect(() =>
      resolveAppOptions({ [name]: value } as never, defaults),
    ).toThrow(new RegExp(`${name} .* is not valid`));
  });

  it("turns wifi's parts on one by one", () => {
    const location = { location: 'Find your Wi-Fi network' };
    const wifi = (value: unknown) =>
      resolveAppOptions(
        { wifi: value, permissions: location } as never,
        defaults,
      ).wifi;
    expect(wifi(undefined)).toEqual({ join: false, readCurrentNetwork: false });
    expect(wifi({})).toEqual({ join: false, readCurrentNetwork: false });
    expect(wifi({ join: true })).toEqual({
      join: true,
      readCurrentNetwork: false,
    });
    expect(wifi({ readCurrentNetwork: true, join: false })).toEqual({
      join: false,
      readCurrentNetwork: true,
    });
  });

  it.each([true, 'join', null, ['join']])('rejects wifi %j', (value) => {
    expect(() => resolveAppOptions({ wifi: value } as never, defaults)).toThrow(
      /wifi .* is not valid\. Use an object/,
    );
  });

  it('rejects an unknown wifi option, and a part that is not a boolean', () => {
    expect(() =>
      resolveAppOptions({ wifi: { scan: true } } as never, defaults),
    ).toThrow(
      'Unknown wifi option "scan". Supported: join, readCurrentNetwork.',
    );
    expect(() =>
      resolveAppOptions({ wifi: { join: 'false' } } as never, defaults),
    ).toThrow(/wifi\.join "false" is not valid/);
  });

  // Both platforms give the network's name only to an app with the person's
  // location, and iOS asks with permissions.location's reason.
  it('rejects wifi.readCurrentNetwork without permissions.location', () => {
    expect(() =>
      resolveAppOptions({ wifi: { readCurrentNetwork: true } }, defaults),
    ).toThrow(/wifi\.readCurrentNetwork needs permissions\.location too/);
  });

  it('keeps the store review module only when storeReview is true', () => {
    const storeReview = (value: unknown) =>
      resolveAppOptions({ storeReview: value } as never, defaults).storeReview;
    expect(storeReview(undefined)).toBe(false);
    expect(storeReview(false)).toBe(false);
    expect(storeReview(true)).toBe(true);
  });

  // The generators keep the module for anything truthy, so "false" would
  // ship it.
  it.each(['false', 'true', 1, {}])('rejects storeReview %j', (value) => {
    expect(() =>
      resolveAppOptions({ storeReview: value } as never, defaults),
    ).toThrow(/storeReview .* is not valid/);
  });

  it('keeps the calendar module only when calendar is true', () => {
    const calendar = (value: unknown) =>
      resolveAppOptions({ calendar: value } as never, defaults).calendar;
    expect(calendar(undefined)).toBe(false);
    expect(calendar(false)).toBe(false);
    expect(calendar(true)).toBe(true);
  });

  it('keeps the wallet passes module only when walletPasses is true', () => {
    const walletPasses = (value: unknown) =>
      resolveAppOptions({ walletPasses: value } as never, defaults)
        .walletPasses;
    expect(walletPasses(undefined)).toBe(false);
    expect(walletPasses(false)).toBe(false);
    expect(walletPasses(true)).toBe(true);
  });

  it.each(['false', 'true', 1, {}])('rejects walletPasses %j', (value) => {
    expect(() =>
      resolveAppOptions({ walletPasses: value } as never, defaults),
    ).toThrow(/walletPasses .* is not valid/);
  });

  it.each(['false', 'true', 1, {}])('rejects calendar %j', (value) => {
    expect(() =>
      resolveAppOptions({ calendar: value } as never, defaults),
    ).toThrow(/calendar .* is not valid/);
  });

  it('makes the app a share target only for the types shareTarget lists, each in lowercase once', () => {
    const shareTarget = (value: unknown) =>
      resolveAppOptions({ shareTarget: value } as never, defaults).shareTarget;
    expect(shareTarget(undefined)).toBeUndefined();
    expect(shareTarget(false)).toBeUndefined();
    expect(
      shareTarget({
        mimeTypes: [
          'text/plain',
          'Image/*',
          'image/*',
          '*/*',
          'application/vnd.ms-excel',
        ],
      }),
    ).toEqual({
      mimeTypes: ['text/plain', 'image/*', '*/*', 'application/vnd.ms-excel'],
    });
  });

  it.each([
    true,
    'image/*',
    { mimeTypes: [] },
    { mimeTypes: 'image/*' },
    { mimeTypes: [3] },
  ])('rejects shareTarget %j', (value) => {
    expect(() =>
      resolveAppOptions({ shareTarget: value } as never, defaults),
    ).toThrow(/shareTarget .* is not valid/);
  });

  it.each(['image', '*/png', 'image/', 'text/plain; charset=utf-8', ''])(
    'rejects the MIME type %j',
    (type) => {
      expect(() =>
        resolveAppOptions({ shareTarget: { mimeTypes: [type] } }, defaults),
      ).toThrow(/is not a MIME type/);
    },
  );

  it('keeps the motion module only when motion is true', () => {
    const motion = (value: unknown) =>
      resolveAppOptions({ motion: value } as never, defaults).motion;
    expect(motion(undefined)).toBe(false);
    expect(motion(false)).toBe(false);
    expect(motion(true)).toBe(true);
  });

  // The generators keep the module for anything truthy, so "false" would
  // ship it.
  it.each(['false', 'true', 1, {}])('rejects motion %j', (value) => {
    expect(() =>
      resolveAppOptions({ motion: value } as never, defaults),
    ).toThrow(/motion .* is not valid/);
  });

  it('plays in the background only when backgroundAudio is true', () => {
    const backgroundAudio = (value: unknown) =>
      resolveAppOptions({ backgroundAudio: value } as never, defaults)
        .backgroundAudio;
    expect(backgroundAudio(undefined)).toBe(false);
    expect(backgroundAudio(false)).toBe(false);
    expect(backgroundAudio(true)).toBe(true);
  });

  // The generators write the background mode and the service for anything
  // truthy, so "false" would ship them.
  it.each(['false', 'true', 1, {}])('rejects backgroundAudio %j', (value) => {
    expect(() =>
      resolveAppOptions({ backgroundAudio: value } as never, defaults),
    ).toThrow(/backgroundAudio .* is not valid/);
  });

  it('follows the phone in the background only when backgroundLocation is true', () => {
    const backgroundLocation = (value: unknown) =>
      resolveAppOptions(
        {
          backgroundLocation: value,
          permissions: { location: 'Follows your run' },
        } as never,
        defaults,
      ).backgroundLocation;
    expect(backgroundLocation(undefined)).toBe(false);
    expect(backgroundLocation(false)).toBe(false);
    expect(backgroundLocation(true)).toBe(true);
  });

  // As for backgroundAudio: the background mode and the service.
  it.each(['false', 'true', 1, {}])(
    'rejects backgroundLocation %j',
    (value) => {
      expect(() =>
        resolveAppOptions({ backgroundLocation: value } as never, defaults),
      ).toThrow(/backgroundLocation .* is not valid/);
    },
  );

  // A background watch is a LynxGeolocation watch, whose module only
  // permissions.location keeps.
  it('rejects backgroundLocation without permissions.location', () => {
    expect(() =>
      resolveAppOptions({ backgroundLocation: true }, defaults),
    ).toThrow(/backgroundLocation needs permissions\.location too/);
  });

  it('syncs its storage only when syncedStorage is true', () => {
    const syncedStorage = (value: unknown) =>
      resolveAppOptions({ syncedStorage: value } as never, defaults)
        .syncedStorage;
    expect(syncedStorage(undefined)).toBe(false);
    expect(syncedStorage(false)).toBe(false);
    expect(syncedStorage(true)).toBe(true);
    for (const value of ['true', {}, null]) {
      expect(() => syncedStorage(value)).toThrow(
        /syncedStorage .* is not valid/,
      );
    }
  });

  it('reads the weather on iOS only when weather is true', () => {
    const weather = (value: unknown) =>
      resolveAppOptions({ weather: value } as never, defaults).weather;
    expect(weather(undefined)).toBe(false);
    expect(weather(false)).toBe(false);
    expect(weather(true)).toBe(true);
    // An empty object is a mistake, not a way to turn it on or off.
    for (const value of ['true', 1, null, {}]) {
      expect(() => weather(value)).toThrow(/^weather .* is not valid/);
    }
  });

  it('refreshes in the background only when backgroundRefresh is true', () => {
    const backgroundRefresh = (value: unknown) =>
      resolveAppOptions({ backgroundRefresh: value } as never, defaults)
        .backgroundRefresh;
    expect(backgroundRefresh(undefined)).toBe(false);
    expect(backgroundRefresh(false)).toBe(false);
    expect(backgroundRefresh(true)).toBe(true);
    expect(() => backgroundRefresh('true')).toThrow(
      /backgroundRefresh .* is not valid/,
    );
  });

  it('talks to the watch app only when watchApp is on', () => {
    const watchApp = (value: unknown) =>
      resolveAppOptions({ watchApp: value } as never, defaults).watchApp;
    // As Angular CLI gives an option angular.json leaves out.
    expect(watchApp(undefined)).toBe(false);
    expect(resolveAppOptions({}, defaults).watchApp).toBe(false);
    expect(watchApp(false)).toBe(false);
    expect(watchApp(true)).toBe(true);
    for (const wrong of ['true', null, []]) {
      expect(() => watchApp(wrong)).toThrow(/watchApp .* is not valid/);
    }
  });

  it("builds the watch app in watchApp's path", () => {
    const watchApp = (value: unknown) =>
      resolveAppOptions({ watchApp: value } as never, defaults).watchApp;
    expect(watchApp({ path: 'native/watch' })).toEqual({
      path: 'native/watch',
    });
    for (const path of [undefined, '', ' ', 7]) {
      expect(() => watchApp({ path })).toThrow(
        "watchApp needs the watch app's folder as path",
      );
    }
    expect(() => watchApp({ path: 'native/watch', swift: 'x' })).toThrow(
      'watchApp has an unknown option "swift". Supported: path, android.',
    );
  });

  it("takes the Wear OS app's options in watchApp.android", () => {
    const android = (value: unknown) =>
      resolveAppOptions(
        { watchApp: { path: 'native/watch', android: value } } as never,
        defaults,
      ).watchApp;
    const own = { buildNumber: 7, dependencies: ['com.example:lib:1.0'] };
    expect(android(own)).toEqual({ path: 'native/watch', android: own });
    // As Angular CLI gives what angular.json leaves out.
    expect(android(undefined)).toEqual({ path: 'native/watch' });
    expect(android({ buildNumber: undefined })).toEqual({
      path: 'native/watch',
      android: { buildNumber: undefined },
    });
    for (const wrong of [true, 'x', [], null]) {
      expect(() => android(wrong)).toThrow(
        /^watchApp\.android .* is not valid\. Use an object/,
      );
    }
    expect(() => android({ versionCode: 7 })).toThrow(
      'watchApp.android has an unknown option "versionCode". Supported: buildNumber, dependencies.',
    );
    for (const wrong of [0, 1.5, '7', 2_100_000_001]) {
      expect(() => android({ buildNumber: wrong })).toThrow(
        `watchApp.android.buildNumber ${wrong} is not valid. Use a whole number from 1 to 2100000000.`,
      );
    }
  });

  it('records on in the background only when backgroundRecording is true', () => {
    const backgroundRecording = (value: unknown) =>
      resolveAppOptions(
        {
          backgroundRecording: value,
          permissions: { microphone: 'Records your meetings' },
        } as never,
        defaults,
      ).backgroundRecording;
    expect(backgroundRecording(undefined)).toBe(false);
    expect(backgroundRecording(false)).toBe(false);
    expect(backgroundRecording(true)).toBe(true);
  });

  // As for backgroundAudio: the background mode and the service.
  it.each(['false', 'true', 1, {}])(
    'rejects backgroundRecording %j',
    (value) => {
      expect(() =>
        resolveAppOptions({ backgroundRecording: value } as never, defaults),
      ).toThrow(/backgroundRecording .* is not valid/);
    },
  );

  // The recording is LynxAudioRecorder's, whose module only
  // permissions.microphone keeps.
  it('rejects backgroundRecording without permissions.microphone', () => {
    expect(() =>
      resolveAppOptions({ backgroundRecording: true }, defaults),
    ).toThrow(/backgroundRecording needs permissions\.microphone too/);
  });

  it('accepts permissions.locationAlways with permissions.location, and rejects it alone', () => {
    expect(
      resolveAppOptions(
        {
          permissions: {
            location: 'Shows shops near you',
            locationAlways: 'Tells you when you reach a shop',
          },
        },
        defaults,
      ).permissions,
    ).toEqual({
      location: 'Shows shops near you',
      locationAlways: 'Tells you when you reach a shop',
    });
    // iOS offers Always only after (or with) the "while using" prompt,
    // whose reason is location's.
    expect(() =>
      resolveAppOptions(
        { permissions: { locationAlways: 'Tells you when you reach a shop' } },
        defaults,
      ),
    ).toThrow(/permissions\.locationAlways needs permissions\.location too/);
  });

  it('accepts permissions.preciseLocation as one reason, under the default purpose, or as reasons by purpose', () => {
    const location = 'Shows shops near you';
    const one = resolveAppOptions(
      { permissions: { location, preciseLocation: 'Finds your parked car' } },
      defaults,
    );
    expect(one.preciseLocation).toEqual({ default: 'Finds your parked car' });
    // It's no permission of its own: Android declares nothing for it.
    expect(one.permissions).toEqual({ location });
    expect(
      resolveAppOptions(
        {
          permissions: {
            location,
            preciseLocation: {
              parking: 'Finds your parked car',
              directions: 'Gives turn-by-turn directions',
            },
          },
        },
        defaults,
      ).preciseLocation,
    ).toEqual({
      parking: 'Finds your parked car',
      directions: 'Gives turn-by-turn directions',
    });
  });

  it('rejects permissions.preciseLocation without a reason, with a purpose that is not valid, or without permissions.location', () => {
    const location = 'Shows shops near you';
    const resolveWith = (preciseLocation: unknown) =>
      resolveAppOptions(
        {
          permissions: {
            location,
            preciseLocation: preciseLocation as string,
          },
        },
        defaults,
      );
    expect(() => resolveWith(' ')).toThrow(
      /^permissions\.preciseLocation needs the reason shown to the user/,
    );
    expect(() => resolveWith(['Finds your parked car'])).toThrow(
      /permissions\.preciseLocation needs the reason shown to the user, or reasons by purpose/,
    );
    // Empty, as Angular CLI may fill an object in, it's left out.
    expect(resolveWith({}).preciseLocation).toBeUndefined();
    expect(() => resolveWith({ parking: '' })).toThrow(
      /permissions\.preciseLocation\.parking needs the reason/,
    );
    expect(() => resolveWith({ ' ': 'Finds your parked car' })).toThrow(
      /purpose " " is not valid/,
    );
    expect(() => resolveWith({ 'a\nb': 'Finds your parked car' })).toThrow(
      /is not valid/,
    );
    // iOS asks for the precise location only of an app that may find the
    // phone, with the module `location` keeps.
    expect(() =>
      resolveAppOptions(
        { permissions: { preciseLocation: 'Finds your parked car' } },
        defaults,
      ),
    ).toThrow(/permissions\.preciseLocation needs permissions\.location too/);
  });

  it('accepts the two .ipa export methods and rejects any other', () => {
    expect(
      resolveAppOptions({ ios: { export: 'release-testing' } }, defaults).ios
        .export,
    ).toBe('release-testing');
    expect(() =>
      resolveAppOptions({ ios: { export: 'ad-hoc' } } as never, defaults),
    ).toThrow(
      'ios.export "ad-hoc" is not valid. Use app-store-connect or release-testing.',
    );
  });

  it('ignores the undefined keys Angular CLI fills in for nested options', () => {
    const app = resolveAppOptions(
      {
        permissions: { camera: undefined },
        ios: { teamId: undefined, signing: { keyIdEnv: undefined } },
      } as never,
      defaults,
    );
    expect(app.permissions).toEqual({});
    expect(app.ios).toEqual({});
  });
});

describe('compact', () => {
  it('drops undefined values and objects they leave empty', () => {
    expect(
      compact({ a: 1, b: undefined, c: { d: undefined }, e: [{ f: 1 }] }),
    ).toEqual({ a: 1, e: [{ f: 1 }] });
    expect(compact({ a: undefined })).toBeUndefined();
    expect(compact('x')).toBe('x');
    expect(compact(null)).toBeNull();
  });
});
