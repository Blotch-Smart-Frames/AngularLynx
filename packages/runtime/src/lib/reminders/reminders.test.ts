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
import { LynxReminders, RemindersError } from './reminders';

type Done = (answer: Record<string, unknown>) => void;

const active = signal(true);

/**
 * A new service, in a fresh injector: each reads the permission as it's
 * made, as an app's does.
 */
const createReminders = () => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxAppState, useValue: { active } },
      { provide: ErrorHandler, useValue: { handleError: () => {} } },
    ],
  });
  const reminders = TestBed.inject(LynxReminders);
  TestBed.tick();
  return reminders;
};

/**
 * Lets the calls to the background thread, and what follows them, settle.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Stands in for the shell's AngularLynxReminders module, as the background
 * thread sees it.
 */
const stubModule = (methods: Record<string, unknown>) => {
  vi.stubGlobal('NativeModules', {
    AngularLynxReminders: {
      permission: (done: Done) => done({ permission: 'undetermined' }),
      ...methods,
    },
  });
};

/**
 * A host without the module, such as an app without the permission.
 */
const stubNoModule = () => {
  vi.stubGlobal('NativeModules', undefined);
};

/**
 * The web preview, which `pageWindow()` tells by its platform. A module is
 * there too, to show that nothing in the page is asked.
 */
const stubWebPreview = () => {
  const lists = vi.fn();
  stubModule({ permission: lists, requestPermission: lists, lists });
  vi.stubGlobal('SystemInfo', { platform: 'web' });
  return lists;
};

const rejection = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(RemindersError);
  const { code, message } = error as RemindersError;
  return { code, message };
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

afterEach(() => {
  TestBed.resetTestingModule();
  active.set(true);
  vi.unstubAllGlobals();
});

describe('LynxReminders.permission', () => {
  it('reads the permission as the service is made, and again as the app comes back', async () => {
    let permission = 'undetermined';
    stubModule({ permission: (done: Done) => done({ permission }) });
    const reminders = createReminders();
    await settle();
    expect(reminders.permission()).toBe('undetermined');

    permission = 'granted';
    active.set(false);
    TestBed.tick();
    await settle();
    expect(reminders.permission()).toBe('undetermined');
    active.set(true);
    TestBed.tick();
    await settle();
    expect(reminders.permission()).toBe('granted');
  });

  it("is unsupported without the module or when it fails, and calls a permission it doesn't know denied", async () => {
    stubNoModule();
    let reminders = createReminders();
    await settle();
    expect(reminders.permission()).toBe('unsupported');

    stubModule({ permission: (done: Done) => done({ error: 'failed' }) });
    reminders = createReminders();
    await settle();
    expect(reminders.permission()).toBe('unsupported');

    stubModule({ permission: (done: Done) => done({ permission: 'maybe' }) });
    reminders = createReminders();
    await settle();
    expect(reminders.permission()).toBe('denied');
  });

  it('is denied when the module answers nothing', async () => {
    stubModule({ permission: (done: (answer?: unknown) => void) => done() });
    const reminders = createReminders();
    await settle();
    expect(reminders.permission()).toBe('denied');
  });

  it("isn't overwritten by a read that started before an answer", async () => {
    let finishRead: Done | undefined;
    stubModule({
      permission: (done: Done) => {
        finishRead = done;
      },
      requestPermission: (done: Done) => done({ permission: 'granted' }),
    });
    const reminders = createReminders();
    await vi.waitFor(() => expect(finishRead).toBeDefined());
    await expect(reminders.requestPermission()).resolves.toBe('granted');
    finishRead!({ permission: 'undetermined' });
    await settle();
    expect(reminders.permission()).toBe('granted');
  });
});

describe('LynxReminders.requestPermission', () => {
  it('resolves with what the person answered', async () => {
    stubModule({
      requestPermission: (done: Done) => done({ permission: 'denied' }),
    });
    const reminders = createReminders();
    await expect(reminders.requestPermission()).resolves.toBe('denied');
    expect(reminders.permission()).toBe('denied');
  });

  it("rejects when the person couldn't be asked, and leaves the permission as it was", async () => {
    stubModule({
      requestPermission: (done: Done) => done({ error: 'network' }),
    });
    const reminders = createReminders();
    await expect(
      rejection(reminders.requestPermission()),
    ).resolves.toMatchObject({ code: 'network' });
    expect(reminders.permission()).toBe('undetermined');
  });

  it('resolves unsupported where the host has no module', async () => {
    stubNoModule();
    await expect(createReminders().requestPermission()).resolves.toBe(
      'unsupported',
    );
  });
});

describe('LynxReminders.lists', () => {
  it('resolves with the lists, leaving out what they lack and any without an id', async () => {
    stubModule({
      lists: (done: Done) =>
        done({
          permission: 'granted',
          lists: [
            { id: 'a', title: 'Work', account: 'iCloud', color: '#ff9500' },
            { id: 'b', account: '' },
            { title: 'No id' },
          ],
        }),
    });
    const reminders = createReminders();
    await expect(reminders.lists()).resolves.toEqual([
      { id: 'a', title: 'Work', account: 'iCloud', color: '#ff9500' },
      { id: 'b', title: '' },
    ]);
    expect(reminders.permission()).toBe('granted');
  });

  it('resolves with none when the module sends no array', async () => {
    stubModule({ lists: (done: Done) => done({ permission: 'granted' }) });
    await expect(createReminders().lists()).resolves.toEqual([]);
  });

  it("rejects with the module's error, and reads the permission again", async () => {
    stubModule({
      permission: (done: Done) => done({ permission: 'denied' }),
      lists: (done: Done) =>
        done({ error: 'permission-denied', message: 'Refused.' }),
    });
    const reminders = createReminders();
    await expect(rejection(reminders.lists())).resolves.toEqual({
      code: 'permission-denied',
      message: 'Refused.',
    });
    expect(reminders.permission()).toBe('denied');
  });

  it('says when Google, which Android reads, is out of reach or has been asked too often', async () => {
    for (const code of ['network', 'rate-limited']) {
      stubModule({ lists: (done: Done) => done({ error: code }) });
      const { code: rejected, message } = await rejection(
        createReminders().lists(),
      );
      expect(rejected).toBe(code);
      expect(message).not.toBe("The reminders couldn't be read.");
    }
  });

  it("calls an error it doesn't know failed, with its own words for it", async () => {
    stubModule({ lists: (done: Done) => done({ error: 'odd' }) });
    await expect(rejection(createReminders().lists())).resolves.toEqual({
      code: 'failed',
      message: "The reminders couldn't be read.",
    });
  });

  it('rejects with unavailable where the host has no module', async () => {
    stubNoModule();
    const reminders = createReminders();
    await expect(rejection(reminders.lists())).resolves.toMatchObject({
      code: 'unavailable',
    });
    expect(reminders.permission()).toBe('unsupported');
  });
});

describe('LynxReminders.reminders', () => {
  const milk = {
    id: '1',
    listId: 'a',
    title: 'Milk',
    allDay: false,
    priority: 'none',
    completed: false,
  };

  it('reads the open reminders of every list, or what the options say', async () => {
    const read = vi.fn((_options: unknown, done: Done) =>
      done({ permission: 'granted' }),
    );
    stubModule({ reminders: read });
    const reminders = createReminders();
    await expect(reminders.reminders()).resolves.toEqual([]);
    expect(read.mock.calls[0]![0]).toEqual({ includeCompleted: false });
    await reminders.reminders({ lists: ['a'], includeCompleted: true });
    expect(read.mock.calls[1]![0]).toEqual({
      includeCompleted: true,
      lists: ['a'],
    });
    // None isn't all.
    await reminders.reminders({ lists: [] });
    expect(read.mock.calls[2]![0]).toEqual({
      includeCompleted: false,
      lists: [],
    });
  });

  it("resolves with them by when they're due, those without a date last and in the phone's order", async () => {
    const early = new Date(2026, 11, 24);
    const late = new Date(2026, 11, 25, 9, 30);
    stubModule({
      reminders: (_options: unknown, done: Done) =>
        done({
          permission: 'granted',
          reminders: [
            milk,
            { ...milk, id: '2', title: 'Call', due: late.getTime() },
            { ...milk, id: '3', title: 'Eggs' },
            {
              ...milk,
              id: '4',
              title: 'Wrap presents',
              notes: 'The blue paper',
              due: early.getTime(),
              allDay: true,
              priority: 'high',
              completed: true,
            },
          ],
        }),
    });
    await expect(createReminders().reminders()).resolves.toEqual([
      {
        id: '4',
        listId: 'a',
        title: 'Wrap presents',
        notes: 'The blue paper',
        due: early,
        allDay: true,
        priority: 'high',
        completed: true,
      },
      { ...milk, id: '2', title: 'Call', due: late },
      milk,
      { ...milk, id: '3', title: 'Eggs' },
    ]);
  });

  it("leaves out one without its ids, and reads a field it doesn't know as empty", async () => {
    stubModule({
      reminders: (_options: unknown, done: Done) =>
        done({
          permission: 'granted',
          reminders: [
            { listId: 'a', title: 'No id' },
            { id: '1', title: 'No list' },
            { id: '2', listId: 'a', priority: 'urgent', due: 'soon' },
          ],
        }),
    });
    await expect(createReminders().reminders()).resolves.toEqual([
      { ...milk, id: '2', title: '' },
    ]);
  });
});

describe('LynxReminders in the web preview', () => {
  it('is unsupported, and asks nothing', async () => {
    const asked = stubWebPreview();
    const reminders = createReminders();
    await settle();
    expect(reminders.permission()).toBe('unsupported');
    await expect(reminders.requestPermission()).resolves.toBe('unsupported');
    await expect(rejection(reminders.lists())).resolves.toMatchObject({
      code: 'unavailable',
    });
    expect(asked).not.toHaveBeenCalled();
  });
});
