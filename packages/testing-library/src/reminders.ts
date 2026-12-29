import type {
  ReminderList,
  ReminderPriority,
  RemindersErrorCode,
  RemindersPermission,
} from '@blotch/angular-lynx';
import { fakeWatches, type FakeWatches, tellWatches } from './data-watches.js';

/** What `LynxReminders` calls, named as the shell names its module. */
const MODULE = 'AngularLynxReminders';

/**
 * Whether the fake phone lets the app read the reminders, as
 * `@blotch/angular-lynx`'s `RemindersPermission` names it.
 */
export type FakeRemindersPermission = RemindersPermission;

/**
 * Why the fake reminders can't be read though the app may, for
 * {@link setRemindersError}. {@link setRemindersPermission} has the others.
 */
export type FakeRemindersError = Exclude<
  RemindersErrorCode,
  'unavailable' | 'permission-denied'
>;

/**
 * A list for {@link setReminderLists}: its title, and whatever else the spec
 * needs. Without an `id`, it gets one, `list-1` for the first and so on.
 */
export type FakeReminderList = {
  readonly id?: string;
  readonly title: string;
  readonly account?: string;
  readonly color?: string;
};

/**
 * A reminder for {@link setReminders}: its title, and whatever else the spec
 * needs. Without an `id`, it gets one, `reminder-1` for the first and so on,
 * and without a `listId`, it's in the first list.
 */
export type FakeReminder = {
  readonly id?: string;
  readonly listId?: string;
  readonly title: string;
  readonly notes?: string;
  readonly due?: Date;
  readonly allDay?: boolean;
  readonly priority?: ReminderPriority;
  readonly completed?: boolean;
};

type Done = (answer: Readonly<Record<string, unknown>>) => void;

type FakeRemindersModule = FakeWatches & {
  /** Whether the app may read the reminders. */
  access: FakeRemindersPermission;
  /** What a read fails with though the app may, if it does. */
  failure: FakeRemindersError | undefined;
  /** The person's lists. */
  reminderLists: readonly ReminderList[];
  /** What's in them, as the spec gave it. */
  held: readonly FakeReminder[];
  permission(done: Done): void;
  requestPermission(done: Done): void;
  lists(done: Done): void;
  reminders(
    options: {
      readonly lists?: readonly string[];
      readonly includeCompleted: boolean;
    },
    done: Done,
  ): void;
};

/** The list every phone starts with. */
const DEFAULT_LISTS: readonly ReminderList[] = [
  { id: 'list-1', title: 'Reminders' },
];

/**
 * Answers `done` with the refusal or the error a read finds, or returns true
 * when it can read. The person allows an app that asks, as the fake's prompt
 * does.
 */
const allowed = (module: FakeRemindersModule, done: Done): boolean => {
  if (module.access === 'undetermined') module.access = 'granted';
  if (module.access === 'granted') {
    if (module.failure === undefined) return true;
    // Without a message, the runtime gives the code's own.
    done({ error: module.failure });
    return false;
  }
  done(
    module.access === 'denied'
      ? {
          error: 'permission-denied',
          message: "The person didn't allow the app to read their reminders.",
        }
      : {
          error: 'unavailable',
          message:
            "The fake reminders are set to 'unsupported', as in an app without permissions.reminders.",
        },
  );
  return false;
};

/**
 * Gives `items` without an `id` one, `<prefix>-<n>`, skipping any that
 * another item has.
 */
const withIds = <T extends { readonly id?: string }>(
  items: readonly T[],
  prefix: string,
): (T & { readonly id: string })[] => {
  const taken = new Set(items.map((item) => item.id));
  let count = 0;
  const next = (): string => {
    let id: string;
    do id = `${prefix}-${++count}`;
    while (taken.has(id));
    return id;
  };
  return items.map((item) => ({ ...item, id: item.id ?? next() }));
};

/**
 * Gives the environment's background thread an `AngularLynxReminders`
 * module, as the apps `ng build --platform` makes with angular.json's
 * `permissions.reminders` have, and its `googleTasks` on Android.
 * `LynxReminders` reaches it through the background thread, as it reaches the shell's module, so specs
 * see the runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test, so each test
 * starts with one empty list and nobody asked.
 */
export const installRemindersModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakeRemindersModule = {
    ...fakeWatches(),
    access: 'undetermined',
    failure: undefined,
    reminderLists: DEFAULT_LISTS,
    held: [],
    permission(done) {
      done({ permission: this.access });
    },
    requestPermission(done) {
      if (this.access === 'undetermined') this.access = 'granted';
      done({ permission: this.access });
    },
    lists(done) {
      if (!allowed(this, done)) return;
      done({ permission: this.access, lists: this.reminderLists });
    },
    reminders({ lists, includeCompleted }, done) {
      if (!allowed(this, done)) return;
      const first = this.reminderLists[0]?.id;
      const known = new Set(this.reminderLists.map((list) => list.id));
      done({
        permission: this.access,
        reminders: withIds(this.held, 'reminder')
          .map((reminder) => ({
            ...reminder,
            listId: reminder.listId ?? first,
            due: reminder.due?.getTime(),
            allDay: reminder.allDay ?? false,
            priority: reminder.priority ?? 'none',
            completed: reminder.completed ?? false,
          }))
          .filter(
            ({ listId, completed }) =>
              listId !== undefined &&
              known.has(listId) &&
              (lists?.includes(listId) ?? true) &&
              (includeCompleted || !completed),
          ),
      });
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
const fakeModule = (name: string): FakeRemindersModule => {
  const module = (globalThis as any).lynxTestingEnv?.backgroundThread.globalThis
    .NativeModules?.[MODULE] as FakeRemindersModule | undefined;
  if (!module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return module;
};

/**
 * Sets whether the app may read the person's reminders, as if they'd
 * answered the prompt or changed it in Settings: `LynxReminders.permission`,
 * and what its calls find. Each test starts `undetermined`, where the person
 * allows an app that asks. `unsupported` is a host that can't read
 * reminders, such as an Android phone without Google Play services:
 * `lists()` and `reminders()` reject with `unavailable`.
 *
 * `LynxReminders` reads it when it's created, and again when the app comes
 * back to the foreground, so set it before `render()`.
 *
 * @example
 * ```ts
 * setRemindersPermission('denied');
 * await render(Today);
 *
 * expect(screen.getByText('Allow Reminders in Settings')).toBeInTheDocument();
 * ```
 */
export const setRemindersPermission = (
  permission: FakeRemindersPermission,
): void => {
  fakeModule('setRemindersPermission').access = permission;
};

/**
 * Has `LynxReminders.lists()` and `reminders()` reject with `code` though the
 * app may read, until it's `undefined` again, as each test starts. `network`
 * and `rate-limited` are what an Android app finds when Google can't be
 * reached or has had enough.
 *
 * @example
 * ```ts
 * setRemindersError('network');
 * await render(Today);
 * await waitForUpdate();
 *
 * expect(screen.getByText('You are offline')).toBeInTheDocument();
 * ```
 */
export const setRemindersError = (
  code: FakeRemindersError | undefined,
): void => {
  fakeModule('setRemindersError').failure = code;
};

/**
 * Gives the person `lists`, in place of the ones they had, for
 * `LynxReminders.lists()`. Each test starts with one, "Reminders", whose id
 * is `list-1`. A list without an `id` gets one, `list-1` for the first and so
 * on, skipping any id another list has.
 *
 * @example
 * ```ts
 * setReminderLists([{ title: 'Groceries' }, { title: 'Work' }]);
 * await render(ChooseLists);
 * await waitForUpdate();
 *
 * expect(screen.getByText('Groceries')).toBeInTheDocument();
 * ```
 */
export const setReminderLists = (lists: readonly FakeReminderList[]): void => {
  const module = fakeModule('setReminderLists');
  module.reminderLists = withIds(lists, 'list');
  tellWatches(MODULE, module);
};

/**
 * Fills the person's lists with `reminders`, in place of what they held, for
 * `LynxReminders.reminders()`. Each test starts with none. A reminder
 * without a `listId` is in the first list, and one in a list the person
 * doesn't have is never read.
 *
 * @example
 * ```ts
 * setReminders([
 *   { title: 'Buy milk', due: new Date(2026, 11, 24), allDay: true },
 *   { title: 'Call the bank', completed: true },
 * ]);
 * await render(Today);
 * await waitForUpdate();
 *
 * expect(screen.getByText('Buy milk')).toBeInTheDocument();
 * expect(screen.queryByText('Call the bank')).toBeNull();
 * ```
 */
export const setReminders = (reminders: readonly FakeReminder[]): void => {
  const module = fakeModule('setReminders');
  module.held = [...reminders];
  tellWatches(MODULE, module);
};
