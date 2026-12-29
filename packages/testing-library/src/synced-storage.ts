import type {
  SyncedStorageErrorCode,
  SyncedStoragePermission,
} from '@blotch/angular-lynx';

/** The shells' module and global event for `LynxSyncedStorage`. */
const MODULE = 'AngularLynxSyncedStorage';
const EVENT = 'angularLynxSyncedStorage';

// What the runtime takes for a storage with no room left.
const MAX_KEYS = 1024;
const MAX_BYTES = 1_000_000;

/**
 * Whether the fake phone may sync with the person's others, as
 * `@blotch/angular-lynx`'s `SyncedStoragePermission` names it.
 */
export type FakeSyncedStoragePermission = SyncedStoragePermission;

/**
 * Why the fake phone can't sync though the app may, for
 * {@link setSyncedStorageError}. {@link setSyncedStoragePermission} has the
 * others.
 */
export type FakeSyncedStorageError = Exclude<
  SyncedStorageErrorCode,
  'unavailable' | 'permission-denied'
>;

type Done = (answer: Readonly<Record<string, unknown>>) => void;

type Change = {
  readonly key: string;
  readonly synced?: string;
  readonly entry?: string;
};

type FakeSyncedStorageModule = {
  /** Whether the phone may sync. */
  access: FakeSyncedStoragePermission;
  /** What a sync fails with though it may, if it does. */
  failure: FakeSyncedStorageError | undefined;
  isFull: boolean;
  /** The texts on this phone, by key. */
  readonly entries: Map<string, string>;
  /** The ones the person's other phones saved since the last sync. */
  readonly waiting: Map<string, string>;
  permission(done: Done): void;
  requestPermission(done: Done): void;
  read(options: { readonly keys?: readonly string[] }, done: Done): void;
  write(options: { readonly changes: readonly Change[] }, done: Done): void;
  sync(done: Done): void;
};

/** The part of `@lynx-js/testing-environment`'s environment this uses. */
type TestingEnvironment = {
  readonly backgroundThread: {
    readonly globalThis: {
      NativeModules?: Record<string, unknown>;
      readonly lynx: {
        getJSModule(name: string): {
          emit(event: string, args: readonly unknown[]): void;
        };
      };
    };
  };
  switchToBackgroundThread(): void;
  switchToMainThread(): void;
};

const environment = (): TestingEnvironment | undefined =>
  (globalThis as unknown as { lynxTestingEnv?: TestingEnvironment })
    .lynxTestingEnv;

/**
 * Tells the app what changed or how a sync went. It arrives on the background
 * thread, whose listener calls the app's on the main thread, so it's sent from
 * there. A fake method the runtime called is on that thread already; a spec
 * is on the main thread, which comes back afterwards.
 */
const tell = (news: Readonly<Record<string, unknown>>): void => {
  const env = environment()!;
  const background = env.backgroundThread.globalThis;
  const onMainThread =
    (globalThis as { lynx?: unknown }).lynx !== background.lynx;
  if (onMainThread) env.switchToBackgroundThread();
  try {
    background.lynx.getJSModule('GlobalEventEmitter').emit(EVENT, [news]);
  } finally {
    if (onMainThread) env.switchToMainThread();
  }
};

/**
 * Gives the environment's background thread an `AngularLynxSyncedStorage`
 * module, as the apps `ng build --platform` makes with angular.json's
 * `syncedStorage` have. It's Android's, which asks the person and says how a
 * sync went. `LynxSyncedStorage` reaches it through the background thread, as
 * it reaches the shell's module, so specs see the runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's globals:
 * when it's created, and on the reset after each test, so each test starts
 * with nothing saved and nobody asked.
 */
export const installSyncedStorageModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakeSyncedStorageModule = {
    access: 'undetermined',
    failure: undefined,
    isFull: false,
    entries: new Map(),
    waiting: new Map(),
    permission(done) {
      done({ permission: this.access });
    },
    requestPermission(done) {
      if (this.access === 'undetermined') this.access = 'granted';
      done({ permission: this.access });
      // As the phone does once it may.
      if (this.access === 'granted') this.sync(() => undefined);
    },
    read({ keys }, done) {
      const all = Array.from(this.entries, ([key, synced]) => ({
        key,
        synced,
      }));
      done({
        entries: keys ? all.filter(({ key }) => keys.includes(key)) : all,
        // A spec's few values are far from the limits by themselves.
        count: this.isFull ? MAX_KEYS : all.length,
        bytes: this.isFull ? MAX_BYTES : 0,
      });
    },
    write({ changes }, done) {
      const written = changes.every(
        ({ key, synced }) => this.entries.get(key) === synced,
      );
      if (written) {
        for (const { key, entry } of changes) {
          if (entry === undefined) this.entries.delete(key);
          else this.entries.set(key, entry);
          // The newest change wins, which is this one.
          this.waiting.delete(key);
        }
      }
      done({ written });
    },
    sync(done) {
      const error =
        this.access === 'granted'
          ? this.failure
          : this.access === 'unsupported'
            ? 'unavailable'
            : 'permission-denied';
      if (error !== undefined) {
        // Without a message, the runtime gives the code's own.
        done({ error });
        tell({ error });
        return;
      }
      const keys = Array.from(this.waiting.keys());
      for (const [key, entry] of this.waiting) this.entries.set(key, entry);
      this.waiting.clear();
      done({ synced: true });
      if (keys.length > 0) tell({ keys });
      tell({ error: '' });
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
const fakeModule = (name: string): FakeSyncedStorageModule => {
  const module = environment()?.backgroundThread.globalThis.NativeModules?.[
    MODULE
  ] as FakeSyncedStorageModule | undefined;
  if (!module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return module;
};

/**
 * Syncs, as the phone does by itself now and then.
 */
const syncNow = (module: FakeSyncedStorageModule): void =>
  module.sync(() => undefined);

/**
 * Has another of the person's phones save `values`, by key, for
 * `LynxSyncedStorage`. `undefined` is a key it removed. The keys it doesn't
 * name stay as they are.
 *
 * They're on this phone at once when it may sync, and `changes` emits their
 * keys. Each test starts where the person hasn't been asked, as on Android, so
 * there they arrive once the app calls `requestPermission()`. With
 * `setSyncedStoragePermission('granted')` first, they're there from the start.
 *
 * @example
 * ```ts
 * setSyncedStoragePermission('granted');
 * setSyncedValues({ units: 'imperial' });
 * await render(Settings);
 * await waitForUpdate();
 * expect(screen.getByText('Units: imperial')).toBeInTheDocument();
 *
 * // Changed on the other phone while this app is open.
 * setSyncedValues({ units: 'metric' });
 * await waitForUpdate();
 * expect(screen.getByText('Units: metric')).toBeInTheDocument();
 * ```
 */
export const setSyncedValues = (
  values: Readonly<Record<string, unknown>>,
): void => {
  const module = fakeModule('setSyncedValues');
  const changed = Date.now();
  for (const [key, value] of Object.entries(values)) {
    // JSON leaves out an undefined value, which is what a removed key has.
    module.waiting.set(key, JSON.stringify({ version: 1, changed, value }));
  }
  if (module.access === 'granted' && module.failure === undefined) {
    syncNow(module);
  }
};

/**
 * Sets whether the phone may sync with the person's others, as if they'd
 * answered Google's screen: `LynxSyncedStorage.permission`, and what `sync()`
 * finds. What the app saves stays on this phone either way. Each test starts
 * `undetermined`, where the person allows an app that asks, and `denied` is a
 * person who refuses each time. An iPhone is always `granted`. `unsupported`
 * is an Android phone without Google Play services.
 *
 * `LynxSyncedStorage` reads it when it's created, and again when the app comes
 * back to the foreground, so set it before `render()`.
 *
 * @example
 * ```ts
 * setSyncedStoragePermission('denied');
 * await render(Settings);
 * await waitForUpdate();
 *
 * expect(screen.getByText('Only on this phone')).toBeInTheDocument();
 * ```
 */
export const setSyncedStoragePermission = (
  permission: FakeSyncedStoragePermission,
): void => {
  fakeModule('setSyncedStoragePermission').access = permission;
};

/**
 * Has every sync fail with `code` though the phone may sync, until it's
 * `undefined` again, as each test starts: `LynxSyncedStorage.syncError`, and
 * what `sync()` rejects with. The phone syncs right away, so an app that's
 * open hears of it. `full` is a person whose Google Drive has no room, and
 * {@link setSyncedStorageFull} is this app's own storage.
 *
 * @example
 * ```ts
 * setSyncedStoragePermission('granted');
 * await render(Settings);
 *
 * setSyncedStorageError('full');
 * await waitForUpdate();
 * expect(screen.getByText('Your Google Drive is full')).toBeInTheDocument();
 * ```
 */
export const setSyncedStorageError = (
  code: FakeSyncedStorageError | undefined,
): void => {
  const module = fakeModule('setSyncedStorageError');
  module.failure = code;
  syncNow(module);
};

/**
 * Has the app's synced storage hold all it can, so that
 * `LynxSyncedStorage.setItem()` rejects with `full` for a new key or a longer
 * value, until it's called with `false`. What's there stays, and can be
 * removed.
 *
 * @example
 * ```ts
 * await render(Notes);
 * setSyncedStorageFull();
 *
 * fireEvent.tap(screen.getByText('Save'));
 * await waitForUpdate();
 * expect(screen.getByText('No room for this note')).toBeInTheDocument();
 * ```
 */
export const setSyncedStorageFull = (isFull = true): void => {
  fakeModule('setSyncedStorageFull').isFull = isFull;
};
