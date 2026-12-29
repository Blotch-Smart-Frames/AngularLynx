import { Injectable } from '@angular/core';
import { callOnBackground } from '../background-call';

// cspell:words BSSID

/**
 * The native module of the apps `ng build --platform` makes with angular.json's
 * `wifi` (`WifiModule.swift` and `WifiModule.kt` in
 * `packages/native/templates`).
 */
const WIFI_MODULE = 'AngularLynxWifi';

/** The Wi-Fi network the phone is on, as {@link LynxWifi.currentNetwork} reads it. */
export type WifiNetwork = {
  /** The network's name, such as "Home". */
  readonly ssid: string;
  /**
   * The access point's hardware address, such as `a4:2b:b0:12:34:56`, when
   * the platform gives it. Android hides it behind the same permission as
   * the name, and answers it in lowercase, as iOS does.
   */
  readonly bssid?: string;
};

/** The network {@link LynxWifi.join} joins. */
export type WifiJoinOptions = {
  /** The network's name: 1 to 32 bytes of UTF-8. */
  readonly ssid: string;
  /**
   * The WPA2 or WPA3 passphrase, 8 to 63 characters. Leave it out for an open
   * network, such as the access point a device opens while it's set up.
   */
  readonly password?: string;
  /**
   * Whether the phone joins the network only while the app uses it, rather
   * than keeping it with its saved networks. True for a device's own access
   * point, which has no internet: the phone goes back to its usual network
   * once {@link LynxWifi.leave} is called or, on iOS, the app has been in the
   * background a while. Defaults to false.
   */
  readonly joinOnce?: boolean;
};

/**
 * Why {@link LynxWifi} couldn't read or join a network:
 * - `denied`: the app may not read the network's name. Both platforms need
 *   the person's precise location, which `currentNetwork()` asks for the
 *   first time, and Android needs Location turned on too. Once the person has
 *   refused, iOS doesn't ask again, and Android stops asking after the
 *   second refusal: only Settings can grant it then.
 * - `notFound`: the phone couldn't join the network: it isn't in range, or,
 *   on Android, the person closed the system's dialog without picking it.
 * - `canceled`: the person refused to join it, in iOS's prompt.
 * - `unavailable`: the host can't do it. Only the apps `ng build --platform`
 *   makes with `wifi` in angular.json can, each method only with its own
 *   switch (`join`, `readCurrentNetwork`), and Android only from Android 10
 *   for `join()`. The web preview and Lynx Explorer can't.
 * - `failed`: the platform refused for another reason, given in the message.
 *   On Android, also a location prompt nobody answered: it closed first, or
 *   another permission prompt was open. Ask again.
 */
export type WifiErrorCode =
  | 'denied'
  | 'notFound'
  | 'canceled'
  | 'unavailable'
  | 'failed';

/** The error {@link LynxWifi}'s methods reject with. */
export class WifiError extends Error {
  constructor(
    readonly code: WifiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WifiError';
  }
}

/** What the native module calls back with. */
type Answer = {
  readonly ssid?: string;
  readonly bssid?: string;
  /** `currentNetwork`'s answer for a phone that isn't on Wi-Fi. */
  readonly none?: boolean;
  /** `join` and `leave`'s answer once they're done. */
  readonly done?: boolean;
  readonly error?: string;
  readonly message?: string;
};

const CODES: readonly WifiErrorCode[] = [
  'denied',
  'notFound',
  'canceled',
  'unavailable',
  'failed',
];

const DEFAULT_MESSAGES: Record<WifiErrorCode, string> = {
  denied: "The app may not read the Wi-Fi network's name.",
  notFound: "The phone couldn't join the Wi-Fi network.",
  canceled: 'The person chose not to join the Wi-Fi network.',
  unavailable:
    'This host has no Wi-Fi module. Only the apps `ng build --platform` makes with `wifi` in angular.json have one: `"wifi": { "join": true }` for join() and leave(), and `"readCurrentNetwork": true` for currentNetwork().',
  failed: "The Wi-Fi request didn't work.",
};

/** The longest SSID 802.11 allows, in bytes. */
const MAX_SSID_BYTES = 32;

/**
 * The UTF-8 length of `text`, which an SSID's limit counts.
 */
const utf8Length = (text: string): number =>
  [...text].reduce((bytes, character) => {
    const code = character.codePointAt(0)!;
    if (code < 0x80) return bytes + 1;
    if (code < 0x800) return bytes + 2;
    if (code < 0x10000) return bytes + 3;
    return bytes + 4;
  }, 0);

/**
 * Throws for an SSID neither platform takes, before anything is asked: iOS
 * and Android would otherwise answer with an error that doesn't name it.
 */
const validateSsid = (ssid: unknown): void => {
  if (typeof ssid !== 'string' || ssid.length === 0) {
    throw new TypeError('A Wi-Fi network needs its name (ssid).');
  }
  if (utf8Length(ssid) > MAX_SSID_BYTES) {
    throw new TypeError(
      `The Wi-Fi network's name "${ssid}" is longer than ${MAX_SSID_BYTES} bytes.`,
    );
  }
};

/**
 * Throws for a passphrase WPA can't take: 8 to 63 printable characters, as
 * both `NEHotspotConfiguration` and `WifiNetworkSpecifier` require. A
 * 64-digit hex key isn't taken, since Android's builders don't take one.
 */
const validatePassword = (password: unknown): void => {
  if (password === undefined) return;
  if (
    typeof password !== 'string' ||
    password.length < 8 ||
    password.length > 63 ||
    // eslint-disable-next-line no-control-regex
    /[^\x20-\x7e]/.test(password)
  ) {
    throw new TypeError(
      'A Wi-Fi password must be 8 to 63 printable ASCII characters. Leave it out for an open network.',
    );
  }
};

/**
 * Calls the native module, and turns its answer's error, or a host without
 * the module or the method, into a {@link WifiError}.
 */
const call = async (method: string, args: unknown[]): Promise<Answer> => {
  let answer: Answer | undefined;
  try {
    // callNativeModuleAsync keeps the module's callback on the background
    // thread, where NativeModules lives, so nothing stays registered once
    // it answers.
    answer = (await callOnBackground(
      'callNativeModuleAsync',
      WIFI_MODULE,
      method,
      args,
    )) as Answer | undefined;
  } catch {
    // The host has no module, or not this method: the web preview, Lynx
    // Explorer, or an app built without this part of `wifi`, whose method
    // the generator took out with the code behind it.
    throw new WifiError('unavailable', DEFAULT_MESSAGES.unavailable);
  }
  if (answer?.error !== undefined) {
    const code = CODES.includes(answer.error as WifiErrorCode)
      ? (answer.error as WifiErrorCode)
      : 'failed';
    throw new WifiError(code, answer.message ?? DEFAULT_MESSAGES[code]);
  }
  return answer ?? {};
};

/**
 * Reads the Wi-Fi network the phone is on and joins another one, which is
 * how a smart device is usually set up: the app reads the phone's network,
 * asks the person for its password and hands both to the device (over
 * Bluetooth, or over the device's own access point, which the app joins
 * first).
 *
 * - **iOS:** `NEHotspotNetwork.fetchCurrent` reads the network, once the
 *   person has given the app their precise location: `currentNetwork()`
 *   asks the first time. `NEHotspotConfigurationManager` joins one, after
 *   iOS asks the person.
 * - **Android:** `WifiManager` reads the network once the app has
 *   `ACCESS_FINE_LOCATION` and Location is on: `currentNetwork()` asks the
 *   person for their precise location when the app hasn't it. `join()` with `joinOnce` connects through
 *   `WifiNetworkSpecifier`, after the person picks the network in the
 *   system's dialog, and keeps the app's traffic on it, since such a network
 *   has no internet. Without `joinOnce` it hands the network to the system
 *   as a `WifiNetworkSuggestion`, which the phone joins when it's in range
 *   and the person has allowed the app's suggestions. Both need Android 10.
 * - **Web preview and Lynx Explorer:** every method rejects with
 *   `unavailable`.
 *
 * The native module is in an app only when angular.json's build options set
 * `wifi`, and each part only with its own switch: `readCurrentNetwork`,
 * which needs `permissions.location` too, and `join`. Each adds an iOS
 * capability a free Personal Team can't sign. The testing library's
 * `setWifiNetwork()` sets the network a spec's phone is on, and
 * `queueWifiJoinResult()` answers its next `join()`.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "permissions": { "location": "Find your Wi-Fi network to set up the frame" },
 * "wifi": { "join": true, "readCurrentNetwork": true }
 * ```
 *
 * ```typescript
 * // Injected in a field: a method has no injection context.
 * readonly #wifi = inject(LynxWifi);
 *
 * async ngOnInit() {
 *   const network = await this.#wifi.currentNetwork();
 *   this.ssid.set(network?.ssid ?? '');
 * }
 *
 * async connectToFrame(code: string) {
 *   await this.#wifi.join({ ssid: `Blotch-${code}`, joinOnce: true });
 *   // ...send the home network's name and password to the frame...
 *   await this.#wifi.leave(`Blotch-${code}`);
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxWifi {
  /**
   * The Wi-Fi network the phone is on, or null when it isn't on one. The
   * first call asks for the person's location. Rejects with a
   * {@link WifiError}: `denied` when the app may not read the network's
   * name, `unavailable` without `"readCurrentNetwork": true`.
   */
  async currentNetwork(): Promise<WifiNetwork | null> {
    const answer = await call('currentNetwork', []);
    if (answer.none || typeof answer.ssid !== 'string') return null;
    return {
      ssid: answer.ssid,
      ...(typeof answer.bssid === 'string' &&
        answer.bssid && { bssid: answer.bssid.toLowerCase() }),
    };
  }

  /**
   * Joins the network. It resolves once the phone is on it on Android with
   * `joinOnce` and on iOS with `readCurrentNetwork` too, which lets the
   * module check. On iOS with `join` alone it resolves once the person
   * allowed the network, which iOS doesn't confirm it joined, and on Android
   * without `joinOnce` once Android has the network, which the phone joins
   * when it's in range. Throws a
   * `TypeError` for a name or password neither platform takes, and rejects
   * with a {@link WifiError} when the phone doesn't join it.
   */
  async join(options: WifiJoinOptions): Promise<void> {
    validateSsid(options?.ssid);
    validatePassword(options.password);
    await call('join', [
      {
        ssid: options.ssid,
        joinOnce: options.joinOnce ?? false,
        ...(options.password !== undefined && { password: options.password }),
      },
    ]);
  }

  /**
   * Forgets a network {@link join} joined: the phone leaves it, if it's on
   * it, and goes back to its usual network. Resolves for a network the app
   * didn't join too, which iOS and Android leave as they are.
   */
  async leave(ssid: string): Promise<void> {
    validateSsid(ssid);
    await call('leave', [ssid]);
  }
}
