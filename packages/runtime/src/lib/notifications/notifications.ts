import {
  DestroyRef,
  effect,
  ErrorHandler,
  inject,
  Injectable,
  InjectionToken,
  type Signal,
  signal,
  untracked,
} from '@angular/core';
import { Observable, type Subscriber } from 'rxjs';
import { LynxAppState } from '../app-state/app-state';
import { callOnBackground } from '../background-call';
import { completeSubscribers } from '../complete-subscribers';
import { isHeadless } from '../headless';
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
 * A time that has passed goes off at once. Android may go off late while
 * the phone dozes, as it batches alarms then. The shell's alarms are
 * inexact: an exact one needs `SCHEDULE_EXACT_ALARM`, which the person
 * grants in Settings and Android 14 denies by default, or `USE_EXACT_ALARM`,
 * which Google Play allows only in alarm and calendar apps.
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
   * What the app's {@link LynxNotifications.taps} subscribers get back when
   * the person taps it: anything `JSON.stringify()` keeps.
   */
  readonly data?: Readonly<Record<string, unknown>>;
};

/** A notification the person tapped, as {@link LynxNotifications.taps} hands it over. */
export type NotificationTap = {
  /** Its {@link LynxNotification.id}. */
  readonly id: string;
  /**
   * Its {@link LynxNotification.route}, if it has one. The router has
   * finished navigating there by the time a subscriber gets the tap, or has
   * given up, as for a guard that refused.
   */
  readonly route?: string;
  /** Its {@link LynxNotification.data}, if it has any. */
  readonly data?: Readonly<Record<string, unknown>>;
};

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
 *   or on Android another permission prompt that's open, or one that closed
 *   before the person answered. The message says why.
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

/** What the native modules answer with. */
export type Answer = {
  readonly permission?: string;
  readonly taps?: unknown;
  readonly token?: unknown;
  readonly messages?: unknown;
  readonly error?: string;
  readonly message?: string;
};

/**
 * A tap as the native module hands it over, with its data as JSON. `push`
 * marks a tap on a push (LynxPushNotifications), whose route is in its data.
 */
type NativeTap = {
  readonly id?: unknown;
  readonly route?: unknown;
  readonly data?: unknown;
  readonly push?: unknown;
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

/** What {@link callShellModule} resolves with where the host has no module. */
export const NO_MODULE = Symbol('no native module');

/**
 * A permission the module answered with, or `denied` for one it made up.
 */
const toPermission = (value: unknown): NotificationsPermission =>
  PERMISSIONS.has(value as string)
    ? (value as NotificationsPermission)
    : 'denied';

/**
 * Calls the shells' `module`, and resolves with {@link NO_MODULE} when
 * there's none (Lynx Explorer, the web preview, or an app without the
 * angular.json option that keeps it). Rejects with a
 * {@link NotificationsError} for an answer with an error.
 */
export const callShellModule = async (
  module: string,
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
    answer = (await callOnBackground('callNativeModuleAsync', module, method, [
      ...args,
    ])) as Answer | undefined;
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
 * Calls the shells' notifications module, as {@link callShellModule}.
 */
const callModule = (
  method: string,
  args: readonly unknown[],
): Promise<Answer | typeof NO_MODULE> =>
  callShellModule(NOTIFICATIONS_MODULE, method, args);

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
    const time = now + at.after;
    // A delay too long for a Date, which the shells would store wrongly.
    if (Number.isNaN(new Date(time).getTime())) {
      throw new TypeError(
        "A notification's after is too long: it must end before the year 275760.",
      );
    }
    return { at: time };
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
    // An object whose toJSON() gives something else: a tap would hand the
    // handlers nothing.
    if (typeof data !== 'string' || !data.startsWith('{')) {
      throw new TypeError("A notification's data must be an object.");
    }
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
 * The object `json` holds, or undefined for anything else, which the app
 * can't have sent.
 */
export const parseData = (
  json: unknown,
): Record<string, unknown> | undefined => {
  if (typeof json !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(json);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Not the app's own: left out.
  }
  return undefined;
};

/**
 * A push's `route` and the rest of its data: the app's server puts the path
 * to open in the payload's own keys, beside the rest, as `route`. A route
 * that isn't a path, which the router can't navigate to, stays in the data.
 */
export const splitRoute = (
  data: Record<string, unknown> | undefined,
): { route?: string; data: Record<string, unknown> } => {
  const { route, ...rest } = data ?? {};
  return typeof route === 'string' && route.startsWith('/')
    ? { route, data: rest }
    : { data: { ...data } };
};

/**
 * A tap the shells handed over, and whether it's on a push, or undefined
 * for one without an id. Data that isn't an object's JSON, which the app
 * can't have scheduled, is left out.
 */
const fromNative = (
  tap: NativeTap,
): { readonly tap: NotificationTap; readonly push: boolean } | undefined => {
  if (typeof tap?.id !== 'string') return undefined;
  const data = parseData(tap.data);
  if (tap.push === 'true' || tap.push === true) {
    // A push always hands its data over, if only empty, as its messages do.
    const split = splitRoute(data);
    return {
      tap: {
        id: tap.id,
        ...(split.route !== undefined && { route: split.route }),
        data: split.data,
      },
      push: true,
    };
  }
  return {
    tap: {
      id: tap.id,
      ...(typeof tap.route === 'string' && { route: tap.route }),
      ...(data !== undefined && { data }),
    },
    push: false,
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
 * One stream of taps: the app's own notifications', or pushes'. Each keeps
 * its subscribers and the tap waiting for its first one apart, so a tap on a
 * push never reaches LynxNotifications' subscribers, nor the other way.
 */
class TapStream {
  /**
   * One entry for each subscription, rather than each function: the same
   * function subscribed twice hears each tap twice, until both end.
   */
  readonly subscribers = new Set<Subscriber<NotificationTap>>();
  /**
   * The latest tap that came before any subscriber, which waits for the
   * first one. Only the latest: an app that routes its taps without
   * subscribing would otherwise keep every tap, and hand them all to a
   * subscriber that came later, though the router took each long before.
   */
  unhandled: NotificationTap | undefined;

  readonly taps: Observable<NotificationTap>;

  constructor(destroyed: () => boolean) {
    this.taps = new Observable<NotificationTap>((subscriber) => {
      if (destroyed()) {
        subscriber.complete();
        return;
      }
      this.subscribers.add(subscriber);
      if (this.unhandled) {
        // After the caller has finished: a constructor that subscribes
        // first hasn't yet set the fields its subscriber reads. A newer tap
        // handed over before then hands this one over first (emit).
        queueMicrotask(() => this.replay());
      }
      return () => this.subscribers.delete(subscriber);
    });
  }

  /**
   * Hands the tap waiting for a subscriber to the first one still there,
   * so one that unsubscribed before its turn leaves the tap for the next.
   */
  replay(): void {
    const tap = this.unhandled;
    const first = this.subscribers.values().next().value;
    if (!tap || !first) return;
    this.unhandled = undefined;
    first.next(tap);
  }

  /**
   * Hands `tap` to the subscribers, or keeps it for the first.
   */
  emit(tap: NotificationTap): void {
    // A subscriber that came while this tap navigated hasn't had the one
    // waiting before it yet: that one goes first, so the newest is last.
    this.replay();
    // Checked after the replay: a subscriber that ends with the waiting tap,
    // as take(1) does, can leave none, and this tap then waits in its turn.
    if (this.subscribers.size === 0) {
      this.unhandled = tap;
      return;
    }
    // The subscribers as the tap is handed over: one that subscribes as
    // another is called waits for the next tap, and one that unsubscribes
    // before its turn is skipped. A subscriber that throws doesn't keep the
    // tap from the others: RxJS reports the error on its own.
    for (const subscriber of Array.from(this.subscribers)) {
      if (this.subscribers.has(subscriber)) subscriber.next(tap);
    }
  }
}

/**
 * Takes the notifications the person taps from the shell, navigates to their
 * routes and hands them to {@link LynxNotifications.taps}' subscribers, or
 * to `LynxPushNotifications.taps`' for a push.
 *
 * Apart from LynxNotifications so that `provideRouter()` can start it with
 * the app, which a tap's route needs, as the tap that launched the app comes
 * before anything else: without the permission signal, which would read the
 * permission in every app with routes. A tap on a push comes from the same
 * shell module as the app's own, so the router handles both alike, one after
 * another.
 */
@Injectable({ providedIn: 'root' })
export class NotificationTaps {
  /**
   * Set once the injector that made the service is destroyed, such as when
   * the testing library renders another app. A take after that would hand
   * the shell's taps to this service, whose subscribers are gone, rather
   * than leave them for the next app's.
   */
  #destroyed = false;
  readonly #local = new TapStream(() => this.#destroyed);
  readonly #push = new TapStream(() => this.#destroyed);
  /**
   * The taps being run, one after another: each waits for its navigation,
   * and the next mustn't overtake it.
   */
  #running: Promise<void> = Promise.resolve();
  readonly #navigate = inject(NOTIFICATION_NAVIGATE, { optional: true });
  readonly #errorHandler = inject(ErrorHandler);

  /**
   * See {@link LynxNotifications.taps}.
   */
  readonly taps: Observable<NotificationTap> = this.#local.taps;

  /**
   * The taps on pushes: see `LynxPushNotifications.taps`.
   */
  readonly pushTaps: Observable<NotificationTap> = this.#push.taps;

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
      this.#local.unhandled = undefined;
      this.#push.unhandled = undefined;
      /**
       * Called after either outcome: the main thread's relay keeps the
       * listener before it sends addListener, so it's let go even when
       * that failed. Arranged before the subscribers complete, which runs
       * their own teardown code, and may throw.
       */
      const remove = () => emitter?.removeListener(TAP_EVENT, listener);
      void added.then(remove, remove).catch(() => {
        // Without a background thread there's nothing to take off.
      });
      completeSubscribers(
        new Set([...this.#local.subscribers, ...this.#push.subscribers]),
        this.#errorHandler,
      );
    });
  }

  /**
   * Asks the shell for the taps since the last time.
   */
  async #take(): Promise<void> {
    if (this.#destroyed || isHeadless()) return;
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
    for (const taken of taps) {
      if (taken) {
        this.#running = this.#running
          .then(() =>
            this.#run(taken.tap, taken.push ? this.#push : this.#local),
          )
          // Only an ErrorHandler that throws gets here, its own error with
          // nowhere left to go. Rejected, the queue would run no tap again.
          .catch(() => undefined);
      }
    }
  }

  async #run(tap: NotificationTap, stream: TapStream): Promise<void> {
    // A tap queued behind another's navigation while the app went: the
    // router's injector has gone with it.
    if (this.#destroyed) return;
    let failure: { error: unknown } | undefined;
    if (tap.route !== undefined && this.#navigate) {
      // Emitted once the router has finished, so the screen the route leads
      // to has subscribed by then. A navigation that fails or is canceled
      // still hands the tap over.
      try {
        await this.#navigate(tap.route);
      } catch (error) {
        failure = { error };
      }
    }
    // Handed over before a failure is reported, so an ErrorHandler that
    // throws doesn't keep the tap from the app.
    if (!this.#destroyed) stream.emit(tap);
    if (failure) this.#errorHandler.handleError(failure.error);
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
 * `route`, the router navigates there, which needs no code, and
 * {@link taps} emits it.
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
 * import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
 *
 * export class Timer {
 *   readonly #notifications = inject(LynxNotifications);
 *   readonly opened = signal<string | undefined>(undefined);
 *
 *   constructor() {
 *     this.#notifications.taps
 *       .pipe(takeUntilDestroyed())
 *       .subscribe((tap) => this.opened.set(tap.id));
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
  /**
   * The notifications the person taps, as Angular's
   * `SwPush.notificationClicks` emits a web push notification's clicks. For
   * a tap with a `route`, it emits once the router has finished navigating
   * there, or has given up, so the route's screen, subscribing as it's
   * created, hears the tap.
   *
   * A tap that came before any subscriber, such as the one that started the
   * app, waits for the first, which gets it once the code subscribing has
   * finished. Only the latest such tap waits: an app that only routes its
   * taps keeps that one, not all of them.
   *
   * It never errors, and completes when the app is destroyed. Subscribe
   * with `takeUntilDestroyed()`, as for any `Observable`, so a
   * component's subscription ends with it.
   */
  readonly taps: Observable<NotificationTap> = inject(NotificationTaps).taps;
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

  /**
   * How many reads of the permission have started, so only the latest one
   * sets it: two that overlap can answer in the other order.
   */
  #reads = 0;

  /**
   * The last call for each id, settled or not, so `schedule()` and
   * `cancel()` for the same id reach the shell in the order they were made:
   * a `schedule()` waiting for the person to answer the prompt would
   * otherwise add its notification after a later `cancel()` had resolved.
   */
  readonly #lastCall = new Map<string, Promise<unknown>>();

  constructor() {
    const appState = inject(LynxAppState);
    effect(() => {
      if (appState.active()) untracked(() => void this.#refreshPermission());
    });
  }

  async #refreshPermission(): Promise<void> {
    const asked = this.#asked;
    const read = ++this.#reads;
    let permission: NotificationsPermission;
    try {
      const answer = await callModule('permission', []);
      permission =
        answer === NO_MODULE ? 'unsupported' : toPermission(answer.permission);
    } catch {
      permission = 'unsupported';
    }
    if (asked === this.#asked && read === this.#reads) {
      this.#permission.set(permission);
    }
  }

  /**
   * Runs `call` once the last call for `id` has settled, either way.
   */
  #inOrder<T>(id: string, call: () => Promise<T>): Promise<T> {
    const result = (this.#lastCall.get(id) ?? Promise.resolve()).then(
      call,
      call,
    );
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.#lastCall.set(id, settled);
    // Forgotten once nothing came after it, so the map holds only ids with
    // a call in flight.
    void settled.then(() => {
      if (this.#lastCall.get(id) === settled) this.#lastCall.delete(id);
    });
    return result;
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
   * `failed` while Android shows another permission prompt, or when its
   * prompt closed before the person answered: ask again.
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
   * Rejects with a `TypeError` for a notification without an id or a
   * title, or with an invalid time, route or data, before anything is
   * asked. Rejects with a
   * {@link NotificationsError}: `permission-denied` when the person hasn't
   * allowed notifications; `unavailable` where the host can't post them; and
   * `failed` for a channel angular.json doesn't list, or while Android shows
   * another permission prompt.
   */
  async schedule(notification: LynxNotification): Promise<void> {
    const native = toNative(notification, Date.now());
    await this.#inOrder(native.id, () => this.#ask('schedule', [native]));
  }

  /**
   * Takes the notification `id` off: it won't go off, or off again for one
   * that repeats, and it leaves the notification shade if it's there.
   * Resolves for an id nothing has, as for one that has already gone off.
   * It waits for an earlier `schedule()` of `id` to finish first, so it
   * takes that one off too, even while the person is still answering the
   * prompt that `schedule()` opened.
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
    const answer = await this.#inOrder(id, () =>
      callModule('cancel', [{ id }]),
    );
    if (answer === NO_MODULE) {
      throw new NotificationsError('unavailable', MESSAGES.unavailable);
    }
  }

  /**
   * Sets the number on the app's icon, iOS's badge; 0 clears it. It shows
   * only once the person has allowed notifications.
   *
   * Rejects with a {@link NotificationsError}: `unsupported` on Android,
   * whose launchers draw a dot from the notifications in the shade rather
   * than a number the app sets, and `unavailable` where the host can't post
   * notifications, and with a `TypeError` when `count` isn't a whole
   * number, 0 or more.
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
