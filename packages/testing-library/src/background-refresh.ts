import type { BackgroundRefreshStatus } from '@blotch/angular-lynx';

/** The shells' module and global event for `LynxBackgroundRefresh`. */
const MODULE = 'AngularLynxBackgroundRefresh';
const EVENT = 'angularLynxBackgroundRefresh';

/** How many turns of the event loop the app has to take a refresh in. */
const TURNS = 50;

type Done = (answer: object) => void;

type FakeBackgroundRefreshModule = {
  availability: BackgroundRefreshStatus;
  /** How many minutes the app asked to leave between refreshes. */
  every: number | undefined;
  /** The refreshes the app hasn't taken, by id. */
  readonly waiting: number[];
  /** What to call once each refresh has ended, by its id. */
  readonly ended: Map<number, (succeeded: boolean) => void>;
  status(done: Done): void;
  start(minutes: number, done: Done): void;
  stop(done: Done): void;
  take(done: Done): void;
  finish(id: number, succeeded: boolean, done: Done): void;
};

/** The part of `@lynx-js/testing-environment`'s environment this uses. */
type TestingEnvironment = {
  readonly backgroundThread: {
    readonly globalThis: {
      NativeModules?: Record<string, unknown>;
      readonly lynx: {
        getJSModule(name: string): { emit(event: string): void };
      };
    };
  };
  switchToBackgroundThread(): void;
  switchToMainThread(): void;
};

/**
 * Gives the environment's background thread an `AngularLynxBackgroundRefresh`
 * module, as the apps `ng build --platform` makes with angular.json's
 * `backgroundRefresh` have. The runtime reaches it through the background
 * thread, as it reaches the shells' modules, so specs see its own behavior.
 *
 * It runs each time the environment injects the background thread's globals:
 * when it's created, and on the reset after each test, so each test starts
 * with the refreshes off.
 */
export const installBackgroundRefreshModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakeBackgroundRefreshModule = {
    availability: 'available',
    every: undefined,
    waiting: [],
    ended: new Map(),
    status(done) {
      done({ status: this.availability });
    },
    start(minutes, done) {
      // A host that can't has nothing to turn on. One where the person has
      // them off keeps what the app asked for.
      if (this.availability !== 'unsupported') this.every = minutes;
      done({ status: this.availability });
    },
    stop(done) {
      this.every = undefined;
      done({ status: this.availability });
    },
    take(done) {
      const id = this.waiting.shift();
      done(id === undefined ? {} : { id });
    },
    finish(id, succeeded, done) {
      done({});
      this.ended.get(id)!(succeeded);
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
  caller: string,
): { env: TestingEnvironment; module: FakeBackgroundRefreshModule } => {
  const env = (globalThis as unknown as { lynxTestingEnv?: TestingEnvironment })
    .lynxTestingEnv;
  const module = env?.backgroundThread.globalThis.NativeModules?.[MODULE] as
    | FakeBackgroundRefreshModule
    | undefined;
  if (!env || !module) {
    throw new Error(
      `${caller}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return { env, module };
};

/**
 * Sets whether the phone can run the app in the background, as if the person
 * had changed it in Settings: `LynxBackgroundRefresh.status`. Each test starts
 * `available`. `unsupported` is a host that can't, such as an app without
 * angular.json's `backgroundRefresh`.
 *
 * `LynxBackgroundRefresh` reads it when it's created, and again when the app
 * comes back to the foreground, so set it before `render()`.
 *
 * @example
 * ```ts
 * setBackgroundRefreshStatus('denied');
 * await render(Settings);
 * await waitForUpdate();
 *
 * expect(screen.getByText('Turn on Background App Refresh')).toBeInTheDocument();
 * ```
 */
export const setBackgroundRefreshStatus = (
  status: BackgroundRefreshStatus,
): void => {
  fakeModule('setBackgroundRefreshStatus').module.availability = status;
};

/**
 * How many minutes the app asked to leave between refreshes, with
 * `LynxBackgroundRefresh.start()`, or undefined while they're off. Each test
 * starts with them off.
 *
 * @example
 * ```ts
 * fireEvent.tap(screen.getByText('Keep up to date'));
 * await waitForUpdate();
 * expect(backgroundRefreshMinutes()).toBe(60);
 * ```
 */
export const backgroundRefreshMinutes = (): number | undefined =>
  fakeModule('backgroundRefreshMinutes').module.every;

/**
 * Runs what the app gives `provideBackgroundRefresh()`, as the phone does now
 * and then, and resolves once it has ended, with whether it succeeded. It
 * runs whether or not the app has turned the refreshes on.
 *
 * @throws An error when no function takes the refresh: the rendered app's
 * providers have no `provideBackgroundRefresh()`.
 *
 * @example
 * ```ts
 * await render(Home, {
 *   providers: [provideBackgroundRefresh(() => inject(Forecast).update())],
 * });
 * expect(await runBackgroundRefresh()).toBe(true);
 * await waitForUpdate();
 * expect(screen.getByText('12°')).toBeInTheDocument();
 * ```
 */
export const runBackgroundRefresh = async (): Promise<boolean> => {
  const { env, module } = fakeModule('runBackgroundRefresh');
  const id = module.ended.size + 1;
  const outcome = new Promise<boolean>((resolve) => {
    module.ended.set(id, resolve);
  });
  module.waiting.push(id);
  // A global event arrives on the background thread, and the listener there
  // calls the app's on the main thread, so it's sent from there.
  env.switchToBackgroundThread();
  try {
    env.backgroundThread.globalThis.lynx
      .getJSModule('GlobalEventEmitter')
      .emit(EVENT);
  } finally {
    env.switchToMainThread();
  }
  for (let turn = 0; module.waiting.includes(id); turn++) {
    if (turn === TURNS) {
      // Only its own: another call's is still waiting its turn.
      module.waiting.splice(module.waiting.indexOf(id), 1);
      throw new Error(
        'Nothing ran the background refresh. Give the app a provideBackgroundRefresh() in its providers.',
      );
    }
    await new Promise((resolve) => setTimeout(resolve));
  }
  return outcome;
};
