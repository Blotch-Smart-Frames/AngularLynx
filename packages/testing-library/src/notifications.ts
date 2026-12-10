/** What `LynxNotifications` calls and hears, named as the shells name them. */
const MODULE = 'AngularLynxNotifications';
const EVENT = 'angularLynxNotificationTap';

/**
 * Whether the app may post notifications, as `LynxNotifications.permission`
 * names it.
 */
export type FakeNotificationPermission =
  | 'granted'
  | 'denied'
  | 'undetermined'
  | 'unsupported';

/**
 * A notification the app scheduled and that hasn't gone off, as
 * {@link pendingNotifications} lists it: `at` is the moment it goes off, or
 * every day at a time for one that repeats.
 */
export type FakePendingNotification = {
  readonly id: string;
  readonly title: string;
  readonly body?: string;
  readonly at:
    | Date
    | {
        readonly repeats: 'daily';
        readonly hour: number;
        readonly minute: number;
      };
  readonly channel?: string;
  readonly route?: string;
  readonly data?: Readonly<Record<string, unknown>>;
};

/** A notification as the runtime sends it to the shells' module. */
type SentNotification = {
  readonly id: string;
  readonly title: string;
  readonly body?: string;
  readonly channel?: string;
  readonly route?: string;
  readonly data?: string;
  readonly at?: number;
  readonly hour?: number;
  readonly minute?: number;
};

type Done = (answer: Record<string, unknown>) => void;

type FakeNotificationsModule = {
  access: FakeNotificationPermission;
  /** The scheduled notifications that haven't gone off, by id. */
  readonly pending: Map<string, SentNotification>;
  /** The notifications in the shade, by id. */
  readonly delivered: Map<string, SentNotification>;
  /** The taps the app hasn't taken. */
  readonly taps: { id: string; route?: string; data?: string }[];
  badge: number;
  permission(done: Done): void;
  requestPermission(done: Done): void;
  schedule(notification: SentNotification, done: Done): void;
  cancel(options: { readonly id: string }, done: Done): void;
  setBadgeCount(options: { readonly count: number }, done: Done): void;
  take(done: Done): void;
};

type BackgroundGlobals = {
  NativeModules?: Record<string, unknown>;
  lynx?: {
    getJSModule?(name: string): { emit(name: string): void } | undefined;
  };
};

/** The part of `@lynx-js/testing-environment`'s environment this uses. */
type TestingEnvironment = {
  readonly backgroundThread: { readonly globalThis: BackgroundGlobals };
  switchToBackgroundThread(): void;
  switchToMainThread(): void;
};

const UNSUPPORTED = {
  error: 'unavailable',
  message:
    "The fake notifications are set to 'unsupported', as an app without permissions.notifications.",
};

/**
 * Gives the environment's background thread an `AngularLynxNotifications`
 * module, as the apps `ng build --platform` makes with angular.json's
 * `permissions.notifications` have. It keeps what the app schedules for
 * {@link pendingNotifications}, posts one when {@link deliverNotification}
 * says its time has come, and hands the app the taps
 * {@link tapNotification} makes. The person allows notifications when the
 * app asks, unless {@link setNotificationPermission} says otherwise.
 * `LynxNotifications` reaches it through the background thread, as it
 * reaches the shells' module, so specs see the runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test, so each
 * test starts `undetermined`, with nothing scheduled, no badge and no tap
 * waiting.
 */
export const installNotificationsModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakeNotificationsModule = {
    access: 'undetermined',
    pending: new Map(),
    delivered: new Map(),
    taps: [],
    badge: 0,
    permission(done) {
      done({ permission: this.access });
    },
    requestPermission(done) {
      if (this.access === 'undetermined') this.access = 'granted';
      done({ permission: this.access });
    },
    schedule(notification, done) {
      if (this.access === 'unsupported') return done(UNSUPPORTED);
      if (this.access === 'undetermined') this.access = 'granted';
      if (this.access !== 'granted') {
        return done({
          error: 'permission-denied',
          message: "The person didn't allow the app to post notifications.",
        });
      }
      // As on a phone, it takes the place of any with its id, shown or not.
      this.delivered.delete(notification.id);
      // Deleted first, so a replacement lists where it was scheduled: last.
      this.pending.delete(notification.id);
      this.pending.set(notification.id, notification);
      done({ permission: this.access });
    },
    cancel({ id }, done) {
      if (this.access === 'unsupported') return done(UNSUPPORTED);
      this.pending.delete(id);
      this.delivered.delete(id);
      done({});
    },
    setBadgeCount({ count }, done) {
      if (this.access === 'unsupported') return done(UNSUPPORTED);
      this.badge = count;
      done({});
    },
    take(done) {
      done({ taps: this.taps.splice(0) });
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
const fakeModule = (
  name: string,
): { env: TestingEnvironment; module: FakeNotificationsModule } => {
  const env = (globalThis as any).lynxTestingEnv as
    | TestingEnvironment
    | undefined;
  const module = env?.backgroundThread.globalThis.NativeModules?.[MODULE] as
    | FakeNotificationsModule
    | undefined;
  if (!env || !module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return { env, module };
};

/**
 * Sets whether the app may post notifications, as if the person had
 * answered the prompt or changed it in Settings: `LynxNotifications.permission`,
 * and what `requestPermission()` and `schedule()` find. Each test starts
 * `undetermined`, where the person allows notifications when the app asks.
 * `denied` makes `schedule()` reject with `permission-denied`, and
 * `unsupported` is an app without angular.json's
 * `permissions.notifications`, whose calls reject with `unavailable`.
 *
 * `LynxNotifications` reads it when it's created, and again when the app
 * comes back to the foreground, so set it before `render()`.
 *
 * @example
 * ```ts
 * setNotificationPermission('denied');
 * await render(Timer);
 *
 * expect(screen.getByText('Turn on notifications in Settings')).toBeInTheDocument();
 * ```
 */
export const setNotificationPermission = (
  permission: FakeNotificationPermission,
): void => {
  fakeModule('setNotificationPermission').module.access = permission;
};

/**
 * A notification as a spec reads it, with its time and data as given.
 */
const toPending = (sent: SentNotification): FakePendingNotification => ({
  id: sent.id,
  title: sent.title,
  ...(sent.body !== undefined && { body: sent.body }),
  at:
    sent.hour === undefined
      ? new Date(sent.at!)
      : // The runtime sends the minute with every hour.
        { repeats: 'daily', hour: sent.hour, minute: sent.minute! },
  ...(sent.channel !== undefined && { channel: sent.channel }),
  ...(sent.route !== undefined && { route: sent.route }),
  ...(sent.data !== undefined && { data: JSON.parse(sent.data) }),
});

/**
 * The notifications the app has scheduled with `LynxNotifications.schedule()`
 * that haven't gone off, in the order it scheduled them: those it canceled,
 * or that {@link deliverNotification} posted, are gone, and one that repeats
 * stays. `{ after }` reads as the moment it named, and a notification
 * without a time as the moment it was scheduled.
 *
 * @example
 * ```ts
 * fireEvent.tap(screen.getByText('Start'));
 * await waitForUpdate();
 * expect(pendingNotifications()).toEqual([
 *   expect.objectContaining({ id: 'timer', title: 'Time is up' }),
 * ]);
 * ```
 */
export const pendingNotifications = (): readonly FakePendingNotification[] =>
  Array.from(
    fakeModule('pendingNotifications').module.pending.values(),
    toPending,
  );

/**
 * Makes the notification `id` go off, as its time coming would: it's in the
 * shade, where {@link tapNotification} can tap it, and leaves
 * {@link pendingNotifications} unless it repeats. While the app may not post
 * notifications ({@link setNotificationPermission}), it goes off without
 * showing, as on a phone.
 *
 * @throws Error - When the app hasn't scheduled `id`, or has canceled it.
 */
export const deliverNotification = (id: string): void => {
  const { module } = fakeModule('deliverNotification');
  const notification = module.pending.get(id);
  if (!notification) {
    throw new Error(
      `deliverNotification('${id}'): the app has no notification "${id}" waiting to go off.`,
    );
  }
  if (notification.hour === undefined) module.pending.delete(id);
  if (module.access === 'granted') module.delivered.set(id, notification);
};

/**
 * Taps the notification `id`, as the person does in the shade, so a spec can
 * check what the app does with it: the router goes to its `route`, and
 * `LynxNotifications.taps` emits it, with its `data`. A
 * notification still waiting to go off goes off first. The tap reaches the
 * app as it does on a phone, through the background thread, and `taps`
 * emits once the router has finished navigating, which can take more than
 * one update: wait for what it leads to with `findByText()`. Made before
 * the app has started taking taps, it waits for it, as the tap that starts
 * an app does.
 *
 * @example
 * ```ts
 * await render(App, { providers: [provideRouter(routes)] });
 * tapNotification('timer');
 * expect(await screen.findByText('Your timer')).toBeInTheDocument();
 * ```
 *
 * @throws Error - When the app hasn't scheduled `id`, or has canceled it, or
 * when it went off without showing, since the app may not post
 * notifications, and no earlier time of a daily one is still in the shade.
 */
export const tapNotification = (id: string): void => {
  const { env, module } = fakeModule('tapNotification');
  if (!module.delivered.has(id)) deliverNotification(id);
  const notification = module.delivered.get(id);
  if (!notification) {
    throw new Error(
      `tapNotification('${id}'): "${id}" went off without showing, since the app may not post notifications.`,
    );
  }
  // Tapping it takes it out of the shade, as on a phone.
  module.delivered.delete(id);
  module.taps.push({
    id,
    ...(notification.route !== undefined && { route: notification.route }),
    ...(notification.data !== undefined && { data: notification.data }),
  });
  // What the shells send when a tap arrives: LynxNotifications answers by
  // taking the ones waiting. A global event arrives on the background
  // thread, and the listener there calls the app's on the main thread
  // through that thread's `lynx`, so the event is sent from it. Specs run on
  // the main thread, which comes back afterwards.
  const background = env.backgroundThread.globalThis;
  env.switchToBackgroundThread();
  try {
    background.lynx?.getJSModule?.('GlobalEventEmitter')?.emit(EVENT);
  } finally {
    env.switchToMainThread();
  }
};

/**
 * The number the app last put on its icon with
 * `LynxNotifications.setBadgeCount()`, iOS's badge: 0 for none, as each test
 * starts.
 */
export const badgeCount = (): number => fakeModule('badgeCount').module.badge;
