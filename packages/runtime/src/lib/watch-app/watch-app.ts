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
import { LynxAppState } from '../app-state/app-state';
import { callOnBackground } from '../background-call';
import { currentTeardown } from '../complete-subscribers';
import { isHeadless } from '../headless';
import { LynxNativeModule } from '../native-module/native-module';
import { utf8Length } from '../network/websocket';
import { pageWindow } from '../share/share';
import { LynxLocalStorage } from '../storage/storage';

/**
 * The native module and global event of the apps `ng build --platform` makes
 * with angular.json's `watchApp` (`WatchAppModule.swift` and
 * `WatchAppModule.kt` in `packages/native/templates`).
 */
const WATCH_APP_MODULE = 'AngularLynxWatchApp';
const WATCH_APP_EVENT = 'angularLynxWatchApp';

/**
 * The most a value's JSON may take, in bytes. Ours, so that a value that fits
 * on one platform fits on the other: Android documents a larger limit, and
 * Apple has one it doesn't publish.
 */
const MOST_BYTES = 32 * 1024;
/** How long {@link LynxWatchApp.request} waits for the answer. */
const ANSWER_LIMIT_MS = 30_000;
/** How long the phone has to say whether there's a watch. */
const START_LIMIT_MS = 10_000;
/** How long an app has to call onMessage() before it's warned. */
const HANDLER_LIMIT_MS = 5_000;
/** How long the handlers have to read a message before the next one goes. */
const READ_LIMIT_MS = 30_000;
/**
 * At how many starts of the app a message may fail before it's dropped. Many,
 * since what makes a handler fail may pass, such as a phone that's offline,
 * and one that fails for good costs little until then.
 */
const MOST_TRIES = 10;
/** How many messages the shells keep for the app. */
const MOST_WAITING = 200;
/**
 * Where the tries are counted, in {@link LynxLocalStorage}: pairs of a
 * message's id and how many starts it failed at, the latest last.
 */
const TRIES_KEY = 'angular-lynx-watch-app-tries';

declare const ngDevMode: unknown;

/**
 * What the phone and the watch can send each other: what JSON can hold. A
 * value from the watch has this type, since an older version of the watch app
 * may have sent it: check it before using it.
 */
export type WatchValue =
  | string
  | number
  | boolean
  | null
  | readonly WatchValue[]
  | { readonly [key: string]: WatchValue };

/**
 * `T` when JSON can hold it, also when it's an `interface`, which TypeScript
 * doesn't take for a {@link WatchValue}. A field that isn't JSON, such as a
 * `Date` or a function, becomes `never`, so passing one doesn't compile.
 */
export type WatchJson<T> = T extends WatchValue
  ? T
  : T extends (...args: never[]) => unknown
    ? never
    : T extends object
      ? { [K in keyof T]: WatchJson<T[K]> | Extract<T[K], undefined> }
      : never;

/** {@link WatchJson}, or a promise of it: what an answer may be. */
export type WatchAnswer<T> =
  T extends PromiseLike<infer U> ? PromiseLike<WatchJson<U>> : WatchJson<T>;

/**
 * Whether the app can reach its watch app, as {@link LynxWatchApp.status}
 * reports it:
 *
 * - `starting`: the phone hasn't said yet.
 * - `unavailable`: the host can't talk to a watch: an app without
 *   angular.json's `watchApp`, Lynx Explorer, the web preview, an iPad, or an
 *   Android phone whose Google Play services can't.
 * - `no-watch`: no watch is paired with the phone. On Android, a watch that's
 *   switched off and never had the app reads as this too.
 * - `no-app`: a watch is there, without the watch app.
 * - `out-of-reach`: the watch app is installed, and can't answer now. On iOS
 *   that's also a watch nearby whose app isn't open.
 * - `reachable`: {@link LynxWatchApp.request} can get an answer.
 */
export type WatchAppStatus =
  | 'starting'
  | 'unavailable'
  | 'no-watch'
  | 'no-app'
  | 'out-of-reach'
  | 'reachable';

/**
 * Why a {@link LynxWatchApp} call failed:
 *
 * - `unavailable`, `no-watch`, `no-app` and `out-of-reach`: as the
 *   {@link WatchAppStatus} of that name.
 * - `too-large`: the value takes more than 32 KiB as JSON.
 * - `no-answer`: the watch app didn't answer in time.
 * - `failed`: anything else. The message says why, where the phone does.
 */
export type WatchAppErrorCode =
  | 'unavailable'
  | 'no-watch'
  | 'no-app'
  | 'out-of-reach'
  | 'too-large'
  | 'no-answer'
  | 'failed';

const MESSAGES: Readonly<Record<WatchAppErrorCode, string>> = {
  unavailable:
    "This host can't talk to a watch. Only the apps `ng build --platform` makes with angular.json's `watchApp` can, on an iPhone or on an Android phone with Google Play services.",
  'no-watch': 'No watch is paired with this phone.',
  'no-app': "The watch app isn't installed on the watch.",
  'out-of-reach': "The watch app can't be reached now.",
  'too-large': 'The value takes more than 32 KiB as JSON.',
  'no-answer': "The watch app didn't answer in time.",
  failed: "The phone couldn't pass it to the watch.",
};

/** The error {@link LynxWatchApp}'s calls reject with. */
export class WatchAppError extends Error {
  constructor(
    readonly code: WatchAppErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WatchAppError';
  }
}

/** A message the watch app queued, as {@link LynxWatchApp.onMessage} gets it. */
export type WatchMessage = {
  /**
   * The id the watch app gave it. A message can come more than once, with the
   * same id, so keep it with what you save.
   */
  readonly id: string;
  readonly value: WatchValue;
};

/**
 * What {@link LynxWatchApp.onMessage} takes. The message has been read once
 * it returns, or once the promise it returns resolves.
 */
export type WatchMessageHandler = (
  message: WatchMessage,
) => void | Promise<unknown>;

/** What the native module answers with. */
type Answer = {
  readonly error?: unknown;
  readonly message?: unknown;
  /** `status`: the watch, its latest state, and what waits for the app. */
  readonly status?: unknown;
  readonly state?: unknown;
  readonly unread?: unknown;
  readonly asked?: unknown;
  /** `messages` and `requests`. */
  readonly messages?: unknown;
  readonly requests?: unknown;
  /** `request`: what the watch app answered, as JSON. */
  readonly reply?: unknown;
};

/** An item of an answer's list. */
type Item = { readonly id?: unknown; readonly json?: unknown } | undefined;

type GlobalEventEmitter = {
  addListener(name: string, listener: () => void): unknown;
  removeListener(name: string, listener: () => void): unknown;
};

const STATUSES: readonly unknown[] = [
  'starting',
  'no-watch',
  'no-app',
  'out-of-reach',
  'reachable',
] satisfies WatchAppStatus[];

/**
 * Calls the module, and resolves with its answer: undefined on a host without
 * the module, or in the web preview.
 */
const callModule = async (
  method: string,
  args: readonly unknown[] = [],
): Promise<Answer | undefined> => {
  if (pageWindow()) return undefined;
  try {
    return (await callOnBackground(
      'callNativeModuleAsync',
      WATCH_APP_MODULE,
      method,
      [...args],
    )) as Answer | undefined;
  } catch {
    return undefined;
  }
};

const statusOf = (answer: Answer | undefined): WatchAppStatus =>
  STATUSES.includes(answer?.status)
    ? (answer!.status as WatchAppStatus)
    : 'unavailable';

const errorOf = (code: unknown, message?: unknown): WatchAppError => {
  const known = (
    Object.hasOwn(MESSAGES, String(code)) ? code : 'failed'
  ) as WatchAppErrorCode;
  return new WatchAppError(
    known,
    typeof message === 'string' && message !== '' ? message : MESSAGES[known],
  );
};

const itemsOf = (list: unknown): readonly Item[] =>
  Array.isArray(list) ? (list as Item[]) : [];

/**
 * What a text from the watch holds, or undefined when it isn't JSON.
 */
const parse = (json: unknown): { readonly value: WatchValue } | undefined => {
  if (typeof json !== 'string') return undefined;
  try {
    return { value: JSON.parse(json) as WatchValue };
  } catch {
    return undefined;
  }
};

/**
 * The value as JSON, checked as it's written, so what's sent is what the app
 * passed at the time of the call. `JSON.stringify()` alone leaves out or
 * replaces what JSON can't hold, and the watch would get something the app
 * never sent.
 */
const toJson = (value: unknown): string => {
  const json = JSON.stringify(
    value,
    function (this: Record<string, unknown>, key, written: unknown) {
      // As it was before a toJSON() of its own, which a Date has: Swift and
      // Kotlin each read dates their own way, so the app picks one.
      const given = this[key];
      const isObject = typeof given === 'object' && given !== null;
      const tag = Object.prototype.toString.call(given);
      if (
        (isObject && !Array.isArray(given) && tag !== '[object Object]') ||
        // Left out of an object, as JSON does. In an array it would become
        // null, and alone it's nothing to send.
        (written === undefined && (key === '' || Array.isArray(this))) ||
        typeof written === 'function' ||
        typeof written === 'symbol' ||
        typeof written === 'bigint' ||
        (typeof written === 'number' && !Number.isFinite(written))
      ) {
        const kind = isObject
          ? tag.slice('[object '.length, -1)
          : typeof written === 'number'
            ? String(written)
            : typeof written;
        throw new TypeError(
          `A watch can only be sent what JSON can hold, and ${key === '' ? 'the value' : `"${key}"`} is ${kind}.`,
        );
      }
      return written;
    },
  );
  if (utf8Length(json) > MOST_BYTES) throw errorOf('too-large');
  return json;
};

/**
 * Tells the developer something, and nobody in production.
 */
const warn = (message: string): void => {
  if (typeof ngDevMode === 'undefined' || ngDevMode) console.warn(message);
};

/**
 * Adds `handler` until the function this returns is called, or until the
 * component or service that's being made is destroyed.
 */
const add = <Handler>(
  handlers: Set<{ readonly handler: Handler }>,
  handler: Handler,
): (() => void) => {
  // One of its own for each call, so the same function given twice is called
  // twice, until both are removed.
  const entry = { handler };
  handlers.add(entry);
  const drop = () => void handlers.delete(entry);
  const unregister = currentTeardown()?.destroyRef.onDestroy(drop);
  return () => {
    unregister?.();
    drop();
  };
};

/**
 * Talks to the app's own watch app: the one you write in Swift for Apple Watch
 * or in Kotlin for Wear OS. The same code works with both, through
 * WatchConnectivity on iOS and the Wear OS Data Layer on Android.
 *
 * There are three ways to send, and the watch app has the same three:
 *
 * - {@link setState}: what the watch should show. Only the latest counts, and
 *   the watch gets it when it can be reached.
 * - {@link send}: a message that has to arrive, later if need be.
 * - {@link request}: a question, answered now or not at all.
 *
 * angular.json's `watchApp` puts the native code in the app. Without it, in
 * Lynx Explorer and in the web preview, `status` is `unavailable` and the
 * calls reject with that code. Under the testing library, `setWatchAppStatus()` and
 * the functions beside it stand in for the watch.
 *
 * @usageNotes
 * ```json
 * "watchApp": true
 * ```
 *
 * ```typescript
 * @Service()
 * export class Kitchen {
 *   readonly #watch = inject(LynxWatchApp);
 *   readonly #recipes = inject(Recipes);
 *
 *   constructor() {
 *     // Dishes marked as done on the watch, also while this app was closed.
 *     this.#watch.onMessage(({ id, value }) => this.#recipes.markDone(id, value));
 *   }
 *
 *   async open(recipe: Recipe) {
 *     await this.#watch.setState({ name: recipe.name });
 *   }
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxWatchApp {
  readonly #errorHandler = inject(ErrorHandler);
  readonly #storage = inject(LynxLocalStorage);
  readonly #status = signal<WatchAppStatus>('starting');
  readonly #state = signal<WatchValue | undefined>(undefined);
  /** The JSON `#state` was read from. */
  #stateJson: string | undefined;

  readonly #messageHandlers = new Set<{
    readonly handler: WatchMessageHandler;
  }>();
  readonly #requestHandlers = new Set<{
    readonly handler: (value: WatchValue) => unknown;
  }>();
  /**
   * The messages this page is done with that still wait in the shell: the
   * ones a handler failed on or is still busy with, and any the shell couldn't
   * delete. They come again when the app next starts, rather than over and
   * over until then.
   */
  readonly #leftForNextStart = new Set<string>();
  /** At how many starts each message has failed, once it's been read. */
  #tries: Promise<Map<string, number>> | undefined;
  #readLimit: ReturnType<typeof setTimeout> | undefined;

  /** The calls waiting for the phone to say whether there's a watch. */
  readonly #waiting: (() => void)[] = [];
  #startLimit: ReturnType<typeof setTimeout> | undefined;
  /** The phone never said, so another `starting` from it changes nothing. */
  #gaveUp = false;
  #handlerLimit: ReturnType<typeof setTimeout> | undefined;

  /**
   * Set once the app is destroyed, such as when the testing library renders
   * another: what waits in the shell is the new app's then.
   */
  #destroyed = false;
  /** One of each at a time: another that's asked for runs after it. */
  #reading = false;
  #readAgain = false;
  #delivering = false;
  #deliverAgain = false;

  /**
   * Whether the app can reach its watch app now. It stays up to date, and
   * leaves `starting` within seconds: a phone that never answers is
   * `unavailable`.
   */
  readonly status: Signal<WatchAppStatus> = this.#status.asReadonly();

  /**
   * What the watch app last set as its state, also before the app started, or
   * undefined when it has set none. With several watches on Android, the
   * latest from any of them.
   */
  readonly state: Signal<WatchValue | undefined> = this.#state.asReadonly();

  constructor() {
    const appState = inject(LynxAppState);
    this.#setStatus('starting');
    // The shell sends the event when anything changes, and keeps what arrives
    // until it's read. Listening before the first read means none is missed.
    const emitter =
      inject(LynxNativeModule).getJSModule<GlobalEventEmitter>(
        'GlobalEventEmitter',
      );
    const listener = () => void this.#read();
    const added = Promise.resolve().then(() =>
      emitter?.addListener(WATCH_APP_EVENT, listener),
    );
    void added
      .catch(() => {
        // Without a background thread there are no global events to hear.
      })
      .then(() => this.#read());
    // Android doesn't tell an app that a watch came or went.
    effect(() => {
      if (appState.active()) untracked(() => void this.#read());
    });
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      clearTimeout(this.#startLimit);
      clearTimeout(this.#handlerLimit);
      clearTimeout(this.#readLimit);
      void added
        .then(() => emitter?.removeListener(WATCH_APP_EVENT, listener))
        .catch(() => {
          // Without a background thread nothing was added.
        });
    });
  }

  /**
   * Sets what the watch app should show, in place of what was set before. The
   * watch gets the latest once it can be reached, also after the app has
   * closed, and may miss the ones in between.
   *
   * It resolves once the phone has it, also while there's no watch or the
   * watch app isn't installed: it's sent when there is one.
   *
   * @throws A `TypeError` for a value JSON can't hold, and a
   * {@link WatchAppError} for the rest: `unavailable`, `too-large` or
   * `failed`.
   */
  async setState<T>(value: T & WatchJson<T>): Promise<void> {
    await this.#call('setState', toJson(value));
  }

  /**
   * Queues a message for the watch app. Each one arrives, once the watch can
   * be reached, also after the app has closed. The watch can get one twice,
   * with the same id, and in another order than they were sent.
   *
   * It resolves once the phone has it, not once the watch does.
   *
   * @throws A `TypeError` for a value JSON can't hold, and a
   * {@link WatchAppError} for the rest: `unavailable`, `no-watch`, `no-app`,
   * `too-large` or `failed`.
   */
  async send<T>(value: T & WatchJson<T>): Promise<void> {
    await this.#call('send', toJson(value));
  }

  /**
   * Asks the watch app something, and resolves with its answer. On iOS the
   * watch app has to be open. Android can start it.
   *
   * @throws A `TypeError` for a value JSON can't hold, and a
   * {@link WatchAppError} for the rest, also `out-of-reach` and, after half a
   * minute, `no-answer`.
   */
  async request<T>(value: T & WatchJson<T>): Promise<WatchValue> {
    const answered = this.#call('request', toJson(value));
    let limit: ReturnType<typeof setTimeout> | undefined;
    // An answer that comes after the limit finds the race over.
    const answer = await Promise.race([
      answered,
      new Promise<never>((_, reject) => {
        limit = setTimeout(() => reject(errorOf('no-answer')), ANSWER_LIMIT_MS);
      }),
    ]).finally(() => clearTimeout(limit));
    const reply = parse(answer.reply)?.value as
      | { readonly json?: WatchValue }
      | null
      | undefined;
    if (reply?.json === undefined) {
      throw errorOf('failed', "The watch app's answer was an error.");
    }
    return reply.json;
  }

  /**
   * Calls `handler` with each message the watch app queues, one at a time,
   * also the ones that came while the app was closed.
   *
   * A message has been read, and is deleted from the phone, once every
   * handler has returned and the promises they returned have resolved. So
   * return the promise when you save it asynchronously. One whose handler
   * throws or rejects hasn't been read, nor one the app closed or reloaded
   * during: it comes again, to every handler and with the same id, the next
   * time the app starts. The error goes to the app's `ErrorHandler`.
   *
   * The next message doesn't wait for one that failed, nor for longer than
   * half a minute for one that takes its time. That one is read once its
   * handlers have finished, if the app is still running then.
   *
   * A message that has failed at ten starts of the app is dropped. Ignore
   * what you don't understand rather than throw: an older or newer watch app
   * may have sent it, and it won't read any better the next time.
   *
   * Messages wait for as long as no handler is given, up to 200 of them. The
   * oldest are dropped after that.
   *
   * Called from an injection context, such as a constructor, the handler is
   * removed when the component or service is destroyed.
   *
   * @returns A function that removes the handler.
   */
  onMessage(handler: WatchMessageHandler): () => void {
    const remove = add(this.#messageHandlers, handler);
    // Once the code giving it has finished: a constructor that calls this
    // first hasn't yet set the fields the handler reads.
    queueMicrotask(() => void this.#deliver());
    return remove;
  }

  /**
   * Answers what the watch app asks with {@link request}'s counterpart. The
   * answer is what `answer` returns, or what its promise resolves with, and
   * the watch waits up to ten seconds for it. An error goes to the app's
   * `ErrorHandler`, and the watch hears only that it failed.
   *
   * While the app is closed, nothing runs, and the watch hears `not-open`. In
   * the background it's answered as usual.
   *
   * The function given last answers. Called from an injection context, such as
   * a constructor, it's removed when the component or service is destroyed,
   * and the one before it answers again.
   *
   * @returns A function that removes it.
   */
  onRequest<T>(answer: (value: WatchValue) => T & WatchAnswer<T>): () => void {
    const remove = add(this.#requestHandlers, answer);
    queueMicrotask(() => void this.#answerRequests());
    return remove;
  }

  /**
   * Calls a method that sends something, once the phone has said whether
   * there's a watch.
   */
  async #call(method: string, json: string): Promise<Answer> {
    if (untracked(this.#status) === 'starting') {
      await new Promise<void>((resolve) => void this.#waiting.push(resolve));
    }
    const answer = await callModule(method, [json]);
    if (!answer) throw errorOf('unavailable');
    if (answer.error !== undefined) throw errorOf(answer.error, answer.message);
    return answer;
  }

  #setStatus(status: WatchAppStatus): void {
    if (status === 'starting' && !this.#gaveUp) {
      this.#status.set(status);
      this.#startLimit ??= setTimeout(() => {
        this.#setStatus('unavailable');
        this.#gaveUp = true;
      }, START_LIMIT_MS);
      return;
    }
    if (status !== 'starting') {
      clearTimeout(this.#startLimit);
      this.#startLimit = undefined;
      this.#gaveUp = false;
      this.#status.set(status);
    }
    for (const go of this.#waiting.splice(0)) go();
  }

  /**
   * Asks the shell how things are, and for what waits there.
   */
  async #read(): Promise<void> {
    if (this.#reading) {
      this.#readAgain = true;
      return;
    }
    this.#reading = true;
    do {
      this.#readAgain = false;
      this.#update(await callModule('status'));
    } while (this.#readAgain);
    this.#reading = false;
  }

  #update(answer: Answer | undefined): void {
    if (this.#destroyed) return;
    const status = statusOf(answer);
    this.#setStatus(status);
    if (answer?.state !== this.#stateJson) {
      const state = parse(answer?.state);
      if (state) {
        this.#stateJson = answer!.state as string;
        this.#state.set(state.value);
      }
    }
    if (answer?.unread === true && !isHeadless()) {
      if (this.#messageHandlers.size > 0) void this.#deliver();
      else this.#warnUnread();
    }
    if (answer?.asked === true) void this.#answerRequests();
  }

  /**
   * Hands the messages waiting in the shell to the handlers, and has it delete
   * the ones they've read.
   */
  async #deliver(): Promise<void> {
    if (this.#delivering) {
      this.#deliverAgain = true;
      return;
    }
    this.#delivering = true;
    let more = true;
    while (more) {
      this.#deliverAgain = false;
      more = (await this.#deliverSome()) || this.#deliverAgain;
    }
    this.#delivering = false;
  }

  /**
   * Delivers what the shell hands over at a time. Returns whether there may
   * be more.
   */
  async #deliverSome(): Promise<boolean> {
    if (!this.#canDeliver()) return false;
    const messages = itemsOf(
      (await callModule('messages', [Array.from(this.#leftForNextStart)]))
        ?.messages,
    );
    for (const message of messages) {
      if (!this.#canDeliver()) return false;
      if (typeof message?.id !== 'string') return false;
      const { id } = message;
      const parsed = parse(message.json);
      // What isn't JSON will never be, so it goes as if it had been read.
      const isRead = !parsed || (await this.#hand({ id, value: parsed.value }));
      // The app was destroyed while its handler ran, so the next one gets it.
      if (this.#destroyed) return false;
      if (isRead) await this.#delete(id);
      else await this.#countTry(id);
    }
    return messages.length > 0;
  }

  /**
   * Has the shell delete a message, and forgets how often it failed.
   */
  async #delete(id: string): Promise<void> {
    const deleted = await callModule('read', [id]);
    if (!deleted || deleted.error !== undefined) this.#leftForNextStart.add(id);
    const tries = await this.#readTries();
    if (tries.delete(id)) await this.#saveTries(tries);
  }

  /**
   * Leaves a message that wasn't read for the next start, or drops it when
   * this was its last.
   */
  async #countTry(id: string): Promise<void> {
    this.#leftForNextStart.add(id);
    const tries = await this.#readTries();
    const count = (tries.get(id) ?? 0) + 1;
    if (count >= MOST_TRIES) {
      warn(
        `LynxWatchApp dropped a message from the watch app: onMessage()'s handlers failed on it at ${MOST_TRIES} starts of the app. Have them ignore what they don't understand, which an older or newer watch app may have sent, rather than throw.`,
      );
      return this.#delete(id);
    }
    // At the end, so the first is the one that failed longest ago.
    tries.delete(id);
    tries.set(id, count);
    // A message can go without the app having read it, such as with its
    // watch. No more than the shell keeps can still be there.
    for (const old of tries.keys()) {
      if (tries.size <= MOST_WAITING) break;
      tries.delete(old);
    }
    await this.#saveTries(tries);
  }

  /**
   * Reads the tries once, and has everyone change the same ones.
   */
  #readTries(): Promise<Map<string, number>> {
    return (this.#tries ??= this.#storage
      .getItem<[string, number][]>(TRIES_KEY)
      .then((saved) => new Map(saved))
      // Counting starts over when they can't be read, which only means that a
      // message gets more tries.
      .catch(() => new Map<string, number>()));
  }

  async #saveTries(tries: ReadonlyMap<string, number>): Promise<void> {
    try {
      await (tries.size > 0
        ? this.#storage.setItem(TRIES_KEY, Array.from(tries))
        : this.#storage.removeItem(TRIES_KEY));
    } catch {
      // As above: the message gets another try.
    }
  }

  /**
   * Whether this app takes messages now. One a background refresh started
   * without a screen leaves them for the one the person opens.
   */
  #canDeliver(): boolean {
    return !this.#destroyed && this.#messageHandlers.size > 0 && !isHeadless();
  }

  /**
   * Calls every handler with the message. Returns whether all have read it, as
   * far as is known when their time is up.
   */
  async #hand(message: WatchMessage): Promise<boolean> {
    const read = this.#callHandlers(message);
    const isRead = await Promise.race([
      read,
      new Promise<undefined>((resolve) => {
        this.#readLimit = setTimeout(() => resolve(undefined), READ_LIMIT_MS);
      }),
    ]);
    clearTimeout(this.#readLimit);
    if (isRead !== undefined) return isRead;
    warn(
      `LynxWatchApp handed over the next message from the watch app, since onMessage()'s handlers took more than ${READ_LIMIT_MS / 1000} seconds for one. It stays unread until the promises they returned have resolved.`,
    );
    void read.then((isReadLate) => {
      if (isReadLate && !this.#destroyed) void this.#delete(message.id);
    });
    return false;
  }

  async #callHandlers(message: WatchMessage): Promise<boolean> {
    const read = await Promise.all(
      Array.from(this.#messageHandlers, async ({ handler }) => {
        try {
          await handler(message);
          return true;
        } catch (error) {
          this.#report(error);
          return false;
        }
      }),
    );
    return read.every(Boolean);
  }

  /**
   * Answers what the watch has asked since the last time. With nothing to
   * answer it, it's left in the shell, which tells the watch once its time is
   * up.
   */
  async #answerRequests(): Promise<void> {
    if (this.#destroyed || this.#requestHandlers.size === 0 || isHeadless()) {
      return;
    }
    const requests = itemsOf((await callModule('requests'))?.requests);
    await Promise.all(requests.map((request) => this.#answer(request)));
  }

  async #answer(request: Item): Promise<void> {
    const id = request?.id;
    let json: string;
    try {
      const last = Array.from(this.#requestHandlers).pop();
      const asked = parse(request?.json);
      if (!last || !asked)
        throw errorOf('failed', "Nothing could answer the watch's request.");
      json = toJson(await last.handler(asked.value));
    } catch (error) {
      this.#report(error);
      await callModule('refuse', [id]);
      return;
    }
    await callModule('answer', [id, json]);
  }

  #report(error: unknown): void {
    try {
      this.#errorHandler.handleError(error);
    } catch {
      // An ErrorHandler that throws: its own error has nowhere left to go, and
      // the other messages still have to be handed over.
    }
  }

  /**
   * Says once, in development, that messages wait and nothing takes them:
   * they'd wait until the phone drops the oldest.
   */
  #warnUnread(): void {
    this.#handlerLimit ??= setTimeout(() => {
      if (this.#messageHandlers.size > 0) return;
      warn(
        'The watch app has sent messages, and nothing reads them. Give LynxWatchApp.onMessage() a function as the app starts. They wait on the phone until then, up to 200 of them.',
      );
    }, HANDLER_LIMIT_MS);
  }
}
