// @vitest-environment jsdom
import '@angular/compiler';
import { effect, provideZonelessChangeDetection, signal } from '@angular/core';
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
import { bytesOf, readEntry } from './entries';
import { LynxSyncedStorage, SyncedStorageError } from './synced-storage';

type Done = (answer: Record<string, unknown>) => void;
type Change = {
  readonly key: string;
  readonly was?: string;
  readonly entry?: string;
};
type Listener = (news?: Record<string, unknown>) => void;

const active = signal(true);

/** Those who hear the phone's event, as the background thread's emitter has them. */
const listeners = new Set<Listener>();

const emitter = {
  addListener: vi.fn((_name: string, listener: Listener) => {
    listeners.add(listener);
  }),
  removeListener: vi.fn((_name: string, listener: Listener) => {
    listeners.delete(listener);
  }),
};

/**
 * Lets the calls to the background thread, and what follows them, settle.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const tell = async (news?: Record<string, unknown>) => {
  for (const listener of listeners) listener(news);
  await settle();
};

const entry = (changed: number, value?: unknown) =>
  JSON.stringify({ version: 1, changed, value });

/**
 * Stands in for the shells' module. The two have one contract, and differ in
 * what they say of a sync. What iOS's does with iCloud, and whose values it
 * gives, is in the native package's tests of SyncedValues.swift.
 */
class Phone {
  /** What the app may see. */
  readonly texts = new Map<string, string>();
  /** The keys in iCloud that aren't the app's, which count too. */
  marks: readonly string[] = [];
  /** What happens just before a write, such as another page's. */
  beforeWrite: () => void = () => {};
  writes: (readonly Change[])[] = [];
  permission = 'granted';
  syncAnswer: Record<string, unknown> = { synced: true };
  syncs = 0;

  get module() {
    return {
      permission: (done: Done) => done({ permission: this.permission }),
      requestPermission: (done: Done) => {
        this.permission = 'granted';
        done({ permission: 'granted' });
      },
      read: ({ keys }: { keys?: readonly string[] }, done: Done) => {
        const all = Array.from(this.texts, ([key, entry]) => ({ key, entry }));
        const taken = [...[...this.texts].flat(), ...this.marks];
        done({
          entries: all.filter(({ key }) => keys?.includes(key) ?? true),
          count: all.length + this.marks.length,
          bytes: taken.reduce((sum, text) => sum + bytesOf(text), 0),
        });
      },
      write: ({ changes }: { changes: readonly Change[] }, done: Done) => {
        const before = this.beforeWrite;
        this.beforeWrite = () => {};
        before();
        const written = changes.every(
          ({ key, was }) => this.texts.get(key) === was,
        );
        if (written) {
          this.writes.push(changes);
          for (const { key, entry } of changes) {
            if (entry === undefined) this.texts.delete(key);
            else this.texts.set(key, entry);
          }
        }
        done({ written });
      },
      sync: (done: Done) => {
        this.syncs++;
        done(this.syncAnswer);
      },
    };
  }
}

const stubPhone = (methods: Record<string, unknown> = {}) => {
  const phone = new Phone();
  vi.stubGlobal('NativeModules', {
    AngularLynxSyncedStorage: { ...phone.module, ...methods },
  });
  return phone;
};

/**
 * A new service, as an app that starts has it.
 */
const createStorage = async () => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxAppState, useValue: { active } },
    ],
  });
  const storage = TestBed.inject(LynxSyncedStorage);
  const changed: (readonly string[])[] = [];
  storage.changes.subscribe((keys) => changed.push(keys));
  TestBed.tick();
  await settle();
  return { storage, changed };
};

const rejection = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(SyncedStorageError);
  return error as SyncedStorageError;
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

beforeEach(() => {
  vi.stubGlobal('lynx', { getJSModule: () => emitter });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  TestBed.resetTestingModule();
  active.set(true);
  listeners.clear();
});

describe('LynxSyncedStorage', () => {
  it('keeps JSON values until they are removed', async () => {
    stubPhone();
    const { storage } = await createStorage();
    for (const value of [{ a: [1, 'é'] }, 'text', 0, false, null]) {
      await storage.setItem('key', value);
      expect(await storage.getItem('key')).toEqual(value);
    }
    expect(await storage.getItem('other')).toBeNull();
    await storage.removeItem('key');
    expect(await storage.getItem('key')).toBeNull();
  });

  it('leaves a mark of a removed key for the other phones, and none for one that was never there', async () => {
    const phone = stubPhone();
    const { storage } = await createStorage();
    await storage.removeItem('units');
    expect(phone.writes).toEqual([]);

    await storage.setItem('units', 'metric');
    await storage.removeItem('units');
    const mark = readEntry(phone.texts.get('units') as string);
    expect(mark).toBeDefined();
    expect(mark).not.toHaveProperty('value');
    phone.writes = [];
    await storage.removeItem('units');
    expect(phone.writes).toEqual([]);
  });

  it('saves a change after the one it replaces, whatever the clock says', async () => {
    const phone = stubPhone();
    const { storage } = await createStorage();
    phone.texts.set('units', entry(9_000_000_000_000, 'metric'));
    await storage.setItem('units', 'imperial');
    expect(readEntry(phone.texts.get('units') as string)).toMatchObject({
      changed: 9_000_000_000_001,
      value: 'imperial',
    });
  });

  it('runs the calls in the order they were made', async () => {
    stubPhone();
    const { storage } = await createStorage();
    const value = { count: 1 };
    void storage.setItem('value', value);
    // The value is the one at the call.
    value.count = 2;
    void storage.setItem('last', 'first');
    void storage.setItem('last', 'second');
    expect(await storage.getItem('last')).toBe('second');
    expect(await storage.getItem('value')).toEqual({ count: 1 });
  });

  it('goes on after a call that failed', async () => {
    const phone = stubPhone();
    const { storage } = await createStorage();
    phone.texts.set('newer', JSON.stringify({ version: 2 }));
    const failed = rejection(storage.getItem('newer'));
    await storage.setItem('units', 'metric');
    expect(await storage.getItem('units')).toBe('metric');
    await failed;
  });

  it('writes over nothing that another page saved meanwhile', async () => {
    const phone = stubPhone();
    const { storage } = await createStorage();
    phone.beforeWrite = () => {
      phone.texts.set('count', entry(9_000_000_000_000, 5));
    };
    await storage.setItem('count', 6);
    // It read the other page's, and is the later of the two.
    expect(readEntry(phone.texts.get('count') as string)).toMatchObject({
      changed: 9_000_000_000_001,
      value: 6,
    });
  });

  it('gives up on a value that never stops changing', async () => {
    let writes = 0;
    stubPhone({
      write: (_: unknown, done: Done) => {
        writes++;
        done({ written: false });
      },
    });
    const { storage } = await createStorage();
    expect(await rejection(storage.setItem('a', 1))).toMatchObject({
      code: 'failed',
      message: 'The value kept changing while it was saved.',
    });
    expect(writes).toBe(20);
  });

  it.each([
    ['a newer version of the app', JSON.stringify({ version: 2, data: 'x' })],
    ['other code of the app', ''],
  ])('leaves what %s saved alone', async (_, text) => {
    const phone = stubPhone();
    const { storage } = await createStorage();
    phone.texts.set('theirs', text);
    await storage.setItem('ours', 1);

    for (const call of [
      () => storage.getItem('theirs'),
      () => storage.setItem('theirs', 1),
      () => storage.removeItem('theirs'),
    ]) {
      const error = await rejection(call());
      expect(error.code).toBe('unreadable');
      expect(error.message).toContain('"theirs"');
    }
    // The rest goes, and the app hears that something stayed.
    expect((await rejection(storage.clear())).code).toBe('unreadable');
    expect(phone.texts.get('theirs')).toBe(text);
    expect(await storage.getItem('ours')).toBeNull();
  });

  it('clears every value, for the other phones too', async () => {
    const phone = stubPhone();
    const { storage } = await createStorage();
    await storage.clear();
    expect(phone.writes).toEqual([]);
    await storage.setItem('a', 1);
    await storage.setItem('b', 2);
    await storage.removeItem('b');
    phone.writes = [];
    await storage.clear();

    expect(phone.writes).toHaveLength(1);
    expect(phone.writes[0]).toHaveLength(1);
    expect(await storage.getItem('a')).toBeNull();
    expect([...phone.texts.keys()]).toEqual(['a', 'b']);
  });

  it('takes the keys iCloud takes, on both', async () => {
    const phone = stubPhone();
    const { storage } = await createStorage();
    await storage.setItem('k'.repeat(64), 1);
    phone.writes = [];
    for (const key of [
      '',
      'k'.repeat(65),
      'é'.repeat(33),
      // What each iPhone's own key in iCloud starts with.
      'angular-lynx-phone:mine',
    ]) {
      for (const call of [
        () => storage.getItem(key),
        () => storage.setItem(key, 1),
        () => storage.removeItem(key),
      ]) {
        await expect(call()).rejects.toThrow(RangeError);
      }
    }
    await expect(storage.setItem('key', undefined)).rejects.toThrow(TypeError);
    expect(phone.writes).toEqual([]);
  });

  it('keeps the value there was when a new one has no room', async () => {
    stubPhone();
    const { storage } = await createStorage();
    await storage.setItem('big', 'x'.repeat(999_000));
    await storage.setItem('small', 'old');

    expect(
      (await rejection(storage.setItem('small', 'x'.repeat(2000)))).code,
    ).toBe('full');
    expect(
      (await rejection(storage.setItem('more', 'x'.repeat(2000)))).code,
    ).toBe('full');
    expect(await storage.getItem('small')).toBe('old');
    // What takes no more room always has some.
    await storage.setItem('small', 'new');
    await storage.setItem('big', 'x');
    await storage.setItem('more', 'x'.repeat(2000));
    expect(await storage.getItem('small')).toBe('new');
  });

  it('lets an app that has more than there is room for remove something', async () => {
    const phone = stubPhone();
    const { storage } = await createStorage();
    // Two phones that were both offline can save it together.
    phone.texts.set('a', entry(1, 'x'.repeat(600_000)));
    phone.texts.set('b', entry(1, 'x'.repeat(600_000)));
    await storage.setItem('a', 'x'.repeat(500_000));
    await storage.removeItem('b');
    expect(await storage.getItem('b')).toBeNull();
  });

  it('holds 1,024 keys, and forgets the ones removed long ago when it needs the room', async () => {
    const phone = stubPhone();
    const { storage } = await createStorage();
    for (let i = 0; i < 1022; i++) phone.texts.set(`${i}`, entry(1, i));
    phone.texts.set('gone', entry(Date.now() - 1000));
    phone.texts.set('newer', JSON.stringify({ version: 2 }));
    expect((await rejection(storage.setItem('one more', 1))).code).toBe('full');

    phone.texts.set('gone', entry(Date.UTC(2020, 0, 1)));
    await storage.setItem('one more', 1);
    expect(phone.texts.has('gone')).toBe(false);
    expect(phone.texts.has('newer')).toBe(true);
    expect(phone.texts.size).toBe(1024);
    expect((await rejection(storage.setItem('another', 1))).code).toBe('full');
    expect((await rejection(storage.setItem('another', 1))).message).toContain(
      '1024 keys',
    );
  });

  it('asks the person only when the app does', async () => {
    const phone = stubPhone();
    phone.permission = 'undetermined';
    const { storage } = await createStorage();
    await storage.setItem('units', 'metric');
    await storage.getItem('units');
    await storage.sync();
    expect(storage.permission()).toBe('undetermined');
    expect(await storage.requestPermission()).toBe('granted');
    expect(storage.permission()).toBe('granted');
  });

  it('syncs as the app starts and each time the person comes back', async () => {
    const phone = stubPhone();
    await createStorage();
    expect(phone.syncs).toBe(1);
    active.set(false);
    TestBed.tick();
    await settle();
    expect(phone.syncs).toBe(1);
    active.set(true);
    TestBed.tick();
    await settle();
    expect(phone.syncs).toBe(2);
    expect(emitter.addListener).toHaveBeenCalledTimes(1);
  });

  it('emits the keys another phone changed, once it has the values', async () => {
    const phone = stubPhone();
    const { storage, changed } = await createStorage();
    phone.texts.set('units', entry(5, 'metric'));
    phone.texts.set('gone', entry(5));
    await tell({ keys: ['units', 'gone', 7] });
    expect(changed).toEqual([['units', 'gone']]);
    expect(await storage.getItem('units')).toBe('metric');

    await tell({ keys: [] });
    await tell({});
    await tell();
    expect(changed).toHaveLength(1);
  });

  it('listens before it syncs, to hear how that goes', async () => {
    const phone = stubPhone();
    let heard: () => void = () => {};
    emitter.addListener.mockImplementationOnce(
      () => new Promise<void>((resolve) => (heard = resolve)),
    );
    await createStorage();
    expect(phone.syncs).toBe(0);
    heard();
    await settle();
    expect(phone.syncs).toBe(1);
  });

  it('completes the changes and lets go of the listener with the app', async () => {
    stubPhone();
    const { storage } = await createStorage();
    const complete = vi.fn();
    storage.changes.subscribe({ complete });
    const [listener] = listeners;
    TestBed.resetTestingModule();
    await settle();
    expect(complete).toHaveBeenCalledOnce();
    expect(listeners.size).toBe(0);
    // One that was on its way.
    listener!({ error: 'network' });
    expect(storage.syncError()).toBeNull();
  });

  it('goes without a word when the background thread went first', async () => {
    stubPhone();
    /**
     * Not a mock, which would handle the rejection itself.
     */
    const removeListener = () => Promise.reject(new Error('no thread'));
    vi.stubGlobal('lynx', {
      getJSModule: () => ({ ...emitter, removeListener }),
    });
    await createStorage();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    TestBed.resetTestingModule();
    await settle();
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});

describe('LynxSyncedStorage on iOS', () => {
  it.each([true, false])(
    "doesn't know whether iCloud has the values, sent or not",
    async (sends) => {
      const phone = stubPhone();
      phone.syncAnswer = { sends };
      const { storage } = await createStorage();
      expect(await storage.sync()).toBe('unknown');
    },
  );

  it("counts the keys in iCloud that aren't the app's", async () => {
    const phone = stubPhone();
    const { storage } = await createStorage();
    phone.marks = ['angular-lynx-phone:one', 'angular-lynx-phone:two'];
    for (let i = 0; i < 1021; i++) phone.texts.set(`${i}`, entry(1, i));
    await storage.setItem('last', 1);
    expect((await rejection(storage.setItem('one more', 1))).code).toBe('full');
  });
});

describe('LynxSyncedStorage on Android', () => {
  it('says when Google Drive and the phone have the same', async () => {
    stubPhone();
    const { storage } = await createStorage();
    expect(await storage.sync()).toBe('synced');
  });

  it.each([
    'permission-denied',
    'network',
    'rate-limited',
    'full',
    'unreadable',
    'unavailable',
  ])('rejects a sync with %s', async (code) => {
    const phone = stubPhone();
    const { storage } = await createStorage();
    phone.syncAnswer = { error: code, message: 'Said by the shell' };
    expect(await rejection(storage.sync())).toMatchObject({
      code,
      message: 'Said by the shell',
      name: 'SyncedStorageError',
    });
  });

  it('has a message of its own for an error without one, and a code for one it does not know', async () => {
    const phone = stubPhone();
    const { storage } = await createStorage();
    phone.syncAnswer = { error: 'toString' };
    expect(await rejection(storage.sync())).toMatchObject({
      code: 'failed',
      message: "The synced storage didn't work.",
    });
  });

  it('says why the last sync failed until one goes well', async () => {
    stubPhone();
    const { storage } = await createStorage();
    expect(storage.syncError()).toBeNull();
    for (const [error, said] of [
      ['network', 'network'],
      ['full', 'full'],
      ['', null],
      ['odd', 'failed'],
      // The permission says those.
      ['permission-denied', null],
      ['network', 'network'],
      ['unavailable', null],
    ] as const) {
      await tell({ error });
      expect(storage.syncError()).toBe(said);
    }
    await tell({ error: 'network' });
    await tell({ keys: ['units'] });
    expect(storage.syncError()).toBe('network');
  });

  it.each(['undetermined', 'denied'])(
    'keeps a failed sync from an app whose permission is %s, unless it asked for the sync',
    async (permission) => {
      const phone = stubPhone();
      phone.permission = permission;
      const { storage } = await createStorage();
      for (const error of ['network', 'failed']) {
        await tell({ error });
        expect(storage.syncError()).toBeNull();
        phone.syncAnswer = { error };
        expect((await rejection(storage.sync())).code).toBe(error);
      }
    },
  );

  it('says why a sync failed before the permission was read', async () => {
    let answer: Done = () => {};
    stubPhone({ permission: (done: Done) => (answer = done) });
    const { storage } = await createStorage();
    await tell({ error: 'network' });
    expect(storage.syncError()).toBeNull();
    answer({ permission: 'granted' });
    await settle();
    expect(storage.syncError()).toBe('network');
  });

  it('forgets why a sync failed before the person allowed it', async () => {
    const phone = stubPhone();
    phone.permission = 'undetermined';
    const { storage } = await createStorage();
    await tell({ error: 'network' });
    expect(await storage.requestPermission()).toBe('granted');
    expect(storage.syncError()).toBeNull();

    await tell({ error: 'full' });
    expect(storage.syncError()).toBe('full');
    // Allowed already, so it's about this person's values.
    expect(await storage.requestPermission()).toBe('granted');
    expect(storage.syncError()).toBe('full');
  });

  it('asks once from an effect, whatever the person answers', async () => {
    const requestPermission = vi.fn((done: Done) =>
      done({ permission: 'denied' }),
    );
    const phone = stubPhone({ requestPermission });
    phone.permission = 'undetermined';
    const { storage } = await createStorage();
    TestBed.runInInjectionContext(() =>
      effect(() => void storage.requestPermission()),
    );
    TestBed.tick();
    await settle();
    TestBed.tick();
    await settle();
    expect(storage.permission()).toBe('denied');
    expect(requestPermission).toHaveBeenCalledOnce();
  });

  it("starts though the first sync can't", async () => {
    const phone = stubPhone();
    phone.syncAnswer = { error: 'permission-denied' };
    phone.permission = 'undetermined';
    const { storage } = await createStorage();
    await storage.setItem('units', 'metric');
    expect(await storage.getItem('units')).toBe('metric');
  });

  it('passes on why the person could not be asked', async () => {
    stubPhone({
      requestPermission: (done: Done) =>
        done({ error: 'network', message: 'Offline' }),
    });
    const { storage } = await createStorage();
    expect(await rejection(storage.requestPermission())).toMatchObject({
      code: 'network',
      message: 'Offline',
    });
  });
});

describe('LynxSyncedStorage without the module', () => {
  it('rejects every call rather than keep a value nowhere', async () => {
    vi.stubGlobal('NativeModules', undefined);
    const { storage } = await createStorage();
    for (const call of [
      () => storage.getItem('a'),
      () => storage.setItem('a', 1),
      () => storage.removeItem('a'),
      () => storage.clear(),
      () => storage.sync(),
    ]) {
      const error = await rejection(call());
      expect(error.code).toBe('unavailable');
      expect(error.message).toContain('`syncedStorage`');
    }
    expect(await storage.requestPermission()).toBe('unsupported');
    expect(storage.permission()).toBe('unsupported');
  });

  it('does without the global events of a host that has none', async () => {
    vi.stubGlobal('lynx', undefined);
    const phone = stubPhone();
    const { storage } = await createStorage();
    expect(phone.syncs).toBe(1);
    await storage.setItem('a', 1);
    expect(await storage.getItem('a')).toBe(1);
  });

  it('takes a module that answers nothing for an empty one', async () => {
    const nothing = (_: unknown, done: Done) => done(undefined as never);
    stubPhone({
      read: nothing,
      write: (_: unknown, done: Done) => done({ written: true }),
    });
    const { storage } = await createStorage();
    expect(await storage.getItem('a')).toBeNull();
    await storage.setItem('a', 1);
  });
});

describe('LynxSyncedStorage in the web preview', () => {
  beforeEach(() => {
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    localStorage.clear();
  });

  it("keeps the values in the page's localStorage, beside the page's own", async () => {
    const phone = stubPhone();
    localStorage.setItem('page', 'own');
    const { storage } = await createStorage();
    await storage.setItem('units', 'metric');
    await storage.setItem('theme', 'dark');
    expect(await storage.getItem('units')).toBe('metric');
    expect(localStorage.getItem('angular-lynx-synced:units')).toContain(
      '"metric"',
    );
    await storage.clear();
    expect(await storage.getItem('theme')).toBeNull();
    expect(localStorage.getItem('page')).toBe('own');
    expect(phone.writes).toEqual([]);
    expect(phone.syncs).toBe(0);
  });

  it('has nothing to sync with', async () => {
    stubPhone();
    const { storage } = await createStorage();
    expect(storage.permission()).toBe('unsupported');
    expect((await rejection(storage.sync())).code).toBe('unavailable');
  });

  it('has the same limits', async () => {
    const { storage } = await createStorage();
    for (let i = 0; i < 1023; i++) {
      localStorage.setItem(`angular-lynx-synced:${i}`, entry(1, i));
    }
    localStorage.setItem('angular-lynx-synced:gone', entry(1));
    await storage.setItem('one more', 1);
    expect(localStorage.getItem('angular-lynx-synced:gone')).toBeNull();
    expect((await rejection(storage.setItem('another', 1))).code).toBe('full');
  });

  it("says so when the browser's own storage is full", async () => {
    const { storage } = await createStorage();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    expect(await rejection(storage.setItem('a', 1))).toMatchObject({
      code: 'full',
      message: "The browser has no more room for this page's storage.",
    });
  });

  it('writes over nothing that another tab saved meanwhile', async () => {
    const { storage } = await createStorage();
    const getItem = Storage.prototype.getItem;
    let reads = 0;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (
      this: Storage,
      key,
    ) {
      // Between the read and the write.
      if (key.endsWith('count') && ++reads === 1) {
        localStorage.setItem(key, entry(9_000_000_000_000, 5));
      }
      return getItem.call(this, key);
    });
    await storage.setItem('count', 6);
    vi.restoreAllMocks();
    expect(
      readEntry(localStorage.getItem('angular-lynx-synced:count') as string),
    ).toMatchObject({ changed: 9_000_000_000_001, value: 6 });
  });
});
