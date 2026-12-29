import { Injectable, type Signal } from '@angular/core';
import type { Observable } from 'rxjs';
import {
  type DataFields,
  PersonalData,
  readAll,
  text,
} from '../personal-data/personal-data';

/**
 * The native module of the iOS apps `ng build --platform ios` makes with
 * angular.json's `permissions.appleHome` (`AppleHomeModule.swift` in
 * `packages/native/templates`).
 */
const APPLE_HOME_MODULE = 'AngularLynxAppleHome';

/** What an accessory can say of itself, and the value each has. */
export type HomeStates = {
  /** The temperature it measures, in degrees Celsius. */
  readonly temperature: number;
  /** The temperature it's set to reach, in degrees Celsius. */
  readonly targetTemperature: number;
  /** What a thermostat is doing now. */
  readonly heating: 'off' | 'heat' | 'cool';
  /** The relative humidity it measures, in percent. */
  readonly humidity: number;
  /** The light it measures, in lux. */
  readonly light: number;
  /** The quality of the air, from `excellent` down to `poor`. */
  readonly airQuality:
    | 'unknown'
    | 'excellent'
    | 'good'
    | 'fair'
    | 'inferior'
    | 'poor';
  /** The carbon dioxide it measures, in parts per million. */
  readonly carbonDioxide: number;
  /** Whether it finds more carbon monoxide than is safe. */
  readonly carbonMonoxide: boolean;
  /** Whether it finds smoke. */
  readonly smoke: boolean;
  /** Whether it finds a leak. */
  readonly leak: boolean;
  /** Whether it sees something move. */
  readonly motion: boolean;
  /** Whether somebody is there. */
  readonly occupied: boolean;
  /** Whether the door or window a contact sensor is on is open. */
  readonly open: boolean;
  /** What a door that opens by itself is doing, such as a garage's. */
  readonly door: 'open' | 'closed' | 'opening' | 'closing' | 'stopped';
  /** Whether a lock is locked. */
  readonly lock: 'unlocked' | 'locked' | 'jammed' | 'unknown';
  /** How far a blind, a window or a door is open, in percent. */
  readonly position: number;
  /** Whether a light, an outlet, a fan or another appliance is on. */
  readonly on: boolean;
  /** How bright a light is, in percent. */
  readonly brightness: number;
  /** The charge left in its battery, in percent. */
  readonly battery: number;
};

/** One of the {@link HomeStates} an accessory can have. */
export type HomeStateKind = keyof HomeStates;

/**
 * What an accessory says of itself, such as `{ kind: 'temperature', name:
 * 'Thermostat', value: 20.5 }`. Its `kind` tells the type of its `value`.
 */
export type HomeState = {
  readonly [Kind in HomeStateKind]: {
    /** What it is. */
    readonly kind: Kind;
    /**
     * The part of the accessory that says it, as the Home app names it: a
     * power strip has one for each outlet.
     */
    readonly name: string;
    /** What it is now. */
    readonly value: HomeStates[Kind];
  };
}[HomeStateKind];

/** A home in the person's Home app. */
export type AppleHome = {
  /** Its id, for {@link HomeAccessoriesOptions}. */
  readonly id: string;
  /** Its name. */
  readonly name: string;
  /** The names of its rooms. */
  readonly rooms: readonly string[];
};

/** An accessory in the person's Home app. */
export type HomeAccessory = {
  /** Its id, the same on each read. */
  readonly id: string;
  /** Its name. */
  readonly name: string;
  /** The id of the {@link AppleHome} it's in. */
  readonly homeId: string;
  /** The room it's in, if the person put it in one. */
  readonly room?: string;
  /** Whether the phone can reach it now. */
  readonly reachable: boolean;
  /**
   * What it says of itself. Without what it didn't answer in time, and empty
   * for one the phone can't reach.
   */
  readonly states: readonly HomeState[];
};

/** What {@link LynxAppleHome.accessories} reads. */
export type HomeAccessoriesOptions = {
  /** The id of the home whose accessories to read. Every home's by default. */
  readonly home?: string;
  /**
   * What to ask the accessories. Everything by default. Fewer answer sooner,
   * and none, `[]`, lists the accessories without asking them anything.
   */
  readonly states?: readonly HomeStateKind[];
};

/**
 * Whether the app may read the person's home:
 * - `granted`: it may.
 * - `denied`: the person refused, or the phone doesn't let them choose
 *   (parental controls). Only Settings can change it now.
 * - `undetermined`: they haven't been asked.
 * - `unsupported`: the host can't read it: Android, Lynx Explorer, the web
 *   preview, or an iOS app without angular.json's `permissions.appleHome`.
 */
export type AppleHomePermission =
  | 'granted'
  | 'denied'
  | 'undetermined'
  | 'unsupported';

/**
 * Why a {@link LynxAppleHome} call failed:
 * - `unavailable`: the host can't read the home, as for the `unsupported`
 *   {@link AppleHomePermission}.
 * - `permission-denied`: the person refused.
 * - `failed`: anything else. The message says why.
 */
export type AppleHomeErrorCode = 'unavailable' | 'permission-denied' | 'failed';

/** The error {@link LynxAppleHome}'s calls reject with. */
export class AppleHomeError extends Error {
  constructor(
    readonly code: AppleHomeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AppleHomeError';
  }
}

const MESSAGES: Record<AppleHomeErrorCode, string> = {
  unavailable:
    "This host can't read the Home app. Only the iOS apps `ng build --platform ios` makes with angular.json's `permissions.appleHome` can.",
  'permission-denied': "The person didn't allow the app their home.",
  failed: "The home couldn't be read.",
};

/**
 * The type each kind's value has, to check what the shell sends.
 */
const VALUE_TYPES: Readonly<
  Record<HomeStateKind, 'number' | 'boolean' | 'string'>
> = {
  temperature: 'number',
  targetTemperature: 'number',
  heating: 'string',
  humidity: 'number',
  light: 'number',
  airQuality: 'string',
  carbonDioxide: 'number',
  carbonMonoxide: 'boolean',
  smoke: 'boolean',
  leak: 'boolean',
  motion: 'boolean',
  occupied: 'boolean',
  open: 'boolean',
  door: 'string',
  lock: 'string',
  position: 'number',
  on: 'boolean',
  brightness: 'number',
  battery: 'number',
};

const STATE_KINDS = Object.keys(VALUE_TYPES) as HomeStateKind[];

/**
 * A home the shell read, or undefined for one without an id.
 */
const homeFromNative = (home: DataFields): AppleHome | undefined => {
  const id = text(home['id']);
  if (id === undefined) return undefined;
  return {
    id,
    name: text(home['name']) ?? '',
    rooms: Array.isArray(home['rooms'])
      ? home['rooms'].filter((room) => typeof room === 'string')
      : [],
  };
};

/**
 * What an accessory said, or undefined for a kind or a value this version
 * doesn't know.
 */
const stateFromNative = (state: DataFields): HomeState | undefined => {
  const kind = STATE_KINDS.find((known) => known === state['kind']);
  const value = state['value'];
  if (!kind || typeof value !== VALUE_TYPES[kind]) return undefined;
  return { kind, name: text(state['name']) ?? '', value } as HomeState;
};

/**
 * An accessory the shell read, or undefined for one without an id.
 */
const accessoryFromNative = (
  accessory: DataFields,
): HomeAccessory | undefined => {
  const id = text(accessory['id']);
  if (id === undefined) return undefined;
  const room = text(accessory['room']);
  return {
    id,
    name: text(accessory['name']) ?? '',
    homeId: text(accessory['homeId']) ?? '',
    ...(room !== undefined && { room }),
    reachable: accessory['reachable'] === true,
    states: readAll(accessory['states'], stateFromNative),
  };
};

/**
 * Reads the accessories in the person's Home app on iOS, with their
 * permission: the temperature of a room, whether a door is locked or a light
 * is on. It only reads: it can't turn anything on or unlock a door.
 *
 * iOS answers only while the app is open in front of the person, never in the
 * background. It needs angular.json's `permissions.appleHome`, with the
 * reason iOS shows as it asks, which also adds the HomeKit entitlement.
 * Everywhere else its {@link permission} is `unsupported` and every call
 * rejects with `unavailable`: Android has no home of the system's own to
 * read. The testing library's `setHomes()`, `setHomeAccessories()` and
 * `setAppleHomePermission()` steer it in specs.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "permissions": { "appleHome": "Shows the temperature of your rooms" }
 * ```
 *
 * ```typescript
 * // Injected in a field: a method has no injection context.
 * readonly #home = inject(LynxAppleHome);
 *
 * async refresh() {
 *   const accessories = await this.#home.accessories({
 *     states: ['temperature'],
 *   });
 *   this.rooms.set(accessories.filter(({ states }) => states.length > 0));
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxAppleHome {
  readonly #data = new PersonalData<AppleHomePermission, AppleHomeErrorCode>({
    module: APPLE_HOME_MODULE,
    permissions: ['granted', 'denied', 'undetermined', 'unsupported'],
    messages: MESSAGES,
    error: (code, message) => new AppleHomeError(code, message),
  });
  /**
   * Whether the app may read the person's home, kept up to date each time the
   * app comes back to the foreground, since the person can change it in
   * Settings meanwhile. Reading it never asks.
   */
  readonly permission: Signal<AppleHomePermission> = this.#data.permission;
  /**
   * Emits after a change in the home, once for several close
   * together, so the app can read again. It doesn't say what changed. Not
   * every accessory tells the phone by itself: read now and then as well.
   *
   * Subscribing never asks for permission: it starts to emit once the app has
   * it. iOS doesn't run the app in the background for this, so read again as
   * the app comes back too. It never errors, and completes when the app is
   * destroyed: subscribe with `takeUntilDestroyed()`.
   */
  readonly changes: Observable<void> = this.#data.changes;

  /**
   * Asks the person to let the app read their home, if they haven't been
   * asked, and resolves with the {@link permission} after they answer. iOS
   * asks only once: after that it resolves with the answer they gave.
   *
   * The other calls ask by themselves. Call this first to ask at a moment of
   * the app's choosing. Resolves `unsupported` where the host can't read the
   * home at all.
   */
  requestPermission(): Promise<AppleHomePermission> {
    return this.#data.request();
  }

  /**
   * Reads the homes in the person's Home app, their own and the ones they
   * share. Asks for permission first if the person hasn't been asked.
   *
   * Rejects with an {@link AppleHomeError}: `permission-denied` when the
   * person refused, and `unavailable` where the host can't read the home.
   */
  async homes(): Promise<readonly AppleHome[]> {
    const answer = await this.#data.read('homes');
    return readAll(answer['homes'], homeFromNative);
  }

  /**
   * Reads the accessories, asking each what it says of itself now. That goes
   * over the person's network, and one that's slow or asleep can take long, so
   * they have ten seconds to answer: the call then resolves without what's
   * missing. Those start once the person has answered and the home has loaded.
   * Asks for permission first if the person hasn't been asked.
   *
   * Rejects with an {@link AppleHomeError}, as {@link homes} does.
   */
  async accessories(
    options: HomeAccessoriesOptions = {},
  ): Promise<readonly HomeAccessory[]> {
    const { home, states = STATE_KINDS } = options;
    const answer = await this.#data.read('accessories', {
      ...(home !== undefined && { home }),
      states: [...states],
    });
    return readAll(answer['accessories'], accessoryFromNative);
  }
}
