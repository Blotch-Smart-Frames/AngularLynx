import { existsSync } from 'node:fs';
import path from 'node:path';
import type { RsbuildPluginAPI, Rspack } from '@lynx-js/rspeedy';
import * as ts from 'typescript';
import { isAngularLynxPackageModule, LAYERS, THIRD_PARTY } from './layers.js';
import { scriptKind } from './on-demand.js';

/**
 * How the build reports the app's code that uses a device API whose
 * angular.json setting is missing, such as `LynxNfc` without
 * `permissions.nfc`. `ng build --platform` leaves that feature's native code
 * out of the iOS and Android apps, so the code builds and runs but the API
 * can't reach the phone: a fact about the build, not a guess about the
 * device.
 *
 * - `'warning'`, the default: as warnings, which leave the build passing.
 * - `'error'`: as errors, which fail it.
 * - `'off'`: not at all.
 *
 * The same levels as `elementChecks`. Only angular.json sets it: the
 * settings it checks against are AngularLynx's build options, so a plain
 * rspeedy app has nothing to check.
 */
export type DeviceFeatureChecks = 'warning' | 'error' | 'off';

/** The values `deviceFeatureChecks` takes, for checking angular.json's. */
const LEVELS: readonly DeviceFeatureChecks[] = ['warning', 'error', 'off'];

/**
 * The level a build uses: angular.json's `deviceFeatureChecks` build option,
 * and `'warning'` without it.
 *
 * @param buildOptions - The Angular CLI's build options, under `ng build` or
 *   `ng serve`.
 * @returns The level to report at.
 */
export const resolveDeviceFeatureChecks = (
  buildOptions: Readonly<Record<string, unknown>> | undefined,
): DeviceFeatureChecks => {
  const value = buildOptions?.['deviceFeatureChecks'] ?? 'warning';
  if (!LEVELS.includes(value as DeviceFeatureChecks)) {
    throw new Error(
      `deviceFeatureChecks must be 'warning', 'error' or 'off', not ${JSON.stringify(value)}.`,
    );
  }
  return value as DeviceFeatureChecks;
};

/** The build options, as angular.json and the command line give them. */
type BuildOptions = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

/**
 * The options without `undefined` values and the objects left empty by
 * that, as the native build reads them (`compact` in
 * @blotch/angular-lynx-native's options.ts). Angular CLI fills in every
 * property the schema declares for an option object, as `undefined` when
 * angular.json doesn't set it, so an app without `permissions` still gets
 * `permissions.nfc` as `{ reason: undefined, required: undefined }`, which
 * isn't a setting.
 */
const compactOptions = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(compactOptions);
  if (!isRecord(value)) return value;
  const entries = Object.entries(value)
    .map(([key, entry]) => [key, compactOptions(entry)] as const)
    .filter(([, entry]) => entry !== undefined);
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
};

/** An angular.json build option that turns on a device feature. */
type Setting = {
  /** How a message names it: `permissions.nfc`, `filePicker`. */
  readonly name: string;
  /** What to add to the build options, for the message's fix. */
  readonly add: string;
  /** Whether the build options turn it on. */
  readonly on: (options: BuildOptions) => boolean;
};

/**
 * A `permissions` key. Any value turns it on: the native build checks the
 * reason itself, and fails on an empty one.
 */
const permission = (key: string, reason: string): Setting => ({
  name: `permissions.${key}`,
  add: `"permissions": { "${key}": "${reason}" }`,
  on: (options) =>
    isRecord(options['permissions']) &&
    options['permissions'][key] !== undefined &&
    options['permissions'][key] !== null,
});

/**
 * A switch: `true`, or an object for one that takes settings
 * (`inAppPurchases`, `pay`, `shareTarget`, `googleSignIn`, `games`). `false`
 * leaves the feature out.
 */
const toggle = (key: string, add = `"${key}": true`): Setting => ({
  name: key,
  add,
  on: (options) => Boolean(options[key]),
});

/** `permissions.health` as iOS needs it: the reason alone. */
const HEALTH_ON_IOS = permission('health', 'Shows your steps and your sleep');

/** `permissions.health`, with the `data` that Android needs beside a reason. */
const HEALTH: Setting = {
  ...HEALTH_ON_IOS,
  add: '"permissions": { "health": { "reason": "Shows your steps and your sleep", "data": ["steps", "sleep"] } }',
};

/**
 * The `data` of an app that has {@link HEALTH}: one without that hears about
 * it already. Any `data` will do, also when Android has none of it, such as
 * the Activity rings: an app that reads only that has said so, and has no
 * other data to add that would end the message.
 */
const HEALTH_DATA: Setting = {
  name: 'permissions.health.data',
  add: HEALTH.add,
  on: (options) => {
    if (!HEALTH.on(options)) return true;
    const { health } = options['permissions'] as BuildOptions;
    return isRecord(health) && health['data'] !== undefined;
  },
};

const HEALTH_EFFECT =
  'permission() is unsupported and its reads reject with unavailable';

/** `permissions.photos` as iOS needs it: the reason alone. */
const PHOTOS_ON_IOS = permission('photos', 'Shows the album you choose');

/** `permissions.photos`, with the `android` that Android needs beside a reason. */
const PHOTOS: Setting = {
  ...PHOTOS_ON_IOS,
  add: '"permissions": { "photos": { "reason": "Shows the album you choose", "android": true } }',
};

/**
 * Whether an app that has {@link PHOTOS} says if Android reads them too: one
 * without it hears about it already. `false` is an answer. Google Play
 * reviews an app that reads the photos, so one may well leave them out there.
 */
const PHOTOS_ANDROID: Setting = {
  name: 'permissions.photos.android',
  add: PHOTOS.add,
  on: (options) => {
    if (!PHOTOS.on(options)) return true;
    const { photos } = options['permissions'] as BuildOptions;
    return isRecord(photos) && photos['android'] !== undefined;
  },
};

const PHOTOS_EFFECT =
  'its permission is unsupported and its reads reject with unavailable';

const PHOTOS_ANDROID_EFFECT = `${PHOTOS_EFFECT}. Google Play reviews an app that reads the photos, so "android": false leaves them out of the Android app, without this message`;

/** `permissions.reminders` as iOS needs it: the reason alone. */
const REMINDERS_ON_IOS = permission('reminders', 'Shows what is due today');

/**
 * `permissions.reminders`, with the `googleTasks` that Android needs beside
 * a reason.
 */
const REMINDERS: Setting = {
  ...REMINDERS_ON_IOS,
  add: '"permissions": { "reminders": { "reason": "Shows what is due today", "googleTasks": true } }',
};

/**
 * The `googleTasks` of an app that has {@link REMINDERS}: one without that
 * hears about it already. `false` is an answer too, from an app that reads
 * reminders on iOS alone.
 */
const GOOGLE_TASKS: Setting = {
  name: 'permissions.reminders.googleTasks',
  add: REMINDERS.add,
  on: (options) => {
    if (!REMINDERS.on(options)) return true;
    const { reminders } = options['permissions'] as BuildOptions;
    return isRecord(reminders) && reminders['googleTasks'] !== undefined;
  },
};

const REMINDERS_EFFECT =
  'its permission is unsupported and its reads reject with unavailable';

/**
 * One of `wifi`'s parts, each of which brings its own methods.
 */
const wifiPart = (part: string): Setting => ({
  name: `wifi.${part}`,
  add: `"wifi": { "${part}": true }`,
  on: (options) => isRecord(options['wifi']) && options['wifi'][part] === true,
});

/** The Home Screen's widgets. An empty list has none, as no list does. */
const WIDGETS: Setting = {
  name: 'widgets',
  add: '"widgets": [{ "id": "today", "name": "Today", "sizes": ["small"] }]',
  on: ({ widgets }) => Array.isArray(widgets) && widgets.length > 0,
};

/** The app's kinds of live activity. An empty list has none. */
const LIVE_ACTIVITIES: Setting = {
  name: 'liveActivities',
  add: '"liveActivities": [{ "kind": "timer" }]',
  on: ({ liveActivities }) =>
    Array.isArray(liveActivities) && liveActivities.length > 0,
};

/**
 * An object literal property a call's argument must have for a rule to
 * apply: `pick({ source: 'camera' })`. `true` matches `true`, a string the
 * same string, and `'set'` `true` or an object (`background: { … }`). A
 * variable, or a property spread in, can't be read, so it doesn't match:
 * the check stays quiet rather than guess.
 */
type ArgumentProperty = {
  /** The argument's position. */
  readonly argument: number;
  readonly property: string;
  readonly value: true | 'set' | { readonly string: string };
};

/**
 * A provider function of the runtime's that does for an API what a setting
 * does, from the app's own code.
 */
type Provider = {
  /** The runtime's export, which has a rule of its own to be looked for. */
  readonly name: string;
  /** What to add to the app's providers, for the message's fix. */
  readonly add: string;
};

/** A use of a device API, and the settings any one of which turns it on. */
type Rule = {
  /**
   * The runtime's export: `LynxNfc`, a provider function, or an element's
   * directive.
   */
  readonly service: string;
  /**
   * The methods the rule is about. Without them, any use of the service
   * counts: `inject(LynxNfc)`, a provider, a subclass.
   */
  readonly methods?: readonly string[];
  /** What a call's argument must hold for the rule to apply. */
  readonly when?: ArgumentProperty;
  /** How the message names the use, when it isn't the service or method. */
  readonly label?: string;
  /**
   * The settings. None for an API only `provider` turns on, and for a
   * provider itself, which needs none and is only looked for.
   */
  readonly needs: readonly Setting[];
  /** A provider that turns the API on too, wherever the app calls it. */
  readonly provider?: Provider;
  /**
   * The apps the setting puts the code in, when it isn't both: Sign in with
   * Apple is native on iOS only, and the step history only Android's
   * Health Connect keeps apart.
   */
  readonly platforms?: readonly App[];
  /**
   * A setting that turns it on in one app only, where `needs` does in each:
   * iOS reads the Music app with the same code for two services, and Android
   * for one of them.
   */
  readonly orIn?: Readonly<Partial<Record<App, Setting>>>;
  /** What the API does without its native code, as the API pages say. */
  readonly effect: string;
  /**
   * What to add, and the effect, when only the iOS app is affected and needs
   * less than Android does. An iOS build that said to add Android's part too
   * would have the Android app ask for a permission that Google Play reviews,
   * or carry a library of Google's.
   */
  readonly iosAlone?: { readonly add: string; readonly effect: string };
};

/** A native app `ng build --platform` builds. */
export type App = 'ios' | 'android';

const BOTH_APPS: readonly App[] = ['ios', 'android'];

const MICROPHONE = permission('microphone', 'Records your voice memos');
const CAMERA = permission('camera', 'Takes photos and scans codes');
const LOCATION = permission('location', 'Shows the shops near you');
const LOCATION_ALWAYS = permission(
  'locationAlways',
  'Tells you when you reach the shop',
);
const CALENDAR = permission('calendar', 'Shows your free times');
const MOTION = permission('motion', 'Counts your steps');
const BIOMETRICS = permission('biometrics', 'Unlocks your account');
const APPLE_MUSIC = permission('appleMusic', 'Shows the song you are playing');
const NOW_PLAYING = permission('nowPlaying', 'Shows the song you are playing');

const NOW_PLAYING_EFFECT =
  'its permission is unsupported and its reads reject with unavailable';
const WEATHER_TOKEN: Provider = {
  name: 'provideWeatherToken',
  add: 'provideWeatherToken(() => …)',
};

/**
 * Every device API an angular.json setting turns on, from the API pages'
 * "Turn it on" sections and the device features guide. A service some of
 * whose methods need no setting (`LynxContacts.pick()`, the image picker's
 * library) has rules for the other methods only.
 */
export const DEVICE_FEATURE_RULES: readonly Rule[] = [
  {
    service: 'LynxAudioRecorder',
    needs: [MICROPHONE],
    effect:
      'its permission is unsupported and start() rejects with unavailable',
  },
  {
    service: 'LynxBackgroundRefresh',
    needs: [toggle('backgroundRefresh')],
    effect: 'its status is unsupported and no refresh runs',
  },
  {
    // Often in the app's config, away from what turns the refreshes on.
    service: 'provideBackgroundRefresh',
    needs: [toggle('backgroundRefresh')],
    effect: 'nothing runs its function',
  },
  {
    service: 'LynxWatchApp',
    needs: [toggle('watchApp')],
    effect: 'its status is unavailable and every call rejects with unavailable',
  },
  {
    service: 'LynxBarcodeScanner',
    needs: [CAMERA],
    effect: 'scan() rejects with unavailable',
  },
  {
    service: 'LynxBiometrics',
    needs: [BIOMETRICS],
    effect:
      'availability() reports none and authenticate() rejects with unavailable',
  },
  {
    service: 'LynxBluetooth',
    needs: [permission('bluetooth', 'Reads your heart rate from the strap')],
    effect: 'its state is unsupported and every call rejects with unavailable',
  },
  {
    service: 'LynxCalendar',
    needs: [toggle('calendar')],
    effect: 'addEvent() and its other calls reject with unavailable',
  },
  {
    service: 'LynxCalendar',
    methods: ['calendars', 'events'],
    needs: [CALENDAR],
    effect: 'it rejects with unavailable',
  },
  {
    service: 'LynxCalendar',
    methods: ['saveEvent'],
    needs: [
      CALENDAR,
      permission('calendarWriteOnly', 'Saves your booking to your calendar'),
    ],
    effect: 'it rejects with unavailable',
  },
  {
    service: 'LynxContacts',
    methods: ['getAll', 'requestPermission'],
    needs: [permission('contacts', 'Finds friends who already use the app')],
    effect:
      'getAll() rejects with unavailable and its permission is unsupported',
  },
  {
    service: 'LynxFilePicker',
    needs: [toggle('filePicker')],
    effect: 'pick() and save() reject with unavailable',
  },
  {
    service: 'LynxGeolocation',
    needs: [LOCATION],
    effect: 'its state is unsupported and every call rejects with unavailable',
  },
  {
    service: 'LynxGeolocation',
    methods: ['watchRegion'],
    needs: [LOCATION_ALWAYS],
    effect: 'it rejects with unavailable',
  },
  {
    service: 'LynxGeolocation',
    methods: ['requestPermission'],
    when: { argument: 0, property: 'always', value: true },
    label: 'LynxGeolocation.requestPermission({ always: true })',
    needs: [LOCATION_ALWAYS],
    effect: 'it rejects with unavailable',
  },
  {
    service: 'LynxGeolocation',
    methods: ['watchPosition'],
    when: { argument: 0, property: 'background', value: 'set' },
    label: 'LynxGeolocation.watchPosition({ background })',
    needs: [toggle('backgroundLocation')],
    effect: 'it rejects with unavailable',
  },
  {
    service: 'LynxImagePicker',
    methods: ['pick'],
    when: { argument: 0, property: 'source', value: { string: 'camera' } },
    label: "LynxImagePicker.pick({ source: 'camera' })",
    needs: [CAMERA],
    effect: 'it rejects with unavailable',
  },
  {
    service: 'LynxMotion',
    needs: [toggle('motion')],
    effect: 'its sensors never emit and availability() reports none',
  },
  {
    service: 'LynxMotion',
    methods: ['steps', 'stepsBetween', 'requestPermission'],
    needs: [MOTION],
    effect:
      'steps() and stepsBetween() fail with unavailable and its permission is unsupported',
  },
  {
    service: 'LynxMotion',
    methods: ['stepsBetween'],
    needs: [permission('stepHistory', 'Shows the steps you took today')],
    platforms: ['android'],
    effect: 'it rejects with unavailable, as Health Connect keeps the history',
  },
  {
    service: 'LynxNfc',
    needs: [permission('nfc', 'Reads the tag on your frame')],
    effect: 'its state is unsupported and every call rejects with unsupported',
  },
  {
    service: 'LynxNotifications',
    needs: [permission('notifications', 'Reminds you of your bookings')],
    effect:
      'its permission is unsupported and schedule() rejects with unavailable',
  },
  {
    service: 'LynxPhotoLibrary',
    needs: [permission('savePhotos', 'Saves your edits to Photos')],
    effect: 'save() rejects with unavailable',
  },
  {
    service: 'LynxPurchases',
    needs: [toggle('inAppPurchases')],
    effect: 'every call rejects with unavailable',
  },
  {
    service: 'LynxPay',
    needs: [
      toggle('pay', '"pay": { "country": "GB", "ios": …, "android": … }'),
    ],
    effect: 'availability() is unsupported and pay() rejects with unavailable',
  },
  {
    service: 'LynxWalletPasses',
    needs: [toggle('walletPasses')],
    effect: 'canAdd() is false and add() rejects with unavailable',
  },
  {
    service: 'LynxPushNotifications',
    needs: [toggle('pushNotifications')],
    effect: 'register() rejects with unavailable',
  },
  {
    service: 'LynxAppleHome',
    needs: [permission('appleHome', 'Shows the temperature of your rooms')],
    platforms: ['ios'],
    effect:
      'its permission is unsupported and its reads reject with unavailable',
  },
  {
    service: 'LynxHealth',
    needs: [HEALTH],
    effect: HEALTH_EFFECT,
    iosAlone: { add: HEALTH_ON_IOS.add, effect: HEALTH_EFFECT },
  },
  {
    service: 'LynxHealth',
    needs: [HEALTH_DATA],
    platforms: ['android'],
    effect: HEALTH_EFFECT,
  },
  {
    service: 'LynxAppleMusic',
    needs: [APPLE_MUSIC],
    platforms: ['ios'],
    orIn: { ios: NOW_PLAYING },
    effect:
      'its permission is unsupported and its reads reject with unavailable',
  },
  {
    service: 'LynxNowPlaying',
    needs: [NOW_PLAYING],
    orIn: { ios: APPLE_MUSIC },
    effect: NOW_PLAYING_EFFECT,
    // nowPlaying would also have the Android app ask to see what other apps
    // play, which takes notification access.
    iosAlone: { add: APPLE_MUSIC.add, effect: NOW_PLAYING_EFFECT },
  },
  {
    service: 'LynxPhotoAlbums',
    needs: [PHOTOS],
    effect: PHOTOS_ANDROID_EFFECT,
    iosAlone: { add: PHOTOS_ON_IOS.add, effect: PHOTOS_EFFECT },
  },
  {
    service: 'LynxPhotoAlbums',
    needs: [PHOTOS_ANDROID],
    platforms: ['android'],
    effect: PHOTOS_ANDROID_EFFECT,
  },
  {
    service: 'LynxReminders',
    needs: [REMINDERS],
    effect: REMINDERS_EFFECT,
    iosAlone: { add: REMINDERS_ON_IOS.add, effect: REMINDERS_EFFECT },
  },
  {
    service: 'LynxReminders',
    needs: [GOOGLE_TASKS],
    platforms: ['android'],
    effect: `${REMINDERS_EFFECT}, which "googleTasks": false says is meant`,
  },
  {
    service: 'LynxSecureStorage',
    methods: ['setItem'],
    when: { argument: 2, property: 'requireBiometrics', value: true },
    label: 'LynxSecureStorage.setItem() with requireBiometrics',
    needs: [BIOMETRICS],
    effect: 'it rejects with unavailable',
  },
  {
    service: 'LynxShareTarget',
    needs: [
      toggle('shareTarget', '"shareTarget": { "mimeTypes": ["image/*"] }'),
    ],
    effect: 'the app is in no share sheet, so shares never emits',
  },
  {
    service: 'LynxAppleSignIn',
    needs: [toggle('signInWithApple')],
    platforms: ['ios'],
    effect:
      'isAvailable() resolves false and signIn() rejects with unsupported',
  },
  {
    service: 'LynxGoogleSignIn',
    needs: [
      toggle(
        'googleSignIn',
        '"googleSignIn": { "webClientId": "…", "iosClientId": "…" }',
      ),
    ],
    effect:
      'isAvailable() resolves false and signIn() rejects with unsupported',
  },
  {
    service: 'LynxSyncedStorage',
    needs: [toggle('syncedStorage')],
    effect:
      'its permission is unsupported and every other call rejects with unavailable',
  },
  {
    service: 'LynxGames',
    // `true` is an iOS app's whole setting, and an object with `android` one
    // for both, so the fix is the one that builds for either.
    needs: [toggle('games', '"games": { "android": { "projectId": "…" } }')],
    effect: 'its status is unavailable and every call rejects with unavailable',
  },
  {
    service: 'LynxStoreReview',
    needs: [toggle('storeReview')],
    effect: 'request() resolves without showing anything',
  },
  {
    // The element's directive, which Angular's compiler names in each
    // component whose template has a `<map-view>`, and in no other.
    service: 'LynxMapView',
    label: '<map-view>',
    needs: [
      toggle('map', '"map": { "androidApiKeyEnv": "GOOGLE_MAPS_API_KEY" }'),
    ],
    effect: "it's an empty view",
  },
  {
    service: 'LynxTracking',
    needs: [permission('tracking', 'Shows you ads that match your interests')],
    effect: 'status() is unsupported',
  },
  {
    // The iOS app asks WeatherKit, or the web API with the token.
    service: 'LynxWeather',
    needs: [toggle('weather')],
    provider: WEATHER_TOKEN,
    platforms: ['ios'],
    effect: 'forecast() rejects with unavailable',
  },
  {
    // The Android app has only the web API.
    service: 'LynxWeather',
    needs: [],
    provider: WEATHER_TOKEN,
    platforms: ['android'],
    effect: 'forecast() rejects with unavailable',
  },
  {
    service: WEATHER_TOKEN.name,
    needs: [],
    effect: '',
  },
  {
    service: 'LynxWifi',
    methods: ['join', 'leave'],
    needs: [wifiPart('join')],
    effect: 'it rejects with unavailable',
  },
  {
    service: 'LynxWifi',
    methods: ['currentNetwork'],
    needs: [wifiPart('readCurrentNetwork')],
    effect: 'it rejects with unavailable',
  },
  {
    service: 'LynxWidgets',
    needs: [WIDGETS],
    effect: 'every call rejects with unavailable',
  },
  {
    service: 'LynxLiveActivities',
    needs: [LIVE_ACTIVITIES],
    effect: 'its status is unavailable and every other call rejects with that',
  },
];

/** The package the services come from. */
const RUNTIME_PACKAGE = '@blotch/angular-lynx';

/** Where `inject()` comes from. */
const ANGULAR_CORE = '@angular/core';

const SERVICES: ReadonlySet<string> = new Set(
  DEVICE_FEATURE_RULES.map((rule) => rule.service),
);

/**
 * Text a module needs before it's worth parsing: an import of the runtime
 * and a service's name. It matches more than that (a comment, a string),
 * never less.
 */
const HINT = new RegExp(`\\b(?:${[...SERVICES].join('|')})\\b`);

/** A use a module makes: the rule, and how the message names it. */
export type DeviceFeatureUse = {
  /** The rule's place in DEVICE_FEATURE_RULES. */
  readonly rule: number;
  /** How the message names the use: `LynxNfc`, `LynxContacts.getAll()`. */
  readonly label: string;
};

/**
 * The expression inside any parentheses around `node`.
 */
const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;

/**
 * A property's name in `{ name: … }`, `{ 'name': … }` or `{ 1: … }`, or
 * undefined for a computed one (`[key]`), which could be any.
 */
const propertyNameText = (name: ts.PropertyName): string | undefined =>
  ts.isIdentifier(name) ||
  ts.isStringLiteral(name) ||
  ts.isNumericLiteral(name) ||
  ts.isPrivateIdentifier(name)
    ? name.text
    : undefined;

/**
 * Whether a property's value is what a rule's `when` asks for.
 */
const valueMatches = (
  node: ts.Expression,
  expected: ArgumentProperty['value'],
): boolean => {
  const value = unwrap(node);
  if (expected === true) return value.kind === ts.SyntaxKind.TrueKeyword;
  if (expected === 'set') {
    return (
      value.kind === ts.SyntaxKind.TrueKeyword ||
      ts.isObjectLiteralExpression(value)
    );
  }
  return ts.isStringLiteralLike(value) && value.text === expected.string;
};

/**
 * Whether a call's arguments hold what a rule's `when` asks for.
 */
const argumentsMatch = (
  call: ts.CallExpression,
  when: ArgumentProperty | undefined,
): boolean => {
  if (!when) return true;
  const argument = call.arguments[when.argument];
  if (!argument) return false;
  const object = unwrap(argument);
  if (!ts.isObjectLiteralExpression(object)) return false;
  // The key's last write wins, so read from the end. A spread, a computed
  // key or a shorthand property met first may hold another value, which
  // the check can't read, so it stays quiet: `{ source: 'camera',
  // ...options }` may open the library.
  for (const property of [...object.properties].reverse()) {
    if (ts.isSpreadAssignment(property)) return false;
    const name = propertyNameText(property.name);
    if (name === undefined) return false;
    if (name === when.property) {
      return (
        ts.isPropertyAssignment(property) &&
        valueMatches(property.initializer, when.value)
      );
    }
  }
  return false;
};

/**
 * A binding that refers to an injected service, to something else, or to
 * both, which ties it to none.
 */
const OTHER = Symbol('other');
const AMBIGUOUS = Symbol('ambiguous');
type Bound = string | typeof OTHER | typeof AMBIGUOUS;

const bind = (
  bindings: Map<string, Bound>,
  name: string,
  value: string | typeof OTHER,
) => {
  const bound = bindings.get(name);
  bindings.set(
    name,
    bound === undefined || bound === value ? value : AMBIGUOUS,
  );
};

/**
 * What a module uses of the device APIs that need a setting: each service
 * it names (imported from `@blotch/angular-lynx`, by name or through a
 * namespace), and each method it calls on one it injects, as the app's
 * code does: `#nfc = inject(LynxNfc)` then `this.#nfc.read()`, a variable
 * `const contacts = inject(LynxContacts)`, or `inject(LynxWifi).join()`.
 * A call it can't tie to a service, such as one on a constructor
 * parameter, isn't counted, so the check misses it rather than report a
 * call that isn't one.
 *
 * @param code - The module's code, as the bundle has it.
 * @param filename - The module's path, for whether it's TypeScript.
 */
export const findDeviceFeatureUses = (
  code: string,
  filename: string,
): DeviceFeatureUse[] => {
  if (!code.includes(RUNTIME_PACKAGE) || !HINT.test(code)) return [];
  const sourceFile = ts.createSourceFile(
    filename,
    code,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(filename),
  );

  // The module's names for the services, and for the runtime's and
  // Angular's namespaces and inject().
  const services = new Map<string, string>();
  const runtimeNamespaces = new Set<string>();
  const injects = new Set<string>();
  const coreNamespaces = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.importClause?.isTypeOnly
    ) {
      continue;
    }
    const from = statement.moduleSpecifier.text;
    const bindings = statement.importClause?.namedBindings;
    if (from !== RUNTIME_PACKAGE && from !== ANGULAR_CORE) continue;
    if (bindings && ts.isNamespaceImport(bindings)) {
      (from === RUNTIME_PACKAGE ? runtimeNamespaces : coreNamespaces).add(
        bindings.name.text,
      );
    } else if (bindings) {
      for (const specifier of bindings.elements) {
        if (specifier.isTypeOnly) continue;
        const imported = (specifier.propertyName ?? specifier.name).text;
        if (from === RUNTIME_PACKAGE && SERVICES.has(imported)) {
          services.set(specifier.name.text, imported);
        } else if (from === ANGULAR_CORE && imported === 'inject') {
          injects.add(specifier.name.text);
        }
      }
    }
  }
  if (services.size === 0 && runtimeNamespaces.size === 0) return [];

  /**
   * The service an expression names: `LynxNfc`, `lynx.LynxNfc`.
   */
  const serviceOf = (node: ts.Expression): string | undefined => {
    const expression = unwrap(node);
    if (ts.isIdentifier(expression)) return services.get(expression.text);
    if (
      ts.isPropertyAccessExpression(expression) &&
      ts.isIdentifier(expression.expression) &&
      runtimeNamespaces.has(expression.expression.text) &&
      SERVICES.has(expression.name.text)
    ) {
      return expression.name.text;
    }
    return undefined;
  };

  /**
   * The service `inject(X)` (or `core.inject(X)`) returns.
   */
  const injected = (node: ts.Expression | undefined): string | undefined => {
    if (!node) return undefined;
    const expression = unwrap(node);
    if (!ts.isCallExpression(expression) || !expression.arguments[0]) {
      return undefined;
    }
    const callee = unwrap(expression.expression);
    const isInject =
      (ts.isIdentifier(callee) && injects.has(callee.text)) ||
      (ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        coreNamespaces.has(callee.expression.text) &&
        callee.name.text === 'inject');
    return isInject ? serviceOf(expression.arguments[0]) : undefined;
  };

  /**
   * The class whose instance `this` is at `node`: the nearest class, through
   * arrow functions, which keep the `this` around them. A function, an object
   * literal's method or accessor, and a static member or block each have a
   * `this` of their own, which isn't the instance, so there's none:
   * `{ contacts: …, find() { this.contacts.getAll() } }` inside a class reads
   * the object's `contacts`, not the class's.
   */
  const thisOwner = (node: ts.Node): ts.ClassLikeDeclaration | undefined => {
    for (let current = node.parent; current; current = current.parent) {
      if (ts.isArrowFunction(current)) continue;
      if (
        !ts.isFunctionLike(current) &&
        !ts.isPropertyDeclaration(current) &&
        !ts.isClassStaticBlockDeclaration(current)
      ) {
        continue;
      }
      // The first thing up the tree that gives `this` a value: a method,
      // constructor, accessor or field of a class gives it the instance.
      const owner = current.parent;
      const isStatic =
        ts.isClassStaticBlockDeclaration(current) ||
        (ts.canHaveModifiers(current) &&
          ts
            .getModifiers(current)
            ?.some(
              (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword,
            ));
      return ts.isClassLike(owner) && !isStatic ? owner : undefined;
    }
    return undefined;
  };

  // What each class's fields (`this.#nfc`, `this.nfc`) and the module's
  // variables hold, by name. A name also given something else, such as a
  // field or variable reset to another value, or a variable of another
  // function or a parameter with the same name, ties to no service: the
  // check doesn't follow scopes and assignments in order, so it stays quiet
  // rather than pin `contacts.getAll()` on the wrong `contacts`.
  const fields = new Map<ts.Node, Map<string, Bound>>();
  const fieldsOf = (owner: ts.ClassLikeDeclaration): Map<string, Bound> => {
    const own = fields.get(owner) ?? new Map<string, Bound>();
    fields.set(owner, own);
    return own;
  };
  // Classes that write a field whose name the code computes (`this[key] =
  // …`), which may be any of them, so none of their fields ties to a service.
  const anyFieldWritten = new Set<ts.Node>();
  const variables = new Map<string, Bound>();

  /**
   * Records a write to `target`, the left side of an assignment or a
   * `for (… of …)`: `value` is what an `=` gives it, and undefined for a
   * write the check can't read (`+=`, a destructuring's part, a loop's
   * item), which ties it to no service. A destructuring writes each name
   * and field in it.
   */
  const assign = (target: ts.Expression, value?: ts.Expression): void => {
    const expression = unwrap(target);
    const bound = injected(value) ?? OTHER;
    if (ts.isIdentifier(expression)) {
      bind(variables, expression.text, bound);
    } else if (
      (ts.isPropertyAccessExpression(expression) ||
        ts.isElementAccessExpression(expression)) &&
      expression.expression.kind === ts.SyntaxKind.ThisKeyword
    ) {
      // A write through a `this` that isn't the instance's, in a function
      // or an object's method inside the class, may still write the
      // instance: `reset.call(this)`, `reset.bind(this)`, or the function
      // set as one of its methods. So unlike a read, which the check only
      // ties to the class's own `this`, it unties the enclosing class's
      // field, as anything but the service would.
      const instance = thisOwner(expression);
      const owner = instance ?? ts.findAncestor(expression, ts.isClassLike);
      if (!owner) return;
      const own = fieldsOf(owner);
      const written = instance ? bound : OTHER;
      if (ts.isPropertyAccessExpression(expression)) {
        bind(own, expression.name.text, written);
      } else if (ts.isStringLiteralLike(expression.argumentExpression)) {
        bind(own, expression.argumentExpression.text, written);
      } else {
        anyFieldWritten.add(owner);
      }
    } else if (ts.isObjectLiteralExpression(expression)) {
      for (const property of expression.properties) {
        // A method or accessor can't be a destructuring's target, so a
        // pattern holds only these three.
        if (ts.isPropertyAssignment(property)) assign(property.initializer);
        else if (ts.isShorthandPropertyAssignment(property)) {
          assign(property.name);
        } else if (ts.isSpreadAssignment(property)) {
          assign(property.expression);
        }
      }
    } else if (ts.isArrayLiteralExpression(expression)) {
      for (const element of expression.elements) {
        assign(ts.isSpreadElement(element) ? element.expression : element);
      }
    } else if (ts.isBinaryExpression(expression)) {
      // A destructuring's default, `[contacts = fallback] = …`, the one
      // expression with an operator a pattern can hold.
      assign(expression.left);
    }
  };

  const collectBindings = (node: ts.Node): void => {
    if (ts.isPropertyDeclaration(node) && node.initializer) {
      const name = propertyNameText(node.name);
      const owner = thisOwner(node.initializer);
      if (name !== undefined && owner) {
        bind(fieldsOf(owner), name, injected(node.initializer) ?? OTHER);
      }
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      bind(variables, node.name.text, injected(node.initializer) ?? OTHER);
    } else if (
      (ts.isParameter(node) || ts.isBindingElement(node)) &&
      ts.isIdentifier(node.name)
    ) {
      bind(variables, node.name.text, OTHER);
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      // `contacts = new URL(…)` replaces the service, and `contacts ??= …`
      // or `+=` may: only a plain `=` says what the target holds.
      assign(
        node.left,
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken
          ? node.right
          : undefined,
      );
    } else if (
      (ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
      !ts.isVariableDeclarationList(node.initializer)
    ) {
      // `for (contacts of lists)` writes each item to `contacts`.
      assign(node.initializer);
    } else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      assign(node.operand);
    }
    ts.forEachChild(node, collectBindings);
  };
  collectBindings(sourceFile);

  /**
   * The service a method is called on: `this.#nfc`, `nfc`, `inject(X)`.
   */
  const receiverOf = (node: ts.Expression): string | undefined => {
    const expression = unwrap(node);
    const bound = (
      bindings: Map<string, Bound> | undefined,
      name: string,
    ): string | undefined => {
      const service = bindings?.get(name);
      return typeof service === 'string' ? service : undefined;
    };
    if (
      ts.isPropertyAccessExpression(expression) &&
      expression.expression.kind === ts.SyntaxKind.ThisKeyword
    ) {
      const owner = thisOwner(expression);
      if (!owner || anyFieldWritten.has(owner)) return undefined;
      return bound(fields.get(owner), expression.name.text);
    }
    if (ts.isIdentifier(expression)) return bound(variables, expression.text);
    return injected(expression);
  };

  const used = new Map<number, string>();
  const use = (rule: number, label: string) => {
    if (!used.has(rule)) used.set(rule, label);
  };
  const visit = (node: ts.Node): void => {
    // Any use of a service, outside its import and a re-export of it:
    // inject(LynxNfc), a provider, `lynx.LynxNfc`.
    if (
      (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) &&
      !ts.isImportSpecifier(node.parent) &&
      !ts.isExportSpecifier(node.parent) &&
      !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    ) {
      const service = serviceOf(node);
      if (service) {
        DEVICE_FEATURE_RULES.forEach((rule, index) => {
          if (rule.service === service && !rule.methods) {
            use(index, rule.label ?? service);
          }
        });
      }
    }
    // A method called on an injected service.
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(unwrap(node.expression))
    ) {
      const callee = unwrap(node.expression) as ts.PropertyAccessExpression;
      const service = receiverOf(callee.expression);
      const method = callee.name.text;
      if (service) {
        DEVICE_FEATURE_RULES.forEach((rule, index) => {
          if (
            rule.service === service &&
            rule.methods?.includes(method) &&
            argumentsMatch(node, rule.when)
          ) {
            use(index, rule.label ?? `${service}.${method}()`);
          }
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...used].map(([rule, label]) => ({ rule, label }));
};

/**
 * Modules whose uses aren't the app's: AngularLynx's own packages, whose
 * services name one another, and other packages, which may use a service
 * only when the app asks for it. The check is about the app's code, whose
 * fix is the app's angular.json.
 */
const isExempt = (file: string): boolean =>
  THIRD_PARTY.test(file) || isAngularLynxPackageModule(file);

/** A use, with every file that makes it. */
export type DeviceFeatureUsage = DeviceFeatureUse & {
  readonly files: readonly string[];
};

/**
 * Keeps, for each module of the `lynx` environment's main thread, what it
 * uses of the device APIs, as angular.ts's transform reports them.
 */
export type DeviceFeatureUsageCollector = {
  /**
   * Records a module as it's bundled. The module transformed again (a
   * watch rebuild) replaces what it said.
   */
  record(file: string, code: string): void;
  /** What the modules among `files` use, each with the files that use it. */
  usesIn(files: Iterable<string>): DeviceFeatureUsage[];
};

export const createDeviceFeatureUsageCollector =
  (): DeviceFeatureUsageCollector => {
    const used = new Map<string, readonly DeviceFeatureUse[]>();
    return {
      record(file, code) {
        const key = path.normalize(file);
        if (isExempt(key)) return;
        const uses = findDeviceFeatureUses(code, file);
        if (uses.length > 0) used.set(key, uses);
        else used.delete(key);
      },
      usesIn(files) {
        const usage = new Map<
          number,
          { use: DeviceFeatureUse; files: Set<string> }
        >();
        for (const file of files) {
          const key = path.normalize(file);
          for (const use of used.get(key) ?? []) {
            const entry = usage.get(use.rule) ?? { use, files: new Set() };
            entry.files.add(key);
            usage.set(use.rule, entry);
          }
        }
        return [...usage.values()]
          .sort((a, b) => a.use.rule - b.use.rule)
          .map(({ use, files }) => ({ ...use, files: [...files] }));
      },
    };
  };

/**
 * The file that marks an ejected platform's folder, as
 * @blotch/angular-lynx-native's generate.ts names it: the build uses the
 * folder as it is, with the features it was ejected with.
 */
export const EJECT_MARKER = '.angular-lynx-ejected';

/**
 * The apps whose native code the build options decide: the one
 * `ng build --platform` builds or `ng serve --platform` opens (both without
 * it, as `ng build` and `ng serve` then leave the choice for later), less
 * the ejected ones, which keep the features they were ejected with whatever
 * angular.json says.
 *
 * @param buildOptions - The Angular CLI's build options. The dev server
 * gives them its own `--platform`, not the build target's.
 * @param projectRoot - The angular.json project's folder, which holds an
 * ejected platform's `ios/` or `android/`.
 */
export const checkedApps = (
  buildOptions: BuildOptions,
  projectRoot: string,
): App[] => {
  const platform = buildOptions['platform'];
  const built: readonly App[] =
    platform === 'ios' || platform === 'android' ? [platform] : BOTH_APPS;
  return built.filter(
    (app) => !existsSync(path.join(projectRoot, app, EJECT_MARKER)),
  );
};

const APP_NAMES: Readonly<Record<App, string>> = {
  ios: 'iOS',
  android: 'Android',
};

/** How many files a message names before it counts the rest. */
const FILES_NAMED = 3;

/**
 * `a`, `a or b`, `a, b or c`.
 */
const either = (names: readonly string[]): string =>
  names.length > 1
    ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`
    : names[0]!;

/**
 * The message for each use whose setting the build options don't turn on:
 * what the code uses, in which files, what it does in the apps without the
 * setting, and the setting to add, or the provider when there's no setting.
 *
 * @param usage - What the bundle uses (DeviceFeatureUsageCollector.usesIn).
 * @param buildOptions - The Angular CLI's build options.
 * @param rootPath - The project's folder, which file names are relative to.
 * @param apps - The apps the options decide (checkedApps): a rule only for
 * apps outside them says nothing.
 * @returns One message per use, in DEVICE_FEATURE_RULES' order.
 */
export const deviceFeatureCheckMessages = (
  usage: readonly DeviceFeatureUsage[],
  buildOptions: BuildOptions,
  rootPath: string,
  apps: readonly App[] = BOTH_APPS,
): string[] => {
  const options = (compactOptions(buildOptions) ?? {}) as BuildOptions;
  const used = new Set(
    usage.map((use) => DEVICE_FEATURE_RULES[use.rule]!.service),
  );
  return usage.flatMap((use) => {
    const rule = DEVICE_FEATURE_RULES[use.rule]!;
    const { provider } = rule;
    if (provider ? used.has(provider.name) : rule.needs.length === 0) return [];
    const affected = (rule.platforms ?? BOTH_APPS).filter(
      (app) => apps.includes(app) && !rule.orIn?.[app]?.on(options),
    );
    if (affected.length === 0) return [];
    if (rule.needs.some((setting) => setting.on(options))) return [];
    const names = use.files.map((file) =>
      path.relative(rootPath, file).split(path.sep).join('/'),
    );
    const files =
      names.length > FILES_NAMED
        ? `${names.slice(0, FILES_NAMED).join(', ')} and ${names.length - FILES_NAMED} more`
        : names.join(', ');
    // For one app alone, also the setting that would do in that app only.
    const alone = affected.length === 1 ? rule.orIn?.[affected[0]!] : undefined;
    const off =
      'If that code never runs in the iOS or Android app, set "deviceFeatureChecks": "off".';
    if (provider && rule.needs.length === 0) {
      return [
        `${use.label} is used in ${files}, but the app never calls ${provider.name}(), so in ${appsNamed(affected)} ${rule.effect}. To fix it, add ${provider.add} to the app's providers. ${off}`,
      ];
    }
    const missing = either(
      [...rule.needs, ...(alone ? [alone] : [])].map((setting) => setting.name),
    );
    const iosAlone = affected.includes('android') ? undefined : rule.iosAlone;
    const fix =
      iosAlone?.add ?? either(rule.needs.map((setting) => setting.add));
    const effect = iosAlone?.effect ?? rule.effect;
    return [
      `${use.label} is used in ${files}, but angular.json's build options have no ${missing}, so ${leaveOut(affected)} its native code: ${effect}. To fix it, add ${fix} to the build options. ${off}`,
    ];
  });
};

/**
 * `the iOS and Android apps`, `the Android app`.
 */
const appsNamed = (apps: readonly App[]): string =>
  `the ${apps.map((app) => APP_NAMES[app]).join(' and ')} app${apps.length > 1 ? 's' : ''}`;

/**
 * `the iOS and Android apps leave out`, `the Android app leaves out`.
 */
const leaveOut = (apps: readonly App[]): string =>
  `${appsNamed(apps)} ${apps.length > 1 ? 'leave' : 'leaves'} out`;

/** A module as rspack's `finishModules` passes it: its file and its layer. */
type BundledModule = {
  nameForCondition(): string | null | undefined;
  readonly layer?: string | null;
};

const PLUGIN_NAME = 'lynx:angular:device-feature-checks';

export type DeviceFeatureChecksOptions = {
  readonly collector: DeviceFeatureUsageCollector;
  readonly level: Exclude<DeviceFeatureChecks, 'off'>;
  readonly buildOptions: BuildOptions;
  readonly rootPath: string;
  /** The apps the build options decide (checkedApps). */
  readonly apps: readonly App[];
};

/**
 * Reports, for the `lynx` environment, the device APIs the bundle's modules
 * use without their setting, from rspack's module graph once it's built
 * (`finishModules`), so a file only reached for its types, or left out of
 * this build, doesn't count.
 *
 * A module rspack takes from its persistent cache isn't transformed again,
 * so the collector never hears about it. With that cache on, nothing is
 * reported, as with `intlChecks`: a check that sees only some modules would
 * come and go.
 */
export class DeviceFeatureChecksPlugin {
  readonly #options: DeviceFeatureChecksOptions;

  constructor(options: DeviceFeatureChecksOptions) {
    this.#options = options;
  }

  apply(compiler: Rspack.Compiler): void {
    const cache = compiler.options.cache;
    if (
      typeof cache === 'object' &&
      cache !== null &&
      cache.type === 'persistent'
    ) {
      return;
    }
    const { collector, level, buildOptions, rootPath, apps } = this.#options;
    compiler.hooks.thisCompilation.tap(PLUGIN_NAME, (compilation) => {
      compilation.hooks.finishModules.tap(PLUGIN_NAME, (modules) => {
        const files: string[] = [];
        for (const module of modules as Iterable<BundledModule>) {
          const file = module.nameForCondition();
          if (file && module.layer === LAYERS.MAIN_THREAD) files.push(file);
        }
        const reports =
          level === 'error' ? compilation.errors : compilation.warnings;
        for (const message of deviceFeatureCheckMessages(
          collector.usesIn(files),
          buildOptions,
          rootPath,
          apps,
        )) {
          const error = new Error(message) as Error & { hideStack?: boolean };
          error.name =
            level === 'error'
              ? 'DeviceFeatureCheckError'
              : 'DeviceFeatureCheckWarning';
          // The stack would point into this plugin, not at the app's code.
          error.hideStack = true;
          reports.push(error as never);
        }
      });
    });
  }
}

/**
 * Adds DeviceFeatureChecksPlugin to the `lynx` environment, under the
 * Angular CLI only, unless `level` is `'off'` or the build options decide
 * no app's native code (both apps ejected, or the one `--platform` builds).
 * The `web` environment runs in a browser, which no setting changes.
 */
export const applyDeviceFeatureChecks = (
  api: Pick<RsbuildPluginAPI, 'modifyBundlerChain' | 'context'>,
  {
    level,
    buildOptions,
    projectRoot,
    collector,
  }: {
    readonly level: DeviceFeatureChecks;
    /** The Angular CLI's build options, or undefined outside it. */
    readonly buildOptions: BuildOptions | undefined;
    /** The angular.json project's folder. */
    readonly projectRoot: string;
    readonly collector: DeviceFeatureUsageCollector;
  },
): void => {
  if (level === 'off' || !buildOptions) return;
  const apps = checkedApps(buildOptions, projectRoot);
  if (apps.length === 0) return;
  const rootPath = api.context.rootPath;
  api.modifyBundlerChain((chain, { environment }) => {
    if (environment.name !== 'lynx') return;
    chain
      .plugin(PLUGIN_NAME)
      .use(DeviceFeatureChecksPlugin, [
        { collector, level, buildOptions, rootPath, apps },
      ]);
  });
};
