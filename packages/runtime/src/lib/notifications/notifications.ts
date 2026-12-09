import {
  DestroyRef,
  effect,
  ErrorHandler,
  inject,
  Injectable,
  InjectionToken,
  type Injector,
  type Signal,
  signal,
  untracked,
} from '@angular/core';
import { LynxAppState } from '../app-state/app-state';
import { callOnBackground } from '../background-call';
import { LynxNativeModule } from '../native-module/native-module';
import { pageWindow } from '../share/share';

/**
 * The native module and global event of the apps `ng build --platform` makes
 * with angular.json's `permissions.notifications` (`NotificationsModule.swift`
 * and `NotificationsModule.kt` in `packages/native/templates`).
 */
const NOTIFICATIONS_MODULE = 'AngularLynxNotifications';
const TAP_EVENT = 'angularLynxNotificationTap';

/**
 * Whether the app may post notifications:
 * - `granted`: it may. Android before 13 needs no prompt, and iOS's
 *   provisional (quiet) authorization counts too.
 * - `denied`: the person refused, or turned the app's notifications off in
 *   Settings. Only Settings can change it now.
 * - `undetermined`: they haven't been asked. Android can't tell an app
 *   whether it asked before, so the shell remembers it.
 * - `unsupported`: the host can't post them: Lynx Explorer, the web
 *   preview, or an app without angular.json's `permissions.notifications`.
 */
export type NotificationsPermission =
  | 'granted'
  | 'denied'
  | 'undetermined'
  | 'unsupported';

/**
 * When a notification goes off:
 * - a `Date`: at that moment.
 * - `{ after }`: that many milliseconds from now.
 * - `{ repeats: 'daily', hour, minute? }`: every day at that time on the
 *   phone's clock, in its time zone wherever it is, until it's canceled.
 *
 * A time that has passed goes off at once. Android goes off within some
 * minutes of the time while the phone dozes: its exact alarms need a
 * permission Google Play gives only to alarm and calendar apps.
 */
export type NotificationTrigger =
  | Date
  | { readonly after: number }
  | {
      readonly repeats: 'daily';
      /** 0 to 23. */
      readonly hour: number;
      /** 0 to 59; 0 when left out. */
      readonly minute?: number;
    };

/** A notification to post, as {@link LynxNotifications.schedule} takes it. */
export type LynxNotification = {
  /**
   * The app's name for it, which {@link LynxNotifications.cancel} takes and
   * a tap hands back. Scheduling another with the same id replaces it.
   */
  readonly id: string;
  /** The notification's first line, such as "Time is up". */
  readonly title: string;
  /** The text under the title. */
  readonly body?: string;
  /** When it goes off; now when left out. */
  readonly at?: NotificationTrigger;
  /**
   * One of angular.json's `notifications.channels`, by its id, which Android
   * posts it to. Without one, it goes to the first channel. iOS has no
   * channels.
   */
  readonly channel?: string;
  /**
   * The path the router navigates to when the person taps it, such as
   * `/timer`, as with `routerLink`. Without one, a tap brings the app to the
   * front where it was.
   */
  readonly route?: string;
  /**
   * What the app's {@link LynxNotifications.onTap} handlers get back when
   * the person taps it: anything `JSON.stringify()` keeps.
   */
  readonly data?: Readonly<Record<string, unknown>>;
};

/** A notification the person tapped, as {@link LynxNotifications.onTap} hands it over. */
export type NotificationTap = {
  /** Its {@link LynxNotification.id}. */
  readonly id: string;
  /**
   * Its {@link LynxNotification.route}, if it has one. The router has
   * already been told to go there.
   */
  readonly route?: string;
  /** Its {@link LynxNotification.data}, if it has any. */
  readonly data?: Readonly<Record<string, unknown>>;
};

/** What a handler registered with {@link LynxNotifications.onTap} is called with. */
export type NotificationTapHandler = (tap: NotificationTap) => void;

/**
 * Why a {@link LynxNotifications} call failed:
 * - `unavailable`: the host can't post notifications. Only the apps
 *   `ng build --platform` makes with angular.json's
 *   `permissions.notifications` can; Lynx Explorer and the web preview can't.
 * - `unsupported`: the platform has no such thing: Android has no badge
 *   count, since its launchers draw a dot from the notifications in the
 *   shade.
 * - `permission-denied`: the person didn't allow notifications.
 * - `failed`: anything else, such as a channel angular.json doesn't list,
 *   or another permission prompt that's open on Android. The message says
 *   why.
 */
export type NotificationsErrorCode =
  | 'unavailable'
  | 'unsupported'
  | 'permission-denied'
  | 'failed';

/** The error {@link LynxNotifications}' calls reject with. */
export class NotificationsError extends Error {
  constructor(
    readonly code: NotificationsErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'NotificationsError';
  }
}

/** What the native module answers with. */
type Answer = {
  readonly permission?: string;
  readonly taps?: unknown;
  readonly error?: string;
  readonly message?: string;
};

/** A tap as the native module hands it over, with its data as JSON. */
type NativeTap = {
  readonly id?: unknown;
  readonly route?: unknown;
  readonly data?: unknown;
};

const PERMISSIONS: ReadonlySet<string> = new Set<NotificationsPermission>([
  'granted',
  'denied',
  'undetermined',
  'unsupported',
]);

const CODES: ReadonlySet<string> = new Set<NotificationsErrorCode>([
  'unavailable',
  'unsupported',
  'permission-denied',
  'failed',
]);

const MESSAGES: Record<NotificationsErrorCode, string> = {
  unavailable:
    "This host can't post notifications. Only the apps `ng build --platform` makes with angular.json's `permissions.notifications` can.",
  unsupported: "This platform can't do that.",
  'permission-denied': "The person didn't allow the app to post notifications.",
  failed: "The notification couldn't be posted.",
};

/** What {@link callModule} resolves with where the host has no module. */
const NO_MODULE = Symbol('no notifications module');

/**
 * A permission the module answered with, or `denied` for one it made up.
 */
const toPermission = (value: unknown): NotificationsPermission =>
  PERMISSIONS.has(value as string)
    ? (value as NotificationsPermission)
    : 'denied';

/**
 * Calls the shells' module, and resolves with {@link NO_MODULE} when there's
 * none (Lynx Explorer, the web preview, or an app without
 * `permissions.notifications`). Rejects with a {@link NotificationsError}
 * for an answer with an error.
 */
const callModule = async (
  method: string,
  args: readonly unknown[],
): Promise<Answer | typeof NO_MODULE> => {
  // The web preview has no shell to call.
  if (pageWindow()) return NO_MODULE;
  let answer: Answer | undefined;
  try {
    // callNativeModuleAsync keeps the module's callback on the background
    // thread, where NativeModules lives, so nothing stays registered once
    // it answers.
    answer = (await callOnBackground(
      'callNativeModuleAsync',
      NOTIFICATIONS_MODULE,
      method,
      [...args],
    )) as Answer | undefined;
  } catch {
    return NO_MODULE;
  }
  if (answer?.error !== undefined) {
    const code = (
      CODES.has(answer.error) ? answer.error : 'failed'
    ) as NotificationsErrorCode;
    throw new NotificationsError(code, answer.message ?? MESSAGES[code]);
  }
  return answer ?? {};
};

/**
 * Whether `value` is a whole number from `min` to `max`.
 */
const isWhole = (value: unknown, min: number, max: number): boolean =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= min &&
  value <= max;

/**
 * The trigger as the shells take it: `{ at }` in milliseconds since 1970, or
 * `{ hour, minute }` for every day. Throws a `TypeError` for one that isn't
 * one, before anything is asked.
 */
const toNativeTrigger = (
  at: NotificationTrigger | undefined,
  now: number,
): { at: number } | { hour: number; minute: number } => {
  if (at === undefined) return { at: now };
  if (at instanceof Date) {
    if (Number.isNaN(at.getTime())) {
      throw new TypeError("A notification's at must be a valid Date.");
    }
    return { at: at.getTime() };
  }
  if (typeof at === 'object' && at !== null && 'after' in at) {
    if (
      typeof at.after !== 'number' ||
      !Number.isFinite(at.after) ||
      at.after < 0
    ) {
      throw new TypeError(
        "A notification's after must be a number of milliseconds, 0 or more.",
      );
    }
    return { at: now + at.after };
  }
  if (
    typeof at === 'object' &&
    at !== null &&
    'repeats' in at &&
    at.repeats === 'daily'
  ) {
    const minute = at.minute ?? 0;
    if (!isWhole(at.hour, 0, 23) || !isWhole(minute, 0, 59)) {
      throw new TypeError(
        "A daily notification's hour must be a whole number from 0 to 23, and its minute from 0 to 59.",
      );
    }
    return { hour: at.hour, minute };
  }
  throw new TypeError(
    "A notification's at must be a Date, { after: milliseconds } or { repeats: 'daily', hour, minute? }.",
  );
};

/**
 * The notification as the shells' module takes it, with its data as JSON.
 * Throws a `TypeError` for one the shells can't post, before anything is
 * asked.
 */
const toNative = (notification: LynxNotification, now: number) => {
  if (typeof notification?.id !== 'string' || notification.id === '') {
    throw new TypeError('A notification needs an id.');
  }
  if (typeof notification.title !== 'string' || !notification.title.trim()) {
    throw new TypeError('A notification needs a title.');
  }
  for (const name of ['body', 'channel', 'route'] as const) {
    if (
      notification[name] !== undefined &&
      typeof notification[name] !== 'string'
    ) {
      throw new TypeError(`A notification's ${name} must be text.`);
    }
  }
  if (notification.route !== undefined && !notification.route.startsWith('/')) {
    throw new TypeError(
      `A notification's route must be a path starting with "/", such as "/timer", not "${notification.route}".`,
    );
  }
  let data: string | undefined;
  if (notification.data !== undefined) {
    if (
      typeof notification.data !== 'object' ||
      notification.data === null ||
      Array.isArray(notification.data)
    ) {
      throw new TypeError("A notification's data must be an object.");
    }
    data = JSON.stringify(notification.data);
  }
  return {
    id: notification.id,
    title: notification.title,
    ...(notification.body !== undefined && { body: notification.body }),
    ...(notification.channel !== undefined && {
      channel: notification.channel,
    }),
    ...(notification.route !== undefined && { route: notification.route }),
    ...(data !== undefined && { data }),
    ...toNativeTrigger(notification.at, now),
  };
};

/**
 * A tap the shells handed over, or undefined for one without an id. Data
 * that isn't an object's JSON, which the app can't have scheduled, is left
 * out.
 */
const fromNative = (tap: NativeTap): NotificationTap | undefined => {
  if (typeof tap?.id !== 'string') return undefined;
  let data: Record<string, unknown> | undefined;
  if (typeof tap.data === 'string') {
    try {
      const parsed: unknown = JSON.parse(tap.data);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed)
      ) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      // Not the app's own: left out.
    }
  }
  return {
    id: tap.id,
    ...(typeof tap.route === 'string' && { route: tap.route }),
    ...(data !== undefined && { data }),
  };
};

/**
 * Navigates to a tapped notification's `route`. `provideRouter()` provides
 * it, rather than LynxNotifications importing the router itself, so an app
 * without routes doesn't get the whole router in its bundle for it. Without
 * `provideRouter()` there's no router to navigate, and the token is missing.
 */
export const NOTIFICATION_NAVIGATE = new InjectionToken<
  (route: string) => unknown
>('notification-navigate');

type GlobalEventEmitter = {
  addListener(name: string, listener: () => void): unknown;
  removeListener(name: string, listener: () => void): unknown;
};

/**
 * The DestroyRef of whatever is being constructed, or null outside an
 * injection context. Angular has no public check for one, and `inject()`
 * throws outside it.
 */
const currentDestroyRef = (): DestroyRef | null => {
  try {
    return inject(DestroyRef);
  } catch {
    return null;
  }
};

/**
 * Takes the notifications the person taps from the shell, navigates to their
 * routes and hands them to {@link LynxNotifications.onTap}'s handlers.
 *
 * Apart from LynxNotifications so that `provideRouter()` can start it with
 * the app, which a tap's route needs, as the tap that launched the app comes
 * before anything else: without the permission signal, which would read the
 * permission in every app with routes.
 */
@Injectable({ providedIn: 'root' })
export class NotificationTaps {
  readonly #handlers = new Set<NotificationTapHandler>();
  /** The taps that came before any handler, oldest first. */
  #unhandled: NotificationTap[] = [];
  readonly #navigate = inject(NOTIFICATION_NAVIGATE, { optional: true });
  readonly #errorHandler = inject(ErrorHandler);
  /**
   * Set once the injector that made the service is destroyed, such as when
   * the testing library renders another app. A take after that would hand
   * the shell's taps to this service, whose handlers are gone, rather than
   * leave them for the next app's.
   */
  #destroyed = false;

  constructor() {
    // The shell keeps each tap until it's taken, and sends the event when
    // one arrives. Listening before the first take means none is missed:
    // one that arrives in between is taken by whichever call comes next, and
    // the one that launched the app by the first. As LynxShortcuts does.
    const emitter =
      inject(LynxNativeModule).getJSModule<GlobalEventEmitter>(
        'GlobalEventEmitter',
      );
    const listener = () => void this.#take();
    const added = Promise.resolve().then(() =>
      emitter?.addListener(TAP_EVENT, listener),
    );
    void added
      .catch(() => {
        // Without a background thread there are no global events to hear.
      })
      .then(() => this.#take());
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      this.#unhandled = [];
      void added
        .then(() => emitter?.removeListener(TAP_EVENT, listener))
        .catch(() => {
          // Without a background thread nothing was added.
        });
    });
  }

  /**
   * See {@link LynxNotifications.onTap}.
   */
  on(
    handler: NotificationTapHandler,
    options?: { readonly injector?: Injector },
  ): () => void {
    this.#handlers.add(handler);
    const drop = () => {
      this.#handlers.delete(handler);
    };
    const unregister = (
      options?.injector?.get(DestroyRef) ?? currentDestroyRef()
    )?.onDestroy(drop);
    /**
     * Removed by hand, the handler also leaves the DestroyRef, which would
     * otherwise keep it, and what it holds, until a long-lived injector
     * goes. Angular's unregister ignores a callback that's already gone.
     */
    const remove = () => {
      unregister?.();
      drop();
    };

    if (this.#unhandled.length > 0) {
      const unhandled = this.#unhandled;
      this.#unhandled = [];
      // After the caller has finished: a constructor that registers its
      // handler first hasn't yet set the fields the handler reads.
      queueMicrotask(() => {
        for (const tap of unhandled) {
          if (this.#handlers.has(handler)) this.#call(handler, tap);
        }
      });
    }
    return remove;
  }

  /**
   * Asks the shell for the taps since the last time.
   */
  async #take(): Promise<void> {
    if (this.#destroyed) return;
    let answer: Answer | typeof NO_MODULE;
    try {
      answer = await callModule('take', []);
    } catch {
      return;
    }
    if (answer === NO_MODULE || this.#destroyed) return;
    const taps = Array.isArray(answer.taps)
      ? (answer.taps as NativeTap[]).map(fromNative)
      : [];
    for (const tap of taps) {
      if (tap) this.#run(tap);
    }
  }

  #run(tap: NotificationTap): void {
    if (tap.route !== undefined) {
      try {
        this.#navigate?.(tap.route);
      } catch (error) {
        this.#errorHandler.handleError(error);
      }
    }
    if (this.#handlers.size === 0) {
      this.#unhandled.push(tap);
      return;
    }
    // A handler may remove itself as it's called: a Set skips what was
    // removed and carries on.
    for (const handler of this.#handlers) {
      this.#call(handler, tap);
    }
  }

  /**
   * One handler's error mustn't keep the tap from the others.
   */
  #call(handler: NotificationTapHandler, tap: NotificationTap): void {
    try {
      handler(tap);
    } catch (error) {
      this.#errorHandler.handleError(error);
    }
  }
}

/**
 * Posts notifications from the app: reminders, timers, "your order is
 * ready". They show on the lock screen and in the notification shade, at a
 * time the app sets, whether or not the app is running then.
 *
 * - **iOS:** the `UserNotifications` framework, which asks for alerts,
 *   sounds and the badge. Notifications show while the app is in front too.
 * - **Android:** posted from an alarm, on the channels angular.json's
 *   `notifications.channels` lists, with its `notifications.androidIcon`.
 *   Android 13 and later ask for `POST_NOTIFICATIONS`; earlier versions
 *   don't ask. Scheduled notifications are set again after the phone
 *   restarts.
 *
 * Tapping one brings the app to the front, starting it if it has to; with a
 * `route`, the router navigates there, which needs no code, and the app's
 * {@link onTap} handlers hear it.
 *
 * The native module is in an app only when angular.json's build options
 * list `permissions.notifications`. Without it, and in Lynx Explorer and
 * the web preview, {@link permission} is `unsupported` and the calls reject
 * with `unavailable`. The testing library's `setNotificationPermission()`,
 * `pendingNotifications()`, `deliverNotification()`, `tapNotification()`
 * and `badgeCount()` steer and read a fake.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "permissions": { "notifications": "Reminds you when your timer ends" },
 * // Only for Android's channels and icon.
 * "notifications": {
 *   "androidIcon": "src/assets/notification-icon.png",
 *   "channels": [{ "id": "reminders", "name": "Reminders", "importance": "high" }]
 * }
 * ```
 *
 * ```typescript
 * export class Timer {
 *   readonly #notifications = inject(LynxNotifications);
 *
 *   constructor() {
 *     // Removed when the component is destroyed.
 *     this.#notifications.onTap((tap) => this.opened.set(tap.id));
 *   }
 *
 *   async start(minutes: number) {
 *     await this.#notifications.schedule({
 *       id: 'timer',
 *       title: 'Time is up',
 *       at: { after: minutes * 60_000 },
 *       channel: 'reminders',
 *       route: '/timer',
 *     });
 *   }
 *
 *   stop() {
 *     return this.#notifications.cancel('timer');
 *   }
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxNotifications {
  readonly #taps = inject(NotificationTaps);
  readonly #permission = signal<NotificationsPermission>('undetermined');
  /**
   * Whether the app may post notifications, kept up to date each time the
   * app comes back to the foreground, since the person can change it in
   * Settings meanwhile. Reading it never asks.
   */
  readonly permission: Signal<NotificationsPermission> =
    this.#permission.asReadonly();

  /**
   * How many calls have asked the person, so a read of the permission that
   * started before one doesn't overwrite its answer.
   */
  #asked = 0;

  constructor() {
    const appState = inject(LynxAppState);
    effect(() => {
      if (appState.active()) untracked(() => void this.#refreshPermission());
    });
  }

  async #refreshPermission(): Promise<void> {
    const asked = this.#asked;
    let permission: NotificationsPermission;
    try {
      const answer = await callModule('permission', []);
      permission =
        answer === NO_MODULE ? 'unsupported' : toPermission(answer.permission);
    } catch {
      permission = 'unsupported';
    }
    if (asked === this.#asked) this.#permission.set(permission);
  }

  /**
   * Calls the module for a method that may ask the person, and keeps the
   * permission it answers with. Rejects with `unavailable` where the host
   * has no module, once it has set the permission `unsupported`.
   */
  async #ask(method: string, args: readonly unknown[]): Promise<Answer> {
    // Asking starts now: a read of the permission from before it can't
    // overwrite the answer.
    this.#asked++;
    let answer: Answer | typeof NO_MODULE;
    try {
      answer = await callModule(method, args);
    } catch (error) {
      // The person may have just refused: read what the app may do now.
      await this.#refreshPermission();
      throw error;
    }
    if (answer === NO_MODULE) {
      this.#asked++;
      this.#permission.set('unsupported');
      throw new NotificationsError('unavailable', MESSAGES.unavailable);
    }
    if (answer.permission !== undefined) {
      this.#asked++;
      this.#permission.set(toPermission(answer.permission));
    }
    return answer;
  }

  /**
   * Asks the person whether the app may post notifications, if they haven't
   * answered, and resolves with the {@link permission} after they do. Once
   * they've answered, it resolves at once without asking: only Settings
   * changes it then.
   *
   * {@link schedule} asks by itself. Call this first to ask at a moment of
   * the app's choosing, such as after a screen that says what the
   * notifications are for.
   *
   * Resolves `unsupported` where the host can't post notifications: Lynx
   * Explorer, the web preview, or an app without angular.json's
   * `permissions.notifications`. Rejects with a {@link NotificationsError}
   * `failed` while Android shows another permission prompt.
   */
  async requestPermission(): Promise<NotificationsPermission> {
    try {
      await this.#ask('requestPermission', []);
    } catch (error) {
      if (error instanceof NotificationsError && error.code === 'unavailable') {
        return 'unsupported';
      }
      throw error;
    }
    return this.#permission();
  }

  /**
   * Posts `notification` at its time, or now without one, in place of any
   * the app scheduled with its id. Asks the person first if they haven't
   * answered.
   *
   * Throws a `TypeError` for a notification without an id or a title, or
   * with an invalid time, route or data. Rejects with a
   * {@link NotificationsError}: `permission-denied` when the person hasn't
   * allowed notifications; `unavailable` where the host can't post them; and
   * `failed` for a channel angular.json doesn't list, or while Android shows
   * another permission prompt.
   */
  async schedule(notification: LynxNotification): Promise<void> {
    const native = toNative(notification, Date.now());
    await this.#ask('schedule', [native]);
  }

  /**
   * Takes the notification `id` off: it won't go off, or off again for one
   * that repeats, and it leaves the notification shade if it's there.
   * Resolves for an id nothing has, as for one that has already gone off.
   *
   * Rejects with a {@link NotificationsError} `unavailable` where the host
   * can't post notifications.
   */
  async cancel(id: string): Promise<void> {
    if (typeof id !== 'string') {
      throw new TypeError(
        'cancel() takes the id the notification was scheduled with.',
      );
    }
    const answer = await callModule('cancel', [{ id }]);
    if (answer === NO_MODULE) {
      throw new NotificationsError('unavailable', MESSAGES.unavailable);
    }
  }

  /**
   * Calls `handler` each time the person taps one of the app's
   * notifications, after the router has gone to its `route`.
   *
   * A tap that came before any handler, such as the one that started the
   * app, waits for the first handler registered, which is called once the
   * code registering it has finished. That's how it reaches a component
   * created later, such as the screen its `route` leads to.
   *
   * Called from an injection context, such as a constructor, the handler is
   * removed when the component or service is destroyed; pass an `injector`
   * to tie it to another one. The function it returns removes it sooner.
   *
   * @returns A function that removes the handler.
   */
  onTap(
    handler: NotificationTapHandler,
    options?: { readonly injector?: Injector },
  ): () => void {
    return this.#taps.on(handler, options);
  }

  /**
   * Sets the number on the app's icon, iOS's badge; 0 clears it. It shows
   * only once the person has allowed notifications.
   *
   * Rejects with a {@link NotificationsError}: `unsupported` on Android,
   * whose launchers draw a dot from the notifications in the shade rather
   * than a number the app sets, and `unavailable` where the host can't post
   * notifications.
   *
   * @throws TypeError - When `count` isn't a whole number, 0 or more.
   */
  async setBadgeCount(count: number): Promise<void> {
    if (!isWhole(count, 0, Number.MAX_SAFE_INTEGER)) {
      throw new TypeError('A badge count must be a whole number, 0 or more.');
    }
    const answer = await callModule('setBadgeCount', [{ count }]);
    if (answer === NO_MODULE) {
      throw new NotificationsError('unavailable', MESSAGES.unavailable);
    }
  }
}
