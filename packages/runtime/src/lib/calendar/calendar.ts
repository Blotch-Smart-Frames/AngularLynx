import {
  computed,
  effect,
  inject,
  Injectable,
  type Signal,
  signal,
  untracked,
} from '@angular/core';
import type { Observable } from 'rxjs';
import { LynxAppState } from '../app-state/app-state';
import { callOnBackground } from '../background-call';
import { DataChanges } from '../personal-data/data-changes';
import { download, pageWindow } from '../share/share';

// iCalendar's property names (RFC 5545).
// cspell:words VCALENDAR PRODID CALSCALE VEVENT DTSTAMP DTSTART DTEND

/**
 * The native module of the apps `ng build --platform` makes with angular.json's
 * `calendar` (`CalendarModule.swift` and `CalendarModule.kt` in
 * `packages/native/templates`).
 */
const CALENDAR_MODULE = 'AngularLynxCalendar';

/**
 * An event: what {@link LynxCalendar.addEvent} fills the system's editor in
 * with, and {@link LynxCalendar.saveEvent} saves.
 */
export type CalendarEvent = {
  /** What the event is called, such as "Dinner at Luigi's". */
  readonly title: string;
  /** When it starts. */
  readonly start: Date;
  /** When it ends: not before {@link start}. */
  readonly end: Date;
  /** Where it is, as text: an address or a place's name. */
  readonly location?: string;
  /** Anything else to keep with it, such as a booking reference. */
  readonly notes?: string;
  /**
   * Whether it takes whole days rather than set times, such as a hotel stay.
   * It then covers the days of {@link start} and {@link end}, both included,
   * in the phone's time zone; their times don't matter.
   */
  readonly allDay?: boolean;
};

/**
 * One of the person's calendars, such as "Work", as
 * {@link LynxCalendar.calendars} reads it.
 */
export type PersonCalendar = {
  /** The phone's id for the calendar, for {@link CalendarRange.calendars}. */
  readonly id: string;
  /** What the person, or the account, called it. */
  readonly title: string;
  /**
   * The account it's kept in, such as "iCloud", which tells apart two
   * calendars of the same name.
   */
  readonly account?: string;
  /** The color its events have, in hex as CSS writes it: `#ff9500`. */
  readonly color?: string;
};

/**
 * An event in the person's calendars, as {@link LynxCalendar.events} reads
 * it.
 */
export type SavedCalendarEvent = CalendarEvent & {
  /**
   * The calendar's id for the event, as {@link LynxCalendar.saveEvent}
   * resolves with. Each occurrence of a repeating event has its event's id.
   */
  readonly id: string;
  /**
   * The {@link PersonCalendar.id} of the calendar it's in. Left out where
   * the app's native code is from before it sent one.
   */
  readonly calendarId?: string;
};

/**
 * What the app may do with the person's calendars:
 * - `full`: read their events and save new ones.
 * - `writeOnly`: save new events, without reading any. iOS 17 and later
 *   offer it to an app that asks for it. On Android it's the app's own
 *   limit, not the phone's: Android has one prompt for the whole calendar,
 *   so an app with only `permissions.calendarWriteOnly` holds
 *   `READ_CALENDAR` too, but its module has no way to read events.
 * - `denied`: the person refused, or the phone doesn't let them choose (iOS
 *   under parental controls). Only Settings can change it now.
 * - `undetermined`: they haven't been asked. Android can't tell an app
 *   whether it asked before, so there it's `undetermined` until the app
 *   asks.
 * - `unsupported`: the host can't read or save events: Lynx Explorer, the
 *   web preview, or an app without angular.json's `permissions.calendar` or
 *   `permissions.calendarWriteOnly`.
 */
export type CalendarPermission =
  | 'full'
  | 'writeOnly'
  | 'denied'
  | 'undetermined'
  | 'unsupported';

/**
 * What {@link LynxCalendar.requestPermission} asks for: `full` to read the
 * person's events and save new ones (angular.json's `permissions.calendar`),
 * `writeOnly` only to save them (`permissions.calendarWriteOnly`).
 */
export type CalendarAccess = 'full' | 'writeOnly';

/** The span of time {@link LynxCalendar.events} reads. */
export type CalendarRange = {
  /** Its start: events that end after it are read. */
  readonly start: Date;
  /** Its end: events that start before it are read. Not before `start`. */
  readonly end: Date;
  /**
   * The calendars to read, by {@link PersonCalendar.id}. All of them when
   * it's left out, and none for an empty list. One the person has removed is
   * skipped.
   */
  readonly calendars?: readonly string[];
};

/**
 * How the system's event editor closed:
 * - `saved`: the person added the event.
 * - `canceled`: the person closed the editor without adding it.
 * - `unknown`: the platform doesn't say. Android's calendar apps needn't
 *   answer, and Google Calendar answers the same whether or not the event
 *   was saved; the web preview downloads an `.ics` file, which the person
 *   may or may not open.
 */
export type CalendarSheetResult = 'saved' | 'canceled' | 'unknown';

/**
 * Why a {@link LynxCalendar} call failed:
 * - `unavailable`: the host can't do it. For {@link LynxCalendar.addEvent},
 *   it has no editor to open: only the apps `ng build --platform` makes with
 *   `"calendar": true` in angular.json have one, on iOS 17 and later (iOS 15
 *   and 16 open it only for an app with full calendar access, which needs
 *   `permissions.calendar`) and on an Android phone with a calendar app.
 *   For the rest, the app lacks the permission: reading events needs
 *   angular.json's `permissions.calendar`, and saving one either it or
 *   `permissions.calendarWriteOnly`. Lynx Explorer and the web preview have
 *   neither.
 * - `permission-denied`: the person refused the calendar access the call
 *   needs.
 * - `failed`: anything else, such as an editor or a permission prompt that's
 *   already open, a prompt that closed before the person answered, or a
 *   phone with no calendar to save to. The message says why.
 */
export type CalendarErrorCode = 'unavailable' | 'permission-denied' | 'failed';

/** The error {@link LynxCalendar}'s calls reject with. */
export class CalendarError extends Error {
  constructor(
    readonly code: CalendarErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CalendarError';
  }
}

/** What the native module answers with. */
type Answer = {
  readonly result?: string;
  readonly permission?: string;
  readonly events?: unknown;
  readonly calendars?: unknown;
  readonly id?: unknown;
  readonly error?: string;
  readonly message?: string;
};

/** An event as the native module reads it, with its times in milliseconds. */
type NativeEvent = {
  readonly id?: unknown;
  readonly title?: unknown;
  readonly start?: unknown;
  readonly end?: unknown;
  readonly allDay?: unknown;
  readonly location?: unknown;
  readonly notes?: unknown;
  readonly calendarId?: unknown;
};

/** A calendar as the native module reads it. */
type NativeCalendar = {
  readonly id?: unknown;
  readonly title?: unknown;
  readonly account?: unknown;
  readonly color?: unknown;
};

const PERMISSIONS: ReadonlySet<string> = new Set<CalendarPermission>([
  'full',
  'writeOnly',
  'denied',
  'undetermined',
  'unsupported',
]);

const ACCESSES: ReadonlySet<string> = new Set<CalendarAccess>([
  'full',
  'writeOnly',
]);

const CODES: ReadonlySet<string> = new Set<CalendarErrorCode>([
  'unavailable',
  'permission-denied',
  'failed',
]);

/**
 * A permission the module answered with, or `denied` for one it made up.
 */
const toPermission = (value: unknown): CalendarPermission =>
  PERMISSIONS.has(value as string) ? (value as CalendarPermission) : 'denied';

const RESULTS: readonly CalendarSheetResult[] = [
  'saved',
  'canceled',
  'unknown',
];

const DEFAULT_MESSAGES: Record<CalendarErrorCode, string> = {
  unavailable:
    'This host has no event editor. Only the apps `ng build --platform` makes with `"calendar": true` in angular.json, on iOS 17 and later or on Android with a calendar app, and the web preview have one.',
  'permission-denied': "The person didn't allow the app the calendar.",
  failed: "The event editor couldn't open.",
};

/**
 * The messages for {@link LynxCalendar.events}, {@link LynxCalendar.saveEvent}
 * and {@link LynxCalendar.requestPermission}, which reach the calendar
 * rather than the editor.
 */
const ACCESS_MESSAGES: Record<CalendarErrorCode, string> = {
  unavailable:
    'This host can\'t read or save calendar events. Only the apps `ng build --platform` makes with `"calendar": true` and angular.json\'s `permissions.calendar` (to read and save) or `permissions.calendarWriteOnly` (to save) can.',
  'permission-denied': "The person didn't allow the app the calendar.",
  failed: "The calendar couldn't read or save the event.",
};

/** What {@link callModule} resolves with where the host has no module. */
const NO_MODULE = Symbol('no calendar module');

/**
 * The event as the shells' module takes it, with its times in milliseconds
 * since 1970.
 */
const toNative = (event: CalendarEvent) => ({
  title: event.title,
  start: event.start.getTime(),
  end: event.end.getTime(),
  allDay: event.allDay ?? false,
  ...(event.location !== undefined && { location: event.location }),
  ...(event.notes !== undefined && { notes: event.notes }),
});

/**
 * An event the shells read, or undefined for one without the fields every
 * event has.
 */
const fromNative = (event: NativeEvent): SavedCalendarEvent | undefined => {
  if (
    typeof event.id !== 'string' ||
    typeof event.start !== 'number' ||
    typeof event.end !== 'number'
  ) {
    return undefined;
  }
  return {
    id: event.id,
    // An event without a title has one on the phone too: none.
    title: typeof event.title === 'string' ? event.title : '',
    start: new Date(event.start),
    end: new Date(event.end),
    allDay: event.allDay === true,
    ...(typeof event.location === 'string' &&
      event.location !== '' && { location: event.location }),
    ...(typeof event.notes === 'string' &&
      event.notes !== '' && { notes: event.notes }),
    ...(typeof event.calendarId === 'string' && {
      calendarId: event.calendarId,
    }),
  };
};

/**
 * A calendar the shells read, or undefined for one without an id.
 */
const toCalendar = (calendar: NativeCalendar): PersonCalendar | undefined => {
  if (typeof calendar.id !== 'string') return undefined;
  return {
    id: calendar.id,
    title: typeof calendar.title === 'string' ? calendar.title : '',
    ...(typeof calendar.account === 'string' &&
      calendar.account !== '' && { account: calendar.account }),
    ...(typeof calendar.color === 'string' && { color: calendar.color }),
  };
};

/**
 * Calls the shells' module, and resolves with {@link NO_MODULE} when there's
 * none (Lynx Explorer, or an app built without `calendar`), which each
 * method answers in its own way. Rejects with a {@link CalendarError} for
 * an answer with an error, with `messages`' text for one without its own.
 */
const callModule = async (
  method: string,
  args: readonly unknown[],
  messages: Record<CalendarErrorCode, string>,
): Promise<Answer | typeof NO_MODULE> => {
  let answer: Answer | undefined;
  try {
    // callNativeModuleAsync keeps the module's callback on the background
    // thread, where NativeModules lives, so nothing stays registered once
    // it answers.
    answer = (await callOnBackground(
      'callNativeModuleAsync',
      CALENDAR_MODULE,
      method,
      [...args],
    )) as Answer | undefined;
  } catch {
    return NO_MODULE;
  }
  if (answer?.error !== undefined) {
    const code = (
      CODES.has(answer.error) ? answer.error : 'failed'
    ) as CalendarErrorCode;
    throw new CalendarError(code, answer.message ?? messages[code]);
  }
  return answer ?? {};
};

/**
 * Throws for a range that isn't one, before anything is asked.
 */
const validateRange = (range: CalendarRange): void => {
  for (const [name, date] of [
    ['start', range.start],
    ['end', range.end],
  ] as const) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
      throw new TypeError(`A range's ${name} must be a valid Date.`);
    }
  }
  if (range.end.getTime() < range.start.getTime()) {
    throw new TypeError("A range can't end before it starts.");
  }
};

/**
 * Throws for an event the editors can't take, before anything opens: the
 * platforms would otherwise open an empty editor, or one that can't save.
 */
const validate = (event: CalendarEvent): void => {
  if (typeof event.title !== 'string' || !event.title.trim()) {
    throw new TypeError('An event needs a title.');
  }
  for (const [name, date] of [
    ['start', event.start],
    ['end', event.end],
  ] as const) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
      throw new TypeError(`An event's ${name} must be a valid Date.`);
    }
  }
  // An all-day event's times don't matter, only its days: one that starts
  // at 15:00 and ends at 09:00 on the same day takes that day.
  const endsBeforeStart = event.allDay
    ? localDate(event.end) < localDate(event.start)
    : event.end.getTime() < event.start.getTime();
  if (endsBeforeStart) {
    throw new TypeError("An event can't end before it starts.");
  }
};

// ─── The web preview ─────────────────────────────────────────────────────────

/**
 * A text value with iCalendar's escapes (RFC 5545, 3.3.11).
 */
const icsText = (text: string): string =>
  text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');

/**
 * The bytes a code point takes in UTF-8, which iCalendar's lines count.
 */
const utf8Length = (character: string): number => {
  const code = character.codePointAt(0)!;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code < 0x10000) return 3;
  return 4;
};

/**
 * A content line folded at 75 bytes, as RFC 5545 (3.1) asks: each further
 * line starts with a space, which a reader drops. It never splits a
 * character.
 */
const fold = (line: string): string => {
  const lines: string[] = [];
  let current = '';
  let bytes = 0;
  for (const character of line) {
    const length = utf8Length(character);
    // The first line holds 75 bytes; the others 74 after their space.
    const limit = lines.length === 0 ? 75 : 74;
    if (bytes + length > limit) {
      lines.push(current);
      current = '';
      bytes = 0;
    }
    current += character;
    bytes += length;
  }
  lines.push(current);
  return lines.join('\r\n ');
};

const pad = (value: number): string => String(value).padStart(2, '0');

/**
 * A UTC date-time, as `20261129T183000Z`.
 */
const utcDateTime = (date: Date): string =>
  `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
  `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;

/**
 * A date in the local time zone, as `20261129`.
 */
const localDate = (date: Date): string =>
  `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;

/**
 * The day after `date`'s, at the same local time.
 */
const nextDay = (date: Date): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);

/**
 * A timed event's start and end. RFC 5545 (3.6.1) wants `DTEND` later than
 * `DTSTART`, and leaving it out makes an event that takes no time, so an
 * event that ends when it starts (to the second, which is all the file
 * keeps) has no `DTEND`.
 */
const timedSpan = (event: CalendarEvent): string[] => {
  const start = utcDateTime(event.start);
  const end = utcDateTime(event.end);
  return end === start
    ? [`DTSTART:${start}`]
    : [`DTSTART:${start}`, `DTEND:${end}`];
};

/**
 * The event as an iCalendar file (RFC 5545), which every calendar app on a
 * computer or a phone opens as "add this event".
 *
 * Times go in UTC, which needs no time zone definitions in the file. An
 * all-day event's dates are the local days, with the end the day after the
 * last, since iCalendar's end is exclusive.
 */
export const toICalendar = (
  event: CalendarEvent,
  { now = new Date(), uid }: { readonly now?: Date; readonly uid: string },
): string => {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//AngularLynx//LynxCalendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${utcDateTime(now)}`,
    ...(event.allDay
      ? [
          `DTSTART;VALUE=DATE:${localDate(event.start)}`,
          `DTEND;VALUE=DATE:${localDate(nextDay(event.end))}`,
        ]
      : timedSpan(event)),
    `SUMMARY:${icsText(event.title)}`,
    ...(event.location ? [`LOCATION:${icsText(event.location)}`] : []),
    ...(event.notes ? [`DESCRIPTION:${icsText(event.notes)}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  // iCalendar's lines end with CRLF, the last one too.
  return `${lines.map(fold).join('\r\n')}\r\n`;
};

/**
 * The `.ics` file's name: the event's title without what a file system
 * rejects, so the person sees what they're opening.
 */
const fileName = (title: string): string => {
  const name = [...title]
    .filter((character) => {
      const code = character.codePointAt(0)!;
      return code >= 0x20 && code !== 0x7f && !'\\/:*?"<>|'.includes(character);
    })
    .join('')
    .trim()
    .slice(0, 60)
    .trim();
  return `${name || 'event'}.ics`;
};

/**
 * A UID no other event shares, which a calendar app keys the event on.
 */
const newUid = (): string =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}@angular-lynx`;

// ─── The shells ──────────────────────────────────────────────────────────────

/**
 * Adds events to the person's calendar, and reads them.
 *
 * {@link addEvent} opens the system's own event editor, filled in with the
 * app's event, so the person chooses the calendar and can change anything
 * before they save: a booking, a ticket or an appointment. It needs no
 * calendar permission, and the app never sees the person's calendars.
 *
 * - **iOS 17 and later:** EventKitUI's `EKEventEditViewController`, which
 *   runs outside the app and saves the event itself. iOS 15 and 16 open it
 *   only for an app with full calendar access: with
 *   `permissions.calendar`, `addEvent()` asks for it there; otherwise it
 *   rejects with `unavailable`.
 * - **Android:** the calendar app's editor, through `ACTION_INSERT` on
 *   `CalendarContract.Events`. Calendar apps needn't say whether the person
 *   saved, so it resolves `unknown` unless one does.
 * - **Web preview:** downloads the event as an `.ics` file, which the
 *   browser or the computer's calendar app opens, and resolves `unknown`.
 *
 * With the person's permission, {@link events} reads their events, such as
 * to show a booking's free times beside their own, and {@link saveEvent}
 * saves one without the editor, such as a ticket's. They need angular.json's
 * `permissions.calendar` (read and save) or `permissions.calendarWriteOnly`
 * (save only), with the reason iOS shows: EventKit's `EKEventStore` on iOS,
 * and the calendar provider (`CalendarContract`) on Android.
 *
 * The native module is in an app only when angular.json's build options set
 * `"calendar": true`. Without it, and in Lynx Explorer, every call rejects
 * with `unavailable`, but {@link requestPermission}, which resolves
 * `unsupported`. The testing library's `calendarEvents()` lists the
 * events a spec's app opened the editor with, `answerCalendarSheet()`
 * closes it, and `setCalendarPermission()`, `setCalendarEvents()` and
 * `savedCalendarEvents()` steer and read the calendar.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "calendar": true,
 * // Only to read events and save them without the editor.
 * "permissions": { "calendar": "Shows your free times beside our slots" }
 * ```
 *
 * ```typescript
 * // Injected in a field: a method has no injection context.
 * readonly #calendar = inject(LynxCalendar);
 *
 * async addToCalendar(booking: Booking) {
 *   const result = await this.#calendar.addEvent({
 *     title: `Table for ${booking.guests}`,
 *     start: booking.start,
 *     end: booking.end,
 *     location: booking.restaurant.address,
 *     notes: `Booking ${booking.reference}`,
 *   });
 *   this.added.set(result === 'saved');
 * }
 *
 * async busyTimes(day: Date) {
 *   const end = new Date(day.getTime() + 24 * 60 * 60 * 1000);
 *   return this.#calendar.events({ start: day, end });
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxCalendar {
  readonly #permission = signal<CalendarPermission>('undetermined');
  /**
   * What the app may do with the person's calendars, kept up to date each
   * time the app comes back to the foreground, since the person can change
   * it in Settings meanwhile. Reading it never asks.
   */
  readonly permission: Signal<CalendarPermission> =
    this.#permission.asReadonly();
  /**
   * Emits after a change to the calendars or their events, once for several close
   * together, so the app can read again. It doesn't say what changed.
   *
   * Subscribing never asks for permission: it starts to emit once the app has
   * it. A phone doesn't run the app in the background for this, so read again
   * as the app comes back too. It never errors, and completes when the app is
   * destroyed: subscribe with `takeUntilDestroyed()`.
   */
  readonly changes: Observable<void> = new DataChanges(
    CALENDAR_MODULE,
    computed(() => this.#permission() === 'full'),
  ).watch();

  /**
   * How many calls have asked the person, so a read of the permission that
   * started before one doesn't overwrite its answer.
   */
  #asked = 0;

  constructor() {
    const appState = inject(LynxAppState);
    effect(() => {
      if (appState.active()) untracked(() => void this.#refreshPermission());
    });
  }

  async #refreshPermission(): Promise<void> {
    const asked = this.#asked;
    let permission: CalendarPermission;
    if (pageWindow()) {
      permission = 'unsupported';
    } else {
      try {
        const answer = await callModule('permission', [], ACCESS_MESSAGES);
        permission =
          answer === NO_MODULE
            ? 'unsupported'
            : toPermission(answer.permission);
      } catch {
        permission = 'unsupported';
      }
    }
    if (asked === this.#asked) this.#permission.set(permission);
  }

  /**
   * Sets what asking found out. A read that started before, even while this
   * asked, can't overwrite it.
   */
  #decide(permission: CalendarPermission): void {
    this.#asked++;
    this.#permission.set(permission);
  }

  /**
   * Calls the module for a method that may ask the person, and keeps the
   * permission it answers with, which asking may have just settled. Without
   * one, it reads the permission again. Resolves with {@link NO_MODULE}
   * where the host has no module, or the app's has no such method (an app
   * with only `permissions.calendarWriteOnly` has no `events`), once it has
   * read the permission again.
   */
  async #ask(
    method: string,
    args: readonly unknown[],
  ): Promise<Answer | typeof NO_MODULE> {
    if (pageWindow()) {
      this.#decide('unsupported');
      return NO_MODULE;
    }
    // Asking starts now: a read of the permission from before it can't
    // overwrite the answer.
    this.#asked++;
    let answer: Answer | typeof NO_MODULE;
    try {
      answer = await callModule(method, args, ACCESS_MESSAGES);
    } catch (error) {
      // A refusal isn't always `denied`: events() refuses an app the person
      // allowed only `writeOnly`. What the app may do is a fresh read away.
      await this.#refreshPermission();
      throw error;
    }
    if (answer === NO_MODULE) {
      await this.#refreshPermission();
    } else if (answer.permission !== undefined) {
      this.#decide(toPermission(answer.permission));
    } else {
      void this.#refreshPermission();
    }
    return answer;
  }

  /**
   * Opens the system's event editor with `event`, and resolves with how it
   * closed. Throws a `TypeError` for an event without a title, with an
   * invalid date or ending before it starts, and rejects with a
   * {@link CalendarError} when there's no editor to open.
   */
  async addEvent(event: CalendarEvent): Promise<CalendarSheetResult> {
    validate(event);

    const page = pageWindow();
    if (page) {
      // Made and clicked before anything awaits, while the tap that asked
      // for it still counts for the browser.
      const file = new page.File(
        [toICalendar(event, { uid: newUid() })],
        fileName(event.title),
        { type: 'text/calendar' },
      );
      download(page, [file]);
      return 'unknown';
    }

    const answer = await callModule(
      'addEvent',
      [toNative(event)],
      DEFAULT_MESSAGES,
    );
    if (answer === NO_MODULE) {
      throw new CalendarError('unavailable', DEFAULT_MESSAGES.unavailable);
    }
    if (RESULTS.includes(answer.result as CalendarSheetResult)) {
      return answer.result as CalendarSheetResult;
    }
    throw new CalendarError(
      'failed',
      answer.message ?? DEFAULT_MESSAGES.failed,
    );
  }

  /**
   * Asks the person for `access` to their calendars, if the app doesn't have
   * it and they haven't refused, and resolves with the {@link permission}
   * after they answer. On iOS 17 and later, an app with `writeOnly` asking
   * for `full` shows the prompt again.
   *
   * {@link events} and {@link saveEvent} ask by themselves. Call this first
   * to ask at a moment of the app's choosing, such as after a screen that
   * says what the app does with the calendar.
   *
   * Resolves `unsupported` where the host can't reach the calendar at all:
   * Lynx Explorer, the web preview, or an app with neither calendar
   * permission. Rejects with a {@link CalendarError}: `unavailable` for
   * `full` in an app with only `permissions.calendarWriteOnly`, which can't
   * ask for it, and `failed` while Android shows another permission prompt,
   * or when its prompt closed before the person answered: ask again.
   *
   * @throws TypeError - When `access` isn't a {@link CalendarAccess}.
   */
  async requestPermission(access: CalendarAccess): Promise<CalendarPermission> {
    if (!ACCESSES.has(access)) {
      throw new TypeError(
        `${String(access)} isn't calendar access to ask for: use full or writeOnly.`,
      );
    }
    await this.#ask('requestPermission', [{ access }]);
    return this.#permission();
  }

  /**
   * Reads the person's calendars, for them to choose from: all of them on
   * iOS, and on Android those the calendar app shows, as {@link events}
   * reads. Asks the person for `full` access first if the app doesn't have
   * it.
   *
   * Rejects with a {@link CalendarError}, as {@link events} does.
   */
  async calendars(): Promise<readonly PersonCalendar[]> {
    const answer = await this.#ask('calendars', []);
    if (answer === NO_MODULE) {
      throw new CalendarError('unavailable', ACCESS_MESSAGES.unavailable);
    }
    return Array.isArray(answer.calendars)
      ? (answer.calendars as NativeCalendar[])
          .map(toCalendar)
          .filter((calendar) => calendar !== undefined)
      : [];
  }

  /**
   * Reads the person's events between `range.start` and `range.end`: each
   * that overlaps it, every occurrence of a repeating one, sorted by start.
   * From the calendars `range.calendars` names, or else from all of them on
   * iOS, and on Android from those the calendar app shows (a calendar the
   * person hid there is left out either way). Asks the person for `full`
   * access first if the app doesn't have it.
   *
   * Rejects with a {@link CalendarError}: `permission-denied` when the
   * person refuses, or allows only `writeOnly`; `unavailable` where the host
   * can't read events (an app without angular.json's
   * `permissions.calendar`, Lynx Explorer or the web preview); and `failed`
   * while Android shows another permission prompt.
   *
   * @throws TypeError - When a date isn't valid, or `end` is before `start`.
   */
  async events(range: CalendarRange): Promise<readonly SavedCalendarEvent[]> {
    validateRange(range);
    const wanted = range.calendars && new Set(range.calendars);
    const answer = await this.#ask('events', [
      {
        start: range.start.getTime(),
        end: range.end.getTime(),
        ...(wanted && { calendars: [...wanted] }),
      },
    ]);
    if (answer === NO_MODULE) {
      throw new CalendarError('unavailable', ACCESS_MESSAGES.unavailable);
    }
    const events = Array.isArray(answer.events)
      ? (answer.events as NativeEvent[])
          .map(fromNative)
          .filter((event) => event !== undefined)
          // The native code has done this already, unless it's from before it
          // could: it then reads every calendar, and an event from one the
          // person left out must not reach the app. Nor must one that doesn't
          // say which it's from.
          .filter(
            ({ calendarId }) =>
              !wanted || (calendarId !== undefined && wanted.has(calendarId)),
          )
      : [];
    return events.sort((a, b) => a.start.getTime() - b.start.getTime());
  }

  /**
   * Saves `event` without the editor, and resolves with its id: on iOS in
   * the calendar the person chose for new events, and on Android in the
   * first calendar the calendar app shows that they can add to, a primary
   * one first, then the one with the lowest id: the calendar provider has no default calendar
   * to read, so a calendar app's own choice of one doesn't count. Asks the person first if the app
   * may neither read nor save events: for `writeOnly` access when the app
   * has angular.json's `permissions.calendarWriteOnly`, `full` otherwise.
   * It always adds a new event.
   *
   * Throws a `TypeError` for an event without a title, with an invalid date
   * or ending before it starts. Rejects with a {@link CalendarError}:
   * `permission-denied` when the person refuses; `unavailable` where the
   * host can't save events (an app without either calendar permission, Lynx
   * Explorer or the web preview); and `failed` when the phone has no
   * calendar to save to, or while Android shows another permission prompt.
   */
  async saveEvent(event: CalendarEvent): Promise<string> {
    validate(event);
    const answer = await this.#ask('saveEvent', [toNative(event)]);
    if (answer === NO_MODULE) {
      throw new CalendarError('unavailable', ACCESS_MESSAGES.unavailable);
    }
    if (typeof answer.id !== 'string' || answer.id === '') {
      throw new CalendarError('failed', "The calendar didn't save the event.");
    }
    return answer.id;
  }
}
