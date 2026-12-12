import type { LynxMotionPermission } from '@blotch/angular-lynx';

/** What `LynxMotion` calls and hears, named as the shells name them. */
const MODULE = 'AngularLynxMotion';
const EVENT = 'angularLynxMotion';
const PEDOMETER_MODULE = 'AngularLynxPedometer';
const STEPS_EVENT = 'angularLynxSteps';

type Sensor = 'acceleration' | 'rotation' | 'orientation' | 'heading' | 'shake';

/**
 * One watch's gate, or a shake handler's, as the shells' `MotionGates` keep
 * it: a watch gets a sample once its own interval has passed since the last
 * it got, and one that comes too soon is held, and sent an interval later
 * unless another comes first.
 */
type Gate = {
  readonly sensor: Sensor;
  /** Milliseconds between samples; 0 for a shake handler. */
  readonly interval: number;
  /** The time of the last sample sent. */
  last?: number;
  /** The latest sample held back as too soon, its time first. */
  held?: readonly number[];
  timer?: ReturnType<typeof setTimeout>;
};

type FakeMotionModule = {
  /** Each watch's gate and each shake handler's, by the id the app gave. */
  readonly gates: Map<number, Gate>;
  /**
   * The time of the latest sample sent, so a sample without a timestamp
   * comes after it. A spec's own timestamp can go back; this doesn't.
   */
  last: number;
  addWatch(id: number, sensor: Sensor, interval: number): void;
  removeWatch(id: number): void;
  availability(done: (result: Record<string, boolean>) => void): void;
};

type BackgroundGlobals = {
  NativeModules?: Record<string, unknown>;
  lynx?: {
    getJSModule?(
      name: string,
    ): { emit(name: string, params: unknown[]): void } | undefined;
  };
};

/** The part of `@lynx-js/testing-environment`'s environment this uses. */
type TestingEnvironment = {
  readonly backgroundThread: { readonly globalThis: BackgroundGlobals };
  switchToBackgroundThread(): void;
  switchToMainThread(): void;
};

/** A vector along the phone's axes, as {@link emitMotion} takes it. */
export type MotionVector = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

/** What {@link emitMotion} sends: any of the sensors, sampled at once. */
export type EmittedMotion = {
  /** The acceleration with gravity, in m/s² (face up at rest: z 9.81). */
  readonly acceleration?: MotionVector;
  /** How fast the phone turns around each axis, in radians a second. */
  readonly rotation?: MotionVector;
  /** Which way it faces, as `DeviceOrientationEvent`'s angles in degrees. */
  readonly orientation?: {
    readonly alpha: number;
    readonly beta: number;
    readonly gamma: number;
  };
  /**
   * When it was measured, in milliseconds since the epoch. A second after
   * the last sample unless it's given (or `Date.now()`, if that's later), so
   * a watch whose `interval` is a second or less takes it at once. As on a
   * phone, a watch holds a sample stamped sooner than its interval after the
   * last it got, less a quarter of the interval (4 ms at most) for jitter,
   * and gets it `interval` milliseconds later, by the timers,
   * unless another sample comes first: give a slower watch timestamps at
   * least its interval apart, or advance the timers.
   */
  readonly timestamp?: number;
};

/** What {@link setHeading} takes besides a magnetic heading alone. */
export type EmittedHeading = {
  readonly magneticHeading: number;
  readonly trueHeading?: number | null;
  readonly accuracy?: number | null;
  readonly timestamp?: number;
};

/** What {@link setMotionPermission} takes: `LynxMotion.permission()`'s values. */
export type FakeMotionPermission = LynxMotionPermission;

/** What {@link takeSteps} takes besides the count. */
export type TakeStepsOptions = {
  /**
   * When the person took them, in milliseconds since the epoch, which
   * `stepsBetween()` counts by. `Date.now()` unless it's given.
   */
  readonly timestamp?: number;
};

type Done = (answer?: object) => void;

/**
 * The fake step counter: the permission, each `steps()` subscription's
 * start and count by its id, and every step taken, for `stepsBetween()`.
 */
type FakePedometerModule = {
  permissionState: FakeMotionPermission;
  readonly counting: Map<number, { readonly since: number; steps: number }>;
  readonly taken: { readonly timestamp: number; readonly steps: number }[];
  permission(done: Done): void;
  requestPermission(done: Done): void;
  availability(done: Done): void;
  startSteps(id: number, done: Done): void;
  stopSteps(id: number): void;
  stepsBetween(start: number, end: number, done: Done): void;
};

const failure = (error: string, message: string) => ({ error, message });

/**
 * The step counter's module, as the apps `ng build --platform` makes with
 * angular.json's `permissions.motion` have, on a phone with a step counter
 * that keeps a history, as iOS does. Asked, the person allows it, unless
 * {@link setMotionPermission} says otherwise.
 */
const pedometerModule = (): FakePedometerModule => {
  const module: FakePedometerModule = {
    permissionState: 'undetermined',
    counting: new Map(),
    taken: [],
    permission: (done) => done({ permission: module.permissionState }),
    requestPermission: (done) => {
      ask();
      done({ permission: module.permissionState });
    },
    availability: (done) =>
      done({ steps: module.permissionState !== 'unsupported' }),
    startSteps: (id, done) => {
      const refused = ask();
      if (refused) return done(refused);
      const since = Date.now();
      module.counting.set(id, { since, steps: 0 });
      done({ since });
    },
    stopSteps: (id) => void module.counting.delete(id),
    stepsBetween: (start, end, done) => {
      const refused = ask();
      if (refused) return done(refused);
      done({
        steps: module.taken
          .filter(({ timestamp }) => timestamp >= start && timestamp <= end)
          .reduce((sum, { steps }) => sum + steps, 0),
      });
    },
  };
  /**
   * Asks the person, who allows it, if they haven't been asked, and says
   * why counting can't go on, if it can't.
   */
  const ask = (): object | undefined => {
    if (module.permissionState === 'undetermined') {
      module.permissionState = 'granted';
    }
    if (module.permissionState === 'unsupported') {
      return failure('unavailable', "The fake phone doesn't count steps.");
    }
    if (module.permissionState === 'denied') {
      return failure(
        'permission-denied',
        "The person didn't allow the app to count their steps.",
      );
    }
    return undefined;
  };
  return module;
};

/**
 * Gives the environment's background thread an `AngularLynxMotion` module,
 * as the apps `ng build --platform` makes with angular.json's `motion` have:
 * a phone with every sensor, which samples only what {@link emitMotion},
 * {@link setHeading} and {@link shakeDevice} send, and only while the app
 * watches the sensor, as a phone sends nothing for a sensor nobody watches.
 * Like the shells, it spaces each watch's samples by the watch's own
 * interval, and tags each sample with the watch it's for. It also gives it
 * the step counter's `AngularLynxPedometer`, which {@link takeSteps} and
 * {@link setMotionPermission} steer.
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test.
 */
export const installMotionModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const gates = new Map<number, Gate>();
  const module: FakeMotionModule = {
    gates,
    last: -Infinity,
    addWatch: (id, sensor, interval) =>
      void gates.set(id, {
        sensor,
        interval: sensor === 'shake' ? 0 : interval,
      }),
    removeWatch: (id) => {
      const gate = gates.get(id);
      if (gate) clearTimeout(gate.timer);
      gates.delete(id);
    },
    availability: (done) =>
      done({
        acceleration: true,
        rotation: true,
        orientation: true,
        heading: true,
      }),
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
    [PEDOMETER_MODULE]: pedometerModule(),
  };
};

const environment = (
  caller: string,
): { env: TestingEnvironment; module: FakeMotionModule } => {
  // Read through the environment rather than kept here: under `ng test`, the
  // setup file and the specs can load different copies of this module.
  const env = (globalThis as any).lynxTestingEnv as
    | TestingEnvironment
    | undefined;
  const module = env?.backgroundThread.globalThis.NativeModules?.[MODULE] as
    | FakeMotionModule
    | undefined;
  if (!env || !module) {
    throw new Error(
      `${caller}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return { env, module };
};

/**
 * Whether the app watches a sensor, so it runs.
 */
const running = (module: FakeMotionModule, sensor: Sensor): boolean =>
  [...module.gates.values()].some((gate) => gate.sensor === sensor);

/**
 * Offers a sample, its time first, to each of the sensor's gates, as the
 * shells' `MotionGates` do: it goes into the batch, tagged with the id, for
 * each it's due for, and each other holds it.
 */
const offer = (
  module: FakeMotionModule,
  batch: Record<string, number[]>,
  sensor: Sensor,
  sample: readonly number[],
): void => {
  for (const [id, gate] of module.gates) {
    if (gate.sensor !== sensor) continue;
    const t = sample[0]!;
    if (
      gate.last !== undefined &&
      t - gate.last < gate.interval - Math.min(4, gate.interval / 4)
    ) {
      hold(module, id, gate, sample);
      continue;
    }
    clearTimeout(gate.timer);
    gate.timer = undefined;
    gate.held = undefined;
    gate.last = t;
    (batch[sensor] ??= []).push(id, ...sample);
  }
};

/**
 * Holds a sample that came too soon for a gate, and sends it once an
 * interval has passed with nothing newer, which would have replaced it or
 * taken its place. Its time counts as the gate's last.
 */
const hold = (
  module: FakeMotionModule,
  id: number,
  gate: Gate,
  sample: readonly number[],
): void => {
  gate.held = sample;
  clearTimeout(gate.timer);
  gate.timer = setTimeout(() => {
    gate.timer = undefined;
    // Held still, and the gate still the app's: what clears either, a due
    // sample or the watch stopping, stops the timer too.
    const held = gate.held!;
    gate.held = undefined;
    // The test ended, and the environment's reset installed another module
    // for the next one, which never had this watch.
    const env = (globalThis as any).lynxTestingEnv as
      | TestingEnvironment
      | undefined;
    if (env?.backgroundThread.globalThis.NativeModules?.[MODULE] !== module) {
      return;
    }
    gate.last = held[0]!;
    send(env, { [gate.sensor]: [id, ...held] });
  }, gate.interval);
};

/**
 * The time of the next sample: as given, or after the last one.
 */
const nextTime = (module: FakeMotionModule, timestamp?: number): number => {
  const t = timestamp ?? Math.max(Date.now(), module.last + 1000);
  // The latest, not the last: after a spec's own timestamp that went back,
  // a sample without one still comes after every sample before it, of any
  // sensor, so a watch never skips it.
  module.last = Math.max(module.last, t);
  return t;
};

/**
 * The step counter's module, as {@link environment} finds the motion one.
 */
const pedometer = (
  caller: string,
): { env: TestingEnvironment; module: FakePedometerModule } => {
  const env = (globalThis as { lynxTestingEnv?: TestingEnvironment })
    .lynxTestingEnv;
  const module = env?.backgroundThread.globalThis.NativeModules?.[
    PEDOMETER_MODULE
  ] as FakePedometerModule | undefined;
  if (!env || !module) {
    throw new Error(
      `${caller}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return { env, module };
};

/**
 * Sends the batch as the shells' global event. It arrives on the background
 * thread, whose listener calls the app's on the main thread through that
 * thread's `lynx`, so it's sent from there. Specs run on the main thread,
 * which comes back afterwards.
 */
const send = (
  env: TestingEnvironment,
  batch: object,
  event: string = EVENT,
): void => {
  // A phone sends nothing when no watch takes anything.
  if (Object.keys(batch).length === 0) return;
  env.switchToBackgroundThread();
  try {
    env.backgroundThread.globalThis.lynx
      ?.getJSModule?.('GlobalEventEmitter')
      ?.emit(event, [batch]);
  } finally {
    env.switchToMainThread();
  }
};

/**
 * The rotation matrix the shells send for an orientation, which `LynxMotion`
 * turns back into the angles: Rz(alpha) · Rx(beta) · Ry(gamma).
 */
const matrix = (alpha: number, beta: number, gamma: number): number[] => {
  const rad = Math.PI / 180;
  const [ca, sa] = [Math.cos(alpha * rad), Math.sin(alpha * rad)];
  const [cb, sb] = [Math.cos(beta * rad), Math.sin(beta * rad)];
  const [cg, sg] = [Math.cos(gamma * rad), Math.sin(gamma * rad)];
  return [
    ca * cg - sa * sb * sg,
    -cb * sa,
    ca * sg + cg * sa * sb,
    cg * sa + ca * sb * sg,
    ca * cb,
    sa * sg - ca * cg * sb,
    -cb * sg,
    sb,
    cb * cg,
  ];
};

/**
 * Sends a sample of the phone's motion sensors, as the shells do, to the
 * `LynxMotion` watches the app has: the subscriptions to its
 * `acceleration()`, `rotation()` and `orientation()`, and the deprecated
 * `watch` callbacks, each as its interval lets it through (see
 * {@link EmittedMotion.timestamp}). A sensor nothing watches isn't running,
 * so its part reaches nobody, as on a phone. It arrives through the
 * background thread: wait for it with `waitForUpdate()`.
 *
 * @example
 * ```ts
 * await render(Level);
 * emitMotion({ orientation: { alpha: 0, beta: 0, gamma: 12 } });
 * await waitForUpdate();
 * expect(screen.getByText('12°')).toBeInTheDocument();
 * ```
 */
export const emitMotion = (motion: EmittedMotion): void => {
  const { env, module } = environment('emitMotion');
  const t = nextTime(module, motion.timestamp);
  const batch: Record<string, number[]> = {};
  if (motion.acceleration) {
    const { x, y, z } = motion.acceleration;
    offer(module, batch, 'acceleration', [t, x, y, z]);
  }
  if (motion.rotation) {
    const { x, y, z } = motion.rotation;
    offer(module, batch, 'rotation', [t, x, y, z]);
  }
  if (motion.orientation) {
    const { alpha, beta, gamma } = motion.orientation;
    offer(module, batch, 'orientation', [t, ...matrix(alpha, beta, gamma)]);
  }
  send(env, batch);
};

/**
 * Sends a compass heading, as the shells do, to the app's
 * `LynxMotion.heading()` subscriptions (and deprecated `watchHeading()`
 * watches), each as its interval lets it through (see
 * {@link EmittedMotion.timestamp}): degrees clockwise from magnetic north,
 * or an object with the true heading and the accuracy too (each `null`
 * unless it's given). Nothing arrives while nothing watches.
 *
 * @example
 * ```ts
 * setHeading(90);
 * await waitForUpdate();
 * expect(screen.getByText('E')).toBeInTheDocument();
 * ```
 */
export const setHeading = (heading: number | EmittedHeading): void => {
  const { env, module } = environment('setHeading');
  if (!running(module, 'heading')) return;
  const {
    magneticHeading,
    trueHeading = null,
    accuracy = null,
    timestamp,
  } = typeof heading === 'number' ? { magneticHeading: heading } : heading;
  const batch: Record<string, number[]> = {};
  offer(module, batch, 'heading', [
    nextTime(module, timestamp),
    magneticHeading,
    trueHeading ?? -1,
    accuracy ?? -1,
  ]);
  send(env, batch);
};

/**
 * Shakes the phone, as the person does, so the app's `LynxMotion.shakes`
 * emits. The shells hear a shake themselves, so it arrives as one
 * event, not as accelerometer samples. Nothing happens while nothing listens.
 *
 * @example
 * ```ts
 * shakeDevice();
 * await waitForUpdate();
 * expect(screen.getByText('Undone')).toBeInTheDocument();
 * ```
 */
export const shakeDevice = (): void => {
  const { env, module } = environment('shakeDevice');
  if (!running(module, 'shake')) return;
  const t = nextTime(module);
  // For each handler listening now, as the shells tag a shake.
  send(env, {
    shake: [...module.gates]
      .filter(([, gate]) => gate.sensor === 'shake')
      .flatMap(([id]) => [id, t]),
  });
};

/**
 * Walks `count` steps (1 unless it's given), as the person does: each of the
 * app's `LynxMotion.steps()` subscriptions that's counting gets its count
 * that much higher, and `stepsBetween()` counts them at `timestamp`. Steps
 * taken while nothing counts still go into the history, as a phone records
 * them, and a subscription doesn't count steps stamped before it began. It arrives through the background thread: wait for it with
 * `waitForUpdate()`.
 *
 * @example
 * ```ts
 * await render(Walk);
 * await waitForUpdate(); // The subscription asks, and starts at 0.
 * takeSteps(12);
 * await waitForUpdate();
 * expect(screen.getByText('12 steps')).toBeInTheDocument();
 * ```
 */
export const takeSteps = (count = 1, options: TakeStepsOptions = {}): void => {
  const { env, module } = pedometer('takeSteps');
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(
      `takeSteps() takes a whole number of steps, not ${count}.`,
    );
  }
  const timestamp = options.timestamp ?? Date.now();
  if (!Number.isFinite(timestamp)) {
    throw new RangeError(
      `takeSteps() takes a timestamp in milliseconds since the epoch, not ${timestamp}.`,
    );
  }
  module.taken.push({ timestamp, steps: count });
  if (count === 0) return;
  for (const [id, watch] of module.counting) {
    // Steps from before a subscription began are history it doesn't count,
    // as a phone's count starts when the subscription does.
    if (timestamp < watch.since) continue;
    watch.steps += count;
    send(env, { id, steps: watch.steps, timestamp }, STEPS_EVENT);
  }
};

/**
 * Sets what the fake step counter answers about the person's permission, as
 * `LynxMotion.permission()` reads it: `granted` counts, `denied` has
 * `steps()` error and `stepsBetween()` reject with `permission-denied`, and
 * `unsupported` with `unavailable`, as on a phone without a step counter.
 * `undetermined`, where each test starts, has the next `steps()`,
 * `stepsBetween()` or `requestPermission()` ask and the person allow it.
 *
 * Set it before the component that injects `LynxMotion` renders: the service
 * reads the permission when it's created, and each time the app comes back
 * to the foreground.
 */
export const setMotionPermission = (permission: FakeMotionPermission): void => {
  pedometer('setMotionPermission').module.permissionState = permission;
};
