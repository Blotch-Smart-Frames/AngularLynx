import { fakeWatches, type FakeWatches, tellWatches } from './data-watches.js';

/** What `LynxHealth` calls, named as the shell names its module. */
const MODULE = 'AngularLynxHealth';

/** A number the Health app keeps, as `LynxHealth.readings()` names it. */
export type FakeHealthMetric =
  | 'steps'
  | 'distance'
  | 'flightsClimbed'
  | 'activeEnergy'
  | 'exerciseTime'
  | 'standTime'
  | 'water'
  | 'timeInDaylight'
  | 'heartRate'
  | 'restingHeartRate'
  | 'heartRateVariability'
  | 'weight';

/**
 * Whether the person has been asked, as `LynxHealth.permission()` resolves.
 */
export type FakeHealthPermission = 'undetermined' | 'asked' | 'unsupported';

/** An hour's or a day's reading, for {@link setHealthReadings}. */
export type FakeHealthReading = {
  readonly start: Date;
  readonly end: Date;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
};

/** A part of the night, for {@link setSleepStages}. */
export type FakeSleepStage = {
  readonly start: Date;
  readonly end: Date;
  readonly stage: 'inBed' | 'awake' | 'asleep' | 'core' | 'deep' | 'rem';
  readonly source?: string;
};

/** How far a ring got, and its goal. */
type FakeRing = { readonly value: number; readonly goal: number };

/** A day's Activity rings, for {@link setActivityRings}. */
export type FakeActivityRings = {
  readonly date: Date;
  readonly move: FakeRing & { readonly unit?: 'kilocalories' | 'minutes' };
  readonly exercise?: FakeRing;
  readonly stand?: FakeRing;
};

/** A workout, for {@link setWorkouts}. */
export type FakeWorkout = {
  readonly start: Date;
  readonly end: Date;
  /** What they did, such as `running`. */
  readonly activity: string;
  /** In seconds. From its start to its end unless it says. */
  readonly duration?: number;
  readonly energy?: number;
  readonly distance?: number;
  readonly source?: string;
};

type Done = (answer: Record<string, unknown>) => void;

type Range = { readonly start: number; readonly end: number };

type DataOptions = { readonly data: readonly string[] };

type FakeHealthModule = FakeWatches<DataOptions> & {
  /** What the spec set, for all the data. */
  access: FakeHealthPermission;
  /** The data the app has asked about, or read, since. */
  readonly asked: Set<string>;
  /** Whether the phone is locked, so nothing can be read. */
  locked: boolean;
  /** The readings of each metric. */
  readonly readingsOf: Map<string, readonly FakeHealthReading[]>;
  /** The parts of the person's nights. */
  stages: readonly FakeSleepStage[];
  /** The person's rings. */
  rings: readonly FakeActivityRings[];
  /** The person's workouts. */
  workoutList: readonly FakeWorkout[];
  permission(options: DataOptions, done: Done): void;
  requestPermission(options: DataOptions, done: Done): void;
  readings(options: Range & { readonly metric: string }, done: Done): void;
  sleep(range: Range, done: Done): void;
  activityRings(range: Range, done: Done): void;
  workouts(range: Range, done: Done): void;
};

/**
 * The permission for all of `data`, which iOS keeps for each kind by itself:
 * `asked` once the person has been asked about every one of them.
 */
const permissionFor = (
  { access, asked }: FakeHealthModule,
  data: readonly string[],
): FakeHealthPermission =>
  access === 'undetermined' && data.every((name) => asked.has(name))
    ? 'asked'
    : access;

/**
 * Answers `done` with why `data` can't be read, or returns true when it can.
 * The person answers an app that asks, as the fake's sheet does.
 */
const readable = (
  module: FakeHealthModule,
  data: string,
  done: Done,
): boolean => {
  if (module.access === 'unsupported') {
    done({
      error: 'unavailable',
      message:
        "The fake Health data is set to 'unsupported', as on Android or in an app without permissions.health.",
    });
    return false;
  }
  module.asked.add(data);
  if (module.locked) {
    done({ error: 'locked', message: 'The fake phone is locked.' });
    return false;
  }
  return true;
};

/**
 * Those of `items` that overlap `range`, by when they start, with their
 * times in milliseconds, as the shell sends them.
 */
const within = <T extends { readonly start: Date; readonly end: Date }>(
  items: readonly T[],
  range: Range,
) =>
  items
    .map((item) => ({
      ...item,
      start: item.start.getTime(),
      end: item.end.getTime(),
    }))
    .filter(({ start, end }) => end > range.start && start < range.end)
    .sort((a, b) => a.start - b.start);

/**
 * Tells the app that the data of one kind changed. As HealthKit does, it
 * leaves out a watch until the person has been asked about all it watches.
 */
const tell = (module: FakeHealthModule, changed: string): void =>
  tellWatches(
    MODULE,
    module,
    ({ data }) =>
      data.includes(changed) && permissionFor(module, data) === 'asked',
  );

/**
 * Gives the environment's background thread an `AngularLynxHealth` module, as
 * the iOS apps `ng build --platform ios` makes with angular.json's
 * `permissions.health` have. `LynxHealth` reaches it through the background
 * thread, as it reaches the shell's module, so specs see the runtime's own
 * behavior.
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test, so each test
 * starts with no Health data and nobody asked.
 */
export const installHealthModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakeHealthModule = {
    ...fakeWatches<DataOptions>(),
    access: 'undetermined',
    asked: new Set(),
    locked: false,
    readingsOf: new Map(),
    stages: [],
    rings: [],
    workoutList: [],
    permission({ data }, done) {
      done({ permission: permissionFor(this, data) });
    },
    requestPermission({ data }, done) {
      for (const name of data) this.asked.add(name);
      done({ permission: permissionFor(this, data) });
    },
    readings(options, done) {
      if (!readable(this, options.metric, done)) return;
      const readings = this.readingsOf.get(options.metric) ?? [];
      done({ readings: within(readings, options) });
    },
    sleep(range, done) {
      if (!readable(this, 'sleep', done)) return;
      done({ stages: within(this.stages, range) });
    },
    activityRings(range, done) {
      if (!readable(this, 'activityRings', done)) return;
      // An empty range has no day in it, even one inside a day.
      if (range.start === range.end) {
        done({ rings: [] });
        return;
      }
      // A day of rings is in a range that covers any part of the day.
      const days = this.rings.map((rings) => {
        const start = new Date(rings.date);
        start.setHours(0, 0, 0, 0);
        const end = new Date(start);
        end.setHours(24);
        return { ...rings, start, end };
      });
      done({
        rings: within(days, range).map((rings) => ({
          ...rings,
          date: rings.start,
        })),
      });
    },
    workouts(range, done) {
      if (!readable(this, 'workouts', done)) return;
      done({ workouts: within(this.workoutList, range) });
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
const fakeModule = (name: string): FakeHealthModule => {
  const module = (globalThis as any).lynxTestingEnv?.backgroundThread.globalThis
    .NativeModules?.[MODULE] as FakeHealthModule | undefined;
  if (!module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return module;
};

/**
 * Sets whether the person has been asked about their Health data, all of it,
 * for `LynxHealth.permission()`. Each test starts `undetermined`, and each
 * kind of data becomes `asked` once the app asks about it or reads it, as on
 * iOS. `unsupported` is a host without Health data, such as Android: the
 * reads reject with `unavailable`.
 *
 * There's no `denied`, as iOS never says so: someone who refused looks like
 * someone without the data, which is how each test starts.
 *
 * @example
 * ```ts
 * setHealthPermission('unsupported');
 * await render(Today);
 *
 * expect(screen.queryByText('Connect Health')).toBeNull();
 * ```
 */
export const setHealthPermission = (permission: FakeHealthPermission): void => {
  const module = fakeModule('setHealthPermission');
  module.access = permission;
  module.asked.clear();
};

/**
 * Locks the phone, or unlocks it, for `LynxHealth`'s reads, which reject with
 * `locked` meanwhile. Each test starts unlocked.
 *
 * @example
 * ```ts
 * setHealthLocked(true);
 * await render(Today);
 *
 * expect(screen.getByText('Unlock your phone')).toBeInTheDocument();
 * ```
 */
export const setHealthLocked = (locked: boolean): void => {
  fakeModule('setHealthLocked').locked = locked;
};

/**
 * Gives the person's Health app `readings` of `metric`, in place of the ones
 * it had, for `LynxHealth.readings()`. Give one for each hour or day the app
 * reads: they're read as they are, whatever its `every` asks for.
 *
 * @example
 * ```ts
 * setHealthReadings('steps', [
 *   { start: new Date(2026, 11, 24), end: new Date(2026, 11, 25), value: 8214 },
 * ]);
 * await render(Today);
 * await waitForUpdate();
 *
 * expect(screen.getByText('8214 steps')).toBeInTheDocument();
 * ```
 */
export const setHealthReadings = (
  metric: FakeHealthMetric,
  readings: readonly FakeHealthReading[],
): void => {
  const module = fakeModule('setHealthReadings');
  module.readingsOf.set(metric, [...readings]);
  tell(module, metric);
};

/**
 * Gives the person's Health app the parts of their nights, in place of the
 * ones it had, for `LynxHealth.sleep()`.
 *
 * @example
 * ```ts
 * setSleepStages([
 *   {
 *     start: new Date(2026, 11, 23, 23),
 *     end: new Date(2026, 11, 24, 1),
 *     stage: 'deep',
 *   },
 * ]);
 * ```
 */
export const setSleepStages = (stages: readonly FakeSleepStage[]): void => {
  const module = fakeModule('setSleepStages');
  module.stages = [...stages];
  tell(module, 'sleep');
};

/**
 * Gives the person's Health app a day of Activity rings for each of `rings`,
 * in place of the ones it had, for `LynxHealth.activityRings()`. A ring left
 * out is empty, as it is for someone without an Apple Watch.
 *
 * @example
 * ```ts
 * setActivityRings([
 *   { date: new Date(2026, 11, 24), move: { value: 412, goal: 500 } },
 * ]);
 * ```
 */
export const setActivityRings = (rings: readonly FakeActivityRings[]): void => {
  const module = fakeModule('setActivityRings');
  module.rings = [...rings];
  tell(module, 'activityRings');
};

/**
 * Gives the person's Health app these workouts, in place of the ones it had,
 * for `LynxHealth.workouts()`.
 *
 * @example
 * ```ts
 * setWorkouts([
 *   {
 *     start: new Date(2026, 11, 24, 8),
 *     end: new Date(2026, 11, 24, 8, 30),
 *     activity: 'running',
 *     distance: 5012,
 *   },
 * ]);
 * ```
 */
export const setWorkouts = (workouts: readonly FakeWorkout[]): void => {
  const module = fakeModule('setWorkouts');
  module.workoutList = [...workouts];
  tell(module, 'workouts');
};
