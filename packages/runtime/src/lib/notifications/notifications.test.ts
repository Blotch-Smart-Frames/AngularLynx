// @vitest-environment jsdom
import '@angular/compiler';
import {
  Component,
  createEnvironmentInjector,
  EnvironmentInjector,
  DestroyRef,
  ErrorHandler,
  inject,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { Router } from '@angular/router';
import { config, type Subscription, take } from 'rxjs';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { LynxAppState } from '../app-state/app-state';
import { provideRouter } from '../router/lynx-router';
import {
  LynxNotifications,
  NOTIFICATION_NAVIGATE,
  NotificationsError,
  type NotificationsErrorCode,
  NotificationTaps,
} from './notifications';

type Callback = (answer: unknown) => void;

/** The taps the shell keeps until the app takes them. */
let waiting: unknown[];
/** The global events the shell would send, by name. */
let listeners: Record<string, () => void>;
/** What the module's methods answer, by name, unless a test says otherwise. */
let answers: Record<string, unknown>;
let calls: Record<string, unknown[][]>;
const active = signal(true);
const handleError = vi.fn();

/**
 * Stands in for an app `ng build --platform` made with
 * permissions.notifications: its AngularLynxNotifications module and its
 * global events, as the background thread sees them.
 */
const stubHost = (
  opts: {
    module?: Record<string, unknown> | null;
    emitter?: object | null;
  } = {},
) => {
  const method =
    (name: string) =>
    (...args: unknown[]) => {
      (calls[name] ??= []).push(args.slice(0, -1));
      const done = args.at(-1) as Callback;
      if (name === 'take') return done({ taps: waiting.splice(0) });
      done(answers[name] ?? {});
    };
  vi.stubGlobal('NativeModules', {
    ...(opts.module !== null && {
      AngularLynxNotifications: opts.module ?? {
        permission: method('permission'),
        requestPermission: method('requestPermission'),
        schedule: method('schedule'),
        cancel: method('cancel'),
        setBadgeCount: method('setBadgeCount'),
        take: method('take'),
      },
    }),
  });
  vi.stubGlobal('lynx', {
    getJSModule: (name: string) =>
      name === 'GlobalEventEmitter' && opts.emitter !== null
        ? (opts.emitter ?? {
            addListener: (event: string, fn: () => void) =>
              (listeners[event] = fn),
            removeListener: (event: string, fn: () => void) => {
              if (listeners[event] === fn) delete listeners[event];
            },
          })
        : undefined,
  });
};

/**
 * Lets the calls to the background thread, and what follows them, settle.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve));

const configure = (...providers: unknown[]) => {
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxAppState, useValue: { active } },
      { provide: ErrorHandler, useValue: { handleError } },
      ...(providers as []),
    ],
  });
};

/**
 * A new service, in a fresh injector, which reads the permission as it's made.
 */
const create = (...providers: unknown[]) => {
  TestBed.resetTestingModule();
  configure(...providers);
  const notifications = TestBed.inject(LynxNotifications);
  TestBed.tick();
  return notifications;
};

/**
 * The person taps a notification while the app is open.
 */
const tap = async (shellTap: unknown) => {
  waiting.push(shellTap);
  listeners['angularLynxNotificationTap']!();
  await settle();
};

const rejection = async (
  promise: Promise<unknown>,
): Promise<{ code: NotificationsErrorCode; message: string }> => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(NotificationsError);
  const { code, message } = error as NotificationsError;
  return { code, message };
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

beforeEach(() => {
  waiting = [];
  listeners = {};
  answers = {};
  calls = {};
  handleError.mockReset();
});

afterEach(() => {
  TestBed.resetTestingModule();
  active.set(true);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('LynxNotifications.permission', () => {
  it('reads the permission as it starts, and again as the app comes back', async () => {
    stubHost();
    answers['permission'] = { permission: 'undetermined' };
    const notifications = create();
    await settle();
    expect(notifications.permission()).toBe('undetermined');

    answers['permission'] = { permission: 'granted' };
    active.set(false);
    TestBed.tick();
    active.set(true);
    TestBed.tick();
    await settle();
    expect(notifications.permission()).toBe('granted');
  });

  it('is denied for a permission the shell made up, and unsupported without the module or for a failed read', async () => {
    stubHost();
    answers['permission'] = { permission: 'maybe' };
    const made = create();
    await settle();
    expect(made.permission()).toBe('denied');

    stubHost({ module: null });
    const missing = create();
    await settle();
    expect(missing.permission()).toBe('unsupported');

    stubHost();
    answers['permission'] = { error: 'failed' };
    const failed = create();
    await settle();
    expect(failed.permission()).toBe('unsupported');
  });

  it('is unsupported in the web preview, which has no shell to call', async () => {
    stubHost();
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    const notifications = create();
    await settle();
    expect(notifications.permission()).toBe('unsupported');
    expect(calls['permission']).toBeUndefined();
    await expect(notifications.requestPermission()).resolves.toBe(
      'unsupported',
    );
  });

  it('keeps what asking found out over a read that started before it', async () => {
    stubHost();
    let read: Callback | undefined;
    const notifications = create();
    await settle();
    // A read that the shell answers only after the person has.
    (
      globalThis as unknown as {
        NativeModules: { AngularLynxNotifications: Record<string, unknown> };
      }
    ).NativeModules.AngularLynxNotifications['permission'] = (
      done: Callback,
    ) => {
      read = done;
    };
    active.set(false);
    TestBed.tick();
    active.set(true);
    TestBed.tick();
    await settle();

    answers['requestPermission'] = { permission: 'granted' };
    await expect(notifications.requestPermission()).resolves.toBe('granted');
    read!({ permission: 'undetermined' });
    await settle();
    expect(notifications.permission()).toBe('granted');
  });
});

describe('LynxNotifications.requestPermission', () => {
  it('asks the shell, and resolves with its answer', async () => {
    stubHost();
    answers['requestPermission'] = { permission: 'denied' };
    const notifications = create();
    await expect(notifications.requestPermission()).resolves.toBe('denied');
    expect(notifications.permission()).toBe('denied');
    expect(calls['requestPermission']).toEqual([[]]);
  });

  it('resolves unsupported without the module', async () => {
    stubHost({ module: null });
    const notifications = create();
    await expect(notifications.requestPermission()).resolves.toBe(
      'unsupported',
    );
    expect(notifications.permission()).toBe('unsupported');
  });

  it('rejects while Android shows another prompt, and reads the permission again', async () => {
    stubHost();
    answers['requestPermission'] = {
      error: 'failed',
      message: 'Another permission prompt is open.',
    };
    answers['permission'] = { permission: 'undetermined' };
    const notifications = create();
    expect(await rejection(notifications.requestPermission())).toEqual({
      code: 'failed',
      message: 'Another permission prompt is open.',
    });
    expect(notifications.permission()).toBe('undetermined');
  });
});

describe('LynxNotifications.schedule', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 9, 12)));
  });
  const now = Date.UTC(2026, 11, 9, 12);

  it('sends the notification, its time in milliseconds and its data as JSON', async () => {
    stubHost();
    answers['schedule'] = { permission: 'granted' };
    const notifications = create();
    await notifications.schedule({
      id: 'timer',
      title: 'Time is up',
      body: 'Your tea is ready',
      at: { after: 60_000 },
      channel: 'reminders',
      route: '/timer',
      data: { minutes: 3 },
    });
    expect(calls['schedule']).toEqual([
      [
        {
          id: 'timer',
          title: 'Time is up',
          body: 'Your tea is ready',
          channel: 'reminders',
          route: '/timer',
          data: '{"minutes":3}',
          at: now + 60_000,
        },
      ],
    ]);
    // Scheduling may have asked: the answer's permission stands.
    expect(notifications.permission()).toBe('granted');
  });

  it('takes a date, now without one, and every day at a time', async () => {
    stubHost();
    const notifications = create();
    const at = new Date(now + 5_000);
    await notifications.schedule({ id: 'a', title: 'A', at });
    await notifications.schedule({ id: 'b', title: 'B' });
    await notifications.schedule({
      id: 'c',
      title: 'C',
      at: { repeats: 'daily', hour: 9 },
    });
    await notifications.schedule({
      id: 'd',
      title: 'D',
      at: { repeats: 'daily', hour: 23, minute: 59 },
    });
    expect(calls['schedule']).toEqual([
      [{ id: 'a', title: 'A', at: at.getTime() }],
      [{ id: 'b', title: 'B', at: now }],
      [{ id: 'c', title: 'C', hour: 9, minute: 0 }],
      [{ id: 'd', title: 'D', hour: 23, minute: 59 }],
    ]);
  });

  it('throws for a notification the shells could not post, before anything is asked', async () => {
    stubHost();
    const notifications = create();
    const throws = (notification: unknown, message: RegExp) =>
      expect(() =>
        notifications.schedule(notification as never),
      ).rejects.toThrow(message);
    await throws(undefined, /needs an id/);
    await throws({ id: '', title: 'T' }, /needs an id/);
    await throws({ id: 'a' }, /needs a title/);
    await throws({ id: 'a', title: '  ' }, /needs a title/);
    await throws({ id: 'a', title: 'T', body: 3 }, /body must be text/);
    await throws({ id: 'a', title: 'T', channel: {} }, /channel must be text/);
    await throws(
      { id: 'a', title: 'T', route: 'timer' },
      /route must be a path starting with "\/", such as "\/timer", not "timer"/,
    );
    for (const data of [null, 'x', [1]]) {
      await throws({ id: 'a', title: 'T', data }, /data must be an object/);
    }
    await throws(
      { id: 'a', title: 'T', at: new Date(Number.NaN) },
      /must be a valid Date/,
    );
    for (const after of [-1, Number.POSITIVE_INFINITY, '5']) {
      await throws({ id: 'a', title: 'T', at: { after } }, /after must be/);
    }
    for (const at of [
      { repeats: 'daily', hour: 24 },
      { repeats: 'daily', hour: 1.5 },
      { repeats: 'daily', hour: 9, minute: 60 },
      { repeats: 'daily' },
    ]) {
      await throws({ id: 'a', title: 'T', at }, /hour must be a whole number/);
    }
    for (const at of [null, { repeats: 'weekly', hour: 9 }, 5]) {
      await throws({ id: 'a', title: 'T', at }, /at must be a Date/);
    }
    expect(calls['schedule']).toBeUndefined();
  });

  it("rejects with the shell's error, and reads the permission again", async () => {
    stubHost();
    answers['schedule'] = { error: 'permission-denied' };
    answers['permission'] = { permission: 'denied' };
    const notifications = create();
    expect(
      await rejection(notifications.schedule({ id: 'a', title: 'A' })),
    ).toEqual({
      code: 'permission-denied',
      message: "The person didn't allow the app to post notifications.",
    });
    expect(notifications.permission()).toBe('denied');

    // A code it doesn't know is a failure.
    answers['schedule'] = { error: 'exploded' };
    expect(
      await rejection(notifications.schedule({ id: 'a', title: 'A' })),
    ).toEqual({
      code: 'failed',
      message: "The notification couldn't be posted.",
    });
  });

  it('rejects with unavailable without the module', async () => {
    stubHost({ module: null });
    const notifications = create();
    expect(
      (await rejection(notifications.schedule({ id: 'a', title: 'A' }))).code,
    ).toBe('unavailable');
    expect(notifications.permission()).toBe('unsupported');
  });

  it("keeps the permission it had when the shell's answer has none", async () => {
    stubHost();
    answers['permission'] = { permission: 'granted' };
    answers['schedule'] = undefined;
    const notifications = create();
    await settle();
    // A module that calls back with nothing.
    (
      globalThis as unknown as {
        NativeModules: { AngularLynxNotifications: Record<string, unknown> };
      }
    ).NativeModules.AngularLynxNotifications['schedule'] = (
      _notification: unknown,
      done: Callback,
    ) => done(undefined);
    await notifications.schedule({ id: 'a', title: 'A' });
    expect(notifications.permission()).toBe('granted');
  });
});

describe('LynxNotifications.cancel and setBadgeCount', () => {
  it('cancels by id', async () => {
    stubHost();
    const notifications = create();
    await notifications.cancel('timer');
    expect(calls['cancel']).toEqual([[{ id: 'timer' }]]);
    await expect(notifications.cancel(3 as never)).rejects.toThrow(TypeError);
  });

  it('sets the badge, and throws for a count that is not one', async () => {
    stubHost();
    const notifications = create();
    await notifications.setBadgeCount(3);
    await notifications.setBadgeCount(0);
    expect(calls['setBadgeCount']).toEqual([[{ count: 3 }], [{ count: 0 }]]);
    for (const count of [-1, 1.5, Number.NaN, '2']) {
      await expect(notifications.setBadgeCount(count as never)).rejects.toThrow(
        /whole number, 0 or more/,
      );
    }
  });

  it("rejects with Android's unsupported badge", async () => {
    stubHost();
    answers['setBadgeCount'] = {
      error: 'unsupported',
      message: 'Android has no badge count.',
    };
    const notifications = create();
    expect(await rejection(notifications.setBadgeCount(1))).toEqual({
      code: 'unsupported',
      message: 'Android has no badge count.',
    });
  });

  it('rejects with unavailable without the module', async () => {
    stubHost({ module: null });
    const notifications = create();
    expect((await rejection(notifications.cancel('a'))).code).toBe(
      'unavailable',
    );
    expect((await rejection(notifications.setBadgeCount(1))).code).toBe(
      'unavailable',
    );
  });
});

describe('LynxNotifications.taps', () => {
  it('hands the tap that started the app to the first subscriber, with its data', async () => {
    waiting.push({ id: 'timer', route: '/timer', data: '{"minutes":3}' });
    stubHost();
    const notifications = create();
    await settle();
    const handler = vi.fn();
    notifications.taps.subscribe(handler);
    expect(handler).not.toHaveBeenCalled();
    await settle();
    expect(handler.mock.calls).toEqual([
      [{ id: 'timer', route: '/timer', data: { minutes: 3 } }],
    ]);
    // Only once.
    const later = vi.fn();
    notifications.taps.subscribe(later);
    await settle();
    expect(later).not.toHaveBeenCalled();
  });

  it('takes a tap while the app is open, and emits it to every subscriber', async () => {
    stubHost();
    const notifications = create();
    const first = vi.fn();
    const second = vi.fn();
    notifications.taps.subscribe(first);
    notifications.taps.subscribe(second);
    await settle();

    await tap({ id: 'a' });
    expect(first.mock.calls).toEqual([[{ id: 'a' }]]);
    expect(second.mock.calls).toEqual([[{ id: 'a' }]]);
  });

  it("leaves out what isn't a tap, and data that isn't an object's JSON", async () => {
    stubHost();
    const notifications = create();
    const handler = vi.fn();
    notifications.taps.subscribe(handler);
    await settle();
    await tap(null);
    await tap({ route: '/x' });
    await tap({ id: 'a', route: 3, data: 'not json' });
    await tap({ id: 'b', data: '[1]' });
    await tap({ id: 'c', data: '7' });
    await tap({ id: 'd', data: 7 });
    expect(handler.mock.calls).toEqual([
      [{ id: 'a' }],
      [{ id: 'b' }],
      [{ id: 'c' }],
      [{ id: 'd' }],
    ]);

    // A take that answers no list has no taps.
    (
      globalThis as unknown as {
        NativeModules: { AngularLynxNotifications: Record<string, unknown> };
      }
    ).NativeModules.AngularLynxNotifications['take'] = (done: Callback) =>
      done({});
    listeners['angularLynxNotificationTap']!();
    await settle();
    expect(handler).toHaveBeenCalledTimes(4);
  });

  it('ends a subscription by hand, or with takeUntilDestroyed()', async () => {
    stubHost();
    const notifications = create();
    await settle();
    const byHand = vi.fn();
    const subscription = notifications.taps.subscribe(byHand);
    subscription.unsubscribe();

    const scoped = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector),
    );
    const withDestroyRef = vi.fn();
    notifications.taps
      .pipe(takeUntilDestroyed(scoped.get(DestroyRef)))
      .subscribe(withDestroyRef);

    @Component({ template: '' })
    class Screen {
      readonly taps: unknown[] = [];
      constructor() {
        inject(LynxNotifications)
          .taps.pipe(takeUntilDestroyed())
          .subscribe((t) => this.taps.push(t));
      }
    }
    const fixture = TestBed.createComponent(Screen);
    const screen = fixture.componentInstance;

    await tap({ id: 'a' });
    expect(byHand).not.toHaveBeenCalled();
    expect(withDestroyRef).toHaveBeenCalledTimes(1);
    expect(screen.taps).toHaveLength(1);

    scoped.destroy();
    fixture.destroy();
    const kept = vi.fn();
    notifications.taps.subscribe(kept);
    await tap({ id: 'b' });
    expect(withDestroyRef).toHaveBeenCalledTimes(1);
    expect(screen.taps).toHaveLength(1);
    expect(kept).toHaveBeenCalledTimes(1);
  });

  it("doesn't hand a waiting tap to a subscriber that unsubscribed before its turn", async () => {
    waiting.push({ id: 'a' });
    stubHost();
    const notifications = create();
    await settle();
    const handler = vi.fn();
    notifications.taps.subscribe(handler).unsubscribe();
    await settle();
    expect(handler).not.toHaveBeenCalled();
  });

  it("leaves a subscriber's error to RxJS, and goes on to the next", async () => {
    const reported = vi.fn();
    config.onUnhandledError = reported;
    try {
      stubHost();
      const notifications = create();
      const error = new Error('boom');
      const next = vi.fn();
      notifications.taps.subscribe(() => {
        throw error;
      });
      notifications.taps.subscribe(next);
      await settle();
      await tap({ id: 'a' });
      expect(next).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(reported).toHaveBeenCalledWith(error));
    } finally {
      config.onUnhandledError = null;
    }
  });

  it('navigates to the route of a tap with one, and sends a failure to the ErrorHandler', async () => {
    stubHost();
    const navigate = vi.fn();
    create({ provide: NOTIFICATION_NAVIGATE, useValue: navigate });
    TestBed.inject(NotificationTaps);
    await settle();
    await tap({ id: 'a', route: '/timer' });
    await tap({ id: 'b' });
    expect(navigate.mock.calls).toEqual([['/timer']]);

    const error = new Error('no route');
    navigate.mockImplementation(() => {
      throw error;
    });
    await tap({ id: 'c', route: '/nowhere' });
    expect(handleError).toHaveBeenCalledWith(error);
  });

  it('takes nothing without the module or the emitter, or when the emitter fails', async () => {
    stubHost({ module: null });
    create().taps.subscribe(vi.fn<() => void>());
    await settle();

    stubHost({ emitter: null });
    const handler = vi.fn();
    waiting.push({ id: 'a' });
    create().taps.subscribe(handler);
    await settle();
    // The take as it starts still finds the tap that launched the app.
    expect(handler).toHaveBeenCalledTimes(1);

    stubHost({
      emitter: {
        addListener: () => {
          throw new Error('no background thread');
        },
        removeListener: () => {},
      },
    });
    waiting.push({ id: 'b' });
    const fails = vi.fn();
    create().taps.subscribe(fails);
    await settle();
    expect(fails).toHaveBeenCalledTimes(1);
    TestBed.resetTestingModule();
  });

  it('ignores a take that fails', async () => {
    stubHost();
    const notifications = create();
    const handler = vi.fn();
    notifications.taps.subscribe(handler);
    await settle();
    (
      globalThis as unknown as {
        NativeModules: { AngularLynxNotifications: Record<string, unknown> };
      }
    ).NativeModules.AngularLynxNotifications['take'] = (done: Callback) =>
      done({ error: 'failed' });
    listeners['angularLynxNotificationTap']!();
    await settle();
    expect(handler).not.toHaveBeenCalled();
  });

  it('leaves the taps for the next app once its injector is destroyed, and stops listening', async () => {
    stubHost();
    create().taps.subscribe(vi.fn<() => void>());
    await settle();
    const listener = listeners['angularLynxNotificationTap']!;
    TestBed.resetTestingModule();
    await settle();
    expect(listeners['angularLynxNotificationTap']).toBeUndefined();

    // An event that reached the old service after it went takes nothing.
    waiting.push({ id: 'a' });
    listener();
    await settle();
    expect(waiting).toHaveLength(1);
  });

  it('leaves a tap taken as the injector goes', async () => {
    stubHost();
    let answer: Callback | undefined;
    (
      globalThis as unknown as {
        NativeModules: { AngularLynxNotifications: Record<string, unknown> };
      }
    ).NativeModules.AngularLynxNotifications['take'] = (done: Callback) => {
      answer = done;
    };
    const handler = vi.fn();
    create().taps.subscribe(handler);
    await settle();
    TestBed.resetTestingModule();
    answer!({ taps: [{ id: 'a' }] });
    await settle();
    expect(handler).not.toHaveBeenCalled();
  });

  it("forgets the removal failure of an emitter that can't take its listener off", async () => {
    stubHost({
      emitter: {
        addListener: () => {},
        removeListener: () => {
          throw new Error('gone');
        },
      },
    });
    create();
    await settle();
    TestBed.resetTestingModule();
    await settle();
  });
});

describe('provideRouter and notification taps', () => {
  it('navigates to the route of the tap that started the app, without any code', async () => {
    waiting.push({ id: 'timer', route: '/timer' });
    stubHost();
    @Component({ template: '' })
    class Timer {}
    TestBed.resetTestingModule();
    configure(provideRouter([{ path: 'timer', component: Timer }]));
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigateByUrl');
    TestBed.inject(EnvironmentInjector);
    await settle();
    expect(navigate).toHaveBeenCalledWith('/timer');
  });
});

describe('NotificationTaps, as review found it', () => {
  it('emits once the navigation has finished, and after one that fails', async () => {
    stubHost();
    let finish!: (value: boolean) => void;
    const navigate = vi.fn(
      () => new Promise<boolean>((resolve) => (finish = resolve)),
    );
    const notifications = create({
      provide: NOTIFICATION_NAVIGATE,
      useValue: navigate,
    });
    const handler = vi.fn();
    notifications.taps.subscribe(handler);
    await settle();

    await tap({ id: 'a', route: '/timer' });
    expect(navigate).toHaveBeenCalledWith('/timer');
    expect(handler).not.toHaveBeenCalled();
    finish(true);
    await settle();
    expect(handler.mock.calls).toEqual([[{ id: 'a', route: '/timer' }]]);

    // A navigation that rejects is reported, and the tap still handed over.
    const error = new Error('no such route');
    navigate.mockImplementationOnce(() => Promise.reject(error));
    await tap({ id: 'b', route: '/nowhere' });
    expect(handleError).toHaveBeenCalledWith(error);
    expect(handler).toHaveBeenLastCalledWith({ id: 'b', route: '/nowhere' });
  });

  it('hands the tap over, and runs the next, when the ErrorHandler throws for a failed navigation', async () => {
    stubHost();
    const navigate = vi.fn(() => Promise.reject(new Error('no such route')));
    const notifications = create({
      provide: NOTIFICATION_NAVIGATE,
      useValue: navigate,
    });
    const handler = vi.fn();
    notifications.taps.subscribe(handler);
    await settle();
    handleError.mockImplementationOnce(() => {
      throw new Error('rethrown');
    });

    await tap({ id: 'a', route: '/nowhere' });
    expect(handler).toHaveBeenLastCalledWith({ id: 'a', route: '/nowhere' });
    // The queue still runs.
    await tap({ id: 'b' });
    expect(handler).toHaveBeenLastCalledWith({ id: 'b' });
  });

  it('runs the taps in the order they came, each after its own navigation', async () => {
    waiting.push({ id: 'a', route: '/a' }, { id: 'b' });
    stubHost();
    const resolvers: (() => void)[] = [];
    const navigate = vi.fn(
      () => new Promise<void>((resolve) => resolvers.push(resolve)),
    );
    const notifications = create({
      provide: NOTIFICATION_NAVIGATE,
      useValue: navigate,
    });
    const handler = vi.fn();
    notifications.taps.subscribe(handler);
    await settle();
    expect(handler).not.toHaveBeenCalled();
    resolvers[0]!();
    await settle();
    expect(handler.mock.calls.map(([t]) => t.id)).toEqual(['a', 'b']);
  });

  it("doesn't hand the tap to a subscriber that subscribes while it's handed over", async () => {
    stubHost();
    const notifications = create();
    const later = vi.fn();
    const first = vi.fn(() => {
      notifications.taps.subscribe(later);
    });
    notifications.taps.subscribe(first);
    await settle();
    await tap({ id: 'a' });
    expect(first).toHaveBeenCalledTimes(1);
    expect(later).not.toHaveBeenCalled();
    await tap({ id: 'b' });
    expect(later).toHaveBeenCalledWith({ id: 'b' });
  });

  it('skips a subscriber that an earlier one unsubscribes while the tap is handed over', async () => {
    stubHost();
    const notifications = create();
    const second = vi.fn();
    let removeSecond!: Subscription;
    notifications.taps.subscribe(() => removeSecond.unsubscribe());
    removeSecond = notifications.taps.subscribe(second);
    await settle();
    await tap({ id: 'a' });
    expect(second).not.toHaveBeenCalled();
  });

  it('keeps the tap for the next subscriber when the first unsubscribes before its turn', async () => {
    waiting.push({ id: 'a' });
    stubHost();
    const notifications = create();
    await settle();
    const removed = vi.fn();
    const next = vi.fn();
    notifications.taps.subscribe(removed).unsubscribe();
    notifications.taps.subscribe(next);
    await settle();
    expect(removed).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith({ id: 'a' });
  });

  it('keeps only the latest tap nothing handled', async () => {
    waiting.push({ id: 'a' }, { id: 'b' });
    stubHost();
    const notifications = create();
    await settle();
    await tap({ id: 'c' });
    const handler = vi.fn();
    notifications.taps.subscribe(handler);
    await settle();
    expect(handler.mock.calls).toEqual([[{ id: 'c' }]]);
  });

  it('hands the tap to a function subscribed twice once for each subscription, until each ends', async () => {
    stubHost();
    const notifications = create();
    await settle();
    const handler = vi.fn();
    const one = notifications.taps.subscribe(handler);
    const two = notifications.taps.subscribe(handler);
    await tap({ id: 'a' });
    expect(handler).toHaveBeenCalledTimes(2);
    one.unsubscribe();
    await tap({ id: 'b' });
    expect(handler).toHaveBeenCalledTimes(3);
    two.unsubscribe();
    await tap({ id: 'c' });
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it('completes its subscribers when the app goes, and one that subscribes after', async () => {
    stubHost();
    const notifications = create();
    await settle();
    const before = vi.fn();
    notifications.taps.subscribe({ complete: before });
    TestBed.resetTestingModule();
    expect(before).toHaveBeenCalledTimes(1);
    const after = vi.fn();
    const handler = vi.fn();
    notifications.taps.subscribe({ next: handler, complete: after });
    expect(after).toHaveBeenCalledTimes(1);
    await settle();
    expect(handler).not.toHaveBeenCalled();
  });

  it('hands nothing over once the app has gone, even a waiting tap', async () => {
    waiting.push({ id: 'a' });
    stubHost();
    const notifications = create();
    await settle();
    const handler = vi.fn();
    notifications.taps.subscribe(handler);
    TestBed.resetTestingModule();
    await settle();
    expect(handler).not.toHaveBeenCalled();
  });

  it('hands nothing over when the app goes during a navigation', async () => {
    stubHost();
    let finish!: () => void;
    const notifications = create({
      provide: NOTIFICATION_NAVIGATE,
      useValue: () => new Promise<void>((resolve) => (finish = resolve)),
    });
    const handler = vi.fn();
    notifications.taps.subscribe(handler);
    await settle();
    await tap({ id: 'a', route: '/a' });
    TestBed.resetTestingModule();
    finish();
    await settle();
    expect(handler).not.toHaveBeenCalled();
  });

  it("doesn't start a queued tap's navigation once the app has gone", async () => {
    waiting.push({ id: 'a', route: '/a' }, { id: 'b', route: '/b' });
    stubHost();
    const resolvers: (() => void)[] = [];
    const navigate = vi.fn(
      () => new Promise<void>((resolve) => resolvers.push(resolve)),
    );
    create({ provide: NOTIFICATION_NAVIGATE, useValue: navigate });
    await settle();
    expect(navigate.mock.calls).toEqual([['/a']]);
    TestBed.resetTestingModule();
    resolvers[0]!();
    await settle();
    expect(navigate.mock.calls).toEqual([['/a']]);
  });

  it('hands the waiting tap over before a newer one whose navigation finished as the first subscriber came', async () => {
    waiting.push({ id: 'a' });
    stubHost();
    let finish!: () => void;
    const notifications = create({
      provide: NOTIFICATION_NAVIGATE,
      useValue: () => new Promise<void>((resolve) => (finish = resolve)),
    });
    await settle();
    await tap({ id: 'b', route: '/b' });
    const handler = vi.fn();
    finish();
    notifications.taps.subscribe(handler);
    await settle();
    expect(handler.mock.calls.map(([t]) => t.id)).toEqual(['a', 'b']);
  });

  it('keeps a newer tap for the next subscriber when the waiting one ends the only subscription', async () => {
    waiting.push({ id: 'a' });
    stubHost();
    let finish!: () => void;
    const notifications = create({
      provide: NOTIFICATION_NAVIGATE,
      useValue: () => new Promise<void>((resolve) => (finish = resolve)),
    });
    await settle();
    await tap({ id: 'b', route: '/b' });
    const first = vi.fn();
    finish();
    notifications.taps.pipe(take(1)).subscribe(first);
    await settle();
    const second = vi.fn();
    notifications.taps.subscribe(second);
    await settle();
    expect(first.mock.calls.map(([t]) => t.id)).toEqual(['a']);
    expect(second.mock.calls.map(([t]) => t.id)).toEqual(['b']);
  });

  it('completes every subscriber and lets go of the listener when a teardown throws', async () => {
    const removeListener = vi.fn();
    stubHost({
      emitter: { addListener: () => {}, removeListener },
    });
    const notifications = create();
    await settle();
    const error = new Error('teardown');
    const first = notifications.taps.subscribe();
    first.add(() => {
      throw error;
    });
    const second = vi.fn();
    notifications.taps.subscribe({ complete: second });
    TestBed.resetTestingModule();
    await settle();
    expect(second).toHaveBeenCalledTimes(1);
    expect(handleError).toHaveBeenCalledWith(
      expect.objectContaining({ errors: [error] }),
    );
    expect(removeListener).toHaveBeenCalledTimes(1);
  });

  it('completes every subscriber before reporting a teardown error, even to an ErrorHandler that throws', async () => {
    stubHost();
    const notifications = create();
    await settle();
    handleError.mockImplementation(() => {
      throw new Error('handler');
    });
    const first = notifications.taps.subscribe();
    first.add(() => {
      throw new Error('teardown');
    });
    const second = vi.fn();
    notifications.taps.subscribe({ complete: second });
    expect(() => TestBed.resetTestingModule()).toThrow('handler');
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('takes the listener off even when adding it failed', async () => {
    const removeListener = vi.fn();
    stubHost({
      emitter: {
        addListener: () => {
          throw new Error('no background thread');
        },
        removeListener,
      },
    });
    create();
    await settle();
    TestBed.resetTestingModule();
    await settle();
    expect(removeListener).toHaveBeenCalledWith(
      'angularLynxNotificationTap',
      expect.any(Function),
    );
  });
});

describe('LynxNotifications, as review found it', () => {
  it('keeps the permission of the read that started last', async () => {
    stubHost();
    const reads: Callback[] = [];
    const notifications = create();
    await settle();
    (
      globalThis as unknown as {
        NativeModules: { AngularLynxNotifications: Record<string, unknown> };
      }
    ).NativeModules.AngularLynxNotifications['permission'] = (done: Callback) =>
      reads.push(done);
    for (let i = 0; i < 2; i++) {
      active.set(false);
      TestBed.tick();
      active.set(true);
      TestBed.tick();
      await settle();
    }
    reads[1]!({ permission: 'granted' });
    reads[0]!({ permission: 'denied' });
    await settle();
    expect(notifications.permission()).toBe('granted');
  });

  it('cancels a notification whose schedule() is still waiting for the person', async () => {
    stubHost();
    const order: string[] = [];
    let answer!: () => void;
    const module = (
      globalThis as unknown as {
        NativeModules: { AngularLynxNotifications: Record<string, unknown> };
      }
    ).NativeModules.AngularLynxNotifications;
    module['schedule'] = (_n: unknown, done: Callback) => {
      answer = () => {
        order.push('schedule');
        done({ permission: 'granted' });
      };
    };
    module['cancel'] = (_o: unknown, done: Callback) => {
      order.push('cancel');
      done({});
    };
    const notifications = create();
    const scheduled = notifications.schedule({ id: 'a', title: 'A' });
    const canceled = notifications.cancel('a');
    // Another id isn't held up.
    await notifications.cancel('b');
    expect(order).toEqual(['cancel']);
    answer();
    await scheduled;
    await canceled;
    expect(order).toEqual(['cancel', 'schedule', 'cancel']);
  });

  it('runs a cancel() after a schedule() that failed', async () => {
    stubHost();
    answers['schedule'] = { error: 'permission-denied' };
    const notifications = create();
    const scheduled = notifications.schedule({ id: 'a', title: 'A' });
    await expect(notifications.cancel('a')).resolves.toBeUndefined();
    await expect(scheduled).rejects.toBeInstanceOf(NotificationsError);
    expect(calls['cancel']).toEqual([[{ id: 'a' }]]);
  });

  it('throws for a delay too long for a Date, and data that serializes to something else', async () => {
    stubHost();
    const notifications = create();
    await expect(
      notifications.schedule({ id: 'a', title: 'A', at: { after: 1e20 } }),
    ).rejects.toThrow(/after is too long/);
    for (const data of [
      { toJSON: () => ['tea'] },
      { toJSON: () => undefined },
    ]) {
      await expect(
        notifications.schedule({ id: 'a', title: 'A', data }),
      ).rejects.toThrow(/data must be an object/);
    }
    expect(calls['schedule']).toBeUndefined();
  });
});
