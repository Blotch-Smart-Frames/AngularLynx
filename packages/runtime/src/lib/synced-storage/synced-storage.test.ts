// @vitest-environment jsdom
import '@angular/compiler';
import { provideZonelessChangeDetection, signal } from '@angular/core';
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
import { bytesOf, type Copies, readEntry } from './entries';
import { LynxSyncedStorage, SyncedStorageError } from './synced-storage';

type Done = (answer: Record<string, unknown>) => void;
type Change = Copies & { readonly key: string; readonly entry?: string };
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
 * Stands in for the shell's module: Android's, which has one text under each
 * key, or iOS's, which has what's in iCloud's store and what the phone wrote
 * last beside it.
 */
class Phone {
  readonly synced = new Map<string, string>();
  readonly kept = new Map<string, string>();
  readonly #isIos: boolean;
  /** What happens just before a write, such as another page's. */
  beforeWrite: () => void = () => {};
  writes: (readonly Change[])[] = [];
  permission = 'granted';
  syncAnswer: Record<string, unknown> = { synced: true };
  syncs = 0;

  constructor(platform: 'ios' | 'android') {
    this.#isIos = platform === 'ios';
  }

  get module() {
    return {
      permission: (done: Done) => done({ permission: this.permission }),
      requestPermission: (done: Done) => {
        this.permission = 'granted';
        done({ permission: 'granted' });
      },
      read: ({ keys }: { keys?: readonly string[] }, done: Done) => {
        const all = [...new Set([...this.synced.keys(), ...this.kept.keys()])];
        const size = (key: string) =>
          bytesOf(key) +
          Math.max(
            bytesOf(this.synced.get(key) ?? ''),
            bytesOf(this.kept.get(key) ?? ''),
          );
        done({
          entries: all
            .filter((key) => keys?.includes(key) ?? true)
            .map((key) => ({
              key,
              synced: this.synced.get(key),
              kept: this.kept.get(key),
            })),
          count: all.length,
          bytes: all.reduce((sum, key) => sum + size(key), 0),
        });
      },
      write: ({ changes }: { changes: readonly Change[] }, done: Done) => {
        const before = this.beforeWrite;
        this.beforeWrite = () => {};
        before();
        const isStale = changes.some(
          ({ key, synced, kept }) =>
            this.synced.get(key) !== synced || this.kept.get(key) !== kept,
        );
        if (!isStale) {
          this.writes.push(changes);
          for (const { key, entry } of changes) {
            const copies = this.#isIos
              ? [this.synced, this.kept]
              : [this.synced];
            for (const copy of copies) {
              if (entry === undefined) copy.delete(key);
              else copy.set(key, entry);
            }
          }
        }
        done({ written: !isStale });
      },
      sync: (done: Done) => {
        this.syncs++;
        done(
          this.#isIos
            ? {
                differing: [...this.kept.keys()].filter(
                  (key) => this.kept.get(key) !== this.synced.get(key),
                ),
              }
            : this.syncAnswer,
        );
      },
    };
  }
}

const stubPhone = (
  platform: 'ios' | 'android',
  methods: Record<string, unknown> = {},
) => {
  const phone = new Phone(platform);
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

describe.each(['ios', 'android'] as const)(
  'LynxSyncedStorage on %s',
  (platform) => {
    it('keeps JSON values until they are removed', async () => {
      stubPhone(platform);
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
      const phone = stubPhone(platform);
      const { storage } = await createStorage();
      await storage.removeItem('units');
      expect(phone.writes).toEqual([]);

      await storage.setItem('units', 'metric');
      await storage.removeItem('units');
      const mark = readEntry(phone.synced.get('units') as string);
      expect(mark).toBeDefined();
      expect(mark).not.toHaveProperty('value');
      phone.writes = [];
      await storage.removeItem('units');
      expect(phone.writes).toEqual([]);
    });

    it('saves a change after the one it replaces, whatever the clock says', async () => {
      const phone = stubPhone(platform);
      const { storage } = await createStorage();
      phone.synced.set('units', entry(9_000_000_000_000, 'metric'));
      await storage.setItem('units', 'imperial');
      expect(readEntry(phone.synced.get('units') as string)).toMatchObject({
        changed: 9_000_000_000_001,
        value: 'imperial',
      });
    });

    it('runs the calls in the order they were made', async () => {
      stubPhone(platform);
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
      const phone = stubPhone(platform);
      const { storage } = await createStorage();
      phone.synced.set('newer', JSON.stringify({ version: 2 }));
      const failed = rejection(storage.getItem('newer'));
      await storage.setItem('units', 'metric');
      expect(await storage.getItem('units')).toBe('metric');
      await failed;
    });

    it('writes over nothing that another page saved meanwhile', async () => {
      const phone = stubPhone(platform);
      const { storage } = await createStorage();
      phone.beforeWrite = () => {
        phone.synced.set('count', entry(9_000_000_000_000, 5));
      };
      await storage.setItem('count', 6);
      // It read the other page's, and is the later of the two.
      expect(readEntry(phone.synced.get('count') as string)).toMatchObject({
        changed: 9_000_000_000_001,
        value: 6,
      });
    });

    it('gives up on a value that never stops changing', async () => {
      let writes = 0;
      stubPhone(platform, {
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
      const phone = stubPhone(platform);
      const { storage } = await createStorage();
      phone.synced.set('theirs', text);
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
      expect(phone.synced.get('theirs')).toBe(text);
      expect(await storage.getItem('ours')).toBeNull();
    });

    it('clears every value, for the other phones too', async () => {
      const phone = stubPhone(platform);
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
      expect([...phone.synced.keys()]).toEqual(['a', 'b']);
    });

    it('takes the keys iCloud takes, on both', async () => {
      const phone = stubPhone(platform);
      const { storage } = await createStorage();
      await storage.setItem('k'.repeat(64), 1);
      phone.writes = [];
      for (const key of ['', 'k'.repeat(65), 'é'.repeat(33)]) {
        for (const call of [
          () => storage.getItem(key),
          () => storage.setItem(key, 1),
          () => storage.removeItem(key),
        ]) {
          await expect(call()).rejects.toThrow(RangeError);
        }
      }
      await expect(storage.setItem('key', undefined)).rejects.toThrow(
        TypeError,
      );
      expect(phone.writes).toEqual([]);
    });

    it('keeps the value there was when a new one has no room', async () => {
      stubPhone(platform);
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
      const phone = stubPhone(platform);
      const { storage } = await createStorage();
      // Two phones that were both offline can save it together.
      phone.synced.set('a', entry(1, 'x'.repeat(600_000)));
      phone.synced.set('b', entry(1, 'x'.repeat(600_000)));
      await storage.setItem('a', 'x'.repeat(500_000));
      await storage.removeItem('b');
      expect(await storage.getItem('b')).toBeNull();
    });

    it('holds 1,024 keys, and forgets the ones removed long ago when it needs the room', async () => {
      const phone = stubPhone(platform);
      const { storage } = await createStorage();
      for (let i = 0; i < 1022; i++) phone.synced.set(`${i}`, entry(1, i));
      phone.synced.set('gone', entry(Date.now() - 1000));
      phone.synced.set('newer', JSON.stringify({ version: 2 }));
      expect((await rejection(storage.setItem('one more', 1))).code).toBe(
        'full',
      );

      phone.synced.set('gone', entry(Date.UTC(2020, 0, 1)));
      await storage.setItem('one more', 1);
      expect(phone.synced.has('gone')).toBe(false);
      expect(phone.synced.has('newer')).toBe(true);
      expect(phone.synced.size).toBe(1024);
      expect((await rejection(storage.setItem('another', 1))).code).toBe(
        'full',
      );
      expect(
        (await rejection(storage.setItem('another', 1))).message,
      ).toContain('1024 keys');
    });

    it('asks the person only when the app does', async () => {
      const phone = stubPhone(platform);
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
      const phone = stubPhone(platform);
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
      const phone = stubPhone(platform);
      const { storage, changed } = await createStorage();
      phone.synced.set('units', entry(5, 'metric'));
      phone.synced.set('gone', entry(5));
      await tell({ keys: ['units', 'gone', 7] });
      expect(changed).toEqual([['units', 'gone']]);
      expect(await storage.getItem('units')).toBe('metric');

      await tell({ keys: [] });
      await tell({});
      await tell();
      expect(changed).toHaveLength(1);
    });

    it('completes the changes and lets go of the listener with the app', async () => {
      const phone = stubPhone(platform);
      const { storage } = await createStorage();
      const complete = vi.fn();
      storage.changes.subscribe({ complete });
      const [listener] = listeners;
      TestBed.resetTestingModule();
      await settle();
      expect(complete).toHaveBeenCalledOnce();
      expect(listeners.size).toBe(0);
      // One that was on its way.
      phone.writes = [];
      listener?.({ keys: ['units'] });
      await settle();
      expect(phone.writes).toEqual([]);
    });
  },
);

describe('LynxSyncedStorage on iOS', () => {
  it("doesn't know whether iCloud has the values", async () => {
    stubPhone('ios');
    const { storage } = await createStorage();
    expect(await storage.sync()).toBe('unknown');
  });

  it("puts this phone's newer change back when iCloud drops it, and says nothing to the app", async () => {
    const phone = stubPhone('ios');
    const { storage, changed } = await createStorage();
    await storage.setItem('units', 'imperial');
    const ours = phone.synced.get('units');
    phone.synced.set('units', entry(1, 'metric'));
    phone.synced.set('theme', entry(1, 'dark'));
    await tell({ keys: ['units', 'theme'] });

    expect(phone.synced.get('units')).toBe(ours);
    expect(await storage.getItem('units')).toBe('imperial');
    expect(changed).toEqual([['theme']]);
  });

  it('puts it back as the app starts too', async () => {
    const phone = stubPhone('ios');
    phone.synced.set('units', entry(1, 'metric'));
    phone.kept.set('units', entry(2, 'imperial'));
    phone.kept.set('lost', entry(2, 'still here'));
    const { storage } = await createStorage();
    expect(phone.synced.get('units')).toBe(entry(2, 'imperial'));
    expect(phone.synced.get('lost')).toBe(entry(2, 'still here'));
    expect(await storage.getItem('lost')).toBe('still here');
  });

  it("takes in another phone's newer change", async () => {
    const phone = stubPhone('ios');
    const { storage, changed } = await createStorage();
    await storage.setItem('units', 'imperial');
    const theirs = entry(9_000_000_000_000, 'metric');
    phone.synced.set('units', theirs);
    await tell({ keys: ['units'] });
    expect(changed).toEqual([['units']]);
    expect(phone.kept.get('units')).toBe(theirs);
    phone.writes = [];
    await storage.sync();
    expect(phone.writes).toEqual([]);
  });

  it('reads the newer of the two before they agree', async () => {
    const phone = stubPhone('ios');
    const { storage } = await createStorage();
    phone.synced.set('units', entry(1, 'metric'));
    phone.kept.set('units', entry(2, 'imperial'));
    expect(await storage.getItem('units')).toBe('imperial');
  });

  it("leaves what a newer version of the app put in iCloud, and this phone's own", async () => {
    const phone = stubPhone('ios');
    const { storage, changed } = await createStorage();
    await storage.setItem('units', 'imperial');
    const ours = phone.kept.get('units');
    const newer = JSON.stringify({ version: 2 });
    phone.synced.set('units', newer);
    await tell({ keys: ['units'] });
    expect(phone.synced.get('units')).toBe(newer);
    expect(phone.kept.get('units')).toBe(ours);
    expect(changed).toEqual([['units']]);
    expect((await rejection(storage.getItem('units'))).code).toBe('unreadable');
  });

  it('settles with what another page wrote meanwhile', async () => {
    const phone = stubPhone('ios');
    const { changed } = await createStorage();
    phone.synced.set('units', entry(1, 'metric'));
    phone.kept.set('units', entry(2, 'imperial'));
    const other = entry(3, 'theirs');
    phone.beforeWrite = () => {
      phone.synced.set('units', other);
    };
    await tell({ keys: ['units'] });
    expect(phone.synced.get('units')).toBe(other);
    expect(changed).toEqual([['units']]);
  });

  it('emits the keys though the phone cannot settle them', async () => {
    stubPhone('ios', {
      read: (_: unknown, done: Done) => done({ error: 'failed' }),
    });
    const { changed } = await createStorage();
    await tell({ keys: ['units'] });
    expect(changed).toEqual([['units']]);
  });
});

describe('LynxSyncedStorage on Android', () => {
  it('says when Google Drive and the phone have the same', async () => {
    stubPhone('android');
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
    const phone = stubPhone('android');
    const { storage } = await createStorage();
    phone.syncAnswer = { error: code, message: 'Said by the shell' };
    expect(await rejection(storage.sync())).toMatchObject({
      code,
      message: 'Said by the shell',
      name: 'SyncedStorageError',
    });
  });

  it('has a message of its own for an error without one, and a code for one it does not know', async () => {
    const phone = stubPhone('android');
    const { storage } = await createStorage();
    phone.syncAnswer = { error: 'toString' };
    expect(await rejection(storage.sync())).toMatchObject({
      code: 'failed',
      message: "The synced storage didn't work.",
    });
  });

  it('says why the last sync failed until one goes well', async () => {
    stubPhone('android');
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

  it("starts though the first sync can't", async () => {
    const phone = stubPhone('android');
    phone.syncAnswer = { error: 'permission-denied' };
    phone.permission = 'undetermined';
    const { storage } = await createStorage();
    await storage.setItem('units', 'metric');
    expect(await storage.getItem('units')).toBe('metric');
  });

  it('passes on why the person could not be asked', async () => {
    stubPhone('android', {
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
    const phone = stubPhone('android');
    const { storage } = await createStorage();
    expect(phone.syncs).toBe(1);
    await storage.setItem('a', 1);
    expect(await storage.getItem('a')).toBe(1);
  });

  it('takes a module that answers nothing for an empty one', async () => {
    const nothing = (_: unknown, done: Done) => done(undefined as never);
    stubPhone('android', {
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
    const phone = stubPhone('android');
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
    stubPhone('android');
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
