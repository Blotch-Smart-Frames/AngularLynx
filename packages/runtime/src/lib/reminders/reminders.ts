import { Injectable, type Signal } from '@angular/core';
import type { Observable } from 'rxjs';
import {
  type DataFields,
  PersonalData,
  readAll,
  text,
} from '../personal-data/personal-data';

/**
 * The native module of the iOS apps `ng build --platform ios` makes with
 * angular.json's `permissions.reminders` (`RemindersModule.swift` in
 * `packages/native/templates`).
 */
const REMINDERS_MODULE = 'AngularLynxReminders';

/** A list in the person's Reminders app, such as "Groceries". */
export type ReminderList = {
  /** The phone's id for the list, for {@link GetRemindersOptions.lists}. */
  readonly id: string;
  /** What the person called it. */
  readonly title: string;
  /**
   * The account it's kept in, such as "iCloud", which tells apart two lists
   * of the same name.
   */
  readonly account?: string;
  /** The color the person gave it, in hex as CSS writes it: `#ff9500`. */
  readonly color?: string;
};

/**
 * How important the person marked a reminder, as the Reminders app shows it.
 */
export type ReminderPriority = 'none' | 'low' | 'medium' | 'high';

/** A reminder, as {@link LynxReminders.reminders} reads it. */
export type Reminder = {
  /** The phone's id for the reminder. */
  readonly id: string;
  /** The {@link ReminderList.id} of the list it's in. */
  readonly listId: string;
  /** What to remember, such as "Buy milk". */
  readonly title: string;
  /** The notes under it. */
  readonly notes?: string;
  /**
   * When it's due. One due on a day rather than at a time has that day's
   * start, in the phone's time zone, and {@link allDay}.
   */
  readonly due?: Date;
  /** Whether {@link due} is a day, without a time. */
  readonly allDay: boolean;
  /** How important it is. */
  readonly priority: ReminderPriority;
  /** Whether it's ticked off. */
  readonly completed: boolean;
};

/** What {@link LynxReminders.reminders} reads. */
export type GetRemindersOptions = {
  /**
   * The {@link ReminderList.id}s of the lists to read. All of them by
   * default. One that's gone, as the person deleted the list, is left out,
   * and an empty array reads nothing.
   */
  readonly lists?: readonly string[];
  /**
   * Whether to read the completed reminders too. Off by default: the phone
   * keeps every reminder the person ever ticked off, which can be thousands.
   */
  readonly includeCompleted?: boolean;
};

/**
 * Whether the app may read the person's reminders:
 * - `granted`: it may.
 * - `denied`: the person refused, or the phone doesn't let them choose
 *   (parental controls). Only Settings can change it now.
 * - `undetermined`: they haven't been asked.
 * - `unsupported`: the host can't read reminders: Android, which has no
 *   reminders of the system's own, Lynx Explorer, the web preview, or an iOS
 *   app without angular.json's `permissions.reminders`.
 */
export type RemindersPermission =
  | 'granted'
  | 'denied'
  | 'undetermined'
  | 'unsupported';

/**
 * Why a {@link LynxReminders} call failed:
 * - `unavailable`: the host can't read reminders, as for the `unsupported`
 *   {@link RemindersPermission}.
 * - `permission-denied`: the person refused.
 * - `failed`: anything else. The message says why.
 */
export type RemindersErrorCode = 'unavailable' | 'permission-denied' | 'failed';

/** The error {@link LynxReminders}'s calls reject with. */
export class RemindersError extends Error {
  constructor(
    readonly code: RemindersErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RemindersError';
  }
}

const PRIORITIES: ReadonlySet<unknown> = new Set<ReminderPriority>([
  'none',
  'low',
  'medium',
  'high',
]);

const MESSAGES: Record<RemindersErrorCode, string> = {
  unavailable:
    "This host can't read reminders. Only the iOS apps `ng build --platform ios` makes with angular.json's `permissions.reminders` can.",
  'permission-denied': "The person didn't allow the app their reminders.",
  failed: "The reminders couldn't be read.",
};

/**
 * A list the shell read, or undefined for one without an id.
 */
const listFromNative = (list: DataFields): ReminderList | undefined => {
  const id = text(list['id']);
  if (id === undefined) return undefined;
  const account = text(list['account']);
  const color = text(list['color']);
  return {
    id,
    title: text(list['title']) ?? '',
    ...(account !== undefined && { account }),
    ...(color !== undefined && { color }),
  };
};

/**
 * A reminder the shell read, with its due date in milliseconds, or undefined
 * for one without the ids every reminder has.
 */
const reminderFromNative = (reminder: DataFields): Reminder | undefined => {
  const id = text(reminder['id']);
  const listId = text(reminder['listId']);
  if (id === undefined || listId === undefined) return undefined;
  const notes = text(reminder['notes']);
  const due = reminder['due'];
  const priority = reminder['priority'];
  return {
    id,
    listId,
    title: text(reminder['title']) ?? '',
    ...(notes !== undefined && { notes }),
    ...(typeof due === 'number' && { due: new Date(due) }),
    allDay: reminder['allDay'] === true,
    priority: PRIORITIES.has(priority)
      ? (priority as ReminderPriority)
      : 'none',
    completed: reminder['completed'] === true,
  };
};

/**
 * Orders reminders by when they're due, those without a date last. Sorting
 * keeps the phone's order for the rest.
 */
const byDue = (a: Reminder, b: Reminder): number => {
  if (a.due && b.due) return a.due.getTime() - b.due.getTime();
  return Number(!a.due) - Number(!b.due);
};

/**
 * Reads the reminders in the person's Reminders app, on iOS, with their
 * permission: to show what's due today beside their events, or to keep a
 * display on the wall up to date. It only reads: it can't add a reminder or
 * tick one off.
 *
 * {@link lists} reads their lists, to let them choose which the app uses,
 * and {@link reminders} what's in them. Both ask for permission by
 * themselves the first time.
 *
 * It needs angular.json's `permissions.reminders`, with the reason iOS shows
 * as it asks: EventKit's `EKEventStore`, for full access to reminders, the
 * only access iOS has for them. Everywhere else its {@link permission} is
 * `unsupported` and every call rejects with `unavailable`: Android has no
 * reminders of the system's own to read. The testing library's
 * `setReminders()`, `setReminderLists()` and `setRemindersPermission()` steer
 * it in specs.
 *
 * iOS doesn't tell an app that isn't running about a change. Read again when
 * the app comes back to the foreground (`LynxAppState.active()`).
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "permissions": { "reminders": "Shows what is due today" }
 * ```
 *
 * ```typescript
 * // Injected in a field: a method has no injection context.
 * readonly #reminders = inject(LynxReminders);
 *
 * async load() {
 *   const lists = await this.#reminders.lists();
 *   const groceries = lists.find((list) => list.title === 'Groceries');
 *   if (!groceries) return;
 *   this.items.set(
 *     await this.#reminders.reminders({ lists: [groceries.id] }),
 *   );
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxReminders {
  readonly #data = new PersonalData<RemindersPermission, RemindersErrorCode>({
    module: REMINDERS_MODULE,
    permissions: ['granted', 'denied', 'undetermined', 'unsupported'],
    messages: MESSAGES,
    error: (code, message) => new RemindersError(code, message),
  });
  /**
   * Whether the app may read the person's reminders, kept up to date each
   * time the app comes back to the foreground, since the person can change
   * it in Settings meanwhile. Reading it never asks.
   */
  readonly permission: Signal<RemindersPermission> = this.#data.permission;
  /**
   * Emits after a change to the reminders or the calendars, once for several close
   * together, so the app can read again. It doesn't say what changed.
   *
   * Subscribing never asks for permission: it starts to emit once the app has
   * it. iOS doesn't run the app in the background for this, so read again as
   * the app comes back too. It never errors, and completes when the app is
   * destroyed: subscribe with `takeUntilDestroyed()`.
   */
  readonly changes: Observable<void> = this.#data.changes;

  /**
   * Asks the person to let the app read their reminders, if they haven't
   * been asked, and resolves with the {@link permission} after they answer.
   * iOS asks only once: after that it resolves with the answer they gave.
   *
   * {@link lists} and {@link reminders} ask by themselves. Call this first to
   * ask at a moment of the app's choosing, such as after a screen that says
   * what the app does with the reminders. Resolves `unsupported` where the
   * host can't read them at all.
   */
  requestPermission(): Promise<RemindersPermission> {
    return this.#data.request();
  }

  /**
   * Reads the person's reminder lists, from every account, in the phone's
   * order. Asks for permission first if the person hasn't been asked.
   *
   * Rejects with a {@link RemindersError}: `permission-denied` when the
   * person refused, and `unavailable` where the host can't read reminders.
   */
  async lists(): Promise<readonly ReminderList[]> {
    const answer = await this.#data.read('lists');
    return readAll(answer['lists'], listFromNative);
  }

  /**
   * Reads the person's reminders, sorted by when they're due, those without
   * a date last: the open ones in every list, or what `options` says. A
   * repeating reminder is read once, with the date it's next due. Asks for
   * permission first if the person hasn't been asked.
   *
   * Rejects with a {@link RemindersError}, as {@link lists} does.
   */
  async reminders(
    options: GetRemindersOptions = {},
  ): Promise<readonly Reminder[]> {
    const { lists, includeCompleted = false } = options;
    const answer = await this.#data.read('reminders', {
      includeCompleted,
      ...(lists !== undefined && { lists: [...lists] }),
    });
    return readAll(answer['reminders'], reminderFromNative).sort(byDue);
  }
}
