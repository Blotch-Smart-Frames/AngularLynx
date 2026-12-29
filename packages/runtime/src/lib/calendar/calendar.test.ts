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
import {
  CalendarError,
  type CalendarErrorCode,
  type CalendarEvent,
  LynxCalendar,
  toICalendar,
} from './calendar';

// iCalendar's property names (RFC 5545).
// cspell:words VCALENDAR PRODID CALSCALE VEVENT DTSTAMP DTSTART DTEND

type Done = (result: {
  result?: string;
  error?: string;
  message?: string;
}) => void;

const active = signal(true);

/**
 * A new service, in a fresh injector: each reads the permission as it's
 * made, as an app's does.
 */
const createCalendar = () => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxAppState, useValue: { active } },
      { provide: ErrorHandler, useValue: { handleError: () => {} } },
    ],
  });
  const calendar = TestBed.inject(LynxCalendar);
  TestBed.tick();
  return calendar;
};

/**
 * Lets the calls to the background thread, and what follows them, settle.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

afterEach(() => {
  TestBed.resetTestingModule();
  active.set(true);
  vi.unstubAllGlobals();
});

const dinner: CalendarEvent = {
  title: "Dinner at Luigi's",
  start: new Date(Date.UTC(2026, 11, 24, 18, 30)),
  end: new Date(Date.UTC(2026, 11, 24, 20, 0)),
  location: '1 Main St, Springfield',
  notes: 'Booking ABC123',
};

/**
 * Stands in for the shells' AngularLynxCalendar module, as the background
 * thread sees it. `finish` closes the open editor the way the platform would.
 */
const stubModule = () => {
  let done: Done | undefined;
  const addEvent = vi.fn((_event: unknown, callback: Done) => {
    done = callback;
  });
  vi.stubGlobal('NativeModules', { AngularLynxCalendar: { addEvent } });
  return { addEvent, finish: (result: Parameters<Done>[0]) => done?.(result) };
};

const rejection = async (
  promise: Promise<unknown>,
): Promise<{ code: CalendarErrorCode; message: string }> => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(CalendarError);
  const { code, message } = error as CalendarError;
  return { code, message };
};

describe('LynxCalendar', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens the editor with the event, its times in milliseconds, and resolves with how it closed', async () => {
    for (const result of ['saved', 'canceled', 'unknown'] as const) {
      const { addEvent, finish } = stubModule();
      const added = createCalendar().addEvent(dinner);
      await vi.waitFor(() => expect(addEvent).toHaveBeenCalled());
      expect(addEvent.mock.calls[0]![0]).toEqual({
        title: "Dinner at Luigi's",
        start: dinner.start.getTime(),
        end: dinner.end.getTime(),
        allDay: false,
        location: '1 Main St, Springfield',
        notes: 'Booking ABC123',
      });
      finish({ result });
      await expect(added).resolves.toBe(result);
    }
  });

  it('sends neither a location nor notes the event leaves out, and an all-day event as one', async () => {
    const { addEvent, finish } = stubModule();
    const added = createCalendar().addEvent({
      title: 'Holiday',
      start: new Date(2026, 7, 1),
      end: new Date(2026, 7, 14),
      allDay: true,
    });
    await vi.waitFor(() => expect(addEvent).toHaveBeenCalled());
    expect(addEvent.mock.calls[0]![0]).toEqual({
      title: 'Holiday',
      start: new Date(2026, 7, 1).getTime(),
      end: new Date(2026, 7, 14).getTime(),
      allDay: true,
    });
    finish({ result: 'saved' });
    await expect(added).resolves.toBe('saved');
  });

  it("takes an all-day event's days, whatever its times", async () => {
    const { addEvent, finish } = stubModule();
    const added = createCalendar().addEvent({
      title: 'Day off',
      start: new Date(2026, 7, 1, 15),
      end: new Date(2026, 7, 1, 9),
      allDay: true,
    });
    await vi.waitFor(() => expect(addEvent).toHaveBeenCalled());
    finish({ result: 'saved' });
    await expect(added).resolves.toBe('saved');
    await expect(
      createCalendar().addEvent({
        title: 'Day off',
        start: new Date(2026, 7, 2, 9),
        end: new Date(2026, 7, 1, 15),
        allDay: true,
      }),
    ).rejects.toThrow(new TypeError("An event can't end before it starts."));
  });

  it('rejects with unavailable where the host has no module', async () => {
    vi.stubGlobal('NativeModules', {});
    const { code, message } = await rejection(
      createCalendar().addEvent(dinner),
    );
    expect(code).toBe('unavailable');
    expect(message).toContain('"calendar": true');
  });

  it("rejects with the module's error, and calls anything it doesn't know failed", async () => {
    const cases = [
      [
        { error: 'unavailable', message: 'Needs iOS 17.' },
        'unavailable',
        'Needs iOS 17.',
      ],
      [{ error: 'unavailable' }, 'unavailable', undefined],
      [
        { error: 'failed', message: 'Already open.' },
        'failed',
        'Already open.',
      ],
      [{ error: 'odd' }, 'failed', "The event editor couldn't open."],
      [{ result: 'maybe' }, 'failed', "The event editor couldn't open."],
      [undefined, 'failed', "The event editor couldn't open."],
    ] as const;
    for (const [answer, expectedCode, expectedMessage] of cases) {
      const { addEvent, finish } = stubModule();
      const added = createCalendar().addEvent(dinner);
      await vi.waitFor(() => expect(addEvent).toHaveBeenCalled());
      finish(answer as never);
      const { code, message } = await rejection(added);
      expect(code).toBe(expectedCode);
      if (expectedMessage) expect(message).toBe(expectedMessage);
      else expect(message).toContain('iOS 17');
    }
  });

  it.each([
    [{ ...dinner, title: '  ' }, 'An event needs a title.'],
    [{ ...dinner, title: 42 as never }, 'An event needs a title.'],
    [
      { ...dinner, start: new Date(Number.NaN) },
      "An event's start must be a valid Date.",
    ],
    [
      { ...dinner, end: '2026-12-24' as never },
      "An event's end must be a valid Date.",
    ],
    [
      { ...dinner, end: new Date(dinner.start.getTime() - 1) },
      "An event can't end before it starts.",
    ],
  ])('throws a TypeError before opening anything: %#', async (event, text) => {
    const { addEvent } = stubModule();
    await expect(createCalendar().addEvent(event)).rejects.toThrow(
      new TypeError(text),
    );
    expect(addEvent).not.toHaveBeenCalled();
  });
});

/**
 * Stands in for the shells' module with calendar access: each method calls
 * back at once with what `answers` holds for it.
 */
const stubAccess = (answers: Record<string, unknown> = {}) => {
  const answer =
    (method: string, fallback: unknown) =>
    (...args: unknown[]) =>
      (args.at(-1) as (value: unknown) => void)(
        method in answers ? answers[method] : fallback,
      );
  const module = {
    addEvent: vi.fn(answer('addEvent', { result: 'saved' })),
    // Typed as the runtime calls it, so a test's replacement takes the same.
    permission: vi.fn<(done: (value: unknown) => void) => void>(
      answer('permission', { permission: 'undetermined' }),
    ),
    requestPermission: vi.fn(
      answer('requestPermission', { permission: 'full' }),
    ),
    calendars: vi.fn(
      answer('calendars', { permission: 'full', calendars: [] }),
    ),
    events: vi.fn(answer('events', { permission: 'full', events: [] })),
    saveEvent: vi.fn(answer('saveEvent', { permission: 'full', id: 'e1' })),
  };
  vi.stubGlobal('NativeModules', { AngularLynxCalendar: module });
  return module;
};

describe('LynxCalendar.permission', () => {
  it('reads the permission as the service is made, and again as the app comes back', async () => {
    const module = stubAccess({ permission: { permission: 'writeOnly' } });
    const calendar = createCalendar();
    await settle();
    expect(calendar.permission()).toBe('writeOnly');

    module.permission.mockImplementation((done: (value: unknown) => void) =>
      done({ permission: 'denied' }),
    );
    active.set(false);
    TestBed.tick();
    active.set(true);
    TestBed.tick();
    await settle();
    expect(calendar.permission()).toBe('denied');
  });

  it("is unsupported without the module, and calls a permission it doesn't know denied", async () => {
    vi.stubGlobal('NativeModules', {});
    const calendar = createCalendar();
    await settle();
    expect(calendar.permission()).toBe('unsupported');

    stubAccess({ permission: { permission: 'maybe' } });
    const other = createCalendar();
    await settle();
    expect(other.permission()).toBe('denied');

    // A module that can't say is as good as none.
    stubAccess({ permission: { error: 'failed' } });
    const failing = createCalendar();
    await settle();
    expect(failing.permission()).toBe('unsupported');
  });

  it('is unsupported in the web preview', async () => {
    stubPage();
    const calendar = createCalendar();
    await settle();
    expect(calendar.permission()).toBe('unsupported');
  });

  it("isn't overwritten by a read that started before an answer", async () => {
    let answerRead: ((value: unknown) => void) | undefined;
    const module = stubAccess({ requestPermission: { permission: 'full' } });
    module.permission.mockImplementation((done: (value: unknown) => void) => {
      answerRead = done;
    });
    const calendar = createCalendar();
    await settle();
    await expect(calendar.requestPermission('full')).resolves.toBe('full');
    answerRead!({ permission: 'undetermined' });
    await settle();
    expect(calendar.permission()).toBe('full');
  });
});

describe('LynxCalendar.requestPermission', () => {
  it('asks for the access, and resolves with the permission after', async () => {
    const module = stubAccess({
      requestPermission: { permission: 'writeOnly' },
    });
    const calendar = createCalendar();
    await expect(calendar.requestPermission('writeOnly')).resolves.toBe(
      'writeOnly',
    );
    expect(module.requestPermission.mock.calls[0]![0]).toEqual({
      access: 'writeOnly',
    });
    expect(calendar.permission()).toBe('writeOnly');
  });

  it('resolves unsupported without the module, and in the web preview', async () => {
    vi.stubGlobal('NativeModules', {});
    await expect(createCalendar().requestPermission('full')).resolves.toBe(
      'unsupported',
    );
    stubPage();
    await expect(createCalendar().requestPermission('full')).resolves.toBe(
      'unsupported',
    );
  });

  it("rejects with the module's error, and reads the permission again", async () => {
    const module = stubAccess({
      permission: { permission: 'writeOnly' },
      requestPermission: {
        error: 'unavailable',
        message: 'Full calendar access needs permissions.calendar.',
      },
    });
    const calendar = createCalendar();
    const { code, message } = await rejection(
      calendar.requestPermission('full'),
    );
    expect(code).toBe('unavailable');
    expect(message).toBe('Full calendar access needs permissions.calendar.');
    expect(module.permission).toHaveBeenCalledTimes(2);
    expect(calendar.permission()).toBe('writeOnly');
  });

  it("throws a TypeError for access it doesn't know", async () => {
    const module = stubAccess();
    await expect(
      createCalendar().requestPermission('read' as never),
    ).rejects.toThrow(
      new TypeError(
        "read isn't calendar access to ask for: use full or writeOnly.",
      ),
    );
    expect(module.requestPermission).not.toHaveBeenCalled();
  });
});

describe('LynxCalendar.calendars', () => {
  it('resolves with the calendars, leaving out what one lacks', async () => {
    stubAccess({
      calendars: {
        permission: 'full',
        calendars: [
          { id: 'home', title: 'Home', account: 'iCloud', color: '#ff9500' },
          { id: 'work', account: '' },
          { title: 'no id' },
        ],
      },
    });
    const calendar = createCalendar();
    await expect(calendar.calendars()).resolves.toEqual([
      { id: 'home', title: 'Home', account: 'iCloud', color: '#ff9500' },
      { id: 'work', title: '' },
    ]);
    expect(calendar.permission()).toBe('full');
  });

  it('resolves with none when the module sends no list', async () => {
    stubAccess({ calendars: { permission: 'full' } });
    await expect(createCalendar().calendars()).resolves.toEqual([]);
  });

  it('rejects when the person refuses, and where the host has no module', async () => {
    stubAccess({ calendars: { error: 'permission-denied' } });
    expect((await rejection(createCalendar().calendars())).code).toBe(
      'permission-denied',
    );
    vi.stubGlobal('NativeModules', {});
    expect((await rejection(createCalendar().calendars())).code).toBe(
      'unavailable',
    );
  });
});

describe('LynxCalendar.events', () => {
  const range = {
    start: new Date(Date.UTC(2026, 11, 24)),
    end: new Date(Date.UTC(2026, 11, 25)),
  };

  it('reads the range in milliseconds, and resolves with the events sorted by start, with their dates', async () => {
    const module = stubAccess({
      events: {
        permission: 'full',
        events: [
          {
            id: 'b',
            title: 'Dinner',
            start: Date.UTC(2026, 11, 24, 18),
            end: Date.UTC(2026, 11, 24, 20),
            allDay: false,
            location: "Luigi's",
            notes: '',
          },
          {
            id: 'a',
            start: Date.UTC(2026, 11, 24),
            end: Date.UTC(2026, 11, 24),
            allDay: true,
            notes: 'Office closed',
          },
          { id: 'no times' },
          { title: 'no id', start: 0, end: 0 },
        ],
      },
    });
    const calendar = createCalendar();
    await expect(calendar.events(range)).resolves.toEqual([
      {
        id: 'a',
        title: '',
        start: new Date(Date.UTC(2026, 11, 24)),
        end: new Date(Date.UTC(2026, 11, 24)),
        allDay: true,
        notes: 'Office closed',
      },
      {
        id: 'b',
        title: 'Dinner',
        start: new Date(Date.UTC(2026, 11, 24, 18)),
        end: new Date(Date.UTC(2026, 11, 24, 20)),
        allDay: false,
        location: "Luigi's",
      },
    ]);
    expect(module.events.mock.calls[0]![0]).toEqual({
      start: range.start.getTime(),
      end: range.end.getTime(),
    });
    expect(calendar.permission()).toBe('full');
  });

  it('reads only the calendars it names, even from native code that reads them all', async () => {
    const at = {
      start: Date.UTC(2026, 11, 24, 9),
      end: Date.UTC(2026, 11, 24, 10),
    };
    const module = stubAccess({
      events: {
        permission: 'full',
        events: [
          { id: 'a', title: 'Dentist', ...at, calendarId: 'home' },
          { id: 'b', title: 'Standup', ...at, calendarId: 'work' },
          // Native code from before events had their calendar.
          { id: 'c', title: 'Unknown', ...at },
        ],
      },
    });
    const calendar = createCalendar();
    const found = await calendar.events({
      ...range,
      calendars: ['home', 'home', 'gone'],
    });
    expect(found.map(({ id, calendarId }) => [id, calendarId])).toEqual([
      ['a', 'home'],
    ]);
    expect(module.events.mock.calls[0]![0]).toEqual({
      start: range.start.getTime(),
      end: range.end.getTime(),
      calendars: ['home', 'gone'],
    });
    await expect(calendar.events({ ...range, calendars: [] })).resolves.toEqual(
      [],
    );
    // No calendar has an empty id, so it doesn't stand for a missing one.
    await expect(
      calendar.events({ ...range, calendars: [''] }),
    ).resolves.toEqual([]);
    // Without a list, every event is read.
    await expect(calendar.events(range)).resolves.toHaveLength(3);
  });

  it('resolves with none when the module sends no list', async () => {
    stubAccess({ events: { permission: 'full' } });
    await expect(createCalendar().events(range)).resolves.toEqual([]);
  });

  it('rejects with permission-denied, keeping the permission the module reads', async () => {
    stubAccess({
      permission: { permission: 'writeOnly' },
      events: { error: 'permission-denied' },
    });
    const calendar = createCalendar();
    const { code, message } = await rejection(calendar.events(range));
    expect(code).toBe('permission-denied');
    expect(message).toBe("The person didn't allow the app the calendar.");
    expect(calendar.permission()).toBe('writeOnly');
  });

  it('rejects with unavailable without the module, or without its events method, and in the web preview', async () => {
    vi.stubGlobal('NativeModules', {});
    const calendar = createCalendar();
    const { code, message } = await rejection(calendar.events(range));
    expect(code).toBe('unavailable');
    expect(message).toContain('permissions.calendar');
    expect(calendar.permission()).toBe('unsupported');

    // An app with only permissions.calendarWriteOnly.
    const { events: _, ...writeOnly } = stubAccess({
      permission: { permission: 'writeOnly' },
    });
    vi.stubGlobal('NativeModules', { AngularLynxCalendar: writeOnly });
    const other = createCalendar();
    expect((await rejection(other.events(range))).code).toBe('unavailable');
    expect(other.permission()).toBe('writeOnly');

    stubPage();
    expect((await rejection(createCalendar().events(range))).code).toBe(
      'unavailable',
    );
  });

  it.each([
    [
      { ...range, start: new Date(Number.NaN) },
      "A range's start must be a valid Date.",
    ],
    [{ ...range, end: 0 as never }, "A range's end must be a valid Date."],
    [
      { start: range.end, end: range.start },
      "A range can't end before it starts.",
    ],
  ])('throws a TypeError before asking anything: %#', async (bad, text) => {
    const module = stubAccess();
    await expect(createCalendar().events(bad)).rejects.toThrow(
      new TypeError(text),
    );
    expect(module.events).not.toHaveBeenCalled();
  });
});

describe('LynxCalendar.saveEvent', () => {
  it('sends the event as addEvent does, and resolves with its id', async () => {
    const module = stubAccess({
      saveEvent: { permission: 'writeOnly', id: 'saved-1' },
    });
    const calendar = createCalendar();
    await expect(calendar.saveEvent(dinner)).resolves.toBe('saved-1');
    expect(module.saveEvent.mock.calls[0]![0]).toEqual({
      title: "Dinner at Luigi's",
      start: dinner.start.getTime(),
      end: dinner.end.getTime(),
      allDay: false,
      location: '1 Main St, Springfield',
      notes: 'Booking ABC123',
    });
    expect(calendar.permission()).toBe('writeOnly');
  });

  it('reads the permission again when the module sends none', async () => {
    const module = stubAccess({
      permission: { permission: 'full' },
      saveEvent: { id: 'saved-1' },
    });
    const calendar = createCalendar();
    await calendar.saveEvent(dinner);
    await settle();
    expect(module.permission).toHaveBeenCalledTimes(2);
    expect(calendar.permission()).toBe('full');
  });

  it("rejects with failed when the module sends no id, or with the module's error", async () => {
    stubAccess({ saveEvent: { permission: 'full' } });
    expect(await rejection(createCalendar().saveEvent(dinner))).toEqual({
      code: 'failed',
      message: "The calendar didn't save the event.",
    });
    stubAccess({ saveEvent: { error: 'failed' } });
    expect(await rejection(createCalendar().saveEvent(dinner))).toEqual({
      code: 'failed',
      message: "The calendar couldn't read or save the event.",
    });
    stubAccess({ saveEvent: { error: 'permission-denied', message: 'No.' } });
    expect(await rejection(createCalendar().saveEvent(dinner))).toEqual({
      code: 'permission-denied',
      message: 'No.',
    });
  });

  it('rejects with unavailable without the module, and in the web preview', async () => {
    vi.stubGlobal('NativeModules', {});
    expect((await rejection(createCalendar().saveEvent(dinner))).code).toBe(
      'unavailable',
    );
    stubPage();
    expect((await rejection(createCalendar().saveEvent(dinner))).code).toBe(
      'unavailable',
    );
  });

  it("throws a TypeError for an event the calendar can't take", async () => {
    const module = stubAccess();
    await expect(
      createCalendar().saveEvent({ ...dinner, title: '' }),
    ).rejects.toThrow(new TypeError('An event needs a title.'));
    expect(module.saveEvent).not.toHaveBeenCalled();
  });
});

/**
 * A page with just what the download uses, which the web preview reaches.
 */
const stubPage = () => {
  const anchors: { href: string; download: string; click: () => void }[] = [];
  const files: { parts: unknown[]; name: string; type: string }[] = [];
  const page = {
    navigator: {},
    document: {
      body: { appendChild: vi.fn() },
      createElement: () => {
        const anchor = {
          href: '',
          download: '',
          style: { display: '' },
          click: vi.fn(),
          remove: vi.fn(),
        };
        anchors.push(anchor);
        return anchor;
      },
    },
    File: class {
      constructor(parts: unknown[], name: string, { type }: { type: string }) {
        files.push({ parts, name, type });
        return { name } as never;
      }
    },
    URL: {
      createObjectURL: vi.fn(() => 'blob:page/event'),
      revokeObjectURL: vi.fn(),
    },
    setTimeout: vi.fn(),
  };
  vi.stubGlobal('SystemInfo', { platform: 'web' });
  vi.stubGlobal('parent', page);
  return { anchors, files };
};

describe('LynxCalendar in the web preview', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('downloads the event as an .ics file named for it, and resolves unknown', async () => {
    const { addEvent } = stubModule();
    const { anchors, files } = stubPage();

    await expect(
      createCalendar().addEvent({ ...dinner, title: 'A/B: "Dinner"?' }),
    ).resolves.toBe('unknown');

    expect(addEvent).not.toHaveBeenCalled();
    expect(files).toHaveLength(1);
    expect(files[0]!.name).toBe('AB Dinner.ics');
    expect(files[0]!.type).toBe('text/calendar');
    expect(files[0]!.parts[0]).toContain('SUMMARY:A/B: "Dinner"?');
    expect(anchors.map(({ download }) => download)).toEqual(['AB Dinner.ics']);
    expect(anchors[0]!.click).toHaveBeenCalled();
  });

  it('names the file "event" when nothing of the title is left', async () => {
    const { files } = stubPage();
    await createCalendar().addEvent({ ...dinner, title: '???' });
    expect(files[0]!.name).toBe('event.ics');
  });
});

describe('toICalendar', () => {
  const now = new Date(Date.UTC(2026, 10, 29, 9, 5, 7));

  it('writes the event with its times in UTC and CRLF line ends', () => {
    expect(toICalendar(dinner, { now, uid: 'u1@angular-lynx' })).toBe(
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//AngularLynx//LynxCalendar//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        'BEGIN:VEVENT',
        'UID:u1@angular-lynx',
        'DTSTAMP:20261129T090507Z',
        'DTSTART:20261224T183000Z',
        'DTEND:20261224T200000Z',
        "SUMMARY:Dinner at Luigi's",
        'LOCATION:1 Main St\\, Springfield',
        'DESCRIPTION:Booking ABC123',
        'END:VEVENT',
        'END:VCALENDAR',
        '',
      ].join('\r\n'),
    );
  });

  it("writes an all-day event's local days, with the end the day after the last", () => {
    const ics = toICalendar(
      {
        title: 'Holiday',
        start: new Date(2026, 7, 1, 15),
        end: new Date(2026, 7, 31, 9),
        allDay: true,
      },
      { now, uid: 'u2' },
    );
    expect(ics).toContain('\r\nDTSTART;VALUE=DATE:20260801\r\n');
    expect(ics).toContain('\r\nDTEND;VALUE=DATE:20260901\r\n');
    expect(ics).not.toContain('LOCATION');
    expect(ics).not.toContain('DESCRIPTION');
  });

  it('leaves DTEND out of an event that ends when it starts, to the second', () => {
    const ics = toICalendar(
      {
        ...dinner,
        end: new Date(dinner.start.getTime() + 500),
      },
      { now, uid: 'u5' },
    );
    expect(ics).toContain('\r\nDTSTART:20261224T183000Z\r\nSUMMARY:');
    expect(ics).not.toContain('DTEND');
  });

  it("escapes iCalendar's special characters", () => {
    const ics = toICalendar(
      { ...dinner, notes: 'a\\b;c,d\ne\r\nf' },
      { now, uid: 'u3' },
    );
    expect(ics).toContain('\r\nDESCRIPTION:a\\\\b\\;c\\,d\\ne\\nf\r\n');
  });

  it('folds lines longer than 75 bytes without splitting a character', () => {
    const ics = toICalendar(
      { ...dinner, notes: `${'x'.repeat(70)}${'é'.repeat(40)}€😀` },
      { now, uid: 'u4' },
    );
    const lines = ics.split('\r\n');
    const start = lines.findIndex((line) => line.startsWith('DESCRIPTION:'));
    const folded = [lines[start]!];
    for (let i = start + 1; lines[i]!.startsWith(' '); i++) {
      folded.push(lines[i]!);
    }
    expect(folded.length).toBeGreaterThan(1);
    for (const line of folded) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    // Unfolding gives the line back.
    expect(folded.map((line, i) => (i ? line.slice(1) : line)).join('')).toBe(
      `DESCRIPTION:${'x'.repeat(70)}${'é'.repeat(40)}€😀`,
    );
  });
});
