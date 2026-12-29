import {
  DestroyRef,
  ErrorHandler,
  inject,
  Injectable,
  type Signal,
  signal,
} from '@angular/core';
import { Observable, type Subscriber } from 'rxjs';
import { completeSubscribers } from '../complete-subscribers';
import { isHeadless } from '../headless';
import { LynxNativeModule } from '../native-module/native-module';
import {
  type Answer,
  callShellModule,
  LynxNotifications,
  NO_MODULE,
  type NotificationTap,
  NotificationTaps,
  NotificationsError,
  parseData,
  splitRoute,
} from '../notifications/notifications';

/**
 * The native module and global event of the apps `ng build --platform` makes
 * with angular.json's `pushNotifications` (`PushModule.swift` and
 * `PushModule.kt` in `packages/native/templates`).
 */
const PUSH_MODULE = 'AngularLynxPush';
const PUSH_EVENT = 'angularLynxPush';

/**
 * A push that arrived while the app was running, as
 * {@link LynxPushNotifications.messages} hands it over.
 */
export type PushMessage = {
  /** The id APNs or Firebase gave it. */
  readonly id: string;
  /** The notification's title, for a push that shows one. */
  readonly title?: string;
  /** The notification's text, for a push that shows one. */
  readonly body?: string;
  /**
   * The `route` the app's server put in the payload's data, a path such as
   * `/chats/42`, which a tap on the push navigates to.
   */
  readonly route?: string;
  /**
   * The payload's own keys, beside the ones APNs and Firebase read (`aps`
   * on iOS, `notification` on Android), without the `route`. Firebase's
   * data holds text alone; an APNs payload can hold any JSON.
   */
  readonly data: Readonly<Record<string, unknown>>;
};

/** A message as the native module hands it over, with its data as JSON. */
type NativeMessage = {
  readonly id?: unknown;
  readonly title?: unknown;
  readonly body?: unknown;
  readonly data?: unknown;
};

const MESSAGES = {
  unavailable:
    "This host can't receive push notifications. Only the apps `ng build --platform` makes with angular.json's `pushNotifications` can.",
  'permission-denied':
    "The person didn't allow the app to post notifications, which a push shows as.",
  failed: "APNs or Firebase didn't give the app a push token.",
} as const;

/**
 * A message the shells handed over, or undefined for one without an id.
 */
const fromNative = (message: NativeMessage): PushMessage | undefined => {
  if (typeof message?.id !== 'string') return undefined;
  const { route, data } = splitRoute(parseData(message.data));
  return {
    id: message.id,
    ...(typeof message.title === 'string' && { title: message.title }),
    ...(typeof message.body === 'string' && { body: message.body }),
    ...(route !== undefined && { route }),
    data,
  };
};

type GlobalEventEmitter = {
  addListener(name: string, listener: () => void): unknown;
  removeListener(name: string, listener: () => void): unknown;
};

/**
 * Receives push notifications: the messages the app's server sends through
 * Apple's Push Notification service (APNs) on iOS and Firebase Cloud
 * Messaging (FCM) on Android, which show on the lock screen and in the
 * notification shade whether or not the app is running.
 *
 * {@link register} asks the person to allow notifications, as
 * `LynxNotifications.requestPermission()` does, and resolves with the
 * device's {@link token}, which the app sends to its server; the server
 * sends pushes to it. A push the person taps opens the app, and with a
 * `route` in its data, the router navigates there, which needs no code, as
 * for `LynxNotifications`; {@link taps} emits it. A push that arrives while
 * the app is in front shows as a notification there too, and
 * {@link messages} emits it.
 *
 * The native module is in an app only when angular.json's build options set
 * `pushNotifications`, which needs `permissions.notifications`. iOS needs
 * the Push Notifications capability, which only a team in the paid Apple
 * Developer Program can sign, and an APNs key for the server; Android needs
 * the app's `google-services.json` from a Firebase project. Without the
 * module, and in Lynx Explorer and the web preview, {@link register}
 * rejects with `unavailable`. The testing library's `setPushToken()`,
 * `receivePush()` and `tapPush()` steer a fake.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "permissions": { "notifications": "Tells you when a message arrives" },
 * "pushNotifications": {
 *   "ios": { "environment": "production" },
 *   "android": { "googleServicesFile": "google-services.json" }
 * }
 * ```
 *
 * ```typescript
 * import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
 *
 * export class Inbox {
 *   readonly #push = inject(LynxPushNotifications);
 *   readonly #http = inject(HttpClient);
 *   readonly latest = signal<string | undefined>(undefined);
 *
 *   constructor() {
 *     this.#push.messages
 *       .pipe(takeUntilDestroyed())
 *       .subscribe((message) => this.latest.set(message.body));
 *   }
 *
 *   async turnOn() {
 *     const token = await this.#push.register();
 *     await firstValueFrom(this.#http.post('/api/devices', { token }));
 *   }
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxPushNotifications {
  readonly #notifications = inject(LynxNotifications);
  readonly #errorHandler = inject(ErrorHandler);
  /**
   * One entry for each subscription, rather than each function, as for
   * `LynxNotifications.taps`.
   */
  readonly #subscribers = new Set<Subscriber<PushMessage>>();
  readonly #token = signal<string | undefined>(undefined);
  /** Set once the app's injector is destroyed, as for NotificationTaps. */
  #destroyed = false;
  /**
   * The last `register()` or `unregister()`, settled or not, so they reach
   * the shell in the order they were made, and the token is what the last
   * one left.
   */
  #last: Promise<unknown> = Promise.resolve();
  /**
   * How many times `unregister()` has cleared the token. A take that began
   * before the latest one may answer after it, with the token from before:
   * its token is left out (#handle).
   */
  #unregistered = 0;

  /**
   * The pushes the person taps, as Angular's `SwPush.notificationClicks`
   * emits a web push notification's clicks, and as
   * `LynxNotifications.taps` emits the app's own notifications'. For a push
   * with a `route` in its data, it emits once the router has finished
   * navigating there, or has given up, so the route's screen, subscribing
   * as it's created, hears the tap. The tap's `data` is the push's data,
   * without the route.
   *
   * A tap that came before any subscriber, such as the one that started the
   * app, waits for the first. It never errors, and completes when the app
   * is destroyed.
   */
  readonly taps: Observable<NotificationTap> =
    inject(NotificationTaps).pushTaps;

  /**
   * The pushes that arrive while the app is running, as Angular's
   * `SwPush.messages` emits a web push's: on iOS while it's in front, and
   * on Android, one with a notification while the app is in front, and one
   * with data alone while its process runs. Android shows a push with a
   * notification that comes while the app is in the background itself,
   * without handing it to the app: only its tap reaches {@link taps}. One
   * that shows does so in front too. A push that came while nothing was
   * subscribed isn't kept.
   *
   * It never errors, and completes when the app is destroyed. Subscribe
   * with `takeUntilDestroyed()`.
   */
  readonly messages: Observable<PushMessage> = new Observable<PushMessage>(
    (subscriber) => {
      if (this.#destroyed) {
        subscriber.complete();
        return;
      }
      this.#subscribers.add(subscriber);
      return () => this.#subscribers.delete(subscriber);
    },
  );

  /**
   * The device's push token, which the app's server sends pushes to: APNs'
   * device token in hex on iOS, and on Android the app's Firebase
   * installation ID, which FCM's HTTP v1 API takes as the message's `fid`
   * (Firebase deprecated the registration tokens it took as `token` in
   * 2026). Undefined until {@link register} resolves, and after
   * {@link unregister}. It changes when Firebase registers the app with a
   * new one, which the server should then be told.
   */
  readonly token: Signal<string | undefined> = this.#token.asReadonly();

  constructor() {
    // As NotificationTaps: listening before the first take, so nothing that
    // arrives meanwhile is missed.
    const emitter =
      inject(LynxNativeModule).getJSModule<GlobalEventEmitter>(
        'GlobalEventEmitter',
      );
    const listener = () => void this.#take();
    const added = Promise.resolve().then(() =>
      emitter?.addListener(PUSH_EVENT, listener),
    );
    void added
      .catch(() => {
        // Without a background thread there are no global events to hear.
      })
      .then(() => this.#take());
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      const remove = () => emitter?.removeListener(PUSH_EVENT, listener);
      void added.then(remove, remove).catch(() => {
        // Without a background thread there's nothing to take off.
      });
      completeSubscribers(this.#subscribers, this.#errorHandler);
    });
  }

  /**
   * Asks the shell for the pushes since the last time, and a token Firebase
   * made by itself.
   */
  async #take(): Promise<void> {
    if (this.#destroyed || isHeadless()) return;
    const unregistered = this.#unregistered;
    let answer: Answer | typeof NO_MODULE;
    try {
      answer = await callShellModule(PUSH_MODULE, 'take', []);
    } catch {
      return;
    }
    if (answer === NO_MODULE || this.#destroyed) return;
    this.#handle(answer, unregistered);
  }

  /**
   * Hands over the pushes `answer` has, and keeps its token, unless
   * `unregister()` has cleared the token since the take it answers began
   * (`unregistered`, what #unregistered was then).
   */
  #handle(answer: Answer, unregistered: number): void {
    if (
      typeof answer.token === 'string' &&
      answer.token &&
      unregistered === this.#unregistered
    ) {
      this.#token.set(answer.token);
    }
    const messages = Array.isArray(answer.messages)
      ? (answer.messages as NativeMessage[]).map(fromNative)
      : [];
    for (const message of messages) {
      if (!message) continue;
      // As for the taps: one that subscribes as another is called waits for
      // the next, and one that unsubscribes before its turn is skipped.
      for (const subscriber of Array.from(this.#subscribers)) {
        if (this.#subscribers.has(subscriber)) subscriber.next(message);
      }
    }
  }

  /**
   * Runs `call` once the last `register()` or `unregister()` has settled,
   * either way.
   */
  #inOrder<T>(call: () => Promise<T>): Promise<T> {
    const result = this.#last.then(call, call);
    this.#last = result.catch(() => undefined);
    return result;
  }

  /**
   * Asks the person to allow notifications, if they haven't answered, then
   * registers the app for pushes, and resolves with the {@link token}, which
   * the app sends to its server. Call it each time the app starts once the
   * person has turned pushes on, as Apple and Firebase advise: it resolves
   * with the same token unless the platform has made a new one.
   *
   * Rejects with a `NotificationsError`: `unavailable` where the host can't
   * receive pushes (Lynx Explorer, the web preview, or an app without
   * angular.json's `pushNotifications`), before anything is asked;
   * `permission-denied` when the person hasn't allowed notifications; and
   * `failed` when APNs or Firebase gave no token, such as while the phone
   * is offline, or on Android without Google Play services. The message
   * says why.
   */
  register(): Promise<string> {
    return this.#inOrder(async () => {
      // First, so an app without the module doesn't ask the person to allow
      // notifications it can't receive. What it answers is kept.
      const waiting = await callShellModule(PUSH_MODULE, 'take', []);
      if (waiting === NO_MODULE) {
        throw new NotificationsError('unavailable', MESSAGES.unavailable);
      }
      // Run in order with unregister(), so none can come between.
      this.#handle(waiting, this.#unregistered);
      const permission = await this.#notifications.requestPermission();
      if (permission === 'unsupported') {
        throw new NotificationsError('unavailable', MESSAGES.unavailable);
      }
      if (permission !== 'granted') {
        throw new NotificationsError(
          'permission-denied',
          MESSAGES['permission-denied'],
        );
      }
      const answer = await callShellModule(PUSH_MODULE, 'register', []);
      if (answer === NO_MODULE) {
        throw new NotificationsError('unavailable', MESSAGES.unavailable);
      }
      if (typeof answer.token !== 'string' || !answer.token) {
        throw new NotificationsError('failed', MESSAGES.failed);
      }
      this.#token.set(answer.token);
      return answer.token;
    });
  }

  /**
   * Stops the pushes to this device until the app registers again, as for
   * a person who signs out: FCM answers a send to the app's ID with 404,
   * and iOS stops delivering to the app. The app should tell its server to
   * forget the token too. {@link token} is undefined once it resolves.
   *
   * Rejects with a `NotificationsError`: `unavailable` where the host can't
   * receive pushes, and `failed` when Firebase couldn't unregister the app.
   */
  unregister(): Promise<void> {
    return this.#inOrder(async () => {
      const answer = await callShellModule(PUSH_MODULE, 'unregister', []);
      if (answer === NO_MODULE) {
        throw new NotificationsError('unavailable', MESSAGES.unavailable);
      }
      this.#unregistered++;
      this.#token.set(undefined);
    });
  }
}
