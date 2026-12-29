import {
  computed,
  effect,
  inject,
  type Signal,
  signal,
  untracked,
  type WritableSignal,
} from '@angular/core';
import type { Observable } from 'rxjs';
import { LynxAppState } from '../app-state/app-state';
import { callOnBackground } from '../background-call';
import { pageWindow } from '../share/share';
import { DataChanges } from './data-changes';

/** The permissions every kind of {@link PersonalData} has. */
export type DataPermission =
  | 'granted'
  | 'denied'
  | 'undetermined'
  | 'unsupported';

/** The error codes every kind of {@link PersonalData} has. */
export type DataErrorCode = 'unavailable' | 'permission-denied' | 'failed';

/** What a native module answers with: its permission, or its error. */
export type DataAnswer = {
  readonly permission?: string;
  readonly error?: string;
  readonly message?: string;
  readonly [field: string]: unknown;
};

/** A value with fields to check, as a native module sends each item. */
export type DataFields = Readonly<Record<string, unknown>>;

/** What a service says of the data it reads. */
export type PersonalDataOptions<
  Permission extends string,
  Code extends string,
> = {
  /** The name of the native module in `NativeModules`. */
  readonly module: string;
  /** Every permission the service has. */
  readonly permissions: readonly (Permission | DataPermission)[];
  /** Every error code the service has, with the message for one without its own. */
  readonly messages: Readonly<Record<Code | DataErrorCode, string>>;
  /** The ones the app may read some of the data with. `granted` by default. */
  readonly readable?: readonly (Permission | DataPermission)[];
  /** Makes the service's own error. */
  readonly error: (code: Code | DataErrorCode, message: string) => Error;
};

/** What {@link PersonalData}'s calls resolve with where the host has no module. */
const NO_MODULE = Symbol('no module');

/**
 * A text field, or undefined for one that's missing or empty, which the
 * phone doesn't tell apart either.
 */
export const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/**
 * A number field, or 0 for one that's missing.
 */
export const number = (value: unknown): number =>
  typeof value === 'number' ? value : 0;

/**
 * The items of an answer's array that `from` can read, without the others.
 */
export const readAll = <T>(
  items: unknown,
  from: (item: DataFields) => T | undefined,
): T[] =>
  Array.isArray(items)
    ? (items as DataFields[]).map(from).filter((item) => item !== undefined)
    : [];

/**
 * Throws a `RangeError` for an option that isn't a whole number from `least`
 * up, to `most` if there is one, which the phone would crash on or read as
 * something else.
 */
export const checkWhole = (
  name: string,
  value: number,
  least: number,
  most = Infinity,
): void => {
  if (!Number.isInteger(value) || value < least || value > most) {
    const range = most === Infinity ? `from ${least}` : `${least} to ${most}`;
    throw new RangeError(
      `${name} has to be a whole number ${range}, not ${value}.`,
    );
  }
};

/**
 * What the services that read the person's own data from another app share,
 * such as `LynxReminders`: a native module that only an app with the
 * permission in its angular.json has, which asks the person by itself, and
 * their answer as a signal.
 *
 * The module's `permission` method answers without asking and
 * `requestPermission` asks. Every method answers with the permission, or with
 * an error's code and message. A host without the module (Lynx Explorer, the
 * web preview, or an app without the permission) is `unsupported`.
 *
 * Make one in a field of the service: it injects `LynxAppState`.
 */
export class PersonalData<
  Permission extends string = DataPermission,
  Code extends string = DataErrorCode,
> {
  readonly #options: PersonalDataOptions<Permission, Code>;
  readonly #permission: WritableSignal<Permission | DataPermission> = signal<
    Permission | DataPermission
  >('undetermined');

  /**
   * Whether the app may read the data, read again each time the app comes
   * back to the foreground, since the person can change it in Settings
   * meanwhile.
   */
  readonly permission: Signal<Permission | DataPermission> =
    this.#permission.asReadonly();

  /**
   * Emits after each change to the data in the app that keeps it, while the
   * app may read it. See {@link DataChanges}.
   */
  readonly changes: Observable<void>;

  /**
   * How many calls have asked the person, so a read of the permission that
   * started before one doesn't overwrite its answer.
   */
  #asked = 0;

  constructor(options: PersonalDataOptions<Permission, Code>) {
    this.#options = options;
    const { module, readable = ['granted'] } = options;
    this.changes = new DataChanges(
      module,
      computed(() => readable.includes(this.#permission())),
    ).watch();
    const appState = inject(LynxAppState);
    effect(() => {
      if (appState.active()) untracked(() => void this.#refresh());
    });
  }

  /**
   * Asks the person, if they haven't been asked, and resolves with the
   * {@link permission} after, `unsupported` where the host has no module.
   * `method` is another of the module's that answers with the permission,
   * such as one that asks them something else.
   */
  async request(
    method = 'requestPermission',
  ): Promise<Permission | DataPermission> {
    await this.#ask(method);
    return this.#permission();
  }

  /**
   * Calls a method of the module that may ask the person, and resolves with
   * its answer. Rejects with the service's error for an answer with one, and
   * with `unavailable` where the host has no module.
   */
  async read(method: string, ...args: unknown[]): Promise<DataAnswer> {
    const answer = await this.#ask(method, args);
    if (answer === NO_MODULE) throw this.#error('unavailable');
    return answer;
  }

  /**
   * As {@link read}, keeping the permission the module answers with, which
   * asking may have just settled.
   */
  async #ask(
    method: string,
    args: unknown[] = [],
  ): Promise<DataAnswer | typeof NO_MODULE> {
    // Asking starts now: a read of the permission from before it can't
    // overwrite the answer.
    this.#asked++;
    let answer: DataAnswer | typeof NO_MODULE;
    try {
      answer = pageWindow() ? NO_MODULE : await this.#call(method, args);
    } catch (error) {
      await this.#refresh();
      throw error;
    }
    this.#asked++;
    this.#permission.set(
      answer === NO_MODULE
        ? 'unsupported'
        : this.#toPermission(answer.permission),
    );
    return answer;
  }

  async #refresh(): Promise<void> {
    const asked = this.#asked;
    let permission: Permission | DataPermission = 'unsupported';
    if (!pageWindow()) {
      try {
        const answer = await this.#call('permission', []);
        if (answer !== NO_MODULE) {
          permission = this.#toPermission(answer.permission);
        }
      } catch {
        // A module that can't say has nothing to read with either.
      }
    }
    if (asked === this.#asked) this.#permission.set(permission);
  }

  /**
   * Calls the module, resolving with {@link NO_MODULE} when there's none, and
   * rejecting for an answer with an error.
   */
  async #call(
    method: string,
    args: unknown[],
  ): Promise<DataAnswer | typeof NO_MODULE> {
    let answer: DataAnswer | undefined;
    try {
      // callNativeModuleAsync keeps the module's callback on the background
      // thread, where NativeModules lives, so nothing stays registered once
      // it answers.
      answer = (await callOnBackground(
        'callNativeModuleAsync',
        this.#options.module,
        method,
        args,
      )) as DataAnswer | undefined;
    } catch {
      return NO_MODULE;
    }
    if (answer?.error !== undefined) {
      throw this.#error(
        Object.hasOwn(this.#options.messages, answer.error)
          ? (answer.error as Code)
          : 'failed',
        answer.message,
      );
    }
    return answer ?? {};
  }

  #error(code: Code | DataErrorCode, message?: string): Error {
    return this.#options.error(code, message ?? this.#options.messages[code]);
  }

  /**
   * A permission the module answered with, or `denied` for one it made up.
   */
  #toPermission(value: unknown): Permission | DataPermission {
    const { permissions } = this.#options;
    return permissions.find((permission) => permission === value) ?? 'denied';
  }
}
