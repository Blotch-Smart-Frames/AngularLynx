import { Injectable } from '@angular/core';
import type { Observable } from 'rxjs';
import { callOnBackground } from '../background-call';
import { DataChanges } from '../personal-data/data-changes';
import { pageWindow } from '../share/share';

/**
 * The native module of the iOS apps `ng build --platform ios` makes with
 * angular.json's `permissions.health` (`HealthModule.swift` in
 * `packages/native/templates`).
 */
const HEALTH_MODULE = 'AngularLynxHealth';

/**
 * A number the Health app keeps, with the unit {@link LynxHealth.readings}
 * gives it in.
 *
 * These add up, so a reading is the total of its hour or day:
 * - `steps`, and `flightsClimbed`: how many.
 * - `distance`: walked and run, in meters.
 * - `activeEnergy`: burned by moving, in kilocalories.
 * - `exerciseTime` and `standTime`: in minutes, from an Apple Watch.
 * - `water`: drunk, in milliliters.
 * - `timeInDaylight`: in minutes, from an Apple Watch, on iOS 17 and later.
 *
 * These don't, so a reading is the average, with the least and the most:
 * - `heartRate` and `restingHeartRate`: in beats per minute.
 * - `heartRateVariability`: how much the time between beats varies,
 *   in milliseconds, as a standard deviation.
 * - `weight`: in kilograms.
 */
export type HealthMetric =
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
 * What the app can ask to read: a {@link HealthMetric}, `sleep` for
 * {@link LynxHealth.sleep}, `activityRings` for
 * {@link LynxHealth.activityRings}, or `workouts` for
 * {@link LynxHealth.workouts}.
 */
export type HealthData = HealthMetric | 'sleep' | 'activityRings' | 'workouts';

/** The time a read covers. */
export type HealthRange = {
  /** Its start. */
  readonly start: Date;
  /** Its end, which isn't in it. Not before `start`. */
  readonly end: Date;
};

/** What {@link LynxHealth.readings} reads. */
export type HealthQuery = HealthRange & {
  readonly metric: HealthMetric;
  /** How long each reading covers. A `day` by default. */
  readonly every?: 'hour' | 'day';
};

/** A metric over an hour or a day. */
export type HealthReading = {
  /**
   * When the hour or the day starts, on the phone's clock, which can be before
   * the range does.
   */
  readonly start: Date;
  /** When it ends, which can be after the range does. */
  readonly end: Date;
  /**
   * The total of a metric that adds up, such as `steps`, or the average of
   * one that doesn't, such as `heartRate`.
   */
  readonly value: number;
  /** The least of a metric that doesn't add up. */
  readonly min?: number;
  /** The most of a metric that doesn't add up. */
  readonly max?: number;
};

/**
 * What the person was doing for a part of the night:
 * - `inBed`: in bed, asleep or not. It covers the same time as the others, so
 *   leave it out to add up how long they slept.
 * - `awake`: awake, between two parts of sleep.
 * - `core`, `deep` and `rem`: asleep, in that stage. An Apple Watch tells
 *   them apart.
 * - `asleep`: asleep, by something that doesn't.
 */
export type SleepStageName =
  | 'inBed'
  | 'awake'
  | 'asleep'
  | 'core'
  | 'deep'
  | 'rem';

/** A part of the night, as {@link LynxHealth.sleep} reads it. */
export type SleepStage = {
  readonly start: Date;
  readonly end: Date;
  readonly stage: SleepStageName;
  /**
   * What recorded it, such as the person's Watch or another app. Two of them
   * can cover the same night, so add up the parts of only one. The name can
   * be the person's own, such as "Sam's Apple Watch".
   */
  readonly source?: string;
};

/** How far a ring got, and what the person set as its goal. */
export type ActivityRing = {
  readonly value: number;
  /** What closes the ring. 0 when the person has set none. */
  readonly goal: number;
};

/** The Activity rings of a day, as {@link LynxHealth.activityRings} reads them. */
export type ActivityRings = {
  /** The start of the day, on the phone's clock. */
  readonly date: Date;
  /**
   * The Move ring: in kilocalories, or in minutes for someone whose Watch
   * counts it that way, as a child's does.
   */
  readonly move: ActivityRing & {
    readonly unit: 'kilocalories' | 'minutes';
  };
  /** The Exercise ring, in minutes. */
  readonly exercise: ActivityRing;
  /** The Stand ring, in hours with a minute stood in them. */
  readonly stand: ActivityRing;
};

/** A workout, as {@link LynxHealth.workouts} reads it. */
export type Workout = {
  readonly start: Date;
  readonly end: Date;
  /**
   * What they did, as HealthKit names it, such as `running`, `cycling`,
   * `yoga` or `traditionalStrengthTraining`, and `other` for what it has no
   * name for.
   */
  readonly activity: string;
  /** How long they worked out, in seconds, without the pauses. */
  readonly duration: number;
  /** The energy they burned by moving, in kilocalories, if it was recorded. */
  readonly energy?: number;
  /** How far they went, in meters, if it was recorded. */
  readonly distance?: number;
  /**
   * What recorded it, such as the person's Watch or another app. The name can
   * be the person's own, such as "Sam's Apple Watch".
   */
  readonly source?: string;
};

/**
 * Whether the person has been asked about some data:
 * - `undetermined`: iOS would still ask about some of it.
 * - `asked`: they've answered about all of it. iOS doesn't say how: what
 *   they refused reads as data they don't have.
 * - `unsupported`: the host has no Health data to read: Android, Lynx
 *   Explorer, the web preview, a device without the Health app, or an iOS app
 *   without angular.json's `permissions.health`.
 */
export type HealthPermission = 'undetermined' | 'asked' | 'unsupported';

/**
 * Why a {@link LynxHealth} call failed:
 * - `unavailable`: the host has no Health data, as for the `unsupported`
 *   {@link HealthPermission}.
 * - `locked`: the phone is locked, and iOS encrypts the data until the
 *   person unlocks it. Read again then.
 * - `permission-denied`: the person closed iOS's sheet without choosing. A
 *   read they refused doesn't fail: it finds nothing.
 * - `failed`: anything else. The message says why.
 */
export type HealthErrorCode =
  | 'unavailable'
  | 'locked'
  | 'permission-denied'
  | 'failed';

/** The error {@link LynxHealth}'s calls reject with. */
export class HealthError extends Error {
  constructor(
    readonly code: HealthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'HealthError';
  }
}

/** What the native module answers with. */
type Answer = {
  readonly permission?: unknown;
  readonly readings?: unknown;
  readonly stages?: unknown;
  readonly rings?: unknown;
  readonly workouts?: unknown;
  readonly error?: string;
  readonly message?: string;
};

/** A value with fields to check, as the native module sends each item. */
type Fields = Readonly<Record<string, unknown>>;

const METRICS: ReadonlySet<string> = new Set<HealthMetric>([
  'steps',
  'distance',
  'flightsClimbed',
  'activeEnergy',
  'exerciseTime',
  'standTime',
  'water',
  'timeInDaylight',
  'heartRate',
  'restingHeartRate',
  'heartRateVariability',
  'weight',
]);

const STAGES: ReadonlySet<unknown> = new Set<SleepStageName>([
  'inBed',
  'awake',
  'asleep',
  'core',
  'deep',
  'rem',
]);

/** The {@link HealthData} that isn't a metric. */
const RECORDS: ReadonlySet<string> = new Set<HealthData>([
  'sleep',
  'activityRings',
  'workouts',
]);

const CODES: ReadonlySet<string> = new Set<HealthErrorCode>([
  'unavailable',
  'locked',
  'permission-denied',
  'failed',
]);

const MESSAGES: Record<HealthErrorCode, string> = {
  unavailable:
    "This host has no Health data to read. Only the iOS apps `ng build --platform ios` makes with angular.json's `permissions.health` can, on a device with the Health app.",
  locked: 'The phone is locked, and iOS encrypts Health data until it is not.',
  'permission-denied': "The person closed iOS's Health sheet without choosing.",
  failed: "The Health data couldn't be read.",
};

/** What {@link callModule} resolves with where the host has no module. */
const NO_MODULE = Symbol('no health module');

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * The items of an answer's array that `from` can read, without the others.
 */
const readAll = <T>(
  items: unknown,
  from: (item: Fields) => T | undefined,
): readonly T[] =>
  Array.isArray(items)
    ? (items as Fields[]).map(from).filter((item) => item !== undefined)
    : [];

/**
 * A reading the shell sent, or undefined for one without a time or a value.
 */
const readingFromNative = ({
  start,
  end,
  value,
  min,
  max,
}: Fields): HealthReading | undefined =>
  isNumber(start) && isNumber(end) && isNumber(value)
    ? {
        start: new Date(start),
        end: new Date(end),
        value,
        ...(isNumber(min) && { min }),
        ...(isNumber(max) && { max }),
      }
    : undefined;

/**
 * A part of the night the shell sent, or undefined for one of a stage that a
 * later iOS added, which the app couldn't know.
 */
const stageFromNative = ({
  start,
  end,
  stage,
  source,
}: Fields): SleepStage | undefined =>
  isNumber(start) && isNumber(end) && STAGES.has(stage)
    ? {
        start: new Date(start),
        end: new Date(end),
        stage: stage as SleepStageName,
        ...(typeof source === 'string' && source !== '' && { source }),
      }
    : undefined;

/**
 * A ring the shell sent, empty for one it left out.
 */
const ringFromNative = (ring: unknown): ActivityRing => {
  const { value, goal } = (ring ?? {}) as Fields;
  return {
    value: isNumber(value) ? value : 0,
    goal: isNumber(goal) ? goal : 0,
  };
};

/**
 * A day's rings, or undefined for one without a date.
 */
const ringsFromNative = ({
  date,
  move,
  exercise,
  stand,
}: Fields): ActivityRings | undefined =>
  isNumber(date)
    ? {
        date: new Date(date),
        move: {
          ...ringFromNative(move),
          unit:
            (move as Fields | undefined)?.['unit'] === 'minutes'
              ? 'minutes'
              : 'kilocalories',
        },
        exercise: ringFromNative(exercise),
        stand: ringFromNative(stand),
      }
    : undefined;

/**
 * A workout the shell sent, or undefined for one without a time.
 */
const workoutFromNative = ({
  start,
  end,
  activity,
  duration,
  energy,
  distance,
  source,
}: Fields): Workout | undefined =>
  isNumber(start) && isNumber(end)
    ? {
        start: new Date(start),
        end: new Date(end),
        activity: typeof activity === 'string' ? activity : 'other',
        duration: isNumber(duration) ? duration : (end - start) / 1000,
        ...(isNumber(energy) && { energy }),
        ...(isNumber(distance) && { distance }),
        ...(typeof source === 'string' && source !== '' && { source }),
      }
    : undefined;

/**
 * The range as the shell takes it, in milliseconds. Throws for one that
 * isn't a range, before anything is asked.
 */
const toNative = (range: HealthRange): { start: number; end: number } => {
  for (const [name, date] of [
    ['start', range.start],
    ['end', range.end],
  ] as const) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
      throw new TypeError(`A range's ${name} must be a valid Date.`);
    }
  }
  const [start, end] = [range.start.getTime(), range.end.getTime()];
  if (end < start) throw new TypeError("A range can't end before it starts.");
  return { start, end };
};

/**
 * Throws for a name that isn't one of {@link HealthData}'s, before anything
 * is asked: the shell would leave it out of the sheet without a word.
 */
const validateData = (data: readonly HealthData[]): void => {
  if (data.length === 0) throw new TypeError('Name some Health data to read.');
  for (const name of data) {
    if (!RECORDS.has(name) && !METRICS.has(name)) {
      throw new TypeError(`"${name}" isn't Health data LynxHealth reads.`);
    }
  }
};

/**
 * Calls the shell's module, and resolves with {@link NO_MODULE} when there's
 * none (Android, Lynx Explorer, the web preview, or an app built without
 * `permissions.health`). Rejects with a {@link HealthError} for an answer
 * with an error.
 */
const callModule = async (
  method: string,
  options: object,
): Promise<Answer | typeof NO_MODULE> => {
  if (pageWindow()) return NO_MODULE;
  let answer: Answer | undefined;
  try {
    // callNativeModuleAsync keeps the module's callback on the background
    // thread, where NativeModules lives, so nothing stays registered once
    // it answers.
    answer = (await callOnBackground(
      'callNativeModuleAsync',
      HEALTH_MODULE,
      method,
      [options],
    )) as Answer | undefined;
  } catch {
    return NO_MODULE;
  }
  if (answer?.error !== undefined) {
    const code = (
      CODES.has(answer.error) ? answer.error : 'failed'
    ) as HealthErrorCode;
    throw new HealthError(code, answer.message ?? MESSAGES[code]);
  }
  return answer ?? {};
};

/**
 * As {@link callModule}, for a method that needs the module.
 */
const read = async (method: string, options: object): Promise<Answer> => {
  const answer = await callModule(method, options);
  if (answer === NO_MODULE) {
    throw new HealthError('unavailable', MESSAGES.unavailable);
  }
  return answer;
};

/**
 * Calls the module for a method that answers with the permission.
 */
const readPermission = async (
  method: string,
  data: readonly HealthData[],
): Promise<HealthPermission> => {
  validateData(data);
  const answer = await callModule(method, { data: [...data] });
  if (answer === NO_MODULE || answer.permission === 'unsupported') {
    return 'unsupported';
  }
  return answer.permission === 'asked' ? 'asked' : 'undetermined';
};

/**
 * Reads what the person's Health app keeps, on iOS, with their permission:
 * their steps and heart rate by the hour or the day, the parts of their
 * night, their Activity rings and their workouts. It only reads: it can't add
 * anything.
 *
 * iOS asks about each kind of data by itself, in one sheet with a switch for
 * each. Name them all in {@link requestPermission} to have them asked
 * together; each read asks about its own if nothing has.
 *
 * iOS never says that the person refused. What they refused reads as data
 * they don't have, so show the same for both: "No steps to show", not "You
 * haven't allowed this".
 *
 * It needs angular.json's `permissions.health`, with the reason iOS shows in
 * the sheet. It turns on the HealthKit capability, so the developer team that
 * signs the app needs it too. Everywhere else {@link permission} resolves
 * `unsupported` and the reads reject with `unavailable`. The testing
 * library's `setHealthReadings()`, `setSleepStages()`, `setActivityRings()`,
 * `setWorkouts()`, `setHealthPermission()` and `setHealthLocked()` steer it in
 * specs.
 *
 * App Review has rules for this data: say in the app and its privacy policy
 * what it's used for, and don't use it for advertising or sell it.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "permissions": { "health": "Shows your steps and your sleep" }
 * ```
 *
 * ```typescript
 * // Injected in a field: a method has no injection context.
 * readonly #health = inject(LynxHealth);
 *
 * async load() {
 *   await this.#health.requestPermission(['steps', 'sleep']);
 *   const start = new Date();
 *   start.setHours(0, 0, 0, 0);
 *   const [today] = await this.#health.readings({
 *     metric: 'steps',
 *     start,
 *     end: new Date(),
 *   });
 *   this.steps.set(today?.value);
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxHealth {
  readonly #changes = new DataChanges(HEALTH_MODULE);

  /**
   * Whether the person has been asked about all of `data`, without asking.
   * iOS doesn't say what they answered.
   */
  async permission(data: readonly HealthData[]): Promise<HealthPermission> {
    return readPermission('permission', data);
  }

  /**
   * Shows iOS's sheet for those of `data` the person hasn't answered about,
   * and resolves once it closes, with `asked`. It resolves at once when
   * they've answered about them all, and `unsupported` where the host has no
   * Health data. iOS doesn't say what they answered.
   *
   * Rejects with a {@link HealthError}: `permission-denied` when the person
   * closed the sheet without choosing.
   */
  async requestPermission(
    data: readonly HealthData[],
  ): Promise<HealthPermission> {
    return readPermission('requestPermission', data);
  }

  /**
   * Reads a metric for each hour or day of a range, in order. One without
   * data is left out, which is also what a metric the person refused looks
   * like. The first and the last count only what was recorded in the range,
   * though their `start` and `end` are the whole hour's or day's. What an
   * iPhone and a Watch both recorded counts once, as in the Health app.
   *
   * Asks about the metric first if the person hasn't been. Rejects with a
   * {@link HealthError}, such as `locked` while the phone is.
   */
  async readings(query: HealthQuery): Promise<readonly HealthReading[]> {
    const { metric, every = 'day' } = query;
    const range = toNative(query);
    if (!METRICS.has(metric)) {
      throw new TypeError(`"${metric}" isn't a metric LynxHealth reads.`);
    }
    const answer = await read('readings', { metric, every, ...range });
    return readAll(answer.readings, readingFromNative);
  }

  /**
   * Reads the parts of the person's nights that overlap a range, by when they
   * start. Read from one midday to the next for a whole night. More than one
   * thing can record a night: see {@link SleepStage.source}.
   *
   * Asks about their sleep first if they haven't been. Rejects with a
   * {@link HealthError}, as {@link readings} does.
   */
  async sleep(range: HealthRange): Promise<readonly SleepStage[]> {
    const answer = await read('sleep', toNative(range));
    return readAll(answer.stages, stageFromNative);
  }

  /**
   * Reads the person's Activity rings for each day of a range that has some,
   * in order. Someone without an Apple Watch has at most the Move ring.
   *
   * Asks about the rings first if they haven't been. Rejects with a
   * {@link HealthError}, as {@link readings} does.
   */
  async activityRings(range: HealthRange): Promise<readonly ActivityRings[]> {
    const answer = await read('activityRings', toNative(range));
    return [...readAll(answer.rings, ringsFromNative)].sort(
      (a, b) => a.date.getTime() - b.date.getTime(),
    );
  }

  /**
   * Reads the person's workouts that overlap a range, by when they start.
   *
   * Asks about their workouts first if they haven't been. Rejects with a
   * {@link HealthError}, as {@link readings} does.
   */
  async workouts(range: HealthRange): Promise<readonly Workout[]> {
    const answer = await read('workouts', toNative(range));
    return readAll(answer.workouts, workoutFromNative);
  }

  /**
   * Emits after a change to any of `data`, once for several close together,
   * so the app can read again. It doesn't say what changed. Today's rings are
   * the only ones it watches.
   *
   * Subscribing never asks: it starts to emit once the person has been asked
   * about all of `data`. iOS doesn't run the app in the background for this,
   * so read again as the app comes back too. It never errors, and completes
   * when the app is destroyed: subscribe with `takeUntilDestroyed()`.
   */
  changes(data: readonly HealthData[]): Observable<void> {
    validateData(data);
    return this.#changes.watch({ data: [...data] });
  }
}
