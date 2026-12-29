import { Injectable, type Signal } from '@angular/core';
import type { Observable } from 'rxjs';
import {
  type DataFields,
  PersonalData,
  readAll,
  text,
} from '../personal-data/personal-data';

/**
 * The native module of the apps `ng build --platform` makes with
 * angular.json's `permissions.reminders`: `RemindersModule.swift` in
 * `packages/native/templates`, and with its `googleTasks`,
 * `RemindersModule.kt`.
 */
const REMINDERS_MODULE = 'AngularLynxReminders';

/** A list in Apple's Reminders or Google Tasks, such as "Groceries". */
export type ReminderList = {
  /** The list's id, for {@link GetRemindersOptions.lists}. */
  readonly id: string;
  /** What the person called it. */
  readonly title: string;
  /**
   * The account it's kept in, such as "iCloud", which tells apart two lists
   * of the same name. iOS only: on Android every list is in the one Google
   * account the person chose, which Google doesn't name.
   */
  readonly account?: string;
  /**
   * The color the person gave it, in hex as CSS writes it: `#ff9500`. iOS
   * only: a list in Google Tasks has none.
   */
  readonly color?: string;
};

/**
 * How important the person marked a reminder, as Apple's Reminders shows it.
 * Always `none` on Android: Google Tasks has no priorities.
 */
export type ReminderPriority = 'none' | 'low' | 'medium' | 'high';

/** A reminder, as {@link LynxReminders.reminders} reads it. */
export type Reminder = {
  /** The reminder's id. */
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
  /**
   * Whether {@link due} is a day, without a time. On Android it always is,
   * even for a reminder the person gave a time: Google tells apps only the
   * day. `false` for a reminder that isn't due on any.
   */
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
   * Whether to read the completed reminders too. Off by default: they're
   * every reminder the person ever ticked off, which can be thousands.
   */
  readonly includeCompleted?: boolean;
};

/**
 * Whether the app may read the person's reminders:
 * - `granted`: it may.
 * - `denied`: the person refused, or the phone doesn't let them choose
 *   (parental controls). On iOS only Settings can change it now. On Android
 *   {@link LynxReminders.requestPermission} asks again. There it's also when
 *   they took the access back in their Google Account, or it ran out.
 * - `undetermined`: they haven't been asked.
 * - `unsupported`: the host can't read reminders: Lynx Explorer, the web
 *   preview, an iOS app without angular.json's `permissions.reminders`, an
 *   Android app without its `googleTasks`, or an Android phone without Google
 *   Play services.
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
 * - `network`: Google couldn't be reached. Android only: iOS reads what's on
 *   the phone.
 * - `rate-limited`: Google refused because the app asks too often. Android
 *   only. Asking again at once doesn't help: read less often.
 * - `failed`: anything else. The message says why.
 */
export type RemindersErrorCode =
  | 'unavailable'
  | 'permission-denied'
  | 'network'
  | 'rate-limited'
  | 'failed';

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
    "This host can't read reminders. Only the apps `ng build --platform` makes with angular.json's `permissions.reminders` can, with its `googleTasks` on Android.",
  'permission-denied': "The person didn't allow the app their reminders.",
  network: "The reminders couldn't be reached. Is the phone online?",
  'rate-limited': 'The app has asked for reminders too often.',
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
 * Reads the person's reminders, with their permission: to show what's due
 * today beside their events, or to keep a display on the wall up to date. It
 * only reads: it can't add a reminder or tick one off.
 *
 * On iOS they're the ones in Apple's Reminders. Android has none of the
 * system's own, so there it reads Google Tasks, where Google keeps Google
 * Keep's reminders too. It reads no other to-do app on either.
 *
 * {@link lists} reads their lists, to let them choose which the app uses,
 * and {@link reminders} what's in them. Both ask for permission by
 * themselves the first time.
 *
 * It needs angular.json's `permissions.reminders`:
 * - **iOS:** its reason, which iOS shows as it asks: EventKit's
 *   `EKEventStore`, for full access to reminders, the only access iOS has
 *   for them.
 * - **Android:** its `googleTasks` too. The person chooses a Google account
 *   and allows the app on Google's own screen, and the shell reads the Google
 *   Tasks API over the network. It takes a Google Cloud project of yours with
 *   that API turned on and an Android OAuth client, and a phone with Google
 *   Play services. Google's access token stays in the shell: no JavaScript
 *   sees it. Google says less about a task than Apple about a reminder: see
 *   {@link Reminder} and {@link ReminderList}.
 *
 * Everywhere else its {@link permission} is `unsupported`, and
 * {@link lists} and {@link reminders} reject with `unavailable`. The testing
 * library's `setReminders()`, `setReminderLists()`, `setRemindersPermission()`
 * and `setRemindersError()` steer it in specs.
 *
 * Neither phone tells an app that isn't running about a change. Read again
 * when the app comes back to the foreground: as `LynxAppState.active()` turns
 * true, or on Android as {@link changes} emits, which it does then. Reading on
 * both there asks Google twice.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "permissions": {
 *   "reminders": { "reason": "Shows what is due today", "googleTasks": true }
 * }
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
   * it meanwhile, in Settings or in their Google Account. Reading it never
   * asks.
   */
  readonly permission: Signal<RemindersPermission> = this.#data.permission;
  /**
   * Emits when the app should read again, without saying what changed:
   * - **iOS:** after a change to the reminders or the calendars, once for
   *   several close together.
   * - **Android:** each time the person comes back to the app, whether or not
   *   anything changed: Google doesn't tell apps. It doesn't emit while the
   *   app stays open, so one that does all day, such as a display on the
   *   wall, reads again on a timer of its own. Every read is a request to
   *   Google, which limits them, so minutes apart rather than seconds.
   *
   * Subscribing never asks for permission: it starts to emit once the app has
   * it. Neither runs the app in the background for this. It never errors, and
   * completes when the app is destroyed: subscribe with
   * `takeUntilDestroyed()`.
   */
  readonly changes: Observable<void> = this.#data.changes;

  /**
   * Asks the person to let the app read their reminders, if they haven't
   * been asked, and resolves with the {@link permission} after they answer.
   * iOS asks only once: after that it resolves with the answer they gave.
   * Android asks again each time the app doesn't have the access, since no
   * switch in its Settings gives it back. So offer it there as a button,
   * rather than calling it by itself after a refusal.
   *
   * {@link lists} and {@link reminders} ask by themselves the first time.
   * Call this first to ask at a moment of the app's choosing, such as after a
   * screen that says what the app does with the reminders. Resolves
   * `unsupported` where the host can't read them at all, and rejects with a
   * {@link RemindersError} when the person couldn't be asked, such as
   * `network` on an Android phone that's offline.
   */
  requestPermission(): Promise<RemindersPermission> {
    return this.#data.request();
  }

  /**
   * Reads the person's reminder lists, in the order the phone or Google
   * gives them: from every account on iOS, and from the Google account they
   * chose on Android. Asks for permission first if the person hasn't been
   * asked.
   *
   * Rejects with a {@link RemindersError}: `permission-denied` when the
   * person refused, `unavailable` where the host can't read reminders, and on
   * Android `network` and `rate-limited` too.
   */
  async lists(): Promise<readonly ReminderList[]> {
    const answer = await this.#data.read('lists');
    return readAll(answer['lists'], listFromNative);
  }

  /**
   * Reads the person's reminders, sorted by when they're due, those without
   * a date last: the open ones in every list, or what `options` says. On iOS
   * a repeating reminder is read once, with the date it's next due. On
   * Android a subtask is a reminder of its own, beside the one it's under.
   * Asks for permission first if the person hasn't been asked.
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
