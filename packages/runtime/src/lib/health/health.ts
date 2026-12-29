import { Injectable } from '@angular/core';
import type { Observable } from 'rxjs';
import { callOnBackground } from '../background-call';
import { DataChanges } from '../personal-data/data-changes';
import { pageWindow } from '../share/share';

/**
 * The native module of the apps `ng build --platform` makes with
 * angular.json's `permissions.health` (`HealthModule.swift` and
 * `HealthModule.kt` in `packages/native/templates`). Android's needs its
 * `data` too.
 */
const HEALTH_MODULE = 'AngularLynxHealth';

/**
 * A number Apple Health or Health Connect keeps, with the unit
 * {@link LynxHealth.readings} gives it in.
 *
 * These add up, so a reading is the total of its hour or day:
 * - `steps`, and `flightsClimbed`: how many.
 * - `distance`: in meters. Walked and run on iOS. Android doesn't tell those
 *   from other ways of moving, so a bike ride counts too.
 * - `activeEnergy`: burned by moving, in kilocalories.
 * - `exerciseTime`: in minutes. The minutes an Apple Watch counts as exercise
 *   on iOS, and how long the person's workouts lasted on Android.
 * - `standTime`: in minutes, from an Apple Watch. iOS only.
 * - `water`: drunk, in milliliters.
 * - `timeInDaylight`: in minutes, from an Apple Watch, on iOS 17 and later.
 *   iOS only.
 *
 * These don't, so a reading is the average, with the least and the most:
 * - `heartRate` and `restingHeartRate`: in beats per minute.
 * - `heartRateVariability`: how much the time between beats varies, in
 *   milliseconds. iOS and Android measure it differently: see
 *   {@link HealthReading.measure}.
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
 * {@link LynxHealth.activityRings}, which only iOS has, or `workouts` for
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
  /**
   * How `heartRateVariability` was measured, and left out for the others:
   * - `sdnn` on iOS: the standard deviation of the times between beats.
   * - `rmssd` on Android: how much each differs from the one before.
   *
   * The same heart gives different numbers for the two, so don't compare
   * them, or judge both by one scale.
   */
  readonly measure?: 'sdnn' | 'rmssd';
};

/**
 * What the person was doing for a part of the night:
 * - `inBed`: in bed, asleep or not. It covers the same time as the others, so
 *   leave it out to add up how long they slept. iOS only.
 * - `awake`: awake, between two parts of sleep, in bed or out of it.
 * - `core`, `deep` and `rem`: asleep, in that stage. A watch tells them
 *   apart. Android calls `core` light sleep.
 * - `asleep`: asleep, by something that doesn't, or for a time it doesn't
 *   know the stage of.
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
   * What recorded it: the person's Watch or an app on iOS, and the app on
   * Android. Two of them can cover the same night, so add up the parts of
   * only one. The name can be the person's own, such as "Sam's Apple Watch".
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
   * `yoga` or `traditionalStrengthTraining`, and `other` for what has no
   * name. What only Android tells has a name of its own: `bootCamp`,
   * `calisthenics`, `exerciseClass`, `guidedBreathing`, `paragliding`,
   * `skiing`, `snowshoeing`, `strengthTraining` and `wheelchair`.
   */
  readonly activity: string;
  /** How long they worked out, in seconds, without the pauses. */
  readonly duration: number;
  /**
   * The energy they burned by moving, in kilocalories, if it was recorded.
   * Android has it only once the person allowed `activeEnergy` too.
   */
  readonly energy?: number;
  /**
   * How far they went, in meters, if it was recorded. Android has it only
   * once the person allowed `distance` too.
   */
  readonly distance?: number;
  /**
   * What recorded it: the person's Watch or an app on iOS, and the app on
   * Android. The name can be the person's own, such as "Sam's Apple Watch".
   */
  readonly source?: string;
};

/**
 * Whether the person has been asked about some data:
 * - `undetermined`: they haven't been asked about some of it.
 * - `asked`: they've answered about all of it. What they refused reads as
 *   data they don't have. iOS doesn't say what that is, and Android does:
 *   see {@link LynxHealth.refused}.
 * - `unsupported`: the host has none of it to read: Lynx Explorer, the web
 *   preview, a device without the Health app or Health Connect, an iPhone
 *   before iOS 17 for `timeInDaylight`, an app without angular.json's
 *   `permissions.health`, or on Android without the data in its `data`. Data
 *   the host doesn't have is left out when it's named with some it does.
 */
export type HealthPermission = 'undetermined' | 'asked' | 'unsupported';

/**
 * Why a {@link LynxHealth} call failed:
 * - `unavailable`: the host has no such data, as for the `unsupported`
 *   {@link HealthPermission}, or on Android the range starts before the app
 *   may read, which {@link HealthError.readableFrom} tells apart.
 * - `locked`: the phone is locked, and iOS encrypts the data until the
 *   person unlocks it. Read again then. iOS only.
 * - `permission-denied`: the person closed iOS's sheet without choosing, or
 *   hasn't been asked and can't be, since the Android app is in the
 *   background. A read they refused doesn't fail: it finds nothing.
 * - `failed`: anything else, such as an Android app that reads in the
 *   background without the permission for it. The message says why.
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
    /**
     * For a range that starts too early on Android: when what the app may read
     * starts, so it can read again from there. Health Connect gives an app
     * nothing older than 30 days before the person first allowed it, unless
     * they allow angular.json's `history` too. A range can start a few minutes
     * before it, for the time they take to answer. Undefined for every other
     * error, and always on iOS, which has no such limit.
     */
    readonly readableFrom?: Date,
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
  readonly refused?: unknown;
  readonly error?: string;
  readonly message?: string;
  readonly readableFrom?: unknown;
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
    "This host has no health data to read. Only the apps `ng build --platform` makes with angular.json's `permissions.health` have some, on a device with the Health app, or on Android with Health Connect and the data in its `data`.",
  locked: 'The phone is locked, and iOS encrypts Health data until it is not.',
  'permission-denied': "The person hasn't chosen whether to allow this.",
  failed: "The health data couldn't be read.",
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
 * A reading of `metric` the shell sent, or undefined for one without a time
 * or a value.
 */
const readingFromNative =
  (metric: HealthMetric) =>
  ({
    start,
    end,
    value,
    min,
    max,
    measure,
  }: Fields): HealthReading | undefined =>
    isNumber(start) && isNumber(end) && isNumber(value)
      ? {
          start: new Date(start),
          end: new Date(end),
          value,
          ...(isNumber(min) && { min }),
          ...(isNumber(max) && { max }),
          // HealthKit has only the one, so the iOS shell doesn't say.
          ...(metric === 'heartRateVariability' && {
            measure: measure === 'rmssd' ? 'rmssd' : 'sdnn',
          }),
        }
      : undefined;

/**
 * A part of the night the shell sent, or undefined for one of a stage that a
 * later iOS added, which the app couldn't know. Android's shell names those
 * of a later Health Connect `asleep` itself.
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
  if (data.length === 0) throw new TypeError('Name some health data to read.');
  for (const name of data) {
    if (!RECORDS.has(name) && !METRICS.has(name)) {
      throw new TypeError(`"${name}" isn't health data LynxHealth reads.`);
    }
  }
};

/**
 * Calls the shell's module, and resolves with {@link NO_MODULE} when there's
 * none (Lynx Explorer, the web preview, or an app built without
 * `permissions.health`), or it has no such method. Rejects with a
 * {@link HealthError} for an answer with an error.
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
    throw new HealthError(
      code,
      answer.message ?? MESSAGES[code],
      isNumber(answer.readableFrom) ? new Date(answer.readableFrom) : undefined,
    );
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
 * Reads the person's health data, with their permission: their steps and
 * heart rate by the hour or the day, the parts of their night, their Activity
 * rings and their workouts. It reads Apple Health on iOS, and Health Connect
 * on Android, where the phone's own steps, Fitbit, Samsung Health and others
 * keep it. It only reads: it can't add anything.
 *
 * The person allows each kind of data by itself, on one screen with a switch
 * for each. Name them all in {@link requestPermission} to have them asked
 * together; each read asks about its own if nothing has.
 *
 * What they refused reads as data they don't have. iOS never says which it
 * is, so show the same for both: "No steps to show", not "You haven't allowed
 * this". Android says, for an app that asks {@link refused}.
 *
 * It needs angular.json's `permissions.health`, with the reason for the
 * person. For Android it needs the `data` the app reads too: Health Connect
 * has a permission for each, and Google Play asks why an app has each one.
 * Without `data`, it's `unsupported` on Android. On iOS it turns on the
 * HealthKit capability, so the developer team that signs the app needs it.
 *
 * On Android, `history` is for data from more than 30 days before the person
 * first allowed the app to read any, and `background` for reading in
 * {@link provideBackgroundRefresh}. Both are permissions of their own, which
 * {@link requestPermission} asks for with the data. iOS needs neither. Without
 * `history`, or when the person refuses it, a read that starts earlier, by more
 * than a few minutes, rejects with `unavailable`, rather than give a part of the
 * range that looks like all of it: {@link HealthError.readableFrom} says from
 * when the app can read. So handle that in an app that reads more than the last
 * 30 days.
 *
 * Android 14 and later have Health Connect built in. On Android 9 to 13 it's
 * an app from Google Play, and this is `unsupported` until the person has it.
 *
 * Android has no Activity rings, `standTime` or `timeInDaylight`. Everywhere
 * the host lacks the data, {@link permission} resolves `unsupported` and the
 * reads reject with `unavailable`. The testing library's
 * `setHealthReadings()`, `setSleepStages()`, `setActivityRings()`,
 * `setWorkouts()`, `setHealthPermission()`, `setHealthRefused()`,
 * `setHealthReadableFrom()` and `setHealthLocked()` steer it in specs.
 *
 * Apple and Google both have rules for this data: say in the app and its
 * privacy policy what it's used for, and don't use it for advertising or sell
 * it.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "permissions": {
 *   "health": {
 *     "reason": "Shows your steps and your sleep",
 *     "data": ["steps", "sleep"]
 *   }
 * }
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
   * Whether the person has been asked about all of `data`, without asking. It
   * doesn't say what they answered: see {@link refused}.
   *
   * On Android, once they've allowed some of it, it's also about the `history`
   * and `background` of angular.json's `permissions.health`: an update that
   * adds one makes it `undetermined` again.
   */
  async permission(data: readonly HealthData[]): Promise<HealthPermission> {
    return readPermission('permission', data);
  }

  /**
   * Shows iOS's sheet, or Health Connect's screen, for those of `data` the
   * person hasn't answered about, and resolves once it closes, with `asked`.
   * It resolves `unsupported` where the host has none of the data.
   *
   * On iOS it resolves at once when they've answered about them all. Android
   * can ask again about what they refused, and does, so call this from a
   * button rather than each time the app starts. After two refusals Health
   * Connect doesn't ask again, and only its settings can allow it.
   *
   * Rejects with a {@link HealthError}: `permission-denied` when the person
   * closed iOS's sheet without choosing. On Android, closing the screen counts
   * as refusing.
   */
  async requestPermission(
    data: readonly HealthData[],
  ): Promise<HealthPermission> {
    return readPermission('requestPermission', data);
  }

  /**
   * Which of `data` the person was asked about and didn't allow, on Android,
   * for an app that would rather say so than show nothing. Resolves with
   * `undefined` where the phone doesn't say: on iOS, which keeps it from the
   * app on purpose, and where the host has no health data. So handle
   * `undefined` as you would without this call.
   */
  async refused(
    data: readonly HealthData[],
  ): Promise<readonly HealthData[] | undefined> {
    validateData(data);
    // The app can change its array before the answer comes.
    const asked = [...data];
    const answer = await callModule('refused', { data: asked });
    if (answer === NO_MODULE) return undefined;
    const refused = answer.refused;
    return Array.isArray(refused)
      ? asked.filter((name) => refused.includes(name))
      : undefined;
  }

  /**
   * Reads a metric for each hour or day of a range, in order. One without
   * data is left out, which is also what a metric the person refused looks
   * like. The first and the last count only what was recorded in the range,
   * though their `start` and `end` are the whole hour's or day's.
   *
   * What a phone and a watch both recorded counts once, as in the Health app.
   * On Android that's so for the metrics of moving, by the order of the apps
   * in Health Connect's settings. Two apps that write the same `water`,
   * `weight` or heart rate there count twice.
   *
   * Asks about the metric first if the person hasn't been. Rejects with a
   * {@link HealthError}, such as `locked` while the phone is, or `unavailable`
   * for a range that starts before Android lets the app read
   * ({@link HealthError.readableFrom}).
   */
  async readings(query: HealthQuery): Promise<readonly HealthReading[]> {
    const { metric, every = 'day' } = query;
    const range = toNative(query);
    if (!METRICS.has(metric)) {
      throw new TypeError(`"${metric}" isn't a metric LynxHealth reads.`);
    }
    const answer = await read('readings', { metric, every, ...range });
    return readAll(answer.readings, readingFromNative(metric));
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
   * in order. Someone without an Apple Watch has at most the Move ring. iOS
   * only: Android has no rings, and rejects with `unavailable`.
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
   * so read again as the app comes back too. Health Connect doesn't tell an
   * app of changes, so on Android this asks it every half a minute while the
   * app is in front, and as it comes back. It never errors, and completes
   * when the app is destroyed: subscribe with `takeUntilDestroyed()`.
   */
  changes(data: readonly HealthData[]): Observable<void> {
    validateData(data);
    return this.#changes.watch({ data: [...data] });
  }
}
