import {
  DestroyRef,
  effect,
  inject,
  Injectable,
  type Signal,
  signal,
  untracked,
} from '@angular/core';
import { type Observable, Subject } from 'rxjs';
import { LynxAppState } from '../app-state/app-state';
import { callOnBackground } from '../background-call';
import { LynxNativeModule } from '../native-module/native-module';
import {
  type DataFields,
  number,
  PersonalData,
} from '../personal-data/personal-data';
import { browserStorage, encode } from '../storage/storage';
import {
  bytesOf,
  type Copies,
  type Entry,
  hasValue,
  isForgotten,
  newestOf,
  readEntry,
  writeEntry,
} from './entries';

/**
 * The native module of the apps `ng build --platform` makes with
 * angular.json's `syncedStorage`: `SyncedStorageModule.swift` and
 * `SyncedStorageModule.kt` in `packages/native/templates`.
 */
const SYNCED_STORAGE_MODULE = 'AngularLynxSyncedStorage';

/** The global event both send, with what changed or how a sync went. */
const SYNC_EVENT = 'angularLynxSyncedStorage';

/** What each key starts with in the page's `localStorage`. */
const WEB_PREFIX = 'angular-lynx-synced:';

// iCloud's limits, which Android has too, so that an app that works on one
// phone works on the other. A megabyte is the lower of the two it can mean,
// and the longest key is what Apple's older guide allows.
const MAX_KEYS = 1024;
const MAX_BYTES = 1_000_000;
const MAX_KEY_BYTES = 64;

/** How often to try a change that another page of the app keeps beating. */
const ATTEMPTS = 20;

/**
 * Whether the person's other phones get what the app saves:
 * - `granted`: the person allowed the app its folder in their Google Drive.
 *   On iOS it's always this, since there's nothing to ask: iOS doesn't tell
 *   an app whether the person is signed in to iCloud.
 * - `denied`: they refused, or took it back in their Google Account.
 *   {@link LynxSyncedStorage.requestPermission} asks again.
 * - `undetermined`: they haven't been asked.
 * - `unsupported`: there's nowhere to sync with: an Android phone without
 *   Google Play services, or the web preview, which both keep the values, or
 *   an app without angular.json's `syncedStorage`, which can't.
 */
export type SyncedStoragePermission =
  | 'granted'
  | 'denied'
  | 'undetermined'
  | 'unsupported';

/**
 * Why a {@link LynxSyncedStorage} call failed:
 * - `unavailable`: the app has no synced storage: it's built without
 *   angular.json's `syncedStorage`, or runs in Lynx Explorer. From
 *   {@link LynxSyncedStorage.sync} also for a phone without Google Play
 *   services, and the web preview.
 * - `full`: there's no room for the value, which wasn't saved. From a sync,
 *   the person's Google Drive is full.
 * - `unreadable`: a newer version of the app saved what's there, or other
 *   code of the app's did. It's left as it is.
 * - `permission-denied`: the person hasn't allowed the app to sync.
 * - `network`: Google couldn't be reached.
 * - `rate-limited`: Google refused because the app asks too often.
 * - `failed`: anything else. The message says why.
 */
export type SyncedStorageErrorCode =
  | 'unavailable'
  | 'full'
  | 'unreadable'
  | 'permission-denied'
  | 'network'
  | 'rate-limited'
  | 'failed';

/** The error {@link LynxSyncedStorage}'s calls reject with. */
export class SyncedStorageError extends Error {
  constructor(
    readonly code: SyncedStorageErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SyncedStorageError';
  }
}

const MESSAGES: Record<SyncedStorageErrorCode, string> = {
  unavailable:
    "This app has no synced storage. Only the apps `ng build --platform` makes with angular.json's `syncedStorage` have.",
  full: `There's no room for the value: the synced storage holds ${MAX_KEYS} keys and ${MAX_BYTES} bytes in all.`,
  unreadable:
    "This version of the app can't read what's there. A newer one saved it, or other code of the app's did.",
  'permission-denied':
    "The person didn't allow the app to keep its data in their Google Drive.",
  network:
    "The person's Google Drive couldn't be reached. Is the phone online?",
  'rate-limited': 'The app has synced too often.',
  failed: "The synced storage didn't work.",
};

const failure = (
  code: SyncedStorageErrorCode,
  message: string = MESSAGES[code],
): SyncedStorageError => new SyncedStorageError(code, message);

/** Some of what's kept, with how much there is in all. */
type Reading = {
  readonly entries: ReadonlyMap<string, Copies>;
  readonly count: number;
  readonly bytes: number;
};

/** The texts that were read under a key, and the one to keep there. */
type Change = Copies & {
  readonly key: string;
  /** None drops the key. */
  readonly entry?: string;
};

/** Where the values are on this phone. */
type Store = {
  /** Reads the texts under `keys`, or all of them. */
  read(keys?: readonly string[]): Promise<Reading>;
  /**
   * Makes every change, or none when one of the texts isn't what was read
   * any more: another page of the app, or another phone, came first.
   */
  write(changes: readonly Change[]): Promise<boolean>;
};

/** What the module answers, or the event says. */
type Answer = DataFields & {
  readonly error?: unknown;
  readonly message?: unknown;
};

/**
 * Calls the shell's module, and rejects for an answer with an error, or with
 * `unavailable` where the host has none.
 */
const call = async (method: string, args: unknown[]): Promise<Answer> => {
  let answer: Answer | undefined;
  try {
    // callNativeModuleAsync keeps the module's callback on the background
    // thread, where NativeModules lives, so nothing stays registered once it
    // answers.
    answer = (await callOnBackground(
      'callNativeModuleAsync',
      SYNCED_STORAGE_MODULE,
      method,
      args,
    )) as Answer | undefined;
  } catch {
    throw failure('unavailable');
  }
  if (answer?.error !== undefined) {
    throw failure(
      toErrorCode(answer.error),
      typeof answer.message === 'string' ? answer.message : undefined,
    );
  }
  return answer ?? {};
};

const toErrorCode = (code: unknown): SyncedStorageErrorCode =>
  Object.hasOwn(MESSAGES, code as string)
    ? (code as SyncedStorageErrorCode)
    : 'failed';

/**
 * The texts in an array of them, without whatever else is there.
 */
const texts = (items: unknown): string[] =>
  Array.isArray(items)
    ? items.filter((item): item is string => typeof item === 'string')
    : [];

const nativeStore: Store = {
  read: async (keys) => {
    const answer = await call('read', [keys ? { keys } : {}]);
    const entries = new Map<string, Copies>();
    for (const { key, synced, kept } of (answer['entries'] ??
      []) as readonly DataFields[]) {
      entries.set(key as string, {
        ...(typeof synced === 'string' && { synced }),
        ...(typeof kept === 'string' && { kept }),
      });
    }
    return {
      entries,
      count: number(answer['count']),
      bytes: number(answer['bytes']),
    };
  },
  write: async (changes) =>
    (await call('write', [{ changes }]))['written'] === true,
};

/**
 * The page's `localStorage` in the web preview, with the same texts, so that
 * an app finds the same limits and errors there.
 */
const browserStore = (
  storage: NonNullable<ReturnType<typeof browserStorage>>,
): Store => ({
  read: async (keys) => {
    const all = new Map<string, Copies>();
    let bytes = 0;
    for (let i = 0; i < storage.length; i++) {
      const name = storage.key(i);
      if (!name?.startsWith(WEB_PREFIX)) continue;
      const key = name.slice(WEB_PREFIX.length);
      const synced = storage.getItem(name) as string;
      all.set(key, { synced });
      bytes += bytesOf(key) + bytesOf(synced);
    }
    const entries = keys
      ? new Map([...all].filter(([key]) => keys.includes(key)))
      : all;
    return { entries, count: all.size, bytes };
  },
  write: async (changes) => {
    const now = ({ key }: Change) => storage.getItem(WEB_PREFIX + key);
    if (changes.some((change) => now(change) !== (change.synced ?? null))) {
      return false;
    }
    for (const { key, entry } of changes) {
      if (entry === undefined) {
        storage.removeItem(WEB_PREFIX + key);
        continue;
      }
      try {
        storage.setItem(WEB_PREFIX + key, entry);
      } catch {
        // The browser's own limit, which the rest of the page shares.
        throw failure(
          'full',
          "The browser has no more room for this page's storage.",
        );
      }
    }
    return true;
  },
});

const store = (): Store => {
  const browser = browserStorage();
  return browser ? browserStore(browser) : nativeStore;
};

/**
 * What a text under `key` says, or undefined where there's none.
 */
const read = (key: string, copies: Copies): Entry | undefined => {
  const text = newestOf(copies);
  if (text === undefined) return undefined;
  const entry = readEntry(text);
  if (!entry) {
    throw failure(
      'unreadable',
      `This version of the app can't read what's under "${key}". A newer one saved it, or other code of the app's did.`,
    );
  }
  return entry;
};

/**
 * Throws a RangeError for a key iCloud doesn't take, on every platform.
 */
const checkKey = (key: string): void => {
  const bytes = bytesOf(key);
  if (bytes === 0 || bytes > MAX_KEY_BYTES) {
    throw new RangeError(
      `A synced storage key has to be 1 to ${MAX_KEY_BYTES} bytes long, and "${key}" is ${bytes}.`,
    );
  }
};

/**
 * Whether there's room for a change. One that takes no more than what was
 * there always has: a storage that's full must let the app remove something.
 */
const fits = (
  { count, bytes }: Reading,
  { key, synced, kept, entry = '' }: Change,
): boolean => {
  if (synced === undefined && kept === undefined) {
    return (
      count < MAX_KEYS && bytes + bytesOf(key) + bytesOf(entry) <= MAX_BYTES
    );
  }
  // iOS counts the larger of the two texts, since it keeps both.
  const more =
    bytesOf(entry) - Math.max(bytesOf(synced ?? ''), bytesOf(kept ?? ''));
  return more <= 0 || bytes + more <= MAX_BYTES;
};

/**
 * Storage that follows the person: what the app saves on one of their phones
 * is there on their others, and on a new one. Values are JSON (objects,
 * arrays, strings, numbers, booleans), as in `LynxLocalStorage`.
 *
 * **It stays within a platform.** Nothing goes from an iPhone to an Android
 * phone, or back.
 *
 * - **iOS:** iCloud's key-value store. Nobody is asked, and it needs the
 *   person to be signed in to iCloud.
 * - **Android:** the app's own folder in the person's Google Drive, which
 *   they allow on Google's screen. {@link requestPermission} shows it, and
 *   nothing else does, so an app that never calls it never syncs there.
 *
 * Every value is on this phone first: {@link setItem} resolves once it is,
 * also offline or without permission, and says nothing about the other
 * phones. {@link sync} and {@link syncError} do, on Android.
 *
 * Save only what the person changed. When two phones change one key, the
 * newest change wins, so an app that saves its defaults as it starts on a new
 * phone replaces the person's own settings with them.
 *
 * It's for settings and small things, not files: 1,024 keys and 1 MB in all,
 * with a few bytes for each key's date. It isn't for secrets: iOS keeps it
 * unencrypted. `LynxSecureStorage` is.
 *
 * It needs angular.json's `syncedStorage`, on iOS a paid Apple team, and on
 * Android a Google Cloud project with the Google Drive API. Without the
 * option, and in Lynx Explorer, every call rejects with `unavailable`. The
 * web preview keeps the values in the page's `localStorage`, and an Android
 * phone without Google Play services on the phone. The testing library's
 * `setSyncedValues()`, `setSyncedStoragePermission()`,
 * `setSyncedStorageError()` and `setSyncedStorageFull()` steer it in specs.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "syncedStorage": true
 * ```
 *
 * ```typescript
 * // Injected in a field: a method has no injection context.
 * readonly #storage = inject(LynxSyncedStorage);
 *
 * // From a button, "Keep my settings on all my phones".
 * async turnOn() {
 *   await this.#storage.requestPermission();
 * }
 *
 * async choose(units: string) {
 *   await this.#storage.setItem('units', units);
 * }
 *
 * async load() {
 *   this.units.set((await this.#storage.getItem<string>('units')) ?? 'metric');
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxSyncedStorage {
  readonly #access = new PersonalData<
    SyncedStoragePermission,
    SyncedStorageErrorCode
  >({
    module: SYNCED_STORAGE_MODULE,
    permissions: ['granted', 'denied', 'undetermined', 'unsupported'],
    messages: MESSAGES,
    error: failure,
  });
  readonly #modules = inject(LynxNativeModule);
  readonly #syncError = signal<SyncedStorageErrorCode | null>(null);
  readonly #changes = new Subject<readonly string[]>();
  /** The calls so far. They run one after the other, in their order. */
  #last: Promise<unknown> = Promise.resolve();
  /** Whether the phone's event is heard, once it's known. */
  #listening: Promise<unknown> | undefined;

  /**
   * Whether the person's other phones get what the app saves, read again each
   * time the app comes back to the foreground. It says nothing about the
   * storage on this phone, which works either way.
   */
  readonly permission: Signal<SyncedStoragePermission> =
    this.#access.permission;

  /**
   * Why the last sync failed, or `null` when it didn't: `network`, or `full`
   * for a person whose Google Drive has no room, so that an app can tell them
   * before they lose the phone. Always `null` on iOS, which doesn't say, and
   * while {@link permission} isn't `granted`.
   */
  readonly syncError: Signal<SyncedStorageErrorCode | null> =
    this.#syncError.asReadonly();

  /**
   * Emits the keys another phone changed, once this one has the new values.
   * iOS hears of them while the app runs. Android looks when the app starts,
   * when the person comes back to it, soon after a change of its own, and on
   * {@link sync}, so an app that stays open there doesn't hear in between.
   *
   * After somebody else signs in, on either, it emits every key that differs.
   * It never errors, and completes when the app is destroyed.
   */
  readonly changes: Observable<readonly string[]> =
    this.#changes.asObservable();

  constructor() {
    const appState = inject(LynxAppState);
    effect(() => {
      if (appState.active()) untracked(() => void this.#refresh());
    });
    inject(DestroyRef).onDestroy(() => {
      this.#stopListening();
      this.#changes.complete();
    });
  }

  /**
   * Resolves with the value under `key`, or `null` if there's none. It's the
   * one on this phone, so it's there offline too, and on a new phone it's
   * `null` until the first sync: {@link changes} emits then.
   */
  async getItem<T = unknown>(key: string): Promise<T | null> {
    checkKey(key);
    return this.#inOrder(async () => {
      const { entries } = await store().read([key]);
      const entry = read(key, entries.get(key) ?? {});
      return (entry?.value ?? null) as T | null;
    });
  }

  /**
   * Saves `value` under `key`, as JSON, on this phone, and has the phone sync
   * it. Rejects with `full` when there's no room, and keeps the value there
   * was.
   */
  async setItem<T = unknown>(key: string, value: T): Promise<void> {
    checkKey(key);
    // Now, before it waits its turn: the value is the caller's at the call.
    const json = encode(key, value);
    return this.#inOrder(() => this.#change(key, json));
  }

  /**
   * Removes the value under `key`, if there is one, on all of the person's
   * phones.
   */
  async removeItem(key: string): Promise<void> {
    checkKey(key);
    return this.#inOrder(() => this.#change(key, undefined));
  }

  /**
   * Removes every value on all of the person's phones, not only this one. A
   * value it can't read stays, and has it reject with `unreadable` once the
   * rest are gone.
   */
  async clear(): Promise<void> {
    return this.#inOrder(async () => {
      let unread = 0;
      await this.#write(async (from) => {
        const { entries } = await from.read();
        const changes: Change[] = [];
        unread = 0;
        for (const [key, copies] of entries) {
          const entry = readEntry(newestOf(copies) as string);
          if (!entry) unread++;
          else if (hasValue(entry)) {
            changes.push({
              key,
              ...copies,
              entry: writeEntry(Date.now(), entry, undefined),
            });
          }
        }
        return changes;
      });
      if (unread > 0) throw failure('unreadable');
    });
  }

  /**
   * Asks the person to let the app keep its data in their Google Drive, if it
   * may not yet, and resolves with the {@link permission} after. Call it from
   * a button that says what it's for. It asks again after a refusal. Nothing
   * shows on iOS, where it resolves with `granted`.
   */
  requestPermission(): Promise<SyncedStoragePermission> {
    return this.#access.request();
  }

  /**
   * Has the phone sync now. On Android it resolves with `synced` once the
   * person's Google Drive and this phone have the same, and rejects when that
   * can't be: with `permission-denied`, since it never asks the person, with
   * `network`, or with `full`. iOS doesn't say, so there it resolves with
   * `unknown`.
   *
   * An app rarely needs it, since the phone syncs by itself (see
   * {@link changes}). It's for a background refresh, and for a button.
   */
  async sync(): Promise<'synced' | 'unknown'> {
    if (browserStorage()) {
      throw failure('unavailable', 'The web preview has nothing to sync with.');
    }
    const answer = await call('sync', []);
    await this.#inOrder(() => this.#settle(texts(answer['differing'])));
    return answer['synced'] === true ? 'synced' : 'unknown';
  }

  /**
   * Syncs as the app starts and each time the person comes back to it.
   */
  async #refresh(): Promise<void> {
    if (browserStorage()) return;
    // First, so that it hears how the sync goes.
    this.#listening ??= this.#listen();
    await this.#listening;
    await this.sync().catch(() => {
      // syncError has it, and an app without the module hears of it when it
      // reads or saves something.
    });
  }

  /**
   * Runs `work` once the calls before it have settled, so a read finds what
   * was saved just before, and the last of two writes wins.
   */
  #inOrder<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#last.then(work);
    this.#last = run.catch(() => undefined);
    return run;
  }

  async #change(key: string, json: string | undefined): Promise<void> {
    let madeRoom = false;
    await this.#write(async (from) => {
      for (;;) {
        const reading = await from.read([key]);
        const copies = reading.entries.get(key) ?? {};
        const current = read(key, copies);
        // Nothing to remove. A marker would remove the value of a phone
        // that this one hasn't heard from yet.
        if (json === undefined && !(current && hasValue(current))) return [];
        const change = {
          key,
          ...copies,
          entry: writeEntry(Date.now(), current, json),
        };
        if (fits(reading, change)) return [change];
        if (madeRoom || !(await this.#makeRoom(from))) throw failure('full');
        madeRoom = true;
      }
    });
  }

  /**
   * Writes the changes `next` makes of what's there, again from the start
   * when another page or phone changed it meanwhile.
   */
  async #write(
    next: (from: Store) => Promise<readonly Change[]>,
  ): Promise<void> {
    const to = store();
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const changes = await next(to);
      if (changes.length === 0 || (await to.write(changes))) return;
    }
    throw failure('failed', 'The value kept changing while it was saved.');
  }

  /**
   * Drops the keys that were removed so long ago that no phone needs to hear
   * of it, and returns whether there were any.
   */
  async #makeRoom(from: Store): Promise<boolean> {
    const now = Date.now();
    const { entries } = await from.read();
    const forgotten = [...entries].filter(([, copies]) => {
      const entry = readEntry(newestOf(copies) as string);
      return entry !== undefined && isForgotten(entry, now);
    });
    if (forgotten.length === 0) return false;
    await from.write(forgotten.map(([key, copies]) => ({ key, ...copies })));
    return true;
  }

  /**
   * Has iCloud's store and this phone's own copy agree on the newest text
   * under each of `keys`, and resolves with the keys where that was this
   * phone's: iCloud drops a write when another phone changed the key shortly
   * before, even when this phone's change is the newer one. Android's module
   * does this by itself, and has no second copy.
   */
  async #settle(keys: readonly string[]): Promise<ReadonlySet<string>> {
    const ours = new Set<string>();
    if (keys.length === 0) return ours;
    await this.#write(async (from) => {
      const { entries } = await from.read(keys);
      const changes: Change[] = [];
      ours.clear();
      for (const [key, copies] of entries) {
        const { synced, kept } = copies;
        if (kept === undefined || kept === synced) continue;
        // Not one that a newer version of the app put there.
        if (synced !== undefined && !readEntry(synced)) continue;
        const entry = newestOf(copies);
        if (entry === kept) ours.add(key);
        changes.push({ key, ...copies, entry });
      }
      return changes;
    });
    return ours;
  }

  /**
   * Listens for the phone's event. On the main thread, where Angular runs, the
   * emitter is a proxy whose calls go through the background thread.
   */
  async #listen(): Promise<void> {
    const emitter = this.#modules.getJSModule<{
      addListener(name: string, listener: (news?: Answer) => void): unknown;
      removeListener(name: string, listener: (news?: Answer) => void): unknown;
    }>('GlobalEventEmitter');
    // The relay to the background thread keeps every function it sends for
    // the page's lifetime, removed or not. So the listener holds the service
    // only until it's destroyed, and then holds nothing.
    const held: { storage?: LynxSyncedStorage } = { storage: this };
    const listener = (news?: Answer) => {
      if (news && held.storage) void held.storage.#hear(news);
    };
    this.#stopListening = () => {
      held.storage = undefined;
      void Promise.resolve(emitter?.removeListener(SYNC_EVENT, listener)).catch(
        () => undefined,
      );
    };
    try {
      await emitter?.addListener(SYNC_EVENT, listener);
    } catch {
      // Without a background thread there are no global events to hear.
    }
  }

  /** Takes the listener out again, once there's one. */
  #stopListening: () => void = () => undefined;

  async #hear({ keys, error }: Answer): Promise<void> {
    if (typeof error === 'string') {
      const code = error === '' ? null : toErrorCode(error);
      // `permission` says those.
      this.#syncError.set(
        code === 'permission-denied' || code === 'unavailable' ? null : code,
      );
    }
    const changed = texts(keys);
    if (changed.length === 0) return;
    const ours = await this.#inOrder(() => this.#settle(changed)).catch(
      () => new Set<string>(),
    );
    const theirs = changed.filter((key) => !ours.has(key));
    if (theirs.length > 0) this.#changes.next(theirs);
  }
}
