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
import {
  LynxNotifications,
  NOTIFICATION_NAVIGATE,
  NotificationsError,
  type NotificationsErrorCode,
} from '../notifications/notifications';
import { LynxPushNotifications } from './push-notifications';

type Callback = (answer: unknown) => void;

/** The taps the notifications module keeps until the app takes them. */
let taps: unknown[];
/** The pushes and the new token the push module keeps until they're taken. */
let pushes: unknown[];
let newToken: string | undefined;
/** The global events the shell would send, by name. */
let listeners: Record<string, () => void>;
/** What the modules' methods answer, by name, unless a test says otherwise. */
let answers: Record<string, unknown>;
/** The calls to either module, in order, as `module.method`. */
let calls: string[];
const active = signal(true);
const handleError = vi.fn();

const method =
  (module: string, name: string, take?: () => unknown) =>
  (...args: unknown[]) => {
    calls.push(`${module}.${name}`);
    const done = args.at(-1) as Callback;
    done(take ? take() : (answers[`${module}.${name}`] ?? {}));
  };

/**
 * Stands in for an app `ng build --platform` made with pushNotifications and
 * permissions.notifications: its two modules and their global events, as
 * the background thread sees them.
 */
const stubHost = (
  opts: {
    push?: Record<string, unknown> | null;
    notifications?: boolean;
    emitter?: object | null;
  } = {},
) => {
  vi.stubGlobal('NativeModules', {
    ...(opts.notifications !== false && {
      AngularLynxNotifications: {
        permission: method('notifications', 'permission'),
        requestPermission: method('notifications', 'requestPermission'),
        take: method('notifications', 'take', () => ({
          taps: taps.splice(0),
        })),
      },
    }),
    ...(opts.push !== null && {
      AngularLynxPush: opts.push ?? {
        register: method('push', 'register'),
        unregister: method('push', 'unregister'),
        take: method('push', 'take', () => {
          const answer = {
            messages: pushes.splice(0),
            ...(newToken !== undefined && { token: newToken }),
          };
          newToken = undefined;
          return answer;
        }),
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

const create = (...providers: unknown[]) => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxAppState, useValue: { active } },
      { provide: ErrorHandler, useValue: { handleError } },
      ...(providers as []),
    ],
  });
  const push = TestBed.inject(LynxPushNotifications);
  TestBed.tick();
  return push;
};

/**
 * A push arrives while the app is running.
 */
const arrive = async (...messages: unknown[]) => {
  pushes.push(...messages);
  listeners['angularLynxPush']!();
  await settle();
};

/**
 * The person taps a push.
 */
const tap = async (shellTap: unknown) => {
  taps.push(shellTap);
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
  taps = [];
  pushes = [];
  newToken = undefined;
  listeners = {};
  answers = {
    'notifications.permission': { permission: 'undetermined' },
    'notifications.requestPermission': { permission: 'granted' },
    'push.register': { token: 'f00d' },
  };
  calls = [];
  handleError.mockReset();
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

describe('LynxPushNotifications.register', () => {
  it('asks for the permission, then registers, and keeps the token', async () => {
    stubHost();
    const push = create();
    await settle();
    expect(push.token()).toBeUndefined();
    calls = [];

    await expect(push.register()).resolves.toBe('f00d');
    expect(push.token()).toBe('f00d');
    expect(calls).toEqual([
      'push.take',
      'notifications.requestPermission',
      'push.register',
    ]);
    expect(TestBed.inject(LynxNotifications).permission()).toBe('granted');
  });

  it('rejects with unavailable without the module, before asking anything', async () => {
    stubHost({ push: null });
    const push = create();
    expect(await rejection(push.register())).toEqual({
      code: 'unavailable',
      message: expect.stringContaining('pushNotifications'),
    });
    expect(calls).not.toContain('notifications.requestPermission');
  });

  it('rejects with unavailable in the web preview, which has no shell to call', async () => {
    stubHost();
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    const push = create();
    expect((await rejection(push.register())).code).toBe('unavailable');
    expect(calls).toEqual([]);
  });

  it('rejects with unavailable without the notifications module', async () => {
    stubHost({ notifications: false });
    const push = create();
    expect((await rejection(push.register())).code).toBe('unavailable');
    expect(calls).not.toContain('push.register');
  });

  it('rejects with permission-denied when the person refuses', async () => {
    stubHost();
    answers['notifications.requestPermission'] = { permission: 'denied' };
    const push = create();
    expect((await rejection(push.register())).code).toBe('permission-denied');
    expect(calls).not.toContain('push.register');
    expect(push.token()).toBeUndefined();
  });

  it("rejects with the shell's failure, or one without a token", async () => {
    stubHost();
    answers['push.register'] = {
      error: 'failed',
      message: 'APNs did not answer',
    };
    const push = create();
    expect(await rejection(push.register())).toEqual({
      code: 'failed',
      message: 'APNs did not answer',
    });

    answers['push.register'] = {};
    expect((await rejection(push.register())).code).toBe('failed');
    expect(push.token()).toBeUndefined();
  });

  it('rejects with unavailable when the module goes while it registers', async () => {
    stubHost({
      push: {
        take: method('push', 'take', () => ({ messages: [] })),
        register: () => {
          throw new Error('no such method');
        },
      },
    });
    const push = create();
    expect((await rejection(push.register())).code).toBe('unavailable');
  });
});

describe('LynxPushNotifications.unregister', () => {
  it('unregisters, and forgets the token', async () => {
    stubHost();
    const push = create();
    await push.register();
    await push.unregister();
    expect(calls.at(-1)).toBe('push.unregister');
    expect(push.token()).toBeUndefined();
  });

  it("doesn't take back the token from a take that began before it and answers after", async () => {
    let answerTake!: () => void;
    stubHost({
      push: {
        register: method('push', 'register'),
        unregister: method('push', 'unregister'),
        // The take the event starts answers late, with the token as it was
        // before the unregister, as Android's may: its callback can reach
        // JavaScript after unregister's.
        take: (done: Callback) => {
          answerTake = () => done({ messages: [], token: 'f00d' });
        },
      },
    });
    const push = create();
    await settle();
    answerTake();
    await settle();
    const registered = push.register();
    await settle();
    answerTake();
    expect(await registered).toBe('f00d');

    listeners['angularLynxPush']!();
    await settle();
    await push.unregister();
    answerTake();
    await settle();
    expect(push.token()).toBeUndefined();
  });

  it("rejects with unavailable without the module, and with the shell's failure", async () => {
    stubHost({ push: null });
    expect((await rejection(create().unregister())).code).toBe('unavailable');

    stubHost();
    answers['push.unregister'] = { error: 'failed', message: 'offline' };
    const push = create();
    await push.register();
    expect(await rejection(push.unregister())).toEqual({
      code: 'failed',
      message: 'offline',
    });
    expect(push.token()).toBe('f00d');
  });

  it('runs after a register() still waiting, and a register() after one that failed', async () => {
    stubHost();
    let answer: Callback | undefined;
    const push = create();
    (
      globalThis as unknown as {
        NativeModules: { AngularLynxPush: Record<string, unknown> };
      }
    ).NativeModules.AngularLynxPush['register'] = (done: Callback) => {
      calls.push('push.register');
      answer = done;
    };
    const registered = push.register();
    const unregistered = push.unregister();
    await settle();
    expect(calls).not.toContain('push.unregister');
    answer!({ token: 'f00d' });
    await registered;
    await unregistered;
    expect(calls.at(-1)).toBe('push.unregister');
    expect(push.token()).toBeUndefined();

    answers['push.unregister'] = { error: 'failed' };
    const failed = push.unregister();
    const again = push.register();
    await expect(failed).rejects.toBeInstanceOf(NotificationsError);
    answer = undefined;
    await settle();
    answer!({ token: 'beef' });
    await expect(again).resolves.toBe('beef');
  });
});

describe('LynxPushNotifications.messages', () => {
  it('hands each push to every subscriber, with its route apart from its data', async () => {
    stubHost();
    const push = create();
    const first = vi.fn();
    const second = vi.fn();
    push.messages.subscribe(first);
    push.messages.subscribe(second);
    await settle();
    await arrive(
      {
        id: 'm1',
        title: 'Ana',
        body: 'Lunch?',
        data: JSON.stringify({ route: '/chats/7', chat: 7 }),
      },
      { id: 'm2', data: JSON.stringify({ route: 'chats/7' }) },
      { id: 'm3' },
    );
    expect(first.mock.calls).toEqual([
      [
        {
          id: 'm1',
          title: 'Ana',
          body: 'Lunch?',
          route: '/chats/7',
          data: { chat: 7 },
        },
      ],
      // A route that isn't a path stays in the data.
      [{ id: 'm2', data: { route: 'chats/7' } }],
      [{ id: 'm3', data: {} }],
    ]);
    expect(second).toHaveBeenCalledTimes(3);
  });

  it("leaves out what isn't a push, and data that isn't an object's JSON", async () => {
    stubHost();
    const push = create();
    const handler = vi.fn();
    push.messages.subscribe(handler);
    await settle();
    await arrive(
      null,
      { title: 'no id' },
      { id: 'a', title: 1, data: '[1]' },
      { id: 'b', data: '{' },
    );
    expect(handler.mock.calls).toEqual([
      [{ id: 'a', data: {} }],
      [{ id: 'b', data: {} }],
    ]);
    pushes.push({ id: 'c' });
    (
      globalThis as unknown as {
        NativeModules: { AngularLynxPush: Record<string, unknown> };
      }
    ).NativeModules.AngularLynxPush['take'] = (done: Callback) =>
      done({ messages: 'none' });
    listeners['angularLynxPush']!();
    await settle();
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("doesn't keep a push nothing was subscribed to", async () => {
    stubHost();
    const push = create();
    await settle();
    await arrive({ id: 'early' });
    const handler = vi.fn();
    push.messages.subscribe(handler);
    await settle();
    expect(handler).not.toHaveBeenCalled();
  });

  it('skips a subscriber that an earlier one unsubscribes while a push is handed over', async () => {
    stubHost();
    const push = create();
    const second = vi.fn();
    let subscription: { unsubscribe(): void } | undefined;
    push.messages.subscribe(() => subscription!.unsubscribe());
    subscription = push.messages.subscribe(second);
    await settle();
    await arrive({ id: 'a' });
    expect(second).not.toHaveBeenCalled();
  });

  it('follows a token Firebase made by itself', async () => {
    stubHost();
    newToken = 'cafe';
    const push = create();
    await settle();
    expect(push.token()).toBe('cafe');
    newToken = 'beef';
    await arrive();
    expect(push.token()).toBe('beef');
  });

  it('takes nothing without the module or the emitter, or when a take fails', async () => {
    stubHost({ push: null });
    create().messages.subscribe(vi.fn<() => void>());
    await settle();

    stubHost({
      emitter: {
        addListener: () => {
          throw new Error('no background thread');
        },
        removeListener: () => {},
      },
    });
    newToken = 'cafe';
    const push = create();
    await settle();
    // The take as it starts still runs.
    expect(push.token()).toBe('cafe');

    stubHost();
    const failing = create();
    const handler = vi.fn();
    failing.messages.subscribe(handler);
    await settle();
    (
      globalThis as unknown as {
        NativeModules: { AngularLynxPush: Record<string, unknown> };
      }
    ).NativeModules.AngularLynxPush['take'] = (done: Callback) =>
      done({ error: 'failed' });
    listeners['angularLynxPush']!();
    await settle();
    expect(handler).not.toHaveBeenCalled();
  });

  it('completes as the app goes, stops listening, and leaves what comes after', async () => {
    stubHost();
    const push = create();
    const complete = vi.fn();
    push.messages.subscribe({ complete });
    await settle();
    const listener = listeners['angularLynxPush']!;
    TestBed.resetTestingModule();
    await settle();
    expect(complete).toHaveBeenCalled();
    expect(listeners['angularLynxPush']).toBeUndefined();

    const late = vi.fn();
    push.messages.subscribe({ complete: late });
    expect(late).toHaveBeenCalled();
    pushes.push({ id: 'a' });
    listener();
    await settle();
    expect(pushes).toHaveLength(1);
  });

  it('hands over nothing taken as the app goes', async () => {
    stubHost();
    let answer: Callback | undefined;
    (
      globalThis as unknown as {
        NativeModules: { AngularLynxPush: Record<string, unknown> };
      }
    ).NativeModules.AngularLynxPush['take'] = (done: Callback) => {
      answer = done;
    };
    const handler = vi.fn();
    create().messages.subscribe(handler);
    await settle();
    TestBed.resetTestingModule();
    answer!({ messages: [{ id: 'a' }] });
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

describe('LynxPushNotifications.taps', () => {
  it('hands a tap on a push to its own subscribers, routed, and not to the notifications', async () => {
    stubHost();
    const navigate = vi.fn();
    const push = create({ provide: NOTIFICATION_NAVIGATE, useValue: navigate });
    const notifications = TestBed.inject(LynxNotifications);
    const pushTaps = vi.fn();
    const ownTaps = vi.fn();
    push.taps.subscribe(pushTaps);
    notifications.taps.subscribe(ownTaps);
    await settle();

    await tap({
      id: 'p1',
      push: 'true',
      data: JSON.stringify({ route: '/chats/7', chat: 7 }),
    });
    await tap({ id: 'p2', push: 'true' });
    await tap({ id: 'own', route: '/timer' });
    expect(navigate.mock.calls).toEqual([['/chats/7'], ['/timer']]);
    expect(pushTaps.mock.calls).toEqual([
      [{ id: 'p1', route: '/chats/7', data: { chat: 7 } }],
      [{ id: 'p2', data: {} }],
    ]);
    expect(ownTaps.mock.calls).toEqual([[{ id: 'own', route: '/timer' }]]);
  });

  it('keeps the tap that started the app for the first subscriber', async () => {
    taps.push({ id: 'p1', push: true, data: '{"chat":7}' });
    stubHost();
    const push = create();
    await settle();
    const handler = vi.fn();
    push.taps.subscribe(handler);
    await settle();
    expect(handler).toHaveBeenCalledWith({ id: 'p1', data: { chat: 7 } });
  });

  it('completes as the app goes', async () => {
    stubHost();
    const push = create();
    const complete = vi.fn();
    push.taps.subscribe({ complete });
    await settle();
    TestBed.resetTestingModule();
    expect(complete).toHaveBeenCalled();
  });
});
