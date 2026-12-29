// @vitest-environment jsdom
import '@angular/compiler';
import {
  ErrorHandler,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { LynxAppState } from '../app-state/app-state';
import { LynxMotion } from './motion';
import { MotionError } from './steps';

const EVENT = 'angularLynxSteps';

type Done = (result?: object) => void;

/** The shell's methods a spec replaces, as the service calls them. */
type Methods = {
  readonly startSteps?: (id: number, done: Done) => void;
  readonly stepsBetween?: (start: number, end: number, done: Done) => void;
};

/**
 * Stands in for the shells' AngularLynxPedometer module and the global event
 * it sends, as the background thread sees them: unit tests run as the
 * background thread, so the service calls both directly. Each method calls
 * back with what `answers` gives, or does what `methods` replaces it with;
 * `null` is a host without the module. `send` sends an event as the shell
 * does, and `started` lists the ids the shell is counting for.
 */
const stubPedometer = ({
  answers = {},
  methods = {},
  module: present = true,
}: {
  answers?: Record<string, object>;
  methods?: Methods;
  module?: boolean;
} = {}) => {
  const listeners: ((event: unknown) => void)[] = [];
  const started = new Set<number>();
  const answer =
    (method: string, fallback: object) =>
    (...args: unknown[]) =>
      (args.at(-1) as Done)(method in answers ? answers[method] : fallback);
  const module = {
    // Typed as the runtime calls it, so a test's replacement takes the same.
    permission: vi.fn<(done: Done) => void>(
      answer('permission', { permission: 'undetermined' }),
    ),
    requestPermission: vi.fn(
      answer('requestPermission', { permission: 'granted' }),
    ),
    availability: vi.fn(answer('availability', { steps: true })),
    startSteps: vi.fn(
      methods.startSteps ??
        ((id: number, done: Done) => {
          const result = answers['startSteps'] ?? { since: 1000 };
          if (!('error' in result)) started.add(id);
          done(result);
        }),
    ),
    stopSteps: vi.fn((id: number) => void started.delete(id)),
    stepsBetween: vi.fn(
      methods.stepsBetween ?? answer('stepsBetween', { steps: 4200 }),
    ),
  };
  const removeListener = vi.fn(
    (event: string, listener: (e: unknown) => void) => {
      const index = listeners.indexOf(listener);
      if (event === EVENT && index >= 0) listeners.splice(index, 1);
    },
  );
  const addListener = vi.fn((event: string, listener: (e: unknown) => void) => {
    if (event === EVENT) listeners.push(listener);
  });
  vi.stubGlobal(
    'NativeModules',
    present ? { AngularLynxPedometer: module } : {},
  );
  vi.stubGlobal('lynx', {
    getJSModule: (name: string) =>
      name === 'GlobalEventEmitter'
        ? { addListener, removeListener }
        : undefined,
  });
  return {
    module,
    listeners,
    addListener,
    removeListener,
    started,
    send: (event: object) => listeners.forEach((listener) => listener(event)),
  };
};

/**
 * Lets the calls to the background thread, and what follows them, settle.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const active = signal(true);
const handleError = vi.fn();

const createMotion = async () => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxAppState, useValue: { active } },
      { provide: ErrorHandler, useValue: { handleError } },
    ],
  });
  const motion = TestBed.inject(LynxMotion);
  TestBed.tick();
  await settle();
  return motion;
};

/**
 * Makes the service see the web preview.
 */
const stubWebPreview = () => {
  vi.stubGlobal('SystemInfo', { platform: 'web' });
  vi.stubGlobal('parent', { document: {} });
};

const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as MotionError;
  }
  throw new Error('It resolved.');
};

/**
 * Subscribes to steps(), keeping what it emits and how it ended.
 */
const record = (motion: LynxMotion) => {
  const counts: unknown[] = [];
  const ended: { error?: MotionError; complete?: boolean } = {};
  const subscription = motion.steps().subscribe({
    next: (count) => counts.push(count),
    error: (error) => (ended.error = error),
    complete: () => (ended.complete = true),
  });
  return { counts, ended, subscription };
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

afterEach(() => {
  TestBed.resetTestingModule();
  active.set(true);
  handleError.mockReset();
  vi.unstubAllGlobals();
  // A spec's Date.now() spy would otherwise stamp the next spec's counts.
  vi.restoreAllMocks();
});

describe('LynxMotion.permission', () => {
  it('reads the permission from the shell without asking', async () => {
    const shell = stubPedometer({
      answers: { permission: { permission: 'denied' } },
    });
    const motion = await createMotion();
    expect(motion.permission()).toBe('denied');
    expect(shell.module.requestPermission).not.toHaveBeenCalled();
  });

  it('is unsupported without the module, in the web preview, and for a value it doesn’t know', async () => {
    stubPedometer({ module: false });
    expect((await createMotion()).permission()).toBe('unsupported');

    vi.unstubAllGlobals();
    stubPedometer();
    stubWebPreview();
    expect((await createMotion()).permission()).toBe('unsupported');

    vi.unstubAllGlobals();
    stubPedometer({ answers: { permission: { permission: 'sometimes' } } });
    expect((await createMotion()).permission()).toBe('unsupported');
  });

  it('reads it again when the app comes back to the foreground', async () => {
    const shell = stubPedometer();
    const motion = await createMotion();
    expect(motion.permission()).toBe('undetermined');

    shell.module.permission.mockImplementation((done: Done) =>
      done({ permission: 'granted' }),
    );
    active.set(false);
    TestBed.tick();
    active.set(true);
    TestBed.tick();
    await settle();
    expect(motion.permission()).toBe('granted');
  });

  it('keeps what asking found out over a read that started before it', async () => {
    let answerRead: Done | undefined;
    const shell = stubPedometer();
    const motion = await createMotion();
    shell.module.permission.mockImplementation((done: Done) => {
      answerRead = done;
    });
    active.set(false);
    TestBed.tick();
    active.set(true);
    TestBed.tick();
    await settle();

    await motion.requestPermission();
    answerRead!({ permission: 'undetermined' });
    await settle();
    expect(motion.permission()).toBe('granted');
  });

  it('takes a read that was on its way when a subscription ended before it started', async () => {
    let answerRead: Done | undefined;
    const shell = stubPedometer();
    const motion = await createMotion();
    shell.module.permission.mockImplementation((done: Done) => {
      answerRead = done;
    });
    active.set(false);
    TestBed.tick();
    active.set(true);
    TestBed.tick();
    await settle();

    record(motion).subscription.unsubscribe();
    await settle();
    answerRead!({ permission: 'granted' });
    await settle();
    expect(shell.module.startSteps).not.toHaveBeenCalled();
    expect(motion.permission()).toBe('granted');
  });
});

describe('LynxMotion.requestPermission', () => {
  it('asks the shell, and resolves with the answer', async () => {
    const shell = stubPedometer({
      answers: { requestPermission: { permission: 'denied' } },
    });
    const motion = await createMotion();
    await expect(motion.requestPermission()).resolves.toBe('denied');
    expect(shell.module.requestPermission).toHaveBeenCalledOnce();
    expect(motion.permission()).toBe('denied');
  });

  it('resolves unsupported without the module, or in the web preview', async () => {
    stubPedometer({ module: false });
    await expect((await createMotion()).requestPermission()).resolves.toBe(
      'unsupported',
    );

    vi.unstubAllGlobals();
    const shell = stubPedometer();
    stubWebPreview();
    await expect((await createMotion()).requestPermission()).resolves.toBe(
      'unsupported',
    );
    expect(shell.module.requestPermission).not.toHaveBeenCalled();
  });

  it('rejects busy while another prompt is open, and reads the permission again', async () => {
    const shell = stubPedometer({
      answers: { requestPermission: { error: 'busy' } },
    });
    const motion = await createMotion();
    shell.module.permission.mockClear();
    const error = await rejection(motion.requestPermission());
    expect(error).toBeInstanceOf(MotionError);
    expect(error.code).toBe('busy');
    expect(error.message).toMatch(/Another permission prompt/);
    await settle();
    expect(shell.module.permission).toHaveBeenCalledOnce();
    expect(motion.permission()).toBe('undetermined');
  });

  it('rejects failed when the prompt closed unanswered, and stays undetermined', async () => {
    stubPedometer({
      answers: { requestPermission: { error: 'failed', message: 'Closed.' } },
    });
    const motion = await createMotion();
    const error = await rejection(motion.requestPermission());
    expect([error.code, error.message]).toEqual(['failed', 'Closed.']);
    await settle();
    expect(motion.permission()).toBe('undetermined');
  });
});

describe('LynxMotion.steps', () => {
  it('starts counting, emits 0, then the counts the shell sends for it, once each', async () => {
    const shell = stubPedometer();
    const motion = await createMotion();
    const { counts, subscription } = record(motion);
    await settle();
    const [id] = shell.started;
    expect(shell.module.startSteps).toHaveBeenCalledWith(
      id,
      expect.any(Function),
    );
    expect(counts).toEqual([{ steps: 0, since: 1000, timestamp: 1000 }]);
    expect(motion.permission()).toBe('granted');

    shell.send({ id, steps: 3, timestamp: 2000 });
    shell.send({ id, steps: 3, timestamp: 2500 });
    shell.send({ id, steps: 5, timestamp: 3000 });
    expect(counts.slice(1)).toEqual([
      { steps: 3, since: 1000, timestamp: 2000 },
      { steps: 5, since: 1000, timestamp: 3000 },
    ]);

    subscription.unsubscribe();
    await settle();
    expect(shell.module.stopSteps).toHaveBeenCalledWith(id);
    expect(shell.started.size).toBe(0);
  });

  it('counts each subscription apart, and listens to the event once', async () => {
    const shell = stubPedometer();
    const motion = await createMotion();
    const first = record(motion);
    const second = record(motion);
    await settle();
    const [a, b] = shell.started;
    expect(a).not.toBe(b);
    expect(shell.addListener).toHaveBeenCalledOnce();

    shell.send({ id: b, steps: 2, timestamp: 2000 });
    expect(first.counts).toHaveLength(1);
    expect(second.counts.at(-1)).toEqual({
      steps: 2,
      since: 1000,
      timestamp: 2000,
    });
  });

  it('takes the time from the clock when the shell gives none', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(5000);
    const shell = stubPedometer({ answers: { startSteps: {} } });
    const motion = await createMotion();
    const { counts } = record(motion);
    await settle();
    // The stub only records ids it answered without an error.
    const [[id]] = shell.module.startSteps.mock.calls;
    shell.send({ id, steps: 1 });
    expect(counts).toEqual([
      { steps: 0, since: 5000, timestamp: 5000 },
      { steps: 1, since: 5000, timestamp: 5000 },
    ]);
  });

  it('ignores an event for no subscription, a malformed one, and one before the start', async () => {
    let start: Done | undefined;
    const shell = stubPedometer({
      methods: {
        startSteps: (_id: number, done: Done) => {
          start = done;
        },
      },
    });
    const motion = await createMotion();
    const { counts } = record(motion);
    await settle();
    const [[id]] = shell.module.startSteps.mock.calls;
    // Before the shell answered the start.
    shell.send({ id, steps: 9, timestamp: 1500 });
    start!({ since: 1000 });
    await settle();
    shell.listeners.forEach((listener) => listener(undefined));
    shell.send({ id: 'one', steps: 1 });
    shell.send({ id: id + 1000, steps: 1 });
    shell.send({ id, steps: 'two' });
    expect(counts).toEqual([{ steps: 0, since: 1000, timestamp: 1000 }]);
  });

  it('errors with the shell’s error, and takes a refusal as denied', async () => {
    stubPedometer({
      answers: {
        startSteps: { error: 'permission-denied', message: 'No steps' },
      },
    });
    const motion = await createMotion();
    const { counts, ended } = record(motion);
    await settle();
    expect(counts).toEqual([]);
    expect(ended.error).toBeInstanceOf(MotionError);
    expect(ended.error?.code).toBe('permission-denied');
    expect(ended.error?.message).toBe('No steps');
    expect(motion.permission()).toBe('denied');
  });

  it('errors unavailable without the module, and reads the permission again', async () => {
    stubPedometer({ module: false });
    const motion = await createMotion();
    const { ended } = record(motion);
    await settle();
    expect(ended.error?.code).toBe('unavailable');
    expect(ended.error?.message).toMatch(/permissions\.motion/);
    expect(motion.permission()).toBe('unsupported');
  });

  it('reads an error code it doesn’t know as failed, with its default message', async () => {
    stubPedometer({ answers: { startSteps: { error: 'exploded' } } });
    const motion = await createMotion();
    const { ended } = record(motion);
    await settle();
    expect(ended.error?.code).toBe('failed');
    expect(ended.error?.message).toBe("The steps couldn't be counted.");
  });

  it('errors with an error the shell sends after the start, and stops hearing it', async () => {
    const shell = stubPedometer();
    const motion = await createMotion();
    const { counts, ended } = record(motion);
    await settle();
    const [id] = shell.started;
    shell.send({ id, error: 'permission-denied' });
    expect(ended.error?.code).toBe('permission-denied');
    expect(motion.permission()).toBe('denied');
    shell.send({ id, steps: 4, timestamp: 2000 });
    expect(counts).toHaveLength(1);
  });

  it('stops counting once the shell starts, for a subscription that ended while it started', async () => {
    let start: Done | undefined;
    const shell = stubPedometer({
      methods: {
        startSteps: (_id: number, done: Done) => {
          start = done;
        },
      },
    });
    const motion = await createMotion();
    const { counts, subscription } = record(motion);
    await settle();
    subscription.unsubscribe();
    expect(shell.module.stopSteps).not.toHaveBeenCalled();
    const [[id]] = shell.module.startSteps.mock.calls;

    start!({ since: 1000 });
    await settle();
    expect(shell.module.stopSteps).toHaveBeenCalledExactlyOnceWith(id);
    expect(counts).toEqual([]);
  });

  it('doesn’t start counting for a subscription that ended before its turn', async () => {
    const shell = stubPedometer();
    const motion = await createMotion();
    const { counts, subscription } = record(motion);
    subscription.unsubscribe();
    await settle();
    expect(shell.module.startSteps).not.toHaveBeenCalled();
    expect(shell.module.stopSteps).not.toHaveBeenCalled();
    expect(counts).toEqual([]);
  });

  it('drops an error for a subscription that ended while it started', async () => {
    let start: Done | undefined;
    stubPedometer({
      methods: {
        startSteps: (_id: number, done: Done) => {
          start = done;
        },
      },
    });
    const motion = await createMotion();
    const { ended, subscription } = record(motion);
    await settle();
    subscription.unsubscribe();
    start!({ error: 'permission-denied' });
    await settle();
    expect(ended.error).toBeUndefined();
  });

  // A spec that renders as the web preview counts with the testing
  // library's fake, as availability() reports it.
  it('counts with the module under the testing library, even as the web preview', async () => {
    const shell = stubPedometer();
    stubWebPreview();
    vi.stubGlobal('lynxTestingEnv', {});
    const motion = await createMotion();
    expect(motion.permission()).toBe('undetermined');
    await expect(motion.requestPermission()).resolves.toBe('granted');
    const { counts } = record(motion);
    await settle();
    expect(counts).toEqual([{ steps: 0, since: 1000, timestamp: 1000 }]);
    await expect(motion.stepsBetween(new Date(0), new Date(1))).resolves.toBe(
      4200,
    );
    expect(shell.module.startSteps).toHaveBeenCalledOnce();
  });

  it('errors unavailable in the web preview, without calling the shell', async () => {
    const shell = stubPedometer();
    stubWebPreview();
    const motion = await createMotion();
    const { ended } = record(motion);
    expect(ended.error?.code).toBe('unavailable');
    expect(motion.permission()).toBe('unsupported');
    expect(shell.module.startSteps).not.toHaveBeenCalled();
  });

  it('completes and stops every subscription when the app is destroyed, and lets go of the event', async () => {
    const shell = stubPedometer();
    const motion = await createMotion();
    const { ended } = record(motion);
    await settle();
    const [id] = shell.started;
    const [listener] = shell.listeners;

    TestBed.resetTestingModule();
    await settle();
    expect(ended.complete).toBe(true);
    expect(shell.module.stopSteps).toHaveBeenCalledExactlyOnceWith(id);
    expect(shell.removeListener).toHaveBeenCalledWith(EVENT, listener);

    // A listener the relay kept still reaches nothing.
    listener!({ id, steps: 3, timestamp: 2000 });
    const late = record(motion);
    expect(late.ended.complete).toBe(true);
  });

  it('stops a subscription still starting when the app is destroyed, once the shell starts it', async () => {
    let start: Done | undefined;
    const shell = stubPedometer({
      methods: {
        startSteps: (_id: number, done: Done) => {
          start = done;
        },
      },
    });
    const motion = await createMotion();
    const { ended } = record(motion);
    await settle();
    TestBed.resetTestingModule();
    expect(ended.complete).toBe(true);
    start!({ since: 1000 });
    await settle();
    expect(shell.module.stopSteps).toHaveBeenCalledOnce();
  });

  it('carries on when removing the listener fails', async () => {
    const shell = stubPedometer();
    shell.removeListener.mockImplementation(() => {
      throw new Error('gone');
    });
    const motion = await createMotion();
    record(motion);
    await settle();
    TestBed.resetTestingModule();
    await settle();
    expect(handleError).not.toHaveBeenCalled();
  });
});

describe('LynxMotion.stepsBetween', () => {
  it('asks the shell for the range in milliseconds, and resolves with its steps', async () => {
    const shell = stubPedometer();
    const motion = await createMotion();
    await expect(
      motion.stepsBetween(new Date(1000), new Date(9000)),
    ).resolves.toBe(4200);
    expect(shell.module.stepsBetween).toHaveBeenCalledWith(
      1000,
      9000,
      expect.any(Function),
    );
  });

  // iOS asks for Motion & Fitness as it first reads the history, so the
  // permission is what the shell reads after.
  it('reads the permission again once the shell answers, as asking may have changed it', async () => {
    const answers: Record<string, object> = {
      permission: { permission: 'undetermined' },
    };
    stubPedometer({
      answers,
      methods: {
        stepsBetween: (_from, _to, done: Done) => {
          answers['permission'] = { permission: 'granted' };
          done({ steps: 12 });
        },
      },
    });
    const motion = await createMotion();
    expect(motion.permission()).toBe('undetermined');
    await expect(motion.stepsBetween(new Date(0), new Date(1))).resolves.toBe(
      12,
    );
    expect(motion.permission()).toBe('granted');
  });

  // Android reads the history from Health Connect, whose permission isn't
  // the step counter's.
  it("keeps the step counter's permission when reading the history is refused or allowed", async () => {
    const answers: Record<string, object> = {
      permission: { permission: 'undetermined' },
      stepsBetween: {
        error: 'permission-denied',
        message: 'Not in Health Connect',
      },
    };
    stubPedometer({ answers });
    const motion = await createMotion();
    const error = await rejection(
      motion.stepsBetween(new Date(0), new Date(1)),
    );
    expect(error.code).toBe('permission-denied');
    expect(error.message).toBe('Not in Health Connect');
    expect(motion.permission()).toBe('undetermined');

    answers['stepsBetween'] = { steps: 30 };
    await expect(motion.stepsBetween(new Date(0), new Date(1))).resolves.toBe(
      30,
    );
    expect(motion.permission()).toBe('undetermined');
  });

  it('reads the permission as Motion & Fitness left it when iOS refuses the history', async () => {
    const answers: Record<string, object> = {
      permission: { permission: 'undetermined' },
    };
    stubPedometer({
      answers,
      methods: {
        stepsBetween: (_from, _to, done: Done) => {
          answers['permission'] = { permission: 'denied' };
          done({ error: 'permission-denied' });
        },
      },
    });
    const motion = await createMotion();
    expect(
      (await rejection(motion.stepsBetween(new Date(0), new Date(1)))).code,
    ).toBe('permission-denied');
    expect(motion.permission()).toBe('denied');
  });

  it('resolves 0 for an answer without steps, or no answer at all', async () => {
    stubPedometer({ answers: { stepsBetween: {} } });
    const motion = await createMotion();
    await expect(motion.stepsBetween(new Date(0), new Date(0))).resolves.toBe(
      0,
    );

    vi.unstubAllGlobals();
    stubPedometer({
      methods: { stepsBetween: (_from, _to, done: Done) => done() },
    });
    const other = await createMotion();
    await expect(other.stepsBetween(new Date(0), new Date(0))).resolves.toBe(0);
  });

  it('throws for what isn’t a range of Dates', async () => {
    const shell = stubPedometer();
    const motion = await createMotion();
    await expect(
      motion.stepsBetween(0 as unknown as Date, new Date()),
    ).rejects.toThrow(TypeError);
    await expect(
      motion.stepsBetween(new Date(Number.NaN), new Date()),
    ).rejects.toThrow(RangeError);
    await expect(
      motion.stepsBetween(new Date(2000), new Date(1000)),
    ).rejects.toThrow(/start is after its end/);
    expect(shell.module.stepsBetween).not.toHaveBeenCalled();
  });

  it('rejects with the shell’s error, as Android does without permissions.stepHistory', async () => {
    stubPedometer({
      answers: {
        stepsBetween: {
          error: 'unavailable',
          message: 'Android keeps no history',
        },
      },
    });
    const motion = await createMotion();
    const error = await rejection(
      motion.stepsBetween(new Date(0), new Date(1)),
    );
    expect(error.code).toBe('unavailable');
    expect(error.message).toBe('Android keeps no history');
    expect(motion.permission()).toBe('undetermined');
  });

  it('rejects unavailable in the web preview', async () => {
    stubPedometer();
    stubWebPreview();
    const motion = await createMotion();
    const error = await rejection(
      motion.stepsBetween(new Date(0), new Date(1)),
    );
    expect(error.code).toBe('unavailable');
    expect(motion.permission()).toBe('unsupported');
  });
});

describe('LynxMotion.availability', () => {
  it('reports whether the phone counts steps', async () => {
    stubPedometer();
    const motion = await createMotion();
    expect((await motion.availability()).steps).toBe(true);
  });

  it('reports no step counter without the module, or in the web preview', async () => {
    stubPedometer({ module: false });
    expect((await (await createMotion()).availability()).steps).toBe(false);

    vi.unstubAllGlobals();
    stubPedometer();
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    vi.stubGlobal('parent', { document: {}, DeviceMotionEvent: {} });
    expect((await (await createMotion()).availability()).steps).toBe(false);
  });
});
