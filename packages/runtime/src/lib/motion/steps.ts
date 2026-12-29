import {
  DestroyRef,
  effect,
  ErrorHandler,
  inject,
  Injectable,
  type Signal,
  signal,
  untracked,
} from '@angular/core';
import { Observable, type Subscriber } from 'rxjs';
import { LynxAppState } from '../app-state/app-state';
import { callOnBackground } from '../background-call';
import { completeSubscribers } from '../complete-subscribers';
import { LynxNativeModule } from '../native-module/native-module';
import { pageWindow } from '../share/share';

/**
 * Whether this runs under the testing library, whose environment keeps
 * itself in the `lynxTestingEnv` global: a spec that renders as the web
 * preview still hears the testing library's fake modules, not a browser.
 */
export const inTestingEnvironment = (): boolean =>
  (globalThis as { lynxTestingEnv?: unknown }).lynxTestingEnv !== undefined;

/**
 * Whether this is the web preview, where no browser counts steps for a
 * page. A spec rendered as the preview counts with the testing library's
 * fake, as `LynxMotion.availability()` reads it.
 */
const inWebPreview = (): boolean =>
  !inTestingEnvironment() && pageWindow() !== undefined;

/**
 * The native module and global event of the step counter, which only the
 * apps `ng build --platform` makes with angular.json's `permissions.motion`
 * have (`PedometerModule.swift` and `PedometerModule.kt` in
 * `packages/native/templates`). It's apart from the motion module because
 * iOS asks for the Motion & Fitness permission for it, and App Review asks
 * about pedometer code in an app without `NSMotionUsageDescription`.
 */
const PEDOMETER_MODULE = 'AngularLynxPedometer';
const STEPS_EVENT = 'angularLynxSteps';

/**
 * Whether the app may count the person's steps, with
 * {@link LynxMotion.steps} and {@link LynxMotion.stepsBetween}. The other
 * sensors need no permission. On Android, `stepsBetween()` reads the history
 * from Health Connect, whose own permission this doesn't cover: it asks for
 * that itself.
 * - `granted`: the person allowed it. Android 9 and earlier grant it at
 *   install.
 * - `denied`: the person refused, or a policy forbids it. iOS doesn't ask
 *   again, and Android stops asking after a second refusal: only Settings
 *   can change it then.
 * - `undetermined`: the person hasn't been asked yet. The first
 *   {@link LynxMotion.steps} subscription, {@link LynxMotion.stepsBetween}
 *   or {@link LynxMotion.requestPermission} asks.
 * - `unsupported`: the host can't count steps: Lynx Explorer, the web
 *   preview, or an app built without angular.json's `permissions.motion`.
 *
 * Whether the phone has a step counter at all is
 * {@link LynxMotionAvailability}'s `steps`.
 */
export type LynxMotionPermission =
  | 'granted'
  | 'denied'
  | 'undetermined'
  | 'unsupported';

/** What {@link LynxMotion.steps} emits. */
export type LynxStepCount = {
  /** The steps the person has taken since the subscription began. */
  readonly steps: number;
  /**
   * When the subscription began counting, in milliseconds since the epoch,
   * as `Date.now()` counts.
   */
  readonly since: number;
  /** When the phone counted them, in milliseconds since the epoch. */
  readonly timestamp: number;
};

/**
 * Why {@link LynxMotion} couldn't count steps:
 * - `unavailable`: the host can't count steps (see
 *   {@link LynxMotionPermission}'s `unsupported`), the phone has no step
 *   counter (the iOS Simulator, most Android emulators), or, for
 *   {@link LynxMotion.stepsBetween} on Android, the app was built without
 *   angular.json's `permissions.stepHistory` or the phone has no Health
 *   Connect.
 * - `permission-denied`: the person refused Motion & Fitness on iOS, or
 *   physical activity on Android, or for
 *   {@link LynxMotion.stepsBetween} on Android, reading their steps in
 *   Health Connect.
 * - `busy`: another of Android's permission prompts is open.
 * - `failed`: anything else; the message has the platform's reason.
 */
export type MotionErrorCode =
  | 'unavailable'
  | 'permission-denied'
  | 'busy'
  | 'failed';

/** The error {@link LynxMotion}'s step counting rejects and errors with. */
export class MotionError extends Error {
  constructor(
    readonly code: MotionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MotionError';
  }
}

const DEFAULT_MESSAGES: Record<MotionErrorCode, string> = {
  unavailable:
    "This host can't count steps. Only the apps `ng build --platform` makes with angular.json's permissions.motion can.",
  'permission-denied':
    "The person didn't allow the app to count their steps. Only the phone's Settings can change that now.",
  busy: 'Another permission prompt is open: try again once it is answered.',
  failed: "The steps couldn't be counted.",
};

/**
 * The codes the shells send. One a newer shell sends that this runtime
 * doesn't know reads as `failed`, so an app's `switch` on the code stays
 * complete.
 */
const CODES: ReadonlySet<string> = new Set<MotionErrorCode>([
  'unavailable',
  'permission-denied',
  'busy',
  'failed',
]);

const PERMISSIONS: ReadonlySet<string> = new Set<LynxMotionPermission>([
  'granted',
  'denied',
  'undetermined',
  'unsupported',
]);

const toPermission = (value: unknown): LynxMotionPermission =>
  PERMISSIONS.has(value as string)
    ? (value as LynxMotionPermission)
    : 'unsupported';

const toError = (code: unknown, message?: unknown): MotionError => {
  const known = (
    CODES.has(code as string) ? code : 'failed'
  ) as MotionErrorCode;
  return new MotionError(
    known,
    typeof message === 'string' && message !== ''
      ? message
      : DEFAULT_MESSAGES[known],
  );
};

/** What the shells' module answers with: its result, or `{ error, message }`. */
type Answer = {
  readonly permission?: unknown;
  readonly steps?: unknown;
  readonly since?: unknown;
  readonly error?: unknown;
  readonly message?: unknown;
};

/**
 * What the shells' `angularLynxSteps` event carries: a count for one
 * subscription, by the id `startSteps` was given, or the error that stopped
 * it.
 */
type StepsEvent = {
  readonly id?: unknown;
  readonly steps?: unknown;
  readonly timestamp?: unknown;
  readonly error?: unknown;
  readonly message?: unknown;
};

type GlobalEventEmitter = {
  addListener(name: string, listener: (event?: StepsEvent) => void): unknown;
  removeListener(name: string, listener: (event?: StepsEvent) => void): unknown;
};

/**
 * Calls the step counter's module, which answers through a callback on the
 * background thread, where `NativeModules` lives. A host without the module
 * rejects with `unavailable`.
 */
const callModule = async (
  method: string,
  args: readonly unknown[],
): Promise<Answer> => {
  let answer: Answer | undefined;
  try {
    answer = (await callOnBackground(
      'callNativeModuleAsync',
      PEDOMETER_MODULE,
      method,
      [...args],
    )) as Answer | undefined;
  } catch {
    throw new MotionError('unavailable', DEFAULT_MESSAGES.unavailable);
  }
  if (answer?.error !== undefined) throw toError(answer.error, answer.message);
  return answer ?? {};
};

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * The id of the next steps subscription, for the whole page rather than each
 * LynxMotion: a component can provide its own, and every one of them talks to
 * the same module and hears the same event.
 */
let nextId = 1;

/** One subscription to {@link LynxMotion.steps}, by its id. */
type Watch = {
  /** When the shell started counting, once it has. */
  since?: number;
  /** The count it last emitted, so the same one isn't emitted twice. */
  last: number;
  readonly subscriber: Subscriber<LynxStepCount>;
};

/**
 * LynxMotion's step counter: the permission, the subscriptions to
 * {@link LynxMotion.steps} and {@link LynxMotion.stepsBetween}. Kept apart
 * from the sensors, whose module, event and gates it shares nothing with,
 * and not exported: apps reach it through LynxMotion.
 */
@Injectable({ providedIn: 'root' })
export class StepCounter {
  readonly #errorHandler = inject(ErrorHandler);
  readonly #modules = inject(LynxNativeModule);
  readonly #permission = signal<LynxMotionPermission>('undetermined');
  /**
   * Whether the app may count steps, which reading never asks. LynxMotion
   * reads it again each time the app comes back to the foreground, since
   * the person can change it in Settings meanwhile.
   */
  readonly permission: Signal<LynxMotionPermission> =
    this.#permission.asReadonly();

  /**
   * How many requests have asked the person, so a read of the permission
   * that started before one doesn't overwrite its answer.
   */
  #asked = 0;
  readonly #watches = new Map<number, Watch>();
  /**
   * The calls to the shells, one after another: a `stopSteps` never
   * overtakes the `startSteps` before it, which may wait on the person
   * answering the prompt.
   */
  #native: Promise<unknown> = Promise.resolve();
  /** The emitter and the listener added to it, once one is. */
  #subscription?: {
    readonly emitter: GlobalEventEmitter | undefined;
    readonly listener: (event?: StepsEvent) => void;
    readonly detach: () => void;
  };
  #destroyed = false;

  constructor() {
    // Read again each time the app comes back to the foreground: the person
    // can change it in Settings meanwhile.
    const appState = inject(LynxAppState);
    effect(() => {
      if (appState.active()) untracked(() => void this.refreshPermission());
    });
    inject(DestroyRef).onDestroy(() => this.#destroy());
  }

  /**
   * Reads the permission again, without asking.
   */
  async refreshPermission(): Promise<void> {
    const asked = this.#asked;
    let permission: LynxMotionPermission;
    if (inWebPreview()) {
      permission = 'unsupported';
    } else {
      try {
        permission = toPermission(
          (await callModule('permission', [])).permission,
        );
      } catch {
        permission = 'unsupported';
      }
    }
    if (asked === this.#asked && !this.#destroyed) {
      this.#permission.set(permission);
    }
  }

  /**
   * Sets what asking found out. A read that started before, even while this
   * asked, can't overwrite it.
   */
  #decide(permission: LynxMotionPermission): void {
    this.#asked++;
    this.#permission.set(permission);
  }

  /**
   * Updates the permission from an error counting ended with: a refusal
   * says it's denied. Anything else is read again: `unavailable` comes both
   * from a host without the module (`unsupported`) and from a phone without
   * a step counter, whose permission is still the person's to give.
   */
  #learn(error: MotionError): void {
    if (error.code === 'permission-denied') this.#decide('denied');
    else void this.refreshPermission();
  }

  async requestPermission(): Promise<LynxMotionPermission> {
    if (inWebPreview()) {
      this.#decide('unsupported');
      return this.#permission();
    }
    // Asking starts now: a read of the permission from before it can't
    // overwrite the answer.
    this.#asked++;
    try {
      const answer = await callModule('requestPermission', []);
      this.#decide(toPermission(answer.permission));
    } catch (error) {
      // A prompt nobody answered refuses nothing: the permission is what it
      // was, which a fresh read finds.
      if ((error as MotionError).code !== 'unavailable') {
        void this.refreshPermission();
        throw error;
      }
      this.#decide('unsupported');
    }
    return this.#permission();
  }

  /**
   * Whether the phone has a step counter, or false where the host can't
   * tell. LynxMotion answers for the web preview itself.
   */
  async available(): Promise<boolean> {
    try {
      return (await callModule('availability', [])).steps === true;
    } catch {
      return false;
    }
  }

  readonly steps: Observable<LynxStepCount> = new Observable<LynxStepCount>(
    (subscriber) => {
      if (this.#destroyed) {
        subscriber.complete();
        return;
      }
      if (inWebPreview()) {
        // No browser counts steps for a page.
        this.#decide('unsupported');
        subscriber.error(
          new MotionError('unavailable', DEFAULT_MESSAGES.unavailable),
        );
        return;
      }
      const id = nextId++;
      const watch: Watch = { last: -1, subscriber };
      this.#watches.set(id, watch);
      this.#listen();
      this.#call(async () => {
        // Ended before its turn came, as when a component subscribes and
        // is destroyed in one turn: starting would only ask the person for
        // a count nobody reads, after the screen that wanted it is gone.
        // A read of the permission still on its way sets it then, as
        // nothing asked.
        if (!this.#watches.has(id)) return;
        // Asking may start now: a read of the permission from before it
        // can't overwrite the answer.
        this.#asked++;
        let answer: Answer;
        try {
          answer = await callModule('startSteps', [id]);
        } catch (error) {
          this.#learn(error as MotionError);
          // Ended meanwhile, by the subscriber or the app: nobody to tell.
          if (this.#watches.delete(id)) subscriber.error(error);
          return;
        }
        // Starting needs the permission, which the shell may just have asked for.
        this.#decide('granted');
        if (!this.#watches.has(id)) {
          // Ended while the shell started, by the subscriber or the app: the
          // shell stops what it started.
          this.#stop(id);
          return;
        }
        const since = finite(answer.since) ? answer.since : Date.now();
        watch.since = since;
        // A count from the start, so a screen shows 0 rather than nothing
        // until the person's first step.
        this.#emit(watch, 0, since);
      });
      return () => {
        // Still starting, the start stops it once the shell answers.
        if (this.#watches.delete(id) && watch.since !== undefined) {
          this.#stop(id);
        }
      };
    },
  );

  async stepsBetween(start: Date, end: Date): Promise<number> {
    if (!(start instanceof Date) || !(end instanceof Date)) {
      throw new TypeError('stepsBetween() takes two Dates.');
    }
    const from = start.getTime();
    const to = end.getTime();
    if (!Number.isFinite(from) || !Number.isFinite(to)) {
      throw new RangeError('stepsBetween() was given an invalid Date.');
    }
    if (from > to) {
      throw new RangeError(
        "stepsBetween()'s start is after its end: give the earlier Date first.",
      );
    }
    if (inWebPreview()) {
      this.#decide('unsupported');
      throw new MotionError('unavailable', DEFAULT_MESSAGES.unavailable);
    }
    // Asking may start now: a read of the permission from before it can't
    // overwrite the answer.
    this.#asked++;
    let answer: Answer;
    try {
      answer = await callModule('stepsBetween', [from, to]);
    } catch (error) {
      await this.refreshPermission();
      throw error;
    }
    // Read rather than taken from the answer: on Android the history comes
    // from Health Connect, whose permission is apart from the step
    // counter's, so neither its grant nor its refusal says anything about
    // the permission LynxMotion reports. On iOS it's the one Motion &
    // Fitness permission, which the read finds as the shell left it.
    await this.refreshPermission();
    return finite(answer.steps) ? answer.steps : 0;
  }

  /**
   * Stops every subscription with the app, completing them, and lets go of
   * the global event.
   */
  #destroy(): void {
    this.#destroyed = true;
    const watches = [...this.#watches];
    this.#watches.clear();
    for (const [id, watch] of watches) {
      if (watch.since !== undefined) {
        this.#stop(id);
      }
    }
    const subscription = this.#subscription;
    if (subscription) {
      subscription.detach();
      // The same function as was added: the relay to the background thread
      // keeps one stand-in per function, so this reaches the one it added.
      Promise.resolve()
        .then(() =>
          subscription.emitter?.removeListener(
            STEPS_EVENT,
            subscription.listener,
          ),
        )
        .catch(() => {
          // Without a background thread nothing was added.
        });
    }
    completeSubscribers(
      new Set(watches.map(([, watch]) => watch.subscriber)),
      this.#errorHandler,
    );
  }

  /**
   * Tells the shell to stop counting for a subscription, after the calls
   * before, which may still be starting it. The shell doesn't answer, so
   * nothing waits on it.
   */
  #stop(id: number): void {
    this.#call(async () =>
      callOnBackground('callModule', 'native', PEDOMETER_MODULE, 'stopSteps', [
        id,
      ]),
    );
  }

  /**
   * Runs a call to the shells after the ones before it.
   */
  #call(run: () => Promise<unknown>): void {
    this.#native = this.#native.then(run).catch(() => undefined);
  }

  /**
   * Listens for the shells' event, once. On the main thread the emitter is
   * a proxy whose calls go through the background thread, as for the
   * sensors' event.
   */
  #listen(): void {
    if (this.#subscription) return;
    const emitter =
      this.#modules.getJSModule<GlobalEventEmitter>('GlobalEventEmitter');
    // The relay keeps every function it sends for the page's lifetime, so
    // the listener holds the counter only until it's destroyed.
    const held: { counter?: StepCounter } = { counter: this };
    const listener = (event?: StepsEvent): void => {
      if (held.counter) held.counter.#receive(event);
    };
    this.#subscription = {
      emitter,
      listener,
      detach: () => (held.counter = undefined),
    };
    this.#call(async () => emitter?.addListener(STEPS_EVENT, listener));
  }

  /**
   * Hands a count or an error from the shells to the subscription it's for.
   */
  #receive(event: StepsEvent | undefined): void {
    if (!event || !finite(event.id)) return;
    const id = event.id;
    const watch = this.#watches.get(id);
    // One that ended, or a count the shell sent before it answered the
    // start, which a count after the start replaces.
    if (!watch || watch.since === undefined) return;
    if (event.error !== undefined) {
      this.#watches.delete(id);
      const error = toError(event.error, event.message);
      this.#learn(error);
      watch.subscriber.error(error);
      return;
    }
    if (!finite(event.steps)) return;
    this.#emit(
      watch,
      event.steps,
      finite(event.timestamp) ? event.timestamp : Date.now(),
    );
  }

  #emit(watch: Watch, steps: number, timestamp: number): void {
    // The shells send a count as the phone updates it, which can repeat the
    // last: the screen needs nothing new then.
    if (steps === watch.last) return;
    watch.last = steps;
    watch.subscriber.next({ steps, since: watch.since!, timestamp });
  }
}
