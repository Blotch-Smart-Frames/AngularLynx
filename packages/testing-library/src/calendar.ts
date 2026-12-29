import { fakeWatches, type FakeWatches, tellWatches } from './data-watches.js';

/** What `LynxCalendar` calls, named as the shells name their module. */
const MODULE = 'AngularLynxCalendar';

/** An event the app opened the editor with, as `LynxCalendar` was given it. */
export type CalendarSheetEvent = {
  readonly title: string;
  readonly start: Date;
  readonly end: Date;
  readonly allDay: boolean;
  readonly location?: string;
  readonly notes?: string;
};

/** How the editor closes, as `LynxCalendar.addEvent()` resolves. */
export type CalendarSheetAnswer = 'saved' | 'canceled' | 'unknown';

/** Why the editor didn't open, as `CalendarError`'s `code` names it. */
export type CalendarSheetFailure = 'unavailable' | 'failed';

/** The event as the runtime sends it to the shells' module. */
type SentEvent = {
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly allDay: boolean;
  readonly location?: string;
  readonly notes?: string;
};

/**
 * What the app may do with the calendars, as `LynxCalendar.permission`
 * names it.
 */
export type FakeCalendarPermission =
  | 'full'
  | 'writeOnly'
  | 'denied'
  | 'undetermined'
  | 'unsupported';

/**
 * One of the person's calendars, for {@link setCalendars}. Without an `id`,
 * it gets one, `calendar-1` for the first and so on.
 */
export type FakeCalendar = {
  readonly id?: string;
  readonly title: string;
  readonly account?: string;
  readonly color?: string;
};

/**
 * An event in the person's calendar, for {@link setCalendarEvents}. Without
 * an `id`, it gets one, `event-1` for the first and so on, and without a
 * `calendarId`, it's in the first calendar.
 */
export type FakeCalendarEvent = {
  readonly id?: string;
  readonly title: string;
  readonly start: Date;
  readonly end: Date;
  readonly allDay?: boolean;
  readonly location?: string;
  readonly notes?: string;
  readonly calendarId?: string;
};

/** An event the calendar holds, with the calendar a spec put it in, if any. */
type HeldEvent = FakeSavedCalendarEvent & { readonly calendarId?: string };

/** The calendar a phone has before a spec sets others. */
const DEFAULT_CALENDARS: FakeCalendarModule['calendarList'] = [
  { id: 'calendar-1', title: 'Calendar' },
];

/**
 * An event the app saved with `LynxCalendar.saveEvent()`, with the id it
 * resolved with.
 */
export type FakeSavedCalendarEvent = CalendarSheetEvent & {
  readonly id: string;
};

/** How the editor closes, or the calendar answers, as the shells' module calls back. */
type Answer =
  | { readonly result: CalendarSheetAnswer }
  | { readonly error: string; readonly message?: string }
  | Record<string, unknown>;

type Done = (answer: Answer) => void;

type FakeCalendarModule = FakeWatches & {
  /** Every event the app opened the editor with, in this test. */
  readonly sheetEvents: CalendarSheetEvent[];
  /** Answers given before the editor opened, for the next ones in turn. */
  readonly queued: Answer[];
  /** The open editor's callback, until it's answered. */
  open: Done | undefined;
  /** What the app may do with the calendars. */
  access: FakeCalendarPermission;
  /** The person's events, those the app saved included. */
  calendar: HeldEvent[];
  /** The person's calendars. */
  calendarList: readonly (FakeCalendar & { readonly id: string })[];
  /** The events the app saved, in this test. */
  readonly saved: FakeSavedCalendarEvent[];
  /** The ids given so far, for the next `event-<n>`. */
  ids: number;
  addEvent(event: SentEvent, done: Done): void;
  permission(done: Done): void;
  requestPermission(
    options: { readonly access: 'full' | 'writeOnly' },
    done: Done,
  ): void;
  calendars(done: Done): void;
  events(
    range: {
      readonly start: number;
      readonly end: number;
      readonly calendars?: readonly string[];
    },
    done: Done,
  ): void;
  saveEvent(event: SentEvent, done: Done): void;
};

/**
 * The person allows what the app asks for, as the fake's prompt does.
 */
const allow = (
  module: FakeCalendarModule,
  access: 'full' | 'writeOnly',
): void => {
  if (module.access === 'undetermined') module.access = access;
  // iOS 17 asks an app with write-only access again for full access.
  else if (module.access === 'writeOnly' && access === 'full') {
    module.access = 'full';
  }
};

const UNSUPPORTED = {
  error: 'unavailable',
  message:
    "The fake calendar is set to 'unsupported', as an app without a calendar permission.",
};

const DENIED = {
  error: 'permission-denied',
  message: "The person didn't allow the app the calendar.",
};

/**
 * What an event covers, for a read to compare with its range, in
 * milliseconds: its times, or for an all-day event its days, from the start
 * of the first to the end of the last, as the shells read one.
 */
const covered = (event: FakeSavedCalendarEvent): readonly [number, number] => {
  if (!event.allDay) return [event.start.getTime(), event.end.getTime()];
  const first = new Date(event.start);
  first.setHours(0, 0, 0, 0);
  const after = new Date(event.end);
  after.setHours(24, 0, 0, 0);
  return [first.getTime(), after.getTime()];
};

/**
 * The next `event-<n>` id that none of `taken` is, so an id a spec gave an
 * event isn't given to another.
 */
const nextId = (
  module: FakeCalendarModule,
  taken: ReadonlySet<string>,
): string => {
  let id: string;
  do {
    id = `event-${++module.ids}`;
  } while (taken.has(id));
  return id;
};

/**
 * An event as the shells send one they read, with its times in milliseconds.
 */
const toSent = (event: HeldEvent, calendarId: string | undefined) => ({
  id: event.id,
  title: event.title,
  start: event.start.getTime(),
  end: event.end.getTime(),
  allDay: event.allDay,
  ...(event.location !== undefined && { location: event.location }),
  ...(event.notes !== undefined && { notes: event.notes }),
  ...(calendarId !== undefined && { calendarId }),
});

/** The part of `@lynx-js/testing-environment`'s environment this uses. */
type TestingEnvironment = {
  readonly backgroundThread: {
    readonly globalThis: { NativeModules?: Record<string, unknown> };
  };
  switchToBackgroundThread(): void;
  switchToMainThread(): void;
};

/**
 * Gives the environment's background thread an `AngularLynxCalendar` module,
 * as the apps `ng build --platform` makes with angular.json's `calendar`
 * have. It keeps each event the app opens the editor with, for
 * {@link calendarEvents}, and leaves the editor open until
 * {@link answerCalendarSheet} or {@link failCalendarSheet} closes it, or
 * closes it at once with what one of them queued before it opened.
 * `LynxCalendar` reaches it through the background thread, as it reaches the
 * shells' module, so specs see the runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test, so each test
 * starts with no events, no editor open and nothing queued.
 */
export const installCalendarModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakeCalendarModule = {
    ...fakeWatches(),
    sheetEvents: [],
    queued: [],
    open: undefined,
    access: 'undetermined',
    calendar: [],
    calendarList: DEFAULT_CALENDARS,
    saved: [],
    ids: 0,
    addEvent(event, done) {
      if (this.open) {
        done({ error: 'failed', message: 'The event editor is already open.' });
        return;
      }
      this.sheetEvents.push({
        title: event.title,
        start: new Date(event.start),
        end: new Date(event.end),
        allDay: event.allDay,
        ...(event.location !== undefined && { location: event.location }),
        ...(event.notes !== undefined && { notes: event.notes }),
      });
      const answer = this.queued.shift();
      if (answer) {
        done(answer);
        return;
      }
      this.open = done;
    },
    permission(done) {
      done({ permission: this.access });
    },
    requestPermission({ access }, done) {
      if (this.access !== 'unsupported') allow(this, access);
      done({ permission: this.access });
    },
    calendars(done) {
      if (this.access === 'unsupported') return done(UNSUPPORTED);
      allow(this, 'full');
      if (this.access !== 'full') return done(DENIED);
      done({ permission: this.access, calendars: this.calendarList });
    },
    events({ start, end, calendars }, done) {
      if (this.access === 'unsupported') return done(UNSUPPORTED);
      allow(this, 'full');
      if (this.access !== 'full') return done(DENIED);
      done({
        permission: this.access,
        events: this.calendar
          .filter((event) => {
            const [from, to] = covered(event);
            return to > start && from < end;
          })
          .map((event) =>
            toSent(event, event.calendarId ?? this.calendarList[0]?.id),
          )
          // A calendar the person removed took its events with it.
          .filter((event) =>
            this.calendarList.some(
              ({ id }) =>
                id === event.calendarId &&
                (!calendars || calendars.includes(id)),
            ),
          ),
      });
    },
    saveEvent(event, done) {
      if (this.access === 'unsupported') return done(UNSUPPORTED);
      // Saving asks only while the person hasn't answered: write-only access
      // already lets the app save, and stays write-only, as on a phone.
      if (this.access === 'undetermined') allow(this, 'full');
      if (this.access !== 'full' && this.access !== 'writeOnly') {
        return done(DENIED);
      }
      const saved: FakeSavedCalendarEvent = {
        id: nextId(this, new Set(this.calendar.map((held) => held.id))),
        title: event.title,
        start: new Date(event.start),
        end: new Date(event.end),
        allDay: event.allDay,
        ...(event.location !== undefined && { location: event.location }),
        ...(event.notes !== undefined && { notes: event.notes }),
      };
      this.saved.push(saved);
      this.calendar.push(saved);
      done({ permission: this.access, id: saved.id });
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

/**
 * The fake module, read through the environment rather than kept here:
 * under `ng test`, the setup file and the specs can load different copies of
 * this file.
 */
const fakeModule = (
  name: string,
): { env: TestingEnvironment; module: FakeCalendarModule } => {
  const env = (globalThis as any).lynxTestingEnv as
    | TestingEnvironment
    | undefined;
  const module = env?.backgroundThread.globalThis.NativeModules?.[MODULE] as
    | FakeCalendarModule
    | undefined;
  if (!env || !module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return { env, module };
};

const answer = (name: string, result: Answer): void => {
  const { env, module } = fakeModule(name);
  const open = module.open;
  if (!open) {
    module.queued.push(result);
    return;
  }
  module.open = undefined;
  // The shells call back on the background thread, which relays the answer
  // to the main thread, where specs run: it comes back afterwards.
  env.switchToBackgroundThread();
  try {
    open(result);
  } finally {
    env.switchToMainThread();
  }
};

/**
 * The events the app has opened the system's event editor with, through
 * `LynxCalendar.addEvent()`, in this test, oldest first. Each test starts
 * with none.
 *
 * @example
 * ```ts
 * fireEvent.tap(screen.getByText('Add to calendar'));
 * await waitForUpdate();
 * expect(calendarEvents()).toEqual([
 *   expect.objectContaining({ title: 'Table for 2' }),
 * ]);
 * ```
 */
export const calendarEvents = (): readonly CalendarSheetEvent[] => [
  ...fakeModule('calendarEvents').module.sheetEvents,
];

/**
 * Closes the event editor as the person would: the open
 * `LynxCalendar.addEvent()` resolves with `result` (`saved` by default), or,
 * when none is open, the next one does as soon as it's called. Each call
 * answers one editor, in order. The answer reaches the app through the
 * background thread, as on a phone: wait for it with `waitForUpdate()`.
 *
 * @example
 * ```ts
 * fireEvent.tap(screen.getByText('Add to calendar'));
 * answerCalendarSheet('saved');
 * await waitForUpdate();
 * expect(screen.getByText('Added to your calendar')).toBeInTheDocument();
 * ```
 */
export const answerCalendarSheet = (
  result: CalendarSheetAnswer = 'saved',
): void => answer('answerCalendarSheet', { result });

/**
 * Ends the open `LynxCalendar.addEvent()`, or the next one, with a
 * `CalendarError` of `code`: `unavailable` for a phone without an editor
 * (before iOS 17, or Android without a calendar app), or `failed`.
 */
export const failCalendarSheet = (
  code: CalendarSheetFailure,
  message?: string,
): void =>
  answer('failCalendarSheet', {
    error: code,
    ...(message !== undefined && { message }),
  });

/**
 * Sets what the app may do with the person's calendars, as if they'd
 * answered the prompt or changed it in Settings: `LynxCalendar.permission`,
 * and what `events()`, `saveEvent()` and `requestPermission()` find. Each
 * test starts `undetermined`, where the person allows what the app asks for:
 * `requestPermission()` the access it names, and `events()` and
 * `saveEvent()` full access. An app with write-only access that asks for full
 * access gets it too, as on iOS 17. `unsupported` is an app without either
 * calendar permission in angular.json: `events()` and `saveEvent()` reject
 * with `unavailable`.
 *
 * `LynxCalendar` reads it when it's created, and again when the app comes
 * back to the foreground, so set it before `render()`.
 *
 * @example
 * ```ts
 * setCalendarPermission('denied');
 * await render(Booking);
 *
 * expect(screen.getByText('Allow the calendar in Settings')).toBeInTheDocument();
 * ```
 */
export const setCalendarPermission = (
  permission: FakeCalendarPermission,
): void => {
  fakeModule('setCalendarPermission').module.access = permission;
};

/**
 * Gives the person `calendars`, in place of the ones they had, for
 * `LynxCalendar.calendars()`. Each test starts with one, "Calendar", whose id
 * is `calendar-1`. One without an `id` gets one, `calendar-1` for the first
 * and so on, skipping any id another calendar has. An event in a calendar
 * that isn't among them isn't read, as when the person removes a calendar.
 *
 * @example
 * ```ts
 * setCalendars([
 *   { id: 'home', title: 'Home', color: '#ff9500' },
 *   { id: 'work', title: 'Work' },
 * ]);
 * setCalendarEvents([{ title: 'Standup', start, end, calendarId: 'work' }]);
 * ```
 */
export const setCalendars = (calendars: readonly FakeCalendar[]): void => {
  const given = new Set(calendars.map(({ id }) => id));
  let last = 0;
  const nextCalendarId = (): string => {
    let id: string;
    do {
      id = `calendar-${++last}`;
    } while (given.has(id));
    return id;
  };
  const { module } = fakeModule('setCalendars');
  module.calendarList = calendars.map((calendar) => ({
    ...calendar,
    id: calendar.id ?? nextCalendarId(),
  }));
  tellWatches(MODULE, module);
};

/**
 * Fills the person's calendar with `events`, in place of what it held:
 * `LynxCalendar.events()` reads those that overlap its range. Each test
 * starts with none. An event without an `id` gets one, `event-1` for the
 * first and so on, skipping any id another event has, which `events()`
 * resolves with. One without a `calendarId` is in the first of
 * {@link setCalendars}. An all-day event covers its days, as on a phone: a
 * read of any part of one of them finds it.
 *
 * @example
 * ```ts
 * // Tomorrow, which FreeSlots reads.
 * const tomorrow = new Date();
 * tomorrow.setDate(tomorrow.getDate() + 1);
 * setCalendarPermission('full');
 * setCalendarEvents([
 *   {
 *     title: 'Dentist',
 *     start: new Date(tomorrow.setHours(9, 0, 0, 0)),
 *     end: new Date(tomorrow.setHours(10, 0, 0, 0)),
 *   },
 * ]);
 * await render(FreeSlots);
 * await waitForUpdate();
 *
 * expect(screen.queryByText('09:00')).toBeNull();
 * ```
 */
export const setCalendarEvents = (
  events: readonly FakeCalendarEvent[],
): void => {
  const { module } = fakeModule('setCalendarEvents');
  const given = new Set(
    events.flatMap((event) => (event.id === undefined ? [] : [event.id])),
  );
  module.calendar = events.map((event) => ({
    id: event.id ?? nextId(module, given),
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: event.allDay ?? false,
    ...(event.location !== undefined && { location: event.location }),
    ...(event.notes !== undefined && { notes: event.notes }),
    ...(event.calendarId !== undefined && { calendarId: event.calendarId }),
  }));
  tellWatches(MODULE, module);
};

/**
 * The events the app saved with `LynxCalendar.saveEvent()` in this test,
 * oldest first, each with the id `saveEvent()` resolved with. Each test
 * starts with none. They're in the calendar too, for `events()`.
 *
 * @example
 * ```ts
 * fireEvent.tap(screen.getByText('Save ticket'));
 * await waitForUpdate();
 * expect(savedCalendarEvents()).toEqual([
 *   expect.objectContaining({ title: 'Concert' }),
 * ]);
 * ```
 */
export const savedCalendarEvents = (): readonly FakeSavedCalendarEvent[] => [
  ...fakeModule('savedCalendarEvents').module.saved,
];
