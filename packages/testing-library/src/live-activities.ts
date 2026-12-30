import type {
  JsonValue,
  LiveActivitiesStatus,
  LiveActivityErrorCode,
  LiveActivityGone,
} from '@blotch/angular-lynx';
import { sendShortcut } from './shortcuts.js';

/** What `LynxLiveActivities` calls, named as the shells name their module. */
const MODULE = 'AngularLynxLiveActivities';
const EVENT = 'angularLynxLiveActivities';

const HOUR = 60 * 60_000;
/** How long a phone shows one that goes on, and one that has ended. */
const LONGEST = 8 * HOUR;
const LONGEST_ENDED = 4 * HOUR;

/** An activity the person sees, as {@link shownLiveActivities} lists it. */
export type ShownLiveActivity = {
  readonly id: string;
  readonly kind: string;
  /** The page its tap opens. */
  readonly route?: string;
  readonly title: string;
  readonly text?: string;
  readonly shortText?: string;
  readonly progress?: number;
  readonly endsAt?: Date;
  readonly values?: Readonly<Record<string, JsonValue>>;
  /** Whether the app has ended it, and the phone still shows how it ended. */
  readonly isEnded: boolean;
};

type Content = Omit<
  ShownLiveActivity,
  'id' | 'kind' | 'route' | 'isEnded' | 'endsAt'
> & { readonly endsAt?: number };

type Activity = {
  readonly id: string;
  readonly kind: string;
  readonly route?: string;
  readonly content: Content;
  readonly isEnded: boolean;
  /** When the phone takes it off by itself. */
  readonly until: number;
};

type Done = (answer: Readonly<Record<string, unknown>>) => void;
type Change = { readonly id: string; readonly content: string };

type FakeLiveActivitiesModule = {
  activities: readonly Activity[];
  gone: readonly LiveActivityGone[];
  currentStatus: LiveActivitiesStatus;
  error: LiveActivityErrorCode | undefined;
  status(done: Done): void;
  start(
    request: {
      readonly kind: string;
      readonly route?: string;
      readonly content: string;
    },
    done: Done,
  ): void;
  update(request: Change, done: Done): void;
  end(
    request: {
      readonly id: string;
      readonly content?: string;
      readonly remove: 'later' | 'now' | number;
    },
    done: Done,
  ): void;
  running(done: Done): void;
  takeGone(done: Done): void;
};

type BackgroundGlobals = {
  NativeModules?: Record<string, unknown>;
  lynx?: {
    readonly __globalProps?: { readonly appState?: unknown };
    getJSModule?(name: string): { emit(event: string): void } | undefined;
  };
};

/** The part of `@lynx-js/testing-environment`'s environment this uses. */
type TestingEnvironment = {
  readonly backgroundThread: { readonly globalThis: BackgroundGlobals };
  switchToBackgroundThread(): void;
  switchToMainThread(): void;
};

/** The calls that can fail with each code on a phone. */
const FAILS: Readonly<Record<LiveActivityErrorCode, readonly string[]>> = {
  unavailable: ['status', 'start', 'update', 'end', 'running', 'takeGone'],
  'unknown-kind': ['start'],
  off: ['start'],
  background: ['start'],
  'too-many': ['start'],
  'too-large': ['start', 'update', 'end'],
  'invalid-values': ['start', 'update', 'end'],
  failed: ['start', 'update', 'end', 'running'],
};

/**
 * Takes off what a phone wouldn't show any longer by now.
 */
const passTime = (module: FakeLiveActivitiesModule): void => {
  const now = Date.now();
  const over = module.activities.filter(({ until }) => until <= now);
  module.activities = module.activities.filter(({ until }) => until > now);
  module.gone = [
    ...module.gone,
    ...over.filter(({ isEnded }) => !isEnded).map(goneWith('ended')),
  ];
};

const goneWith =
  (reason: LiveActivityGone['reason']) =>
  ({ id, kind, route }: Activity): LiveActivityGone => ({
    id,
    kind,
    ...(route !== undefined && { route }),
    reason,
  });

const runningIn = ({ activities }: FakeLiveActivitiesModule) =>
  activities.filter(({ isEnded }) => !isEnded);

/**
 * Gives the environment's background thread an `AngularLynxLiveActivities`
 * module, as the apps `ng build --platform` makes with angular.json's
 * `liveActivities` have. It keeps what each activity shows rather than drawing
 * it, and takes any `kind` and any `values`: a spec reads neither angular.json
 * nor the app's Swift. `LynxLiveActivities` reaches it through the background
 * thread, as it reaches the shells' module, so specs see the runtime's own
 * behavior.
 *
 * It runs each time the environment injects the background thread's globals:
 * when it's created, and on the reset after each test, so each test starts
 * without any activities, on a phone that allows them.
 */
export const installLiveActivitiesModule = (
  threadGlobals: BackgroundGlobals,
): void => {
  let count = 0;
  /**
   * Answers with what `work` does, or with why a phone couldn't.
   */
  const answer = (
    method: string,
    done: Done,
    work: () => Readonly<Record<string, unknown>>,
  ) => {
    const { error } = module;
    if (error !== undefined && FAILS[error].includes(method)) {
      // As a call to a module that isn't there does.
      if (error === 'unavailable') throw new Error(`There is no ${MODULE}.`);
      return done({ error });
    }
    passTime(module);
    done(work());
  };
  const replace = (activity: Activity) => {
    module.activities = module.activities.map((each) =>
      each.id === activity.id ? activity : each,
    );
  };
  const running = (id: string) =>
    runningIn(module).find((activity) => activity.id === id);

  const module: FakeLiveActivitiesModule = {
    activities: [],
    gone: [],
    currentStatus: { state: 'on', prominent: true },
    error: undefined,
    status(done) {
      answer('status', done, () => this.currentStatus);
    },
    start({ kind, route, content }, done) {
      answer('start', done, () => {
        if (this.currentStatus.state === 'unavailable') {
          return { error: 'unavailable' };
        }
        if (this.currentStatus.state !== 'on') return { error: 'off' };
        const props = threadGlobals.lynx?.__globalProps;
        if (props?.appState === 'background') return { error: 'background' };
        const id = `live-activity-${++count}`;
        this.activities = [
          ...this.activities,
          {
            id,
            kind,
            ...(route !== undefined && { route }),
            content: JSON.parse(content) as Content,
            isEnded: false,
            until: Date.now() + LONGEST,
          },
        ];
        return { id };
      });
    },
    update({ id, content }, done) {
      answer('update', done, () => {
        const activity = running(id);
        if (!activity) return { shown: false };
        replace({ ...activity, content: JSON.parse(content) as Content });
        return { shown: true };
      });
    },
    end({ id, content, remove }, done) {
      answer('end', done, () => {
        const activity = running(id);
        if (!activity) return {};
        const latest = Date.now() + LONGEST_ENDED;
        replace({
          ...activity,
          ...(content !== undefined && {
            content: JSON.parse(content) as Content,
          }),
          isEnded: true,
          until:
            remove === 'now'
              ? 0
              : Math.min(remove === 'later' ? latest : remove, latest),
        });
        return {};
      });
    },
    running(done) {
      answer('running', done, () => ({
        activities: runningIn(this).map(({ id, kind, route }) => ({
          id,
          kind,
          ...(route !== undefined && { route }),
        })),
      }));
    },
    takeGone(done) {
      answer('takeGone', done, () => {
        const activities = this.gone;
        this.gone = [];
        return { activities };
      });
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

const fake = (caller: string) => {
  // Read through the environment rather than kept here: under `ng test`, the
  // setup file and the specs can load different copies of this module.
  const env = (globalThis as any).lynxTestingEnv as
    | TestingEnvironment
    | undefined;
  const module = env?.backgroundThread.globalThis.NativeModules?.[MODULE] as
    | FakeLiveActivitiesModule
    | undefined;
  if (!env || !module) {
    throw new Error(
      `${caller}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  passTime(module);
  const activity = (id: string): Activity => {
    const found = module.activities.find((each) => each.id === id);
    if (found) return found;
    throw new Error(
      `${caller}() found no live activity with the ID ${JSON.stringify(id)} on the phone. shownLiveActivities() lists those that are.`,
    );
  };
  return { env, module, activity };
};

/**
 * The live activities the person sees, the oldest first: those that go on, and
 * those the app has ended, until the phone takes them off.
 *
 * @example
 * ```ts
 * fireEvent.tap(screen.getByText('Start'));
 * await waitForUpdate();
 * expect(shownLiveActivities()).toMatchObject([
 *   { kind: 'timer', title: 'Pasta', route: '/timers/pasta', isEnded: false },
 * ]);
 * ```
 */
export const shownLiveActivities = (): readonly ShownLiveActivity[] =>
  fake('shownLiveActivities').module.activities.map(
    ({ id, kind, route, isEnded, content: { endsAt, ...content } }) => ({
      id,
      kind,
      ...(route !== undefined && { route }),
      ...content,
      ...(endsAt !== undefined && { endsAt: new Date(endsAt) }),
      isEnded,
    }),
  );

/**
 * Takes one off the phone, and tells the app when it was still going on.
 */
const takeOff = (
  caller: string,
  id: string,
  reason: LiveActivityGone['reason'],
): void => {
  const { env, module, activity } = fake(caller);
  const taken = activity(id);
  module.activities = module.activities.filter((each) => each !== taken);
  if (taken.isEnded) return;
  module.gone = [...module.gone, goneWith(reason)(taken)];
  // A global event arrives on the background thread, so it's sent from there,
  // and specs go on on the main thread.
  env.switchToBackgroundThread();
  try {
    env.backgroundThread.globalThis.lynx
      ?.getJSModule?.('GlobalEventEmitter')
      ?.emit(EVENT);
  } finally {
    env.switchToMainThread();
  }
};

/**
 * Dismisses the live activity `id`, as the person does with a swipe: the app's
 * `onGone()` hears of it, and `update()` answers `false` from then on. For one
 * that has ended the app hears nothing.
 *
 * @example
 * ```ts
 * dismissLiveActivity(shownLiveActivities()[0]!.id);
 * await waitForUpdate();
 * expect(screen.getByText('Show it again')).toBeInTheDocument();
 * ```
 */
export const dismissLiveActivity = (id: string): void =>
  takeOff('dismissLiveActivity', id, 'dismissed');

/**
 * Ends the live activity `id` as the phone does once it has shown it for as
 * long as it may: the app's `onGone()` hears that it `ended`. With fake timers,
 * one that has been there for eight hours goes by itself, and the app hears of
 * it with its next call.
 */
export const expireLiveActivity = (id: string): void =>
  takeOff('expireLiveActivity', id, 'ended');

/**
 * Taps the live activity `id` while the app is open: the router goes to the
 * `route` it was started with. Without one a tap only brings the app to the
 * front, and nothing happens here.
 */
export const tapLiveActivity = (id: string): void => {
  const { route } = fake('tapLiveActivity').activity(id);
  if (route !== undefined) sendShortcut('tapLiveActivity', { route });
};

/**
 * Sets what `LynxLiveActivities.status()` answers, as when the person turns
 * live activities off in Settings. Unless it's `on`, `start()` rejects too.
 * Each test starts with `{ state: 'on', prominent: true }`.
 */
export const setLiveActivitiesStatus = (status: LiveActivitiesStatus): void => {
  fake('setLiveActivitiesStatus').module.currentStatus = status;
};

/**
 * Has the calls after it fail with `code`, as `LynxLiveActivities` does on a
 * phone that can't, such as `too-many` or `invalid-values`. `undefined` has
 * them work again. A call that can't fail that way still works, such as
 * `update()` with `too-many`.
 *
 * It isn't needed for `background`, which `setAppState('background')` leads to.
 */
export const setLiveActivitiesError = (
  code: LiveActivityErrorCode | undefined,
): void => {
  fake('setLiveActivitiesError').module.error = code;
};
