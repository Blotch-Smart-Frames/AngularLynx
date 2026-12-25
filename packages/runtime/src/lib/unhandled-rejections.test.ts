import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  LynxErrorEvent,
  LynxPromiseRejectionEvent,
} from './global-events/event';
import { LynxErrorHandler } from './error-handler/lynx-error-handler';
import {
  installUnhandledRejections,
  isCalledByLynx,
  REJECTIONS_HEARD,
} from './unhandled-rejections';

/**
 * Node's engine has none of PrimJS's ways (see unhandled-rejections.ts), so
 * these tests do what PrimJS and Lynx core do, step by step. The E2E flow
 * globals.yaml checks that they still do it, on a phone.
 */

/**
 * `value` as text, with no JavaScript under the call, as Lynx has none.
 */
const textForLynx = (value: unknown): string => {
  const limit = Error.stackTraceLimit;
  // Leaves the hook's own line alone in the stack it reads.
  Error.stackTraceLimit = 1;
  try {
    return String(value);
  } finally {
    Error.stackTraceLimit = limit;
  }
};

/**
 * Lynx's report of a rejection (GetExceptionMessage in quick_context.cc).
 */
const lynxReportsRejection = (error: Error): string => textForLynx(error);

/**
 * Its report of an exception that escaped a call, which reads the code.
 */
const lynxReportsEscape = (error: Error): unknown => {
  textForLynx(error);
  return (error as { __error_code__?: unknown }).__error_code__;
};

/**
 * What PrimJS does as `promise` is rejected with a reason that isn't an
 * `Error` and nothing handles it (fulfill_or_reject_promise and
 * js_error_constructor in quickjs.cc). Returns the wrapper it lists.
 */
const engineWraps = (promise: Promise<unknown>, reason: unknown): Error => {
  const prototype = (promise as { prototype?: object }).prototype;
  const wrapper = new Error(textForLynx(reason));
  return Object.setPrototypeOf(wrapper, prototype ?? Error.prototype);
};

/**
 * A promise rejected with `reason`, which Node is told is handled.
 */
const rejected = (reason: unknown): Promise<unknown> => {
  const promise = Promise.reject(reason);
  // Not catch(), which would read the promise's constructor.
  void promise.then(undefined, () => {});
  return promise;
};

/**
 * An error as Lynx's own functions throw, for a bad argument say, with a code
 * of its own (QuickContext::ReportFatalError in quick_context.cc).
 */
const errorFromLynx = (): Error & { __error_code__?: number } =>
  Object.defineProperty(
    new Error('param 1 should be Number'),
    '__error_code__',
    {
      configurable: true,
      enumerable: true,
      value: 1101,
    },
  );

const microtasks = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const report = vi.fn();
/** The rejections the window heard of, and the exceptions. */
let events: LynxPromiseRejectionEvent[];
let errors: LynxErrorEvent[];
/** What the window's listener does with each event. */
let listener: (event: LynxPromiseRejectionEvent | LynxErrorEvent) => void;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  events = [];
  errors = [];
  listener = (event) => event.preventDefault();
  vi.stubGlobal('_ReportError', report);
  vi.stubGlobal(
    'dispatchEvent',
    (event: LynxPromiseRejectionEvent | LynxErrorEvent) => {
      if (event.type === 'error') errors.push(event as LynxErrorEvent);
      else events.push(event as LynxPromiseRejectionEvent);
      listener(event);
    },
  );
  installUnhandledRejections();
});

afterEach(() => {
  // The engine's prototypes, as they were.
  delete (Error.prototype as any)[REJECTIONS_HEARD];
  delete (Error.prototype as any)[Symbol.toPrimitive];
  delete (Error.prototype as any).__error_code__;
  delete (Promise.prototype as any).prototype;
  delete (globalThis as any).__lynxLastError;
  report.mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a promise rejected with an Error', () => {
  it('reaches the window as an unhandledrejection event', async () => {
    const error = new Error('from an async function');
    expect(lynxReportsRejection(error)).toBe('Error: from an async function');
    // Not in the middle of Lynx's report.
    expect(events).toHaveLength(0);

    vi.runAllTimers();

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'unhandledrejection',
      cancelable: true,
      reason: error,
    });
    // The engine doesn't say which promise, so it's one with that reason.
    await expect(events[0].promise).rejects.toBe(error);
  });

  it('is reported to Lynx once, by Lynx itself', () => {
    listener = () => {};
    lynxReportsRejection(new Error('nobody took it'));
    vi.runAllTimers();
    expect((globalThis as any).__lynxLastError).toContain(
      'Error: nobody took it',
    );
    expect(report).not.toHaveBeenCalled();
  });

  it('is reported for each promise', () => {
    const error = new Error('shared');
    lynxReportsRejection(error);
    lynxReportsRejection(error);
    vi.runAllTimers();
    expect(events.map(({ reason }) => reason)).toEqual([error, error]);
  });

  it("isn't made of an error an app makes text of", () => {
    const error = new Error('logged');
    expect(String(error)).toBe('Error: logged');
    expect(`${error}`).toBe('Error: logged');
    vi.runAllTimers();
    expect(events).toHaveLength(0);
  });

  it("reaches the window when one of Lynx's own functions threw it", () => {
    const error = errorFromLynx();
    lynxReportsRejection(error);
    vi.runAllTimers();
    expect(events.map(({ reason }) => reason)).toEqual([error]);
    expect(error.__error_code__).toBe(1101);
  });

  it.each([
    ['fulfilled', () => Promise.resolve(1)],
    ['pending', () => new Promise(() => {})],
  ])(
    "is still heard after JavaScript reads a %s promise's prototype",
    async (_state, make) => {
      void (make() as { prototype?: unknown }).prototype;
      await microtasks();
      const error = new Error('after');
      lynxReportsRejection(error);
      vi.runAllTimers();
      expect(events.map(({ reason }) => reason)).toEqual([error]);
    },
  );
});

describe('an exception that escapes a call of Lynx', () => {
  it('reaches the window as an error event, not a rejection', () => {
    const error = new Error('escaped');
    expect(lynxReportsEscape(error)).toBeUndefined();
    // Not in the middle of Lynx's report.
    expect(errors).toHaveLength(0);

    vi.runAllTimers();

    expect(events).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      type: 'error',
      cancelable: true,
      message: 'escaped',
      error,
    });
  });

  it('is reported to Lynx once, by Lynx itself', () => {
    listener = () => {};
    lynxReportsEscape(new Error('nobody took it'));
    vi.runAllTimers();
    expect((globalThis as any).__lynxLastError).toContain(
      'Error: nobody took it',
    );
    expect(report).not.toHaveBeenCalled();
  });

  it("isn't reported again by LynxErrorHandler", () => {
    const handler = new LynxErrorHandler();
    // As Angular's provideBrowserGlobalErrorListeners().
    listener = (event) => {
      handler.handleError((event as LynxErrorEvent).error);
      event.preventDefault();
    };
    lynxReportsEscape(new Error('taken'));
    vi.runAllTimers();
    expect((globalThis as any).__lynxLastError).toContain('Error: taken');
    expect(report).not.toHaveBeenCalled();
  });

  it("reaches the window when Lynx's own functions threw it, each time", () => {
    const error = errorFromLynx();
    expect(lynxReportsEscape(error)).toBe(1101);
    expect(lynxReportsEscape(error)).toBe(1101);
    vi.runAllTimers();
    expect(events).toHaveLength(0);
    expect(errors.map((event) => event.error)).toEqual([error, error]);
    expect(Object.keys(error)).toEqual(['__error_code__']);
  });

  it('is told from a rejection with the same error', () => {
    const error = new Error('both');
    lynxReportsEscape(error);
    lynxReportsRejection(error);
    vi.runAllTimers();
    expect(errors.map((event) => event.error)).toEqual([error]);
    expect(events.map(({ reason }) => reason)).toEqual([error]);
  });

  it("doesn't take the reports after it along when it can't be read", () => {
    const unreadable = Object.defineProperties(new Error(), {
      message: {
        get() {
          throw new Error('from the message getter');
        },
      },
      toString: { value: () => 'unreadable' },
    });
    const error = new Error('escaped after it');
    const reason = new Error('rejected after it');
    lynxReportsEscape(unreadable);
    lynxReportsEscape(error);
    lynxReportsRejection(reason);
    // On a device, the timer's wrapper reports it (installBrowserTimers).
    expect(() => vi.runAllTimers()).toThrow('from the message getter');
    vi.runAllTimers();
    expect(errors.map((event) => event.error)).toEqual([error]);
    expect(events.map((event) => event.reason)).toEqual([reason]);
  });

  it('reaches the window when its tag is a getter that throws', () => {
    const error = Object.defineProperty(
      new Error('tagged'),
      Symbol.toStringTag,
      {
        get() {
          throw new Error('from the tag getter');
        },
      },
    );
    expect(() => lynxReportsEscape(error)).not.toThrow();
    vi.runAllTimers();
    expect(errors.map((event) => event.error)).toEqual([error]);
    expect(events).toHaveLength(0);
  });

  // Lynx reads no code of these (LepusErrorHelper::GetErrorCode).
  it("reaches the window when the engine doesn't count it as an Error", () => {
    // As RxJS's EmptyError.
    const error = Object.create(Error.prototype, {
      message: { value: 'no elements' },
    });
    textForLynx(error);
    vi.runAllTimers();
    expect(errors.map((event) => event.error)).toEqual([error]);
    expect(events).toHaveLength(0);
  });
});

describe('a promise rejected with something else', () => {
  it('reaches the window with the reason and the promise', async () => {
    const reason = { status: 500 };
    const promise = rejected(reason);
    engineWraps(promise, reason);
    await microtasks();
    vi.runAllTimers();
    expect(events).toHaveLength(1);
    expect(events[0].reason).toBe(reason);
    expect(events[0].promise).toBe(promise);
  });

  it('is reported to Lynx when Lynx dropped it, having no stack', async () => {
    listener = () => {};
    engineWraps(rejected('no stack'), 'no stack');
    await microtasks();
    vi.runAllTimers();
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0][0].message).toBe(
      'Unhandled rejection: no stack',
    );
  });

  it("isn't reported again when Lynx reported its wrapper", async () => {
    listener = () => {};
    const wrapper = engineWraps(rejected('a string'), 'a string');
    await microtasks();
    expect(lynxReportsRejection(wrapper)).toBe('Error: a string');
    vi.runAllTimers();
    expect(events.map(({ reason }) => reason)).toEqual(['a string']);
    expect(report).not.toHaveBeenCalled();
  });

  it("isn't taken for an Error while the engine wraps it", async () => {
    // As RxJS's EmptyError: an error by its prototype, not to the engine.
    const reason = Object.create(Error.prototype, {
      message: { value: 'no elements' },
    });
    engineWraps(rejected(reason), reason);
    await microtasks();
    vi.runAllTimers();
    expect(events.map((event) => event.reason)).toEqual([reason]);
  });

  it.each<[string, (promise: Promise<unknown>) => unknown]>([
    ['catch()', (promise) => promise.catch(() => {})],
    ['Promise.allSettled()', (promise) => Promise.allSettled([promise, 1])],
    [
      'await',
      async (promise) => {
        try {
          await promise;
        } catch {
          // Handled.
        }
      },
    ],
  ])("isn't reported once %s has handled it", async (_name, handle) => {
    const promise = rejected('handled');
    engineWraps(promise, 'handled');
    void handle(promise);
    await microtasks();
    vi.runAllTimers();
    expect(events).toHaveLength(0);
    expect(promise.constructor).toBe(Promise);
  });

  it('has the wrapper for its reason when the promise is frozen', async () => {
    const wrapper = engineWraps(Object.freeze(rejected('frozen')), 'frozen');
    // Lynx runs them before it reports.
    await microtasks();
    lynxReportsRejection(wrapper);
    vi.runAllTimers();
    expect(events.map(({ reason }) => reason)).toEqual([wrapper]);
    expect(wrapper.message).toBe('frozen');
  });

  it("isn't taken for an exception while the engine wraps it, its promise frozen", async () => {
    const reason = Object.create(Error.prototype, {
      message: { value: 'no elements' },
    });
    engineWraps(Object.freeze(rejected(reason)), reason);
    await microtasks();
    vi.runAllTimers();
    expect(errors).toHaveLength(0);
  });

  it('that has a tag is still a rejection', () => {
    const error = Object.assign(new Error('aborted'), {
      [Symbol.toStringTag]: 'DOMException',
    });
    lynxReportsRejection(error);
    vi.runAllTimers();
    expect(errors).toHaveLength(0);
    expect(events.map(({ reason }) => reason)).toEqual([error]);
  });
});

describe('what it adds to the built-in classes', () => {
  it('leaves errors turning into primitives as they did', () => {
    const error = new Error('m');
    expect(error + '').toBe('Error: m');
    expect(Number(error)).toBeNaN();
    expect(Object.keys(Error.prototype)).toEqual([]);

    const custom = Object.assign(new Error('m'), {
      toString: () => ({}),
      valueOf: () => 7,
    });
    expect(`${custom}`).toBe('7');

    const none = Object.assign(new Error('m'), {
      toString: undefined,
      valueOf: () => () => {},
    });
    expect(() => `${none}`).toThrow(TypeError);
    const nullish = Object.assign(new Error('m'), { toString: () => null });
    expect(`${nullish}`).toBe('null');
  });

  it("gives an error its own __error_code__ when it's set", () => {
    const error = new Error('m') as Error & { __error_code__?: number };
    expect(error.__error_code__).toBeUndefined();
    error.__error_code__ = 7;
    expect(error.__error_code__).toBe(7);
    expect(Object.keys(error)).toEqual(['__error_code__']);
  });

  it('gives promises no prototype property anyone else sees', () => {
    expect((Promise.prototype as any).prototype).toBeUndefined();
    expect(Object.create(null, {}).prototype).toBeUndefined();
    const { get } = Object.getOwnPropertyDescriptor(
      Promise.prototype,
      'prototype',
    )!;
    expect(get!.call({})).toBeUndefined();
  });

  it('is installed once', () => {
    const hook = (Error.prototype as any)[Symbol.toPrimitive];
    installUnhandledRejections();
    expect((Error.prototype as any)[Symbol.toPrimitive]).toBe(hook);
  });
});

describe("Lynx's functions that run JavaScript", () => {
  /**
   * Installs it again, over a function of Lynx's that the test plays.
   */
  const installOver = (
    name: string,
    lynxFunction: (...args: unknown[]) => unknown,
  ): void => {
    delete (Error.prototype as any)[REJECTIONS_HEARD];
    vi.stubGlobal(name, lynxFunction);
    installUnhandledRejections();
  };

  it('are given the same arguments, and as many', () => {
    const flush = vi.fn(() => 'flushed');
    installOver('__FlushElementTree', flush);
    const element = {} as any;
    const options = { triggerLayout: true };

    expect(__FlushElementTree()).toBe('flushed');
    __FlushElementTree(element);
    __FlushElementTree(undefined, options);

    // Lynx reads the options only when it's given two arguments.
    expect(flush.mock.calls).toEqual([[], [element], [undefined, options]]);
  });

  it.each(['__FlushElementTree', '__QueryComponent', '__LoadLepusChunk'])(
    "%s has what Lynx reports told from the app's own text",
    (name) => {
      const row = new Error('a row threw');
      const logged = new Error('only logged');
      installOver(name, () => {
        const limit = Error.stackTraceLimit;
        // The hook's line and its caller's. Lynx's function has no line of its
        // own, which the test's does, so its caller's name goes in its place.
        Error.stackTraceLimit = 2;
        const asLynx = {
          angularLynxCallsLynx: () => `${row}`,
        }.angularLynxCallsLynx;
        asLynx();
        Error.stackTraceLimit = limit;
        return `${logged}`;
      });

      (globalThis as any)[name]();
      vi.runAllTimers();

      expect(events.map((event) => event.reason)).toEqual([row]);
    },
  );
});

describe('isCalledByLynx', () => {
  // Stacks as PrimJS 4.3.0 writes them.
  const hook = '    at angularLynxRejectionReason (main-thread.js:1:52)\n';

  it.each([
    ['nothing under the hook', hook, true],
    [
      'a flush, during which Lynx asks for a row',
      `${hook}    at angularLynxCallsLynx (main-thread.js:1:70)\n    at end (main-thread.js:1:9)\n`,
      true,
    ],
    [
      'a row that makes a string of an error during a flush',
      `${hook}    at row (main-thread.js:1:9)\n    at angularLynxCallsLynx (main-thread.js:1:70)\n`,
      false,
    ],
    [
      'String(error)',
      `${hook}    at String (native)\n    at log (main-thread.js:1:9)\n`,
      false,
    ],
    ['a template literal', `${hook}    at log (main-thread.js:1:9)\n`, false],
    [
      "an app's function named like one",
      `${hook}    at __log (main-thread.js:1:9)\n`,
      false,
    ],
    ['a stack without the hook', '    at log (main-thread.js:1:9)\n', false],
    ['no stack', '', false],
  ])('%s', (_name, stack, expected) => {
    expect(isCalledByLynx(stack)).toBe(expected);
  });
});
