import type {
  WatchAppErrorCode,
  WatchAppStatus,
  WatchValue,
} from '@blotch/angular-lynx';

/** The shells' module and global event for `LynxWatchApp`. */
const MODULE = 'AngularLynxWatchApp';
const EVENT = 'angularLynxWatchApp';

/** How many turns of the event loop the app has to take a request in. */
const TURNS = 50;

/** How long the shells give the app to answer a request it has taken. */
const ANSWER_LIMIT_MS = 10_000;

/** The most messages the shells keep for the app. */
const MOST_UNREAD = 200;

type Done = (answer: object) => void;
type Waiting = { readonly id: string; readonly json: string };

/** What the app's watch app would answer to a `request()`. */
type WatchAnswerer = (value: WatchValue) => unknown;

type FakeWatchAppModule = {
  current: WatchAppStatus;
  /** The JSON of each state and message, as they'd be sent. */
  phoneState: string | undefined;
  watchState: string | undefined;
  readonly sent: string[];
  readonly unread: Waiting[];
  readonly asked: Waiting[];
  /** What to call with the app's answer to each request, by its id. */
  readonly answers: Map<string, (json: string | undefined) => void>;
  answerer: WatchAnswerer | undefined;
  lastId: number;
  status(done: Done): void;
  setState(json: string, done: Done): void;
  send(json: string, done: Done): void;
  request(json: string, done: Done): void;
  messages(without: readonly string[], done: Done): void;
  read(id: string, done: Done): void;
  requests(done: Done): void;
  answer(id: string, json: string, done: Done): void;
  refuse(id: string, done: Done): void;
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
 * Gives the environment's background thread an `AngularLynxWatchApp` module,
 * as the apps `ng build --platform` makes with angular.json's `watchApp` have.
 * The runtime reaches it through the background thread, as it reaches the
 * shells' modules, so specs see its own behavior.
 *
 * It runs each time the environment injects the background thread's globals:
 * when it's created, and on the reset after each test, so each test starts
 * with a watch that can be reached and has said nothing.
 */
export const installWatchAppModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  /**
   * What stops a call that needs a watch with the app.
   */
  const missing = (
    ...statuses: readonly WatchAppStatus[]
  ): { error: WatchAppStatus } | undefined =>
    statuses.includes(module.current) ? { error: module.current } : undefined;
  const module: FakeWatchAppModule = {
    current: 'reachable',
    phoneState: undefined,
    watchState: undefined,
    sent: [],
    unread: [],
    asked: [],
    answers: new Map(),
    answerer: undefined,
    lastId: 0,
    status(done) {
      done({
        status: this.current,
        unread: this.unread.length > 0,
        asked: this.asked.length > 0,
        ...(this.watchState !== undefined && { state: this.watchState }),
      });
    },
    setState(json, done) {
      const refusal = missing('unavailable');
      // Without a watch it's kept for the one that comes.
      if (!refusal) this.phoneState = json;
      done(refusal ?? {});
    },
    send(json, done) {
      const refusal = missing('unavailable', 'no-watch', 'no-app');
      if (!refusal) this.sent.push(json);
      done(refusal ?? {});
    },
    request(json, done) {
      const refusal = missing(
        'unavailable',
        'no-watch',
        'no-app',
        'out-of-reach',
      );
      if (refusal) return done(refusal);
      if (!this.answerer) return done({ error: 'no-answer' });
      const { answerer } = this;
      void (async () => {
        try {
          const answer = await answerer(JSON.parse(json) as WatchValue);
          done({ reply: JSON.stringify({ json: answer }) });
        } catch {
          done({ reply: '{"error":"failed"}' });
        }
      })();
    },
    messages(without, done) {
      done({ messages: this.unread.filter(({ id }) => !without.includes(id)) });
    },
    read(id, done) {
      for (let i = this.unread.length; i-- > 0;) {
        if (this.unread[i]!.id === id) this.unread.splice(i, 1);
      }
      done({});
    },
    requests(done) {
      done({ requests: this.asked.splice(0) });
    },
    answer(id, json, done) {
      done({});
      this.answers.get(id)?.(json);
    },
    refuse(id, done) {
      done({});
      this.answers.get(id)?.(undefined);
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
): { env: TestingEnvironment; module: FakeWatchAppModule } => {
  const env = (globalThis as unknown as { lynxTestingEnv?: TestingEnvironment })
    .lynxTestingEnv;
  const module = env?.backgroundThread.globalThis.NativeModules?.[MODULE] as
    | FakeWatchAppModule
    | undefined;
  if (!env || !module) {
    throw new Error(
      `${caller}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return { env, module };
};

/**
 * Tells the app something changed, as the shells do. A global event arrives
 * on the background thread, and the listener there calls the app's on the
 * main thread, so it's sent from there.
 */
const emit = (env: TestingEnvironment): void => {
  env.switchToBackgroundThread();
  try {
    env.backgroundThread.globalThis.lynx
      .getJSModule('GlobalEventEmitter')
      .emit(EVENT);
  } finally {
    env.switchToMainThread();
  }
};

/**
 * Sets whether the app can reach its watch app: `LynxWatchApp.status`. Each
 * test starts `reachable`. Set before `render()`, it's what the app starts
 * with, and later it changes as when the person puts the watch away.
 *
 * The app's calls follow it, as on a phone: with `no-app`, `send()` rejects
 * and `setState()` doesn't.
 *
 * @example
 * ```ts
 * setWatchAppStatus('no-app');
 * await render(Settings);
 * await waitForUpdate();
 *
 * expect(screen.getByText('Install the watch app')).toBeInTheDocument();
 * ```
 */
export const setWatchAppStatus = (status: WatchAppStatus): void => {
  const { env, module } = fakeModule('setWatchAppStatus');
  module.current = status;
  emit(env);
};

/**
 * What the app has given the watch: the `state` it set last, or undefined, and
 * the `messages` it sent, first to last. Each is as the watch app reads it, so
 * a field that was undefined is gone.
 *
 * @example
 * ```ts
 * fireEvent.tap(screen.getByText('Soup'));
 * await waitForUpdate();
 * expect(sentToWatch().state).toEqual({ name: 'Soup' });
 * ```
 */
export const sentToWatch = (): {
  readonly state: WatchValue | undefined;
  readonly messages: readonly WatchValue[];
} => {
  const { module } = fakeModule('sentToWatch');
  return {
    state:
      module.phoneState === undefined
        ? undefined
        : (JSON.parse(module.phoneState) as WatchValue),
    messages: module.sent.map((json) => JSON.parse(json) as WatchValue),
  };
};

/**
 * Answers the app's `LynxWatchApp.request()` as the watch app would, with what
 * `answer` returns or its promise resolves with. When it throws, the app's
 * request rejects with `failed`. Until this is called, each rejects with
 * `no-answer`, without the wait.
 *
 * @example
 * ```ts
 * answerOnWatch(() => ({ heartRate: 72 }));
 * ```
 */
export const answerOnWatch = (answer: (value: WatchValue) => unknown): void => {
  fakeModule('answerOnWatch').module.answerer = answer;
};

/**
 * Sets the watch app's state: `LynxWatchApp.state`. Set before `render()`,
 * it's the one the app finds as it starts.
 */
export const setStateOnWatch = (value: WatchValue): void => {
  const { env, module } = fakeModule('setStateOnWatch');
  module.watchState = JSON.stringify(value);
  emit(env);
};

/**
 * Queues a message from the watch app, which the app's
 * `LynxWatchApp.onMessage()` gets. Before `render()`, it's one that came while
 * the app was closed. Give it an `id` to send the same one again.
 *
 * Await `waitForUpdate()` for the app to have it. {@link unreadFromWatch} says
 * whether it did.
 *
 * @example
 * ```ts
 * await render(Kitchen);
 * sendFromWatch({ done: 'Soup' });
 * await waitForUpdate();
 * expect(screen.getByText('Soup is done')).toBeInTheDocument();
 * expect(unreadFromWatch()).toEqual([]);
 * ```
 */
export const sendFromWatch = (
  value: WatchValue,
  options: { readonly id?: string } = {},
): void => {
  const { env, module } = fakeModule('sendFromWatch');
  const { id = `message-${++module.lastId}` } = options;
  // One that comes again while the first still waits is the same message.
  if (!module.unread.some((message) => message.id === id)) {
    module.unread.push({ id, json: JSON.stringify(value) });
    // The oldest goes, as on a phone.
    if (module.unread.length > MOST_UNREAD) module.unread.shift();
  }
  emit(env);
};

/**
 * The messages from the watch the app hasn't read, oldest first: nothing takes
 * them, a handler is still busy with one, or it failed. The next app a test
 * renders gets them, as when the person opens the app again.
 */
export const unreadFromWatch = (): readonly WatchValue[] =>
  fakeModule('unreadFromWatch').module.unread.map(
    ({ json }) => JSON.parse(json) as WatchValue,
  );

/**
 * Asks the app something as the watch app does, and resolves with what its
 * `LynxWatchApp.onRequest()` answers.
 *
 * @throws An error whose message is what the watch app would hear:
 * `no-answer` when nothing in the app takes requests, or it took too long, and
 * `failed` when the app's function threw.
 *
 * @example
 * ```ts
 * await render(Kitchen);
 * expect(await requestFromWatch({ need: 'timer' })).toEqual({ minutes: 5 });
 * ```
 */
export const requestFromWatch = async (
  value: WatchValue,
): Promise<WatchValue> => {
  const { env, module } = fakeModule('requestFromWatch');
  const id = `request-${++module.lastId}`;
  const request: Waiting = { id, json: JSON.stringify(value) };
  let limit: ReturnType<typeof setTimeout> | undefined;
  const answered = new Promise<WatchValue>((resolve, reject) => {
    const end = (error: WatchAppErrorCode) => reject(new Error(error));
    module.answers.set(id, (json) =>
      json === undefined
        ? end('failed')
        : resolve(JSON.parse(json) as WatchValue),
    );
    limit = setTimeout(() => end('no-answer'), ANSWER_LIMIT_MS);
  }).finally(() => {
    clearTimeout(limit);
    module.answers.delete(id);
  });
  // The app can answer before the loop below has seen it take the request.
  answered.catch(() => undefined);
  module.asked.push(request);
  emit(env);
  for (let turn = 0; module.asked.includes(request); turn++) {
    if (turn === TURNS) {
      module.asked.splice(module.asked.indexOf(request), 1);
      clearTimeout(limit);
      module.answers.delete(id);
      throw new Error('no-answer');
    }
    await new Promise((resolve) => setTimeout(resolve));
  }
  return answered;
};
