/** What `LynxWifi` calls, named as the shells name their module. */
const MODULE = 'AngularLynxWifi';

// cspell:words BSSID

/** A Wi-Fi network the spec's phone is on, as `LynxWifi.currentNetwork()` resolves it. */
export type FakeWifiNetwork = {
  readonly ssid: string;
  readonly bssid?: string;
};

/** A network the app joined, as `LynxWifi.join()` was given it. */
export type WifiJoinRequest = {
  readonly ssid: string;
  readonly password?: string;
  readonly joinOnce: boolean;
};

/** Why a `LynxWifi` call fails, as `WifiError`'s `code` names it. */
export type FakeWifiFailure =
  | 'denied'
  | 'notFound'
  | 'canceled'
  | 'unavailable'
  | 'failed';

/** What the shells' module calls back with. */
type Answer =
  | { readonly ssid: string; readonly bssid?: string }
  | { readonly none: true }
  | { readonly done: true }
  | { readonly error: FakeWifiFailure; readonly message?: string };

type Done = (answer: Answer) => void;

type FakeWifiModule = {
  /** The network the phone is on, or null off Wi-Fi. */
  network: FakeWifiNetwork | null;
  /** The network before each join, for `leave` to go back to. */
  readonly before: Map<string, FakeWifiNetwork | null>;
  /** Why `currentNetwork` fails, or undefined while it answers. */
  readFailure: { code: FakeWifiFailure; message?: string } | undefined;
  /** Every network the app joined, in this test. */
  readonly joins: WifiJoinRequest[];
  /** Every network the app left, in this test. */
  readonly leaves: string[];
  /** Answers queued for the next joins, in turn. */
  readonly queued: Answer[];
  currentNetwork(done: Done): void;
  join(options: WifiJoinRequest, done: Done): void;
  leave(ssid: string, done: Done): void;
};

/** The part of `@lynx-js/testing-environment`'s environment this uses. */
type TestingEnvironment = {
  readonly backgroundThread: {
    readonly globalThis: { NativeModules?: Record<string, unknown> };
  };
};

/**
 * What Android answers without the location permission, which the shell
 * doesn't ask for yet: the message an app on a phone shows.
 */
const DENIED_MESSAGE =
  "ACCESS_FINE_LOCATION is not granted. Android gives the Wi-Fi network's name only to an app with the person's precise location, and this app doesn't ask for it yet: the person can grant it in Settings.";

/**
 * Gives the environment's background thread an `AngularLynxWifi` module, as
 * the apps `ng build --platform` makes with angular.json's `wifi` have. The
 * phone starts off Wi-Fi (`currentNetwork()` resolves null) until
 * {@link setWifiNetwork} puts it on one, and every `join()` succeeds, putting
 * the phone on the network, unless {@link queueWifiJoinResult} queued
 * another answer. `leave()` puts it back on the network it was on before.
 * `LynxWifi` reaches it through the background thread, as it reaches the
 * shells' module, so specs see the runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test, so each test
 * starts off Wi-Fi, with no joins and nothing queued.
 */
export const installWifiModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakeWifiModule = {
    network: null,
    before: new Map(),
    readFailure: undefined,
    joins: [],
    leaves: [],
    queued: [],
    currentNetwork(done) {
      if (this.readFailure) {
        done({
          error: this.readFailure.code,
          ...(this.readFailure.message !== undefined && {
            message: this.readFailure.message,
          }),
        });
        return;
      }
      done(this.network ? { ...this.network } : { none: true });
    },
    join(options, done) {
      this.joins.push({
        ssid: options.ssid,
        joinOnce: options.joinOnce,
        ...(options.password !== undefined && { password: options.password }),
      });
      const answer = this.queued.shift() ?? { done: true };
      if ('done' in answer) {
        if (!this.before.has(options.ssid)) {
          this.before.set(options.ssid, this.network);
        }
        this.network = { ssid: options.ssid };
      }
      done(answer);
    },
    leave(ssid, done) {
      this.leaves.push(ssid);
      if (this.before.has(ssid)) {
        if (this.network?.ssid === ssid) {
          this.network = this.before.get(ssid) ?? null;
        }
        this.before.delete(ssid);
      }
      done({ done: true });
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

/**
 * The fake module, read through the environment rather than kept here:
 * under `ng test`, the setup file and the specs can load different copies of
 * this file.
 */
const fakeModule = (name: string): FakeWifiModule => {
  const env = (globalThis as any).lynxTestingEnv as
    | TestingEnvironment
    | undefined;
  const module = env?.backgroundThread.globalThis.NativeModules?.[MODULE] as
    | FakeWifiModule
    | undefined;
  if (!module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return module;
};

/**
 * Puts the spec's phone on `network`, which `LynxWifi.currentNetwork()`
 * resolves from then on, or off Wi-Fi with null. Each test starts off it.
 *
 * @example
 * ```ts
 * setWifiNetwork({ ssid: 'Home' });
 * await render(FrameSetup);
 * await waitForUpdate();
 * expect(screen.getByText('Home')).toBeInTheDocument();
 * ```
 */
export const setWifiNetwork = (network: FakeWifiNetwork | null): void => {
  fakeModule('setWifiNetwork').network = network ? { ...network } : null;
};

/**
 * Makes `LynxWifi.currentNetwork()` reject with a `WifiError` of `code`
 * from then on, `denied` by default, as on an Android phone where the app
 * hasn't the location permission (which the shell doesn't ask for yet) or
 * an iPhone whose owner said no. `allowWifiNetworkRead()` undoes it.
 */
export const denyWifiNetworkRead = (
  code: FakeWifiFailure = 'denied',
  message: string | undefined = code === 'denied' ? DENIED_MESSAGE : undefined,
): void => {
  fakeModule('denyWifiNetworkRead').readFailure = {
    code,
    ...(message !== undefined && { message }),
  };
};

/** Lets `LynxWifi.currentNetwork()` read the network again. */
export const allowWifiNetworkRead = (): void => {
  fakeModule('allowWifiNetworkRead').readFailure = undefined;
};

/**
 * Answers the next `LynxWifi.join()` with `result`: `joined` (the default
 * answer, which puts the phone on the network) or a `WifiError` of that
 * code, such as `notFound` for a device that isn't in range or `canceled`
 * for a person who said no. Each call answers one join, in order.
 *
 * @example
 * ```ts
 * queueWifiJoinResult('notFound');
 * fireEvent.tap(screen.getByText('Connect to the frame'));
 * await waitForUpdate();
 * expect(screen.getByText('Is the frame switched on?')).toBeInTheDocument();
 * ```
 */
export const queueWifiJoinResult = (
  result: 'joined' | FakeWifiFailure,
  message?: string,
): void => {
  fakeModule('queueWifiJoinResult').queued.push(
    result === 'joined'
      ? { done: true }
      : { error: result, ...(message !== undefined && { message }) },
  );
};

/**
 * The networks the app has joined through `LynxWifi.join()` in this test,
 * oldest first, with the password it gave, answered or not.
 */
export const wifiJoins = (): readonly WifiJoinRequest[] => [
  ...fakeModule('wifiJoins').joins,
];

/**
 * The networks the app has left through `LynxWifi.leave()` in this test,
 * oldest first.
 */
export const wifiLeaves = (): readonly string[] => [
  ...fakeModule('wifiLeaves').leaves,
];
