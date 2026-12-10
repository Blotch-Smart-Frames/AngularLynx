import { LynxErrorEvent } from './global-events/event';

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
 * (installTimerErrorReporting) and reports it as a browser does
 * (reportUncaughtError), on the window that `DOCUMENT`'s `defaultView` is
 * (global-events/window.ts).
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
 * What happens to an error that nothing handled, which a browser logs to its
 * console: it's saved for on-screen diagnostics and reported to Lynx.
 */
export const reportUnhandledError = (err: Error): void => {
  recordLastError(err);
  reportToNative(err);
};

/** Whether reportUncaughtError is dispatching its `error` event. */
let dispatching = false;

/**
 * Whether the window's `error` event for an uncaught error is being
 * dispatched. A listener that throws during it has its error reported
 * without another event (see event-target.ts): a browser does the same, or an
 * `ErrorHandler` that throws would report errors forever.
 */
export const isReportingUncaughtError = (): boolean => dispatching;

/**
 * Reports an error that nothing caught, as a browser does: the window hears a
 * cancelable `error` event and, unless a listener cancels it, the error is
 * saved and reported to Lynx (reportUnhandledError). Angular's listener
 * cancels it once the app's `ErrorHandler` has it, and `LynxErrorHandler`
 * reports it to Lynx itself, so it reaches Lynx once either way.
 */
export const reportUncaughtError = (error: unknown): void => {
  const err =
    error instanceof Error ? error : new Error(String(error), { cause: error });
  const target = globalThis as unknown as {
    dispatchEvent?: (event: LynxErrorEvent) => unknown;
  };
  if (dispatching || typeof target.dispatchEvent !== 'function') {
    reportUnhandledError(err);
    return;
  }
  const event = new LynxErrorEvent('error', {
    cancelable: true,
    message: err.message,
    error,
  });
  dispatching = true;
  try {
    target.dispatchEvent(event);
  } finally {
    dispatching = false;
  }
  if (!event.defaultPrevented) reportUnhandledError(err);
};

/** Marks a global whose timers report their errors, so it's done once. */
const INSTALLED = Symbol.for('@blotch/angular-lynx/timer-error-reporting');

/** The main thread's functions that call back later, from a task of their own. */
const SCHEDULERS = ['setTimeout', 'setInterval', 'requestAnimationFrame'];

/**
 * `callback`, reporting what it throws as an uncaught error rather than
 * letting it reach Lynx unseen.
 */
const reportingErrorsOf =
  (callback: (...args: unknown[]) => unknown) =>
  (...args: unknown[]): unknown => {
    try {
      return callback(...args);
    } catch (error) {
      reportUncaughtError(error);
      return undefined;
    }
  };

/**
 * Makes what the callbacks of `target`'s timers throw reach the window as an
 * `error` event (reportUncaughtError), as a browser's timers do. For Lynx's
 * main thread only: a browser, the web preview's included, fires the event
 * itself.
 */
export const installTimerErrorReporting = (
  target: Record<string | symbol, any>,
): void => {
  if (target[INSTALLED]) return;
  target[INSTALLED] = true;
  for (const name of SCHEDULERS) {
    const schedule = target[name] as
      | ((callback: unknown, ...rest: unknown[]) => unknown)
      | undefined;
    if (typeof schedule !== 'function') continue;
    // Called bare, as before: a browser's timers throw when `this` isn't
    // the window, and Lynx's ignore it.
    target[name] = (callback: unknown, ...rest: unknown[]): unknown =>
      schedule(
        typeof callback === 'function'
          ? reportingErrorsOf(callback as (...args: unknown[]) => unknown)
          : callback,
        ...rest,
      );
  }
};
