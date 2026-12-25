import {
  type LynxEvent,
  LynxErrorEvent,
  LynxPromiseRejectionEvent,
} from './global-events/event';

/**
 * Errors nothing caught, and what happens to them.
 *
 * In a browser, an exception that escapes a task, such as a timer's callback,
 * is "reported": the window hears an `error` event and, unless a listener
 * cancels it, the console logs it. Angular's
 * `provideBrowserGlobalErrorListeners()`, which `ng new` puts in every app's
 * config, listens for it on `inject(DOCUMENT).defaultView`, hands the error to
 * the app's `ErrorHandler` and cancels the event. That's how an error thrown
 * in an RxJS subscriber reaches `ErrorHandler`: RxJS throws it again from a
 * `setTimeout`.
 *
 * Lynx's main thread (its Lepus engine) fires no such event, and calls no
 * `globalThis.onerror` either: an exception that escapes a call into
 * JavaScript goes straight to the host's error reporting (`QuickContext::
 * InternalCall` calls `ReportErrorWithMsg` in Lynx core). So the runtime
 * catches what the main thread's timers' callbacks throw itself
 * (installBrowserTimers) and reports it as a browser does
 * (reportUncaughtError), on the window that `DOCUMENT`'s `defaultView` is
 * (global-events/window.ts). An `Error` that escapes any other call, and a
 * promise rejected with nothing handling it, are heard of as Lynx reports them
 * (unhandled-rejections.ts), and reported here too (reportUncaughtError,
 * reportUnhandledRejection).
 */

/**
 * Keeps the on-device debug string up to date. There's no console on a
 * device, so components can show this global in a `<text>`.
 */
export const recordLastError = (err: Error): void => {
  (globalThis as any).__lynxLastError =
    `${err.name}: ${err.message}\n${err.stack ?? ''}`;
};

/**
 * `value` as text, whatever it is: a promise can be rejected with anything.
 */
const textOf = (value: unknown): string => {
  try {
    return String(value);
  } catch {
    // An object with no toString(), as Object.create(null) makes.
    return Object.prototype.toString.call(value);
  }
};

/**
 * Forwards an error to Lynx's native error reporting where it exists.
 * errorCode 1101 = ErrCode::LYNX_ERROR_CODE_LEPUS (React Lynx's convention).
 * Does nothing off-device, where `_ReportError` is absent.
 */
export const reportToNative = (err: Error): void => {
  if (typeof _ReportError === 'function') {
    _ReportError(err, { errorCode: 1101 });
  }
};

/**
 * The error or the rejection's reason whose event is being dispatched, if
 * Lynx has reported it to the host itself. In an object, as `undefined` is a
 * reason.
 */
let reportedByLynx: { value: unknown } | undefined;

/**
 * What happens to an error that nothing handled, which a browser logs to its
 * console: it's saved for on-screen diagnostics and reported to Lynx, unless
 * Lynx has done that already. `thrown` holds the value `err` stands for,
 * when that isn't an Error.
 */
export const reportUnhandledError = (
  err: Error,
  thrown: { value: unknown } = { value: err },
): void => {
  recordLastError(err);
  if (!reportedByLynx || !Object.is(reportedByLynx.value, thrown.value)) {
    reportToNative(err);
  }
};

/**
 * The error an `unhandledrejection` event's reason stands for.
 */
export const rejectionError = (reason: unknown): Error =>
  reason instanceof Error
    ? reason
    : new Error(`Unhandled rejection: ${textOf(reason)}`);

/** Whether dispatchUnhandled is dispatching its event. */
let dispatching = false;

/**
 * Whether the window's `error` event for an uncaught error, or its
 * `unhandledrejection` event, is being dispatched. A listener that throws
 * during it has its error reported without another event (see
 * event-target.ts): a browser does the same, or an `ErrorHandler` that throws
 * would report errors forever.
 */
export const isReportingUncaughtError = (): boolean => dispatching;

/**
 * Dispatches `event` at the window, and returns whether a listener took the
 * error, by canceling it. None can while another such event is dispatched
 * (isReportingUncaughtError), or before the runtime has made the global a
 * window.
 */
const dispatchUnhandled = (event: LynxEvent): boolean => {
  const target = globalThis as unknown as {
    dispatchEvent?: (event: LynxEvent) => unknown;
  };
  if (dispatching || typeof target.dispatchEvent !== 'function') return false;
  dispatching = true;
  try {
    target.dispatchEvent(event);
  } finally {
    dispatching = false;
  }
  return event.defaultPrevented;
};

/**
 * Dispatches `event` for `value` at the window (dispatchUnhandled), and calls
 * `onNotTaken` if no listener took it. Lynx isn't told of `value` meanwhile if
 * it has `reported` it itself.
 */
const dispatchReported = (
  event: LynxEvent,
  value: unknown,
  reported: boolean,
  onNotTaken: () => void,
): void => {
  reportedByLynx = reported ? { value } : undefined;
  try {
    if (!dispatchUnhandled(event)) onNotTaken();
  } finally {
    reportedByLynx = undefined;
  }
};

/**
 * Reports an error that nothing caught, as a browser does: the window hears a
 * cancelable `error` event and, unless a listener cancels it, the error is
 * saved and reported to Lynx (reportUnhandledError). Angular's listener
 * cancels it once the app's `ErrorHandler` has it, and `LynxErrorHandler`
 * reports it to Lynx itself, so it reaches Lynx once either way.
 *
 * @param error - What was thrown.
 * @param reported - Whether Lynx has reported it to the host itself, so
 * nothing here reports it again.
 */
export const reportUncaughtError = (error: unknown, reported = false): void => {
  const err =
    error instanceof Error ? error : new Error(String(error), { cause: error });
  const event = new LynxErrorEvent('error', {
    cancelable: true,
    message: err.message,
    error,
  });
  dispatchReported(event, error, reported, () => reportUnhandledError(err));
};

/**
 * Reports a promise rejected with nothing handling it, as a browser does: the
 * window hears a cancelable `unhandledrejection` event and, unless a listener
 * cancels it, the reason is saved. Angular's listener hands it to the app's
 * `ErrorHandler`.
 *
 * @param reason - What the promise was rejected with.
 * @param promise - The promise, where it's known. The event has one rejected
 * with the same reason otherwise.
 * @param reported - Whether Lynx has reported the rejection to the host
 * itself. It's reported once either way.
 */
export const reportUnhandledRejection = (
  reason: unknown,
  promise: Promise<unknown> | undefined,
  reported: boolean,
): void => {
  let rejected = promise;
  if (!rejected) {
    rejected = Promise.reject(reason);
    // Handled, so it isn't an unhandled rejection of its own.
    rejected.catch(() => {});
  }
  const event = new LynxPromiseRejectionEvent('unhandledrejection', {
    cancelable: true,
    promise: rejected,
    reason,
  });
  dispatchReported(event, reason, reported, () =>
    reportUnhandledError(rejectionError(reason), { value: reason }),
  );
};

/** Marks a global whose timers report their errors, so it's done once. */
export const BROWSER_TIMERS_INSTALLED = Symbol.for(
  '@blotch/angular-lynx/timer-error-reporting',
);

type Callback = (...args: unknown[]) => unknown;

/**
 * `setTimeout` or `setInterval` as installBrowserTimers finds and leaves it.
 * Every argument is `unknown` because the wrapper takes what a browser's
 * timers take, which is anything: a string for code, a delay that isn't a
 * number (RxJS's `undefined`), and the callback's own arguments after it.
 */
export type BrowserTimer = (
  callback: unknown,
  delay?: unknown,
  ...args: unknown[]
) => unknown;

/** `requestAnimationFrame` as installBrowserTimers finds and leaves it. */
export type BrowserFrameRequest = (callback: unknown) => unknown;

/**
 * The global whose timers installBrowserTimers wraps: Lynx's main-thread
 * `globalThis`, or a test's stand-in for it. Each timer is optional because
 * a global may lack one, and the wrapper skips it then.
 */
export type BrowserTimersTarget = {
  setTimeout?: BrowserTimer;
  setInterval?: BrowserTimer;
  requestAnimationFrame?: BrowserFrameRequest;
  [BROWSER_TIMERS_INSTALLED]?: boolean;
};

/**
 * `callback`, reporting what it throws as an uncaught error rather than
 * letting it reach Lynx unseen.
 */
const reportingErrorsOf =
  (callback: Callback) =>
  (...args: unknown[]): unknown => {
    try {
      return callback(...args);
    } catch (error) {
      reportUncaughtError(error);
      return undefined;
    }
  };

/**
 * A timer's delay as a browser takes it: a number of milliseconds, with
 * anything else, or a negative one, as 0. Lynx's main-thread timers throw
 * for a delay that isn't a number ("param 1 should be Number",
 * renderer_functions.cc in Lynx core), and RxJS passes `undefined`: it
 * reports an error a subscriber throws with `setTimeout(handler, timeout)`,
 * with no timeout. That call threw inside the subscriber, so the error never
 * reached the window, and code after the subscription didn't run.
 *
 * A fraction is dropped, as a browser's WebIDL `long` conversion does: Lynx's
 * timers fire at once for a delay with one (750.5 waited 2 ms on Android, 0
 * on iOS), so a backoff with jitter retried hundreds of times a second.
 */
const delayOf = (delay: unknown): number => {
  const ms = Number(delay);
  return Number.isFinite(ms) && ms > 0 ? Math.trunc(ms) : 0;
};

/**
 * `setTimeout` or `setInterval` as a browser has it: any delay, the
 * arguments after it passed to the callback (Lynx's pass the callback an
 * empty object), and what the callback throws reported as an uncaught error.
 */
const browserTimer =
  (schedule: BrowserTimer): BrowserTimer =>
  (callback, delay, ...args) =>
    // Called bare, as before: a browser's timers throw when `this` isn't
    // the window, and Lynx's ignore it.
    typeof callback === 'function'
      ? schedule(
          reportingErrorsOf(() => (callback as Callback)(...args)),
          delayOf(delay),
        )
      : schedule(callback, delay, ...args);

/**
 * Makes `target`'s timers behave as a browser's (browserTimer), and what the
 * callbacks of them and of `requestAnimationFrame` throw reach the window as
 * an `error` event (reportUncaughtError). For Lynx's main thread only: a
 * browser, the web preview's included, fires the event itself.
 */
export const installBrowserTimers = (target: BrowserTimersTarget): void => {
  if (target[BROWSER_TIMERS_INSTALLED]) return;
  target[BROWSER_TIMERS_INSTALLED] = true;
  for (const name of ['setTimeout', 'setInterval'] as const) {
    const schedule = target[name];
    if (typeof schedule === 'function') target[name] = browserTimer(schedule);
  }
  const requestFrame = target.requestAnimationFrame;
  if (typeof requestFrame === 'function') {
    target.requestAnimationFrame = (callback) =>
      requestFrame(
        typeof callback === 'function'
          ? reportingErrorsOf(callback as Callback)
          : callback,
      );
  }
};
