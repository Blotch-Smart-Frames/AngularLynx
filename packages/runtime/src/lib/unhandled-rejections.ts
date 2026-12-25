import {
  reportUncaughtError,
  reportUnhandledRejection,
} from './uncaught-errors';

/**
 * Hears of what Lynx's main thread reports to the host and tells no
 * JavaScript, though a browser tells its window: the promises rejected with
 * nothing handling them (an `unhandledrejection` event), and the exceptions
 * that escape Lynx's calls into JavaScript (an `error` event).
 *
 * PrimJS, the main thread's engine, keeps the list of them itself, and Lynx
 * reports each to the host once the microtasks have run (`QuickContext::
 * InternalCall` and `EvalLepusPendingTask`, quick_context.cc in Lynx core).
 * It has no hook for them, and wrapping `Promise` would miss the promises of
 * `async` functions, which are the engine's own. But on the way it runs
 * JavaScript of ours, for the rejections nothing handles and no others, so
 * nothing here costs a promise anything until one is rejected:
 *
 * - Lynx turns the reason into text for its report (`LEPUS_ToCString`), which
 *   for an `Error` calls its `Symbol.toPrimitive` method, with the error
 *   itself. The engine has decided by then: a rejection handled later in the
 *   same microtasks is off its list.
 * - A reason that isn't an `Error` (a string, or an RxJS `EmptyError`, whose
 *   class ES5 code builds) is wrapped in one as the promise is rejected, with
 *   the promise as `new.target` (`fulfill_or_reject_promise`, quickjs.cc), so
 *   the engine reads `promise.prototype`.
 *
 * An `Error` that escapes a call is made text of the same way, whatever the
 * call: an element's event, a list asking for a row, a UI method's callback or
 * a message from the background thread, as all go through `InternalCall`. What
 * tells it from a rejection is that Lynx then reads the error's
 * `__error_code__`, for an exception and not for a rejection. Anything else
 * that's thrown, such as a string, runs no JavaScript on the way, so only
 * Lynx's report has it.
 *
 * None of these is an API. Should a new Lynx stop doing one of the first two,
 * those rejections go to Lynx's report alone, as they all did before. Should
 * it stop reading the code, or make text of an error somewhere new, the window
 * hears of exceptions as rejections. The E2E flow `globals.yaml` fails for
 * each.
 */

/** What the engine told of, waiting for the task to report it. */
type Report = {
  /** What was thrown, or what the promise was rejected with. */
  reason: unknown;
  /** Absent for an `Error`: the engine hands over the reason alone. */
  promise?: Promise<unknown>;
  /** Whether Lynx has reported it to the host itself. */
  reportedByLynx: boolean;
  /** Whether it's an exception that escaped a call, not a rejection. */
  escaped: boolean;
  /** Whether the promise was handled after all. */
  handled: boolean;
};

/** Marks a realm whose rejections are heard, so it's done once. */
export const REJECTIONS_HEARD = Symbol.for(
  '@blotch/angular-lynx/unhandled-rejections',
);

/**
 * The name the stack shows for the method the engine calls. A string, which
 * the minifier keeps.
 */
const HOOK_NAME = 'angularLynxRejectionReason';

/**
 * Lynx's functions that run JavaScript before they return, and so report what
 * goes wrong in it: a flush has a list ask for its rows, and the other two
 * evaluate a lazy bundle's code and run the waiting microtasks.
 */
const RUNS_JAVASCRIPT = [
  '__FlushElementTree',
  '__QueryComponent',
  '__LoadLepusChunk',
];

/**
 * The name the stack shows for the function that calls one of them
 * (nameCallsIntoLynx). A string, which the minifier keeps.
 */
const LYNX_CALL_NAME = 'angularLynxCallsLynx';

/** The line of the stack for that function. */
const LYNX_CALL_LINE = new RegExp(`^\\s*at ${LYNX_CALL_NAME} \\(`);

/**
 * Whether Lynx called the hook whose stack this is, rather than JavaScript
 * that makes a string of an error (`String(error)`, `console.error(error)`),
 * which has a line of its own under the hook's. Lynx has none, unless it's
 * reporting for a call it made during one of its own functions, such as a list
 * asking for a row during `__FlushElementTree()`. The line is then that of the
 * function that calls it (nameCallsIntoLynx).
 */
export const isCalledByLynx = (stack: string): boolean => {
  const lines = stack.split('\n');
  const hook = lines.findIndex((line) => line.includes(HOOK_NAME));
  if (hook === -1) return false;
  const caller = lines[hook + 1];
  return !caller?.trim() || LYNX_CALL_LINE.test(caller);
};

/**
 * Has each of Lynx's functions that run JavaScript called from a function whose
 * name the stack shows. Lynx's own have no line in PrimJS's stacks
 * (`LEPUS_NewCFunctionData`), so what Lynx reports during one would look like
 * its caller making a string of the error. The named function does nothing but
 * call Lynx's, so only Lynx can be between it and the hook.
 */
const nameCallsIntoLynx = (): void => {
  const target = globalThis as unknown as Record<string, unknown>;
  for (const name of RUNS_JAVASCRIPT) {
    const lynxFunction = target[name];
    if (typeof lynxFunction !== 'function') continue;
    target[name] = {
      [LYNX_CALL_NAME](...args: unknown[]): unknown {
        // As many arguments as it's given: Lynx counts them.
        return lynxFunction(...args);
      },
    }[LYNX_CALL_NAME];
  }
};

/**
 * `value` as a primitive the way JavaScript makes one of an object without a
 * `Symbol.toPrimitive` method, which errors had until this module gave them
 * one.
 */
const ordinaryToPrimitive = (value: any, hint: string): unknown => {
  const names =
    hint === 'string' ? ['toString', 'valueOf'] : ['valueOf', 'toString'];
  for (const name of names) {
    if (typeof value[name] !== 'function') continue;
    const result = value[name]();
    if (
      result === null ||
      (typeof result !== 'object' && typeof result !== 'function')
    ) {
      return result;
    }
  }
  throw new TypeError('Cannot convert object to primitive value');
};

/**
 * Whether the engine counts `value` as an `Error`, which it decides by how the
 * object was made. One that only inherits from `Error`, as ES5 code builds
 * RxJS's `EmptyError`, isn't one.
 */
const isEngineError = (value: object): boolean =>
  // A tag, such as a DOMException's, hides the answer. Those are errors. Looked
  // for first, as toString() reads it, and a getter for it can throw.
  Symbol.toStringTag in value ||
  Object.prototype.toString.call(value) === '[object Error]';

/**
 * Has the window hear an `unhandledrejection` event for each promise that's
 * rejected with nothing handling it (reportUnhandledRejection), and an `error`
 * event for each `Error` that escapes a call of Lynx's (reportUncaughtError).
 * For Lynx's main thread only: a browser, the web preview's included, fires
 * both itself.
 */
export const installUnhandledRejections = (): void => {
  const errorPrototype = Error.prototype as any;
  const promisePrototype = Promise.prototype as any;
  if (errorPrototype[REJECTIONS_HEARD]) return;
  Object.defineProperty(errorPrototype, REJECTIONS_HEARD, {
    configurable: true,
    value: true,
  });
  nameCallsIntoLynx();

  /** The error Lynx last made text of, until it's known why it did. */
  let lastError: Report | undefined;
  /** Whether the engine is wrapping a reason that isn't an `Error`. */
  let wrapping = false;

  /**
   * An `__error_code__` property that tells of Lynx reading it, which says
   * the error it last made text of escaped a call (LepusErrorHelper::
   * GetErrorCode in Lynx core).
   */
  const codeProperty = (
    code: unknown,
    enumerable = false,
  ): PropertyDescriptor => ({
    configurable: true,
    enumerable,
    get(this: Error) {
      if (lastError?.reason === this) lastError.escaped = true;
      return code;
    },
    // Setting it gives the error a property, as without this accessor.
    set(this: Error, value: unknown) {
      Reflect.defineProperty(this, '__error_code__', {
        configurable: true,
        enumerable: true,
        writable: true,
        value,
      });
    },
  });

  /**
   * Reports it from a task of its own: Lynx is in the middle of its report
   * here, and an app's ErrorHandler can do anything. A task for each, so one
   * that can't be read, as its `message` is a getter that throws, doesn't take
   * the ones after it along.
   */
  const report = (heard: Report): void => {
    setTimeout(() => {
      if (lastError === heard) lastError = undefined;
      if (heard.escaped) {
        reportUncaughtError(heard.reason, heard.reportedByLynx);
      } else if (!heard.handled) {
        reportUnhandledRejection(
          heard.reason,
          heard.promise,
          heard.reportedByLynx,
        );
      }
    }, 0);
  };

  const hook = {
    [HOOK_NAME](this: Error, hint: string): unknown {
      // The stack is read here, not in a helper, so the line under the hook's
      // is the caller's whatever the minifier inlines.
      if (
        hint === 'string' &&
        !wrapping &&
        isCalledByLynx(String(new Error().stack))
      ) {
        lastError = {
          reason: this,
          reportedByLynx: true,
          // Lynx reads the code of what the engine counts as an Error alone.
          // Anything else can only have escaped a call: a rejection with it
          // has a wrapper, which is what Lynx makes text of.
          escaped: !isEngineError(this),
          handled: false,
        };
        report(lastError);
        // An error Lynx's own functions throw, such as an element function
        // given a bad argument, has a code of its own (QuickContext::
        // ReportFatalError), which Lynx would read without the prototype's
        // accessor hearing of it.
        const own = Reflect.getOwnPropertyDescriptor(this, '__error_code__');
        if (own && 'value' in own) {
          Reflect.defineProperty(
            this,
            '__error_code__',
            codeProperty(own.value, own.enumerable),
          );
        }
      }
      return ordinaryToPrimitive(this, hint);
    },
  }[HOOK_NAME];
  Object.defineProperty(errorPrototype, Symbol.toPrimitive, {
    configurable: true,
    writable: true,
    value: hook,
  });

  // For the errors without a code, which an app's are.
  Object.defineProperty(
    errorPrototype,
    '__error_code__',
    codeProperty(undefined),
  );

  /**
   * Waits to see whether `promise`, which the engine is rejecting with a
   * reason that isn't an `Error`, is handled, and reports it if not. Returns
   * the prototype for the engine's wrapper.
   *
   * JavaScript that reads `prototype` on a promise, such as a debug printer,
   * looks the same from here. If that promise is rejected, it's reported
   * unless it's handled after the read: whether it was before can't be told,
   * and Lynx no longer reports it, as the then() below handles it.
   */
  const watchRejection = (promise: Promise<unknown>): object | undefined => {
    wrapping = true;
    // The engine has made the wrapper by the next microtask. The promise can't
    // say when: if it was JavaScript that read this, it may never be rejected,
    // and the hook would skip every `Error` from then on.
    void Promise.resolve().then(() => {
      wrapping = false;
    });
    const { constructor } = promise;
    const rejection: Report = {
      reason: undefined,
      promise,
      reportedByLynx: false,
      escaped: false,
      handled: false,
    };
    // Handling a promise (`then()`, `catch()`, `await`, `Promise.all()`)
    // reads its `constructor`. The engine's list can't say here whether
    // that happened: it leaves out a wrapped reason with no stack, such as
    // a string an `async` function throws after an `await`.
    let ownRead = true;
    const watched = Reflect.defineProperty(promise, 'constructor', {
      configurable: true,
      get() {
        // For the then() below, which isn't the app handling it.
        if (ownRead) return Promise;
        rejection.handled = true;
        return constructor;
      },
    });
    // A frozen promise can't be watched. Lynx's report of the wrapper, an
    // `Error` like any other then, still tells of it.
    if (!watched) return undefined;
    // The reason, which the engine doesn't hand over. The promise joins the
    // engine's list after this, so it stays unhandled there.
    Promise.prototype.then.call(promise, undefined, (reason) => {
      rejection.reason = reason;
      report(rejection);
    });
    ownRead = false;
    // The wrapper's prototype: the wrapper is an error to Lynx's report,
    // which isn't to be taken for the app's.
    return Object.create(errorPrototype, {
      [Symbol.toPrimitive]: {
        value(this: Error, hint: string) {
          rejection.reportedByLynx = true;
          return ordinaryToPrimitive(this, hint);
        },
      },
    });
  };
  Object.defineProperty(promisePrototype, 'prototype', {
    configurable: true,
    get(this: unknown) {
      return this instanceof Promise ? watchRejection(this) : undefined;
    },
  });
};
