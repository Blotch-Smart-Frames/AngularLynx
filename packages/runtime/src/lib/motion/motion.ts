import {
  DestroyRef,
  ErrorHandler,
  inject,
  Injectable,
  type Injector,
  type Signal,
} from '@angular/core';
import { Observable, type Subscriber } from 'rxjs';
import { callOnBackground } from '../background-call';
import { completeSubscribers } from '../complete-subscribers';
import { LynxNativeModule } from '../native-module/native-module';
import type { PlatformType } from '../system-info/system-info';
import {
  headingFromOrientation,
  orientationFromMatrix,
  ShakeDetector,
} from './motion-math';
import {
  inTestingEnvironment,
  type LynxMotionPermission,
  type LynxStepCount,
  StepCounter,
} from './steps';

/**
 * The native module and global event of the apps `ng build --platform` makes
 * with angular.json's `motion` (`MotionModule.swift` and `MotionModule.kt` in
 * `packages/native/templates`).
 */
const MOTION_MODULE = 'AngularLynxMotion';
const MOTION_EVENT = 'angularLynxMotion';

/** What the shells can sample, as their module's `start` and `stop` name it. */
type Sensor = 'acceleration' | 'rotation' | 'orientation' | 'heading' | 'shake';

/**
 * The acceleration the phone measures, in m/s², along its own axes: x to the
 * right of the screen, y up it, z out of its face. Gravity is included, as
 * in `DeviceMotionEvent.accelerationIncludingGravity`, so a phone lying face
 * up reads about `{ x: 0, y: 0, z: 9.81 }` on every platform.
 */
export type LynxAcceleration = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** When it was measured, in milliseconds since the epoch, as `Date.now()`. */
  readonly timestamp: number;
};

/**
 * How fast the phone turns around each of its axes, in radians per second,
 * counterclockwise as seen from the axis's positive end (the right-hand
 * rule): the gyroscope, without its drift where the platform corrects it.
 */
export type LynxRotationRate = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** When it was measured, in milliseconds since the epoch. */
  readonly timestamp: number;
};

/**
 * Which way the phone faces, as `DeviceOrientationEvent` gives it, in
 * degrees: `beta` is its tilt forward and back (around x, -180 to 180),
 * `gamma` its tilt left and right (around y, -90 to 90), and `alpha` its turn
 * around z (0 to 360).
 *
 * `alpha` counts from wherever the phone faced when the sensors started, not
 * from north, as a non-absolute `DeviceOrientationEvent`'s does: neither
 * shell uses the compass for it, so it doesn't swing near a magnet. Read
 * north from {@link LynxMotion.heading}. The web preview is the
 * exception in a browser that sends only absolute orientation: there,
 * `alpha` counts from north.
 */
export type LynxOrientation = {
  readonly alpha: number;
  readonly beta: number;
  readonly gamma: number;
  /** When it was measured, in milliseconds since the epoch. */
  readonly timestamp: number;
};

/** Where the top of the phone points, from the compass. */
export type LynxHeading = {
  /** Degrees clockwise from magnetic north, 0 to 360. */
  readonly magneticHeading: number;
  /**
   * Degrees clockwise from true north, where the platform knows it: iOS
   * works it out when the app has location access, and gives `null`
   * otherwise. Android always gives `null`, since it needs the phone's
   * location to correct for the magnetic declination.
   */
  readonly trueHeading: number | null;
  /**
   * How far off the heading may be, in degrees, or `null` when the platform
   * doesn't say. A large value means the compass needs calibrating (moving
   * the phone in a figure eight).
   */
  readonly accuracy: number | null;
  /** When it was measured, in milliseconds since the epoch. */
  readonly timestamp: number;
};

/** Which sensors the phone has, as {@link LynxMotion.availability} reports. */
export type LynxMotionAvailability = {
  readonly acceleration: boolean;
  readonly rotation: boolean;
  readonly orientation: boolean;
  readonly heading: boolean;
  /**
   * Whether the phone counts steps, for {@link LynxMotion.steps}: false in
   * an app built without angular.json's `permissions.motion`, on the iOS
   * Simulator and on most Android emulators.
   */
  readonly steps: boolean;
};

/**
 * How a sensor's `Observable` samples: what {@link LynxMotion.acceleration},
 * {@link LynxMotion.rotation}, {@link LynxMotion.orientation} and
 * {@link LynxMotion.heading} take.
 */
export type LynxMotionSampleOptions = {
  /**
   * The time between samples, in milliseconds: 16 (about 60 a second) unless
   * it's given, at least 5, and at most 2,147,483,647 (about 24 days), the
   * longest a timer waits. A target, not a guarantee: a sample up to a
   * quarter of it early (4 ms at most) still counts, for the sensor's jitter,
   * and the shells send samples in batches, so a few can come in a row.
   * Every sample is work for the thread Angular runs on, so ask for no more
   * than the screen needs.
   */
  readonly interval?: number;
};

/**
 * What a `watch` method takes besides the handler.
 *
 * @deprecated Subscribe to the sensor's `Observable` instead
 * ({@link LynxMotion.acceleration} and the others), which takes
 * {@link LynxMotionSampleOptions} and needs no injector: end the
 * subscription with `takeUntilDestroyed()`.
 */
export type LynxMotionOptions = LynxMotionSampleOptions & {
  /**
   * The injector whose destruction stops the watch, when it's called outside
   * an injection context.
   */
  readonly injector?: Injector;
};

/**
 * What `onShake()` takes besides the handler.
 *
 * @deprecated Subscribe to {@link LynxMotion.shakes} instead, which needs no
 * injector: end the subscription with `takeUntilDestroyed()`.
 */
export type LynxShakeOptions = {
  /** The injector whose destruction stops listening, as for a watch. */
  readonly injector?: Injector;
};

/** The default time between samples, about one a frame. */
const DEFAULT_INTERVAL = 16;
/**
 * The shortest time between samples, 200 a second: Android 12 and later
 * limit apps to that without HIGH_SAMPLING_RATE_SENSORS, which the shells
 * don't declare.
 */
const MIN_INTERVAL = 5;
/**
 * The longest time between samples, 2³¹−1 ms (about 24 days): the longest a
 * timer waits. A held sample waits an interval on one, and a browser fires a
 * longer timeout at once, which would wait again, and again. The shells keep
 * to it too.
 */
const MAX_INTERVAL = 2 ** 31 - 1;

/**
 * What the shells' `angularLynxMotion` event carries: for each sensor that
 * sampled since the last event, its samples one after another in a flat
 * array, each starting with the id of the watch it's for (as `addWatch`
 * gave it) and its time in milliseconds since the epoch. A sample two watches
 * take is there once for each. Flat arrays of numbers are the cheapest to
 * copy across the threads.
 *
 * - `acceleration`, `rotation`: `id, t, x, y, z`.
 * - `orientation`: `id, t` and the 9 entries of the rotation matrix
 *   orientationFromMatrix() reads.
 * - `heading`: `id, t, magnetic, true, accuracy`, the last two negative
 *   when unknown.
 * - `shake`: `id, t` for each shake, once for each handler listening when
 *   the shell heard it.
 */
type MotionBatch = Partial<Record<Sensor, readonly number[]>>;

/** The numbers each sample takes in a batch, its id and time included. */
const STRIDES: Record<Sensor, number> = {
  acceleration: 5,
  rotation: 5,
  orientation: 11,
  heading: 5,
  shake: 2,
};

/**
 * The id of the next watch or shake handler, for the whole page rather than
 * each LynxMotion: a component can provide its own, and every one of them
 * talks to the same module and hears the same event.
 */
let nextId = 1;

/**
 * One watch's handler and how often it wants samples: a subscription to a
 * sensor's `Observable`, or a `watch` call.
 */
type Watcher<T> = {
  /** Its id in the shells' module and the samples they tag for it. */
  readonly id: number;
  readonly sensor: keyof Samples;
  readonly interval: number;
  readonly handler: (sample: T) => void;
  /**
   * The web preview's spacing, which the shells do for themselves: when it
   * was last called, by its sample's time on the monotonic clock.
   */
  last: number;
  /**
   * The web preview's latest sample that came too soon, with its time on
   * the monotonic clock, and the timer that hands it over if nothing newer
   * comes within the interval: a browser sends orientation only as it
   * changes, and a phone put down would otherwise leave the watch on the
   * reading before.
   */
  held?: { readonly m: number; readonly make: () => T };
  timer?: ReturnType<typeof setTimeout>;
};

type Samples = {
  acceleration: LynxAcceleration;
  rotation: LynxRotationRate;
  orientation: LynxOrientation;
  heading: LynxHeading;
};

type GlobalEventEmitter = {
  addListener(name: string, listener: (batch?: MotionBatch) => void): unknown;
  removeListener(
    name: string,
    listener: (batch?: MotionBatch) => void,
  ): unknown;
};

/** The part of a browser window the web preview's sensors use. */
type BrowserWindow = {
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
  readonly DeviceMotionEvent?: unknown;
  readonly DeviceOrientationEvent?: unknown;
};

/**
 * The page's window in Lynx for Web, or undefined elsewhere. Web-core runs
 * the main thread in a hidden iframe, and the browser sends the sensors'
 * events to the page around it, as `LynxHaptics` reaches it.
 */
const pageWindow = (): BrowserWindow | undefined => {
  if (
    typeof SystemInfo === 'undefined' ||
    (SystemInfo.platform as PlatformType) !== 'web'
  ) {
    return undefined;
  }
  const self = globalThis as unknown as { parent?: BrowserWindow };
  return self.parent ?? (self as unknown as BrowserWindow);
};

/**
 * The DestroyRef of whatever is being constructed, or null outside an
 * injection context. Angular has no public check for one, and `inject()`
 * throws outside it.
 */
const currentDestroyRef = (): DestroyRef | null => {
  try {
    return inject(DestroyRef);
  } catch {
    return null;
  }
};

/**
 * Whether a watcher's interval lets a sample at `t` through, by the time of
 * the last it got. The shells' `MotionGates` keep the same rule.
 */
const due = <T>(watcher: Watcher<T>, t: number): boolean =>
  // A little early still counts: samples come with jitter, and one a hair
  // short of the interval would otherwise be skipped, halving the rate.
  t - watcher.last >= watcher.interval - Math.min(4, watcher.interval / 4);

/**
 * How much earlier than the interval a held sample's timer may fire and
 * still hand it over, for a timer's own lateness and rounding.
 */
const TIMER_SLACK = 1;

const RADIANS = Math.PI / 180;

/**
 * Milliseconds on a clock that only goes forward, for spacing the web
 * preview's samples. `performance.now()` is on the main thread, where this
 * runs; `Date.now()` stands in where it isn't.
 */
const monotonic = (): number =>
  typeof performance !== 'undefined' ? performance.now() : Date.now();

/**
 * The phone's motion sensors and compass, and its shakes: the accelerometer,
 * the gyroscope, the orientation the two make together, and the heading.
 * Lynx has no `DeviceMotionEvent` or `DeviceOrientationEvent`.
 *
 * - **iOS:** Core Motion's `CMMotionManager`, and `CLLocationManager`'s
 *   heading, which asks for no location permission.
 * - **Android:** `SensorManager`: the accelerometer, the gyroscope, the game
 *   rotation vector and, for the heading, the rotation vector.
 * - **Web preview:** the page's `devicemotion` and `deviceorientation`
 *   events. Safari on iOS sends them only once the page has asked with
 *   `DeviceMotionEvent.requestPermission()` from a tap, and desktop browsers
 *   send none.
 * - **Lynx Explorer:** none of them, as a phone without the sensors.
 *
 * Each sample reaches the thread Angular runs on, so the shells sample at
 * the rate asked for, keep for each watch only the samples its interval
 * lets through, send what they gathered at most once a frame, and hear
 * shakes themselves. The sensors run only while something watches, and stop
 * while the app is in the background.
 *
 * The native module is only in apps whose angular.json build options set
 * `"motion": true`. Without it, those apps never sample anything, and
 * {@link availability} reports no sensors there; the web preview reads the
 * browser's events either way. None of the sensors here needs a
 * permission.
 *
 * {@link steps} and {@link stepsBetween} count the person's steps, with
 * `CMPedometer` on iOS, and on Android the step counter (`TYPE_STEP_COUNTER`)
 * and Health Connect's history. Counting needs the person's permission,
 * Motion & Fitness on iOS and physical activity on Android 10 and later,
 * which the first call asks for ({@link requestPermission} asks at a moment
 * of the app's choosing), and angular.json's `permissions.motion` beside
 * `motion`: the reason iOS shows (`NSMotionUsageDescription`), which also
 * declares Android's `ACTIVITY_RECOGNITION`. Only an app with it has the
 * step counter's module. On Android, {@link stepsBetween} also needs
 * `permissions.stepHistory`, and Health Connect's permission to read steps.
 *
 * Under the testing library, `emitMotion()`, `setHeading()` and
 * `shakeDevice()` send the samples, and `takeSteps()` and
 * `setMotionPermission()` steer the step counter.
 *
 * @usageNotes
 * ```typescript
 * import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
 * import { map } from 'rxjs';
 *
 * export class Level {
 *   readonly #motion = inject(LynxMotion);
 *   // Subscribed while the component is there, and unsubscribed with it:
 *   // the sensor stops then unless something else still needs it.
 *   readonly tilt = toSignal(
 *     this.#motion.orientation({ interval: 50 }).pipe(map(({ gamma }) => gamma)),
 *     { initialValue: 0 },
 *   );
 *
 *   constructor() {
 *     this.#motion.shakes
 *       .pipe(takeUntilDestroyed())
 *       .subscribe(() => this.undo());
 *   }
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxMotion {
  readonly #errorHandler = inject(ErrorHandler);
  readonly #modules = inject(LynxNativeModule);
  readonly #watchers: {
    [S in keyof Samples]: Set<Watcher<Samples[S]>>;
  } = {
    acceleration: new Set(),
    rotation: new Set(),
    orientation: new Set(),
    heading: new Set(),
  };
  /**
   * Each watch, by its id, for the samples the shells tag with it. One the
   * app has stopped isn't here, so a sample on its way for it goes nowhere.
   */
  readonly #byId = new Map<number, Watcher<any>>();
  /**
   * Each shake handler, by its id. The shells tag each shake with the
   * handlers listening when they heard it, so one that starts after the
   * shake, before it arrives, isn't called: no clock decides it.
   */
  readonly #shakeHandlers = new Map<number, () => void>();
  /** Whether the global event has a listener yet. */
  #listening = false;
  /**
   * The calls to the shells, one after another: the listener is added
   * before the first `addWatch`, so no sample comes before something hears
   * it, and a `removeWatch` never overtakes the `addWatch` before it.
   */
  #native: Promise<unknown> = Promise.resolve();
  /**
   * The web preview's shake detector, made again each time something starts
   * listening for shakes, so samples from before it can't finish a shake.
   */
  #shakeDetector = new ShakeDetector();
  /**
   * The emitter and the listener added to it, to remove when the service is
   * destroyed: the emitter would otherwise keep the service for as long as
   * the page runs, and hand each batch to it.
   */
  #subscription?: {
    readonly emitter: GlobalEventEmitter | undefined;
    readonly listener: (batch?: MotionBatch) => void;
    /** Lets go of the service, which the listener reaches only through it. */
    readonly detach: () => void;
  };
  /** The web preview's listeners, while they're added. */
  #web?: { remove(): void };
  /** The app is gone, so nothing may start a sensor again. */
  #destroyed = false;
  /** The step counter, which shares nothing with the sensors but the service. */
  readonly #steps = inject(StepCounter);

  /**
   * Whether the app may count the person's steps, kept up to date each time
   * the app comes back to the foreground, since the person can change it in
   * Settings meanwhile. Reading it never asks. The sensors need no
   * permission.
   */
  readonly permission: Signal<LynxMotionPermission> = this.#steps.permission;
  /**
   * The subscriptions to {@link shakes} and the sensors' Observables, which
   * complete with the app.
   */
  readonly #subscribers = new Set<Subscriber<unknown>>();

  /**
   * Emits each time the person shakes the phone. The shells hear shakes
   * from the accelerometer themselves (a sharp, repeated movement for a
   * quarter of a second or more, not walking or setting the phone down), so
   * a subscription costs the thread Angular runs on nothing until one comes.
   * The accelerometer runs only while something is subscribed.
   *
   * It never errors, and completes when the app is destroyed. Subscribe
   * with `takeUntilDestroyed()`, as for any `Observable`, so a component's
   * subscription ends with it.
   */
  readonly shakes: Observable<void> = new Observable<void>((subscriber) => {
    if (this.#destroyed) {
      subscriber.complete();
      return;
    }
    this.#subscribers.add(subscriber);
    // A function of its own for each subscription, so the same observer
    // subscribed twice hears each shake twice, until both end.
    const remove = this.#addShake(() => subscriber.next());
    return () => {
      this.#subscribers.delete(subscriber);
      remove();
    };
  });

  constructor() {
    // The app is gone: nothing should keep the sensors on for it.
    inject(DestroyRef).onDestroy(() => {
      // A watch made outside an injection context outlives the app, and
      // stopping one would otherwise tell the shells about it again.
      this.#destroyed = true;
      if (this.#listening) {
        for (const id of [
          ...this.#byId.keys(),
          ...this.#shakeHandlers.keys(),
        ]) {
          this.#callShell('removeWatch', [id]);
        }
      }
      for (const watcher of this.#byId.values()) this.#release(watcher);
      for (const watchers of Object.values(this.#watchers)) watchers.clear();
      this.#byId.clear();
      this.#shakeHandlers.clear();
      this.#web?.remove();
      this.#web = undefined;
      const subscription = this.#subscription;
      if (subscription) {
        subscription.detach();
        // The same function as was added: the relay to the background thread
        // keeps one stand-in per function, so this reaches the one it added.
        Promise.resolve()
          .then(() =>
            subscription.emitter?.removeListener(
              MOTION_EVENT,
              subscription.listener,
            ),
          )
          .catch(() => {
            // Without a background thread nothing was added.
          });
      }
      completeSubscribers(this.#subscribers, this.#errorHandler);
    });
  }

  /**
   * Emits the acceleration the phone measures, gravity included, about every
   * `interval` milliseconds. Each subscription is a watch of its own,
   * spaced by its own interval, and gets only samples measured after it
   * started. The accelerometer runs while anything needs it: a
   * subscription, a deprecated watch, {@link shakes}, or a deprecated
   * `onShake()` handler.
   *
   * It never errors, and completes when the app is destroyed. End the
   * subscription with `takeUntilDestroyed()`, or read it with `toSignal()`,
   * as for any `Observable`.
   */
  acceleration(
    options?: LynxMotionSampleOptions,
  ): Observable<LynxAcceleration> {
    return this.#samples('acceleration', options);
  }

  /**
   * Emits how fast the phone turns around each axis, about every `interval`
   * milliseconds, from the gyroscope, while something is subscribed: as
   * {@link acceleration}.
   */
  rotation(options?: LynxMotionSampleOptions): Observable<LynxRotationRate> {
    return this.#samples('rotation', options);
  }

  /**
   * Emits which way the phone faces (`alpha`, `beta`, `gamma`), about every
   * `interval` milliseconds, while something is subscribed: as
   * {@link acceleration}.
   */
  orientation(options?: LynxMotionSampleOptions): Observable<LynxOrientation> {
    return this.#samples('orientation', options);
  }

  /**
   * Emits where the top of the phone points, from the compass, about every
   * `interval` milliseconds, while something is subscribed: as
   * {@link acceleration}. iOS reports a heading as it changes by a degree or
   * more, so a phone held still may be quiet: a reading that came too soon
   * after the last one still arrives, an interval after it, when nothing
   * follows it.
   */
  heading(options?: LynxMotionSampleOptions): Observable<LynxHeading> {
    return this.#samples('heading', options);
  }

  /**
   * Calls `handler` with the acceleration the phone measures, gravity
   * included, about every `interval` milliseconds, until the function it
   * returns is called or the component or service it was called from is
   * destroyed.
   *
   * @deprecated Subscribe to {@link acceleration} instead, and end the
   * subscription with `takeUntilDestroyed()`, as for any `Observable`.
   */
  watchAcceleration(handler: (sample: LynxAcceleration) => void): () => void;
  /**
   * @deprecated Subscribe to {@link acceleration} instead, and end the
   * subscription with `takeUntilDestroyed()`, as for any `Observable`.
   */
  watchAcceleration(
    options: LynxMotionOptions,
    handler: (sample: LynxAcceleration) => void,
  ): () => void;
  watchAcceleration(...args: WatchArgs<LynxAcceleration>): () => void {
    return this.#watch('acceleration', ...watchArgs(args));
  }

  /**
   * Calls `handler` with how fast the phone turns around each axis, about
   * every `interval` milliseconds, until the function it returns is called
   * or the caller is destroyed.
   *
   * @deprecated Subscribe to {@link rotation} instead, and end the
   * subscription with `takeUntilDestroyed()`, as for any `Observable`.
   */
  watchRotation(handler: (sample: LynxRotationRate) => void): () => void;
  /**
   * @deprecated Subscribe to {@link rotation} instead, and end the
   * subscription with `takeUntilDestroyed()`, as for any `Observable`.
   */
  watchRotation(
    options: LynxMotionOptions,
    handler: (sample: LynxRotationRate) => void,
  ): () => void;
  watchRotation(...args: WatchArgs<LynxRotationRate>): () => void {
    return this.#watch('rotation', ...watchArgs(args));
  }

  /**
   * Calls `handler` with which way the phone faces (`alpha`, `beta`,
   * `gamma`), about every `interval` milliseconds, until the function it
   * returns is called or the caller is destroyed.
   *
   * @deprecated Subscribe to {@link orientation} instead, and end the
   * subscription with `takeUntilDestroyed()`, as for any `Observable`.
   */
  watchOrientation(handler: (sample: LynxOrientation) => void): () => void;
  /**
   * @deprecated Subscribe to {@link orientation} instead, and end the
   * subscription with `takeUntilDestroyed()`, as for any `Observable`.
   */
  watchOrientation(
    options: LynxMotionOptions,
    handler: (sample: LynxOrientation) => void,
  ): () => void;
  watchOrientation(...args: WatchArgs<LynxOrientation>): () => void {
    return this.#watch('orientation', ...watchArgs(args));
  }

  /**
   * Calls `handler` with where the top of the phone points, from the
   * compass, about every `interval` milliseconds, until the function it
   * returns is called or the caller is destroyed.
   *
   * @deprecated Subscribe to {@link heading} instead, and end the
   * subscription with `takeUntilDestroyed()`, as for any `Observable`.
   */
  watchHeading(handler: (sample: LynxHeading) => void): () => void;
  /**
   * @deprecated Subscribe to {@link heading} instead, and end the
   * subscription with `takeUntilDestroyed()`, as for any `Observable`.
   */
  watchHeading(
    options: LynxMotionOptions,
    handler: (sample: LynxHeading) => void,
  ): () => void;
  watchHeading(...args: WatchArgs<LynxHeading>): () => void {
    return this.#watch('heading', ...watchArgs(args));
  }

  /**
   * Calls `handler` each time the person shakes the phone, until the
   * function it returns is called or the caller is destroyed. The shells
   * hear shakes from the accelerometer themselves (a sharp, repeated
   * movement for a quarter of a second or more, not walking or setting the
   * phone down), so listening costs the thread Angular runs on nothing until
   * one comes.
   *
   * @deprecated Subscribe to {@link shakes} instead, and end the
   * subscription with `takeUntilDestroyed()`, as for any `Observable`.
   */
  onShake(handler: () => void, options?: LynxShakeOptions): () => void {
    let remove: (() => void) | undefined;
    // Tied to its injector first: one already destroyed throws, and leaves
    // no handler behind.
    const untie = this.#tieToDestroy(options?.injector, () => remove?.());
    remove = this.#addShake(handler);
    return untie;
  }

  /**
   * Starts listening for shakes with `handler`. Returns a function that
   * stops, which does nothing the second time.
   */
  #addShake(handler: () => void): () => void {
    const id = nextId++;
    // The web preview's detector starts afresh with the first listener, so
    // samples from before it can't finish a shake for it.
    if (this.#shakeHandlers.size === 0)
      this.#shakeDetector = new ShakeDetector();
    this.#shakeHandlers.set(id, handler);
    this.#added(id, 'shake', 0);
    return () => {
      if (!this.#shakeHandlers.delete(id)) return;
      this.#removed(id);
    };
  }

  /**
   * Which sensors the phone has. Resolves with none in Lynx Explorer, in an
   * app built without angular.json's `motion`, and on the iOS Simulator,
   * which has no motion sensors. The web preview can't tell, and reports
   * what the browser has events for, and no step counter.
   */
  async availability(): Promise<LynxMotionAvailability> {
    const page = inTestingEnvironment() ? undefined : pageWindow();
    if (page) {
      const motion = page.DeviceMotionEvent !== undefined;
      const orientation = page.DeviceOrientationEvent !== undefined;
      return {
        acceleration: motion,
        rotation: motion,
        orientation,
        heading: orientation,
        steps: false,
      };
    }
    const [answer, steps] = await Promise.all([
      (
        callOnBackground(
          'callNativeModuleAsync',
          MOTION_MODULE,
          'availability',
          [],
        ) as Promise<Partial<LynxMotionAvailability> | undefined>
      ).catch(() => undefined),
      this.#steps.available(),
    ]);
    return {
      acceleration: answer?.acceleration === true,
      rotation: answer?.rotation === true,
      orientation: answer?.orientation === true,
      heading: answer?.heading === true,
      steps,
    };
  }

  /**
   * Emits the steps the person takes, counted from when the subscription
   * began: `0` once the phone starts counting, then each time the count
   * goes up, every few seconds on iOS and about once a second on Android
   * while the person walks. iOS reports the first few steps of a walk
   * together, so the count can stay at `0` before it jumps. It counts on
   * with the app in the background, and the steps taken meanwhile arrive
   * once the app comes back (on Android, while the phone hasn't
   * restarted). iOS can send them as several counts at once, so the latest
   * has them all, not the first. Each subscription counts from its own
   * start.
   *
   * Subscribing asks the person for the permission first if they haven't
   * been asked (see {@link permission}). Errors with a {@link MotionError}:
   * `permission-denied` when the person refuses, `unavailable` where the
   * host can't count steps (an app without angular.json's
   * `permissions.motion`, Lynx Explorer, the web preview) or the phone has
   * no step counter (see {@link availability}), and `busy` while another of
   * Android's permission prompts is open. Completes when the app is
   * destroyed. End the subscription with `takeUntilDestroyed()`, or read it
   * with `toSignal()`, as for any `Observable`.
   */
  steps(): Observable<LynxStepCount> {
    return this.#steps.steps;
  }

  /**
   * Resolves with the steps the person took between `start` and `end`, as
   * the phone recorded them: on iOS, from `CMPedometer`, which keeps the
   * last seven days. Asks the person first if they haven't been asked.
   *
   * Android keeps the history in Health Connect (its step counter counts
   * only from the phone's start), which the app reads with angular.json's
   * `permissions.stepHistory`. The first call asks the person with Health
   * Connect's own screen for its permission to read steps, which
   * {@link permission} doesn't cover, and Health Connect lets the app read
   * only from 30 days before the person first allowed it. Without
   * `permissions.stepHistory`, or on a phone without Health Connect (it's
   * part of Android 14 and later, and an app from Google Play on Android 9
   * to 13), it rejects with `unavailable`; count from now with
   * {@link steps} instead. Rejects with a {@link MotionError}, as
   * {@link steps} errors. Call it while the app is in front: Health
   * Connect can refuse a read from the background, which rejects with
   * `failed`.
   *
   * @throws TypeError - When `start` or `end` isn't a `Date`.
   * @throws RangeError - When either is an invalid `Date`, or `start` is
   *   after `end`.
   */
  stepsBetween(start: Date, end: Date): Promise<number> {
    return this.#steps.stepsBetween(start, end);
  }

  /**
   * Asks the person to let the app count their steps, if they haven't been
   * asked, and resolves with the {@link permission} after they answer.
   * It doesn't ask for Health Connect's permission, which Android's
   * {@link stepsBetween} asks for as it first reads the history.
   * {@link steps} and {@link stepsBetween} ask by themselves: call this
   * first to ask at a moment of the app's choosing, such as after a screen
   * that says what the app does with the steps. On Android it rejects with
   * a {@link MotionError} when nobody answered the prompt: `busy` while
   * another one is open, and `failed` when it closed first. Ask again.
   */
  requestPermission(): Promise<LynxMotionPermission> {
    return this.#steps.requestPermission();
  }

  /**
   * A sensor's samples, as an `Observable` that starts a watch of its own for
   * each subscription and stops it when the subscription ends. The interval
   * is read now, so changing the options object later changes nothing.
   */
  #samples<S extends keyof Samples>(
    sensor: S,
    options: LynxMotionSampleOptions | undefined,
  ): Observable<Samples[S]> {
    const interval = options?.interval;
    return new Observable<Samples[S]>((subscriber) => {
      if (this.#destroyed) {
        subscriber.complete();
        return;
      }
      this.#subscribers.add(subscriber);
      const remove = this.#addWatch(sensor, interval, (sample) =>
        subscriber.next(sample),
      );
      return () => {
        this.#subscribers.delete(subscriber);
        remove();
      };
    });
  }

  #watch<S extends keyof Samples>(
    sensor: S,
    options: LynxMotionOptions,
    handler: (sample: Samples[S]) => void,
  ): () => void {
    let remove: (() => void) | undefined;
    // Tied to its injector first: one already destroyed throws, and leaves
    // no watch behind to be called.
    const untie = this.#tieToDestroy(options.injector, () => remove?.());
    remove = this.#addWatch(sensor, options.interval, handler);
    return untie;
  }

  /**
   * Starts a watch of `sensor` with `handler`. Returns a function that stops
   * it, which does nothing the second time.
   */
  #addWatch<S extends keyof Samples>(
    sensor: S,
    requested: number | undefined,
    handler: (sample: Samples[S]) => void,
  ): () => void {
    const interval = Math.min(
      MAX_INTERVAL,
      Math.max(
        MIN_INTERVAL,
        Number.isFinite(requested) ? (requested as number) : DEFAULT_INTERVAL,
      ),
    );
    const watcher: Watcher<Samples[S]> = {
      id: nextId++,
      sensor,
      interval,
      handler,
      last: -Infinity,
    };
    const watchers = this.#watchers[sensor] as Set<Watcher<Samples[S]>>;
    watchers.add(watcher);
    this.#byId.set(watcher.id, watcher);
    this.#added(watcher.id, sensor, interval);
    return () => {
      if (!watchers.delete(watcher)) return;
      this.#byId.delete(watcher.id);
      this.#release(watcher);
      this.#removed(watcher.id);
    };
  }

  /**
   * Removes a watch when its injector goes, or sooner by hand. Removed by
   * hand, it also leaves the DestroyRef, which would otherwise keep the
   * handler, and what it holds, until a long-lived injector goes. Removing
   * twice is harmless.
   */
  #tieToDestroy(injector: Injector | undefined, drop: () => void): () => void {
    let dropped = false;
    const once = () => {
      if (dropped) return;
      dropped = true;
      drop();
    };
    const unregister = (
      injector?.get(DestroyRef) ?? currentDestroyRef()
    )?.onDestroy(once);
    return () => {
      unregister?.();
      once();
    };
  }

  /**
   * Starts sampling for a new watch or shake handler. The shells keep a gate
   * for each: it lets through the samples measured after the shell made it,
   * spaced by its own interval over every sample the sensor sends, so a
   * watch slower than another isn't left what the faster one's spacing
   * passed, and a new one never gets a sample from before it started. And each call runs the sensor's registration again, so a rate
   * Android refused is tried again (issue #1021).
   */
  #added(id: number, sensor: Sensor, interval: number): void {
    if (this.#destroyed) return;
    const page = inTestingEnvironment() ? undefined : pageWindow();
    if (page) {
      this.#listenOnWeb(page);
      return;
    }
    this.#listen();
    // A host without the module (Lynx Explorer, an app built without
    // `motion`) never samples: the watch just stays quiet.
    this.#callShell('addWatch', [id, sensor, interval]);
  }

  /**
   * Stops sampling for a watch or shake handler. The shells stop a sensor
   * once nothing watches it.
   */
  #removed(id: number): void {
    if (this.#destroyed) return;
    if (this.#web) {
      if (this.#byId.size === 0 && this.#shakeHandlers.size === 0) {
        this.#web.remove();
        this.#web = undefined;
      }
      return;
    }
    this.#callShell('removeWatch', [id]);
  }

  /**
   * Calls the shells' module after the calls before, ignoring a refusal.
   */
  #callShell(method: 'addWatch' | 'removeWatch', args: unknown[]): void {
    this.#native = this.#native
      .then(() =>
        callOnBackground('callModule', 'native', MOTION_MODULE, method, args),
      )
      .catch(() => undefined);
  }

  /**
   * Listens for the shells' event, once. On the main thread, where Angular
   * runs, the emitter is a proxy whose calls go through the background
   * thread, and the listener is called back with the batch copied as JSON.
   */
  #listen(): void {
    if (this.#listening) return;
    this.#listening = true;
    const emitter =
      this.#modules.getJSModule<GlobalEventEmitter>('GlobalEventEmitter');
    // On the main thread the relay to the background thread keeps every
    // function it sends for the page's lifetime (relayedFunctions in
    // background-call.ts), removed or not. So the listener holds the service
    // only until it's destroyed, and then holds nothing.
    const held: { service?: LynxMotion } = { service: this };
    const listener = (batch?: MotionBatch): void => {
      if (held.service) held.service.#receive(batch);
    };
    this.#subscription = {
      emitter,
      listener,
      detach: () => (held.service = undefined),
    };
    this.#native = this.#native
      .then(() => emitter?.addListener(MOTION_EVENT, listener))
      .catch(() => {
        // Without a background thread there are no global events to hear.
      });
  }

  /**
   * Hands a batch from the shells to the watches and shake handlers it's
   * for. The shells spaced each watch's samples already.
   */
  #receive(batch: MotionBatch | undefined): void {
    if (!batch) return;
    this.#each(batch.acceleration, STRIDES.acceleration, (s, i) =>
      this.#deliver('acceleration', s[i]!, () => ({
        x: s[i + 2]!,
        y: s[i + 3]!,
        z: s[i + 4]!,
        timestamp: s[i + 1]!,
      })),
    );
    this.#each(batch.rotation, STRIDES.rotation, (s, i) =>
      this.#deliver('rotation', s[i]!, () => ({
        x: s[i + 2]!,
        y: s[i + 3]!,
        z: s[i + 4]!,
        timestamp: s[i + 1]!,
      })),
    );
    this.#each(batch.orientation, STRIDES.orientation, (s, i) =>
      this.#deliver('orientation', s[i]!, () => ({
        ...orientationFromMatrix(s, i + 2),
        timestamp: s[i + 1]!,
      })),
    );
    this.#each(batch.heading, STRIDES.heading, (s, i) =>
      this.#deliver('heading', s[i]!, () => ({
        magneticHeading: s[i + 2]!,
        trueHeading: s[i + 3]! >= 0 ? s[i + 3]! : null,
        accuracy: s[i + 4]! >= 0 ? s[i + 4]! : null,
        timestamp: s[i + 1]!,
      })),
    );
    this.#each(batch.shake, STRIDES.shake, (s, i) => {
      const handler = this.#shakeHandlers.get(s[i]!);
      if (handler) this.#call(handler);
    });
  }

  #each(
    samples: readonly number[] | undefined,
    stride: number,
    read: (samples: readonly number[], index: number) => void,
  ): void {
    if (!Array.isArray(samples)) return;
    for (let i = 0; i + stride <= samples.length; i += stride) {
      read(samples, i);
    }
  }

  /**
   * Calls the watch a sample from the shells is for, if the app still has
   * it: one stopped since, even by a handler earlier in the same batch,
   * isn't called.
   */
  #deliver<S extends keyof Samples>(
    sensor: S,
    id: number,
    make: () => Samples[S],
  ): void {
    const watcher = this.#byId.get(id);
    if (watcher?.sensor === sensor) this.#call(() => watcher.handler(make()));
  }

  /**
   * Runs a handler, handing what it throws to the ErrorHandler so the
   * others still run.
   */
  #call(run: () => void): void {
    try {
      run();
    } catch (error) {
      this.#errorHandler.handleError(error);
    }
  }

  /**
   * The web preview: calls each watcher of `sensor` whose interval has
   * passed, by `m` on the monotonic clock, making the sample only if one
   * wants it. A watcher it comes too soon for holds it instead.
   *
   * `before` is the id the next watch was to get when the browser's event
   * came. Its readings were measured before any handler ran, so a watch one
   * of them starts, of this sensor or another the event carries, isn't
   * offered them; nor, from a handler that stops its watch and starts
   * another, is the new one, which would be due at once, and so on forever.
   * A Set's iterator skips one stopped by an earlier handler.
   */
  #emit<S extends keyof Samples>(
    sensor: S,
    m: number,
    before: number,
    make: () => Samples[S],
  ): void {
    let sample: Samples[S] | undefined;
    const once = () => (sample ??= make());
    const watchers = this.#watchers[sensor] as Set<Watcher<Samples[S]>>;
    for (const watcher of watchers) {
      if (watcher.id >= before) continue;
      if (!due(watcher, m)) {
        this.#hold(watcher, m, once);
        continue;
      }
      this.#release(watcher);
      watcher.last = m;
      this.#call(() => watcher.handler(once()));
    }
  }

  /**
   * The web preview: keeps a sample that came too soon for a watcher, and
   * hands it over once an interval has passed with nothing newer, as the
   * shells' `MotionGates` do. A newer sample replaces it, or, if it's due,
   * takes its place.
   */
  #hold<T>(watcher: Watcher<T>, m: number, make: () => T): void {
    watcher.held = { m, make };
    if (watcher.timer !== undefined) return;
    const wait = (): void => {
      // Its time comes an interval after the latest held: one replaced
      // since the timer started waits on.
      const left = watcher.held!.m + watcher.interval - monotonic();
      watcher.timer = setTimeout(() => {
        watcher.timer = undefined;
        // Held still: what clears it, a due sample or the watch stopping,
        // stops the timer too.
        const held = watcher.held!;
        if (held.m + watcher.interval - monotonic() > TIMER_SLACK) {
          wait();
          return;
        }
        watcher.held = undefined;
        watcher.last = held.m;
        this.#call(() => watcher.handler(held.make()));
      }, left);
    };
    wait();
  }

  /**
   * Forgets a watcher's held sample, and stops its timer.
   */
  #release<T>(watcher: Watcher<T>): void {
    watcher.held = undefined;
    if (watcher.timer !== undefined) clearTimeout(watcher.timer);
    watcher.timer = undefined;
  }

  /**
   * The web preview: calls the shake handlers listening when the browser's
   * event came, those with an id below `before`, as in #emit(). The events
   * come one at a time on this thread, so those are the ones listening when
   * the shake happened. A Map's iterator skips one stopped by an earlier
   * handler.
   */
  #shake(before: number): void {
    for (const [id, handler] of this.#shakeHandlers) {
      if (id < before) this.#call(handler);
    }
  }

  /**
   * The web preview: listens to the page's sensor events while anything
   * watches, and runs the shake detector on its motion.
   */
  #listenOnWeb(page: BrowserWindow): void {
    if (this.#web) return;
    const onMotion = (event: any): void => {
      // The epoch time for the sample, and a clock that never goes back for
      // spacing them: a change of the system's time would otherwise skip
      // samples until the clock caught up.
      const t = Date.now();
      const m = monotonic();
      // Watches started by this event's handlers have ids from here on.
      const before = nextId;
      const a = event?.accelerationIncludingGravity;
      if (numbers(a?.x, a?.y, a?.z)) {
        this.#emit('acceleration', m, before, () => ({
          x: a.x,
          y: a.y,
          z: a.z,
          timestamp: t,
        }));
        if (
          this.#shakeHandlers.size > 0 &&
          this.#shakeDetector.add(m, a.x, a.y, a.z)
        ) {
          this.#shake(before);
        }
      }
      // The web gives degrees a second, as alpha around z, beta around x and
      // gamma around y.
      const r = event?.rotationRate;
      if (numbers(r?.alpha, r?.beta, r?.gamma)) {
        this.#emit('rotation', m, before, () => ({
          x: r.beta * RADIANS,
          y: r.gamma * RADIANS,
          z: r.alpha * RADIANS,
          timestamp: t,
        }));
      }
    };
    const onOrientation = (event: any): void => {
      const t = Date.now();
      const m = monotonic();
      // Watches started by this event's handlers have ids from here on.
      const before = nextId;
      // Most browsers send this relative to where the phone faced at the
      // start, as the shells do, and absolute orientation as its own event.
      // A browser without the relative one sends the absolute one here
      // (absolute: true), whose alpha counts from north: still the phone's
      // orientation, which a watch gets rather than nothing.
      if (numbers(event?.alpha, event?.beta, event?.gamma)) {
        this.#emit('orientation', m, before, () => ({
          alpha: event.alpha,
          beta: event.beta,
          gamma: event.gamma,
          timestamp: t,
        }));
      }
      // Safari gives the compass as webkitCompassHeading, already clockwise
      // from magnetic north, and a negative one when it has no direction.
      if (
        typeof event?.webkitCompassHeading === 'number' &&
        event.webkitCompassHeading >= 0
      ) {
        this.#emit('heading', m, before, () => ({
          magneticHeading: event.webkitCompassHeading,
          trueHeading: null,
          accuracy:
            event.webkitCompassAccuracy >= 0
              ? event.webkitCompassAccuracy
              : null,
          timestamp: t,
        }));
      } else if (
        event?.absolute === true &&
        numbers(event.alpha, event.beta, event.gamma)
      ) {
        // A browser that sends absolute orientation here, rather than as
        // deviceorientationabsolute, gives the compass the same way.
        this.#emit('heading', m, before, () => ({
          magneticHeading: headingFromOrientation(
            event.alpha,
            event.beta,
            event.gamma,
          ),
          trueHeading: null,
          accuracy: null,
          timestamp: t,
        }));
      }
    };
    /**
     * Chrome gives the compass as an absolute orientation. The heading is
     * where the top of the phone points: the phone's y axis turned into the
     * earth's frame (east, north), as Android's getOrientation() reads its
     * azimuth. alpha alone is it only while the phone lies flat: tipped past
     * upright, the top points the other way.
     */
    const onAbsolute = (event: any): void => {
      if (!numbers(event?.alpha, event?.beta, event?.gamma)) return;
      const t = Date.now();
      const m = monotonic();
      // Watches started by this event's handlers have ids from here on.
      const before = nextId;
      this.#emit('heading', m, before, () => ({
        magneticHeading: headingFromOrientation(
          event.alpha,
          event.beta,
          event.gamma,
        ),
        trueHeading: null,
        accuracy: null,
        timestamp: t,
      }));
    };
    page.addEventListener('devicemotion', onMotion);
    page.addEventListener('deviceorientation', onOrientation);
    page.addEventListener('deviceorientationabsolute', onAbsolute);
    this.#web = {
      remove: () => {
        page.removeEventListener('devicemotion', onMotion);
        page.removeEventListener('deviceorientation', onOrientation);
        page.removeEventListener('deviceorientationabsolute', onAbsolute);
      },
    };
  }
}

/**
 * Whether each value is a number. A browser's sensor event can leave any of
 * its readings null, and a sample promises numbers.
 */
const numbers = (...values: unknown[]): boolean =>
  values.every((value) => typeof value === 'number' && Number.isFinite(value));

type WatchArgs<T> =
  | [handler: (sample: T) => void]
  | [options: LynxMotionOptions, handler: (sample: T) => void];

/**
 * The options and handler of a `watch` call, with or without options.
 */
const watchArgs = <T>(
  args: WatchArgs<T>,
): [LynxMotionOptions, (sample: T) => void] =>
  args.length === 1 ? [{}, args[0]] : [args[0] ?? {}, args[1]];
