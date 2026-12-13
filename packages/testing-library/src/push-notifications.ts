/** What `LynxPushNotifications` calls and hears, named as the shells name them. */
const MODULE = 'AngularLynxPush';
const EVENT = 'angularLynxPush';
const NOTIFICATIONS_MODULE = 'AngularLynxNotifications';
const TAP_EVENT = 'angularLynxNotificationTap';

/** The token the fake gives until {@link setPushToken} says otherwise. */
const DEFAULT_TOKEN = 'fake-push-token';

/**
 * A push as {@link receivePush} and {@link tapPush} take it: what the app's
 * server would send. `data` holds the payload's own keys, its `route` among
 * them.
 */
export type FakePush = {
  /** The id APNs or Firebase gives it; made up when left out. */
  readonly id?: string;
  readonly title?: string;
  readonly body?: string;
  readonly data?: Readonly<Record<string, unknown>>;
};

type Done = (answer: Record<string, unknown>) => void;

type FakePushModule = {
  /** The token `register` gives, or null for a platform that gives none. */
  token: string | null;
  /** Whether the app has registered, and not unregistered since. */
  registered: boolean;
  /** The token changed while the app was registered, not yet taken. */
  newToken: string | undefined;
  /** The pushes that arrived, not yet taken. */
  readonly messages: Record<string, string>[];
  /** How many pushes have been made up ids for. */
  count: number;
  register(done: Done): void;
  unregister(done: Done): void;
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

/**
 * Gives the environment's background thread an `AngularLynxPush` module, as
 * the apps `ng build --platform` makes with angular.json's
 * `pushNotifications` have. `register` gives the token
 * {@link setPushToken} sets, and the app hears the pushes
 * {@link receivePush} sends and {@link tapPush} taps.
 * `LynxPushNotifications` reaches it through the background thread, as it
 * reaches the shells' module, so specs see the runtime's own behavior, the
 * notifications permission it asks for included (`setNotificationPermission()`).
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test, so each
 * test starts unregistered, with the default token and no push waiting.
 */
export const installPushModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakePushModule = {
    token: DEFAULT_TOKEN,
    registered: false,
    newToken: undefined,
    messages: [],
    count: 0,
    register(done) {
      if (this.token === null) {
        return done({
          error: 'failed',
          message:
            'The fake platform gives no push token (setPushToken(null)).',
        });
      }
      this.registered = true;
      done({ token: this.token });
    },
    unregister(done) {
      this.registered = false;
      this.newToken = undefined;
      done({});
    },
    take(done) {
      const answer = {
        messages: this.messages.splice(0),
        ...(this.newToken !== undefined && { token: this.newToken }),
      };
      this.newToken = undefined;
      done(answer);
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

/**
 * The fake module and the environment, read through the environment rather
 * than kept here: under `ng test`, the setup file and the specs can load
 * different copies of this file.
 */
const fakeModule = (
  name: string,
): { env: TestingEnvironment; module: FakePushModule } => {
  const env = (globalThis as any).lynxTestingEnv as
    | TestingEnvironment
    | undefined;
  const module = env?.backgroundThread.globalThis.NativeModules?.[MODULE] as
    | FakePushModule
    | undefined;
  if (!env || !module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return { env, module };
};

/**
 * Sends the global event `event` from the background thread, where the
 * shells' events arrive: the listener there calls the app's on the main
 * thread through that thread's `lynx`. Specs run on the main thread, which
 * comes back afterwards.
 */
const send = (env: TestingEnvironment, event: string): void => {
  const background = env.backgroundThread.globalThis;
  env.switchToBackgroundThread();
  try {
    background.lynx?.getJSModule?.('GlobalEventEmitter')?.emit(event);
  } finally {
    env.switchToMainThread();
  }
};

/**
 * A push as the shells hand it over, its data as JSON.
 */
const toNative = (
  module: FakePushModule,
  push: FakePush,
): Record<string, string> => ({
  id: push.id ?? `push-${++module.count}`,
  ...(push.title !== undefined && { title: push.title }),
  ...(push.body !== undefined && { body: push.body }),
  ...(push.data !== undefined && { data: JSON.stringify(push.data) }),
});

/**
 * Sets the token `LynxPushNotifications.register()` resolves with, which is
 * `'fake-push-token'` as each test starts, or `null` for a platform that
 * gives none, which makes `register()` reject with `failed`, as it does
 * while the phone is offline. Set while the app is registered, it's a new
 * one the platform gave the app by itself, as Firebase does when it
 * registers the app again: `LynxPushNotifications.token` follows it.
 *
 * @example
 * ```ts
 * await render(Inbox);
 * fireEvent.tap(screen.getByText('Turn on'));
 * setPushToken('rotated');
 * expect(await screen.findByText('Token: rotated')).toBeInTheDocument();
 * ```
 */
export const setPushToken = (token: string | null): void => {
  const { env, module } = fakeModule('setPushToken');
  module.token = token;
  if (module.registered && token !== null) {
    module.newToken = token;
    send(env, EVENT);
  }
};

/**
 * Sends `push` to the app while it's running, as the app's server would:
 * `LynxPushNotifications.messages` emits it, with the `route` in its data
 * apart. It arrives whether or not the app has registered, as the fake has
 * no server to stop it. Emitted once the update after it has run: wait with
 * `findByText()`.
 *
 * @example
 * ```ts
 * receivePush({ title: 'Ana', body: 'Lunch?', data: { chat: '7' } });
 * expect(await screen.findByText('Latest: Lunch?')).toBeInTheDocument();
 * ```
 */
export const receivePush = (push: FakePush): void => {
  const { env, module } = fakeModule('receivePush');
  module.messages.push(toNative(module, push));
  send(env, EVENT);
};

/**
 * Taps `push`, as the person does in the shade: with a `route` in its data,
 * the router goes there, and `LynxPushNotifications.taps` emits it once the
 * router has finished, which can take more than one update: wait for what it
 * leads to with `findByText()`. Made before the app has started taking taps,
 * it waits for it, as the tap that starts an app does.
 *
 * @example
 * ```ts
 * await render(App, { providers: [provideRouter(routes)] });
 * tapPush({ title: 'Ana', data: { route: '/chats/7' } });
 * expect(await screen.findByText('Chat with Ana')).toBeInTheDocument();
 * ```
 */
export const tapPush = (push: FakePush): void => {
  const { env, module } = fakeModule('tapPush');
  const notifications = env.backgroundThread.globalThis.NativeModules?.[
    NOTIFICATIONS_MODULE
  ] as { taps: Record<string, string>[] } | undefined;
  if (!notifications) {
    throw new Error(
      "tapPush() needs the testing library's notifications fake, which its setup file installs.",
    );
  }
  const { id, data } = toNative(module, push);
  // A tap on a push waits with the notifications' own, as the shells keep
  // it, so the router handles both alike.
  notifications.taps.push({
    id: id!,
    push: 'true',
    ...(data !== undefined && { data }),
  });
  send(env, TAP_EVENT);
};
