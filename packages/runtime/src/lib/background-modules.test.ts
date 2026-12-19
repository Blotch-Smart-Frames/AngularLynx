import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as BackgroundModules from './background-modules';

/**
 * A fresh copy of the module, so each test starts with no modules loaded.
 */
const load = async (lynx?: unknown): Promise<typeof BackgroundModules> => {
  vi.resetModules();
  vi.stubGlobal('lynx', lynx);
  return import('./background-modules');
};

/**
 * Lets every `import()` the entry started settle.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('ɵloadBackgroundModules', () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
    vi.unstubAllGlobals();
  });

  // Issue #1169: with static imports, a module whose top-level code threw on
  // the background thread stopped every module after it from loading.
  it('loads every module in order, past one that throws, and logs its path and the cause', async () => {
    const reportError = vi.fn();
    const { ɵloadBackgroundModules } = await load({ reportError });
    const ran: string[] = [];
    const cause = new TypeError('__CreateView is not a function');

    ɵloadBackgroundModules([
      ['aaaaaaaaaa', 'src/app/a.ts', async () => ran.push('a')],
      [
        'bbbbbbbbbb',
        'src/app/b.ts',
        async () => {
          ran.push('b');
          throw cause;
        },
      ],
      ['cccccccccc', 'src/app/c.ts', async () => ran.push('c')],
    ]);
    await settle();

    expect(ran).toEqual(['a', 'b', 'c']);
    expect(consoleError).toHaveBeenCalledTimes(1);
    const [message, logged] = consoleError.mock.calls[0]!;
    expect(message).toContain(
      '[angular-lynx] src/app/b.ts failed to load on the background thread',
    );
    expect(message).toContain('backgroundFn()');
    expect(message).toContain('main-thread-only APIs');
    expect(message).toContain(
      'Cause: TypeError: __CreateView is not a function',
    );
    expect(logged).toBe(cause);
    expect(reportError).toHaveBeenCalledTimes(1);
    const reported = reportError.mock.calls[0]![0] as Error;
    expect(reported.message).toBe(message);
    expect(reported.cause).toBe(cause);
  });

  it('logs the failure where Lynx has no reportError, or there is no lynx', async () => {
    for (const lynx of [undefined, {}]) {
      consoleError.mockClear();
      const { ɵloadBackgroundModules } = await load(lynx);

      ɵloadBackgroundModules([
        ['aaaaaaaaaa', 'src/app/a.ts', () => Promise.reject('not an error')],
      ]);
      await settle();

      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('Cause: not an error'),
        'not an error',
      );
    }
  });
});

describe('describeBackgroundModuleOf', () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
    vi.unstubAllGlobals();
  });

  it('names the file that failed to load, and why', async () => {
    const { ɵloadBackgroundModules, describeBackgroundModuleOf } = await load();
    ɵloadBackgroundModules([
      [
        'bbbbbbbbbb',
        'src/app/b.ts',
        () => Promise.reject(new ReferenceError('__CreateView is not defined')),
      ],
    ]);
    await settle();

    expect(describeBackgroundModuleOf('bbbbbbbbbb:1')).toBe(
      " It's defined in src/app/b.ts, which failed to load on the background " +
        'thread (ReferenceError: __CreateView is not defined): see the error ' +
        'logged when the app started.',
    );
  });

  it('names the file of a module that loaded', async () => {
    const { ɵloadBackgroundModules, describeBackgroundModuleOf } = await load();
    ɵloadBackgroundModules([
      ['aaaaaaaaaa', 'src/app/a.ts', () => Promise.resolve()],
    ]);
    await settle();

    expect(describeBackgroundModuleOf('aaaaaaaaaa:0')).toBe(
      " It's defined in src/app/a.ts.",
    );
  });

  // A hot update runs the entry again, which may load the module this time.
  it('describes the latest load of a module', async () => {
    const { ɵloadBackgroundModules, describeBackgroundModuleOf } = await load();
    ɵloadBackgroundModules([
      ['aaaaaaaaaa', 'src/app/a.ts', () => Promise.reject(new Error('boom'))],
    ]);
    await settle();
    ɵloadBackgroundModules([
      ['aaaaaaaaaa', 'src/app/a.ts', () => Promise.resolve()],
    ]);
    await settle();

    expect(describeBackgroundModuleOf('aaaaaaaaaa:0')).toBe(
      " It's defined in src/app/a.ts.",
    );
  });

  it("says nothing of an ID whose module the entry didn't load, or that has no key", async () => {
    const { describeBackgroundModuleOf } = await load();

    expect(describeBackgroundModuleOf('dddddddddd:0')).toBe('');
    expect(describeBackgroundModuleOf('__angular_bg_0')).toBe('');
  });
});

describe('afterBackgroundModulesLoad', () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
    vi.unstubAllGlobals();
  });

  /**
   * A load that settles when the test says.
   */
  const deferred = () => {
    let settle!: (failure?: Error) => void;
    const promise = new Promise<void>((resolve, reject) => {
      settle = (failure) => (failure ? reject(failure) : resolve());
    });
    return { load: () => promise, settle };
  };

  it('runs at once when no module is loading', async () => {
    const { afterBackgroundModulesLoad } = await load();

    expect(afterBackgroundModulesLoad(() => 'ran')).toBe('ran');
  });

  // The web preview handed the background thread an app constructor's
  // runOnBackground() before the entry's import()s had run.
  it('waits until every module has loaded or failed, then runs at once again', async () => {
    const { ɵloadBackgroundModules, afterBackgroundModulesLoad } = await load();
    const first = deferred();
    const second = deferred();
    ɵloadBackgroundModules([
      ['aaaaaaaaaa', 'src/app/a.ts', first.load],
      ['bbbbbbbbbb', 'src/app/b.ts', second.load],
    ]);
    const run = vi.fn(() => 'ran');

    const result = afterBackgroundModulesLoad(run);
    first.settle(new Error('boom'));
    await settle();
    expect(run).not.toHaveBeenCalled();
    second.settle();

    await expect(result).resolves.toBe('ran');
    expect(afterBackgroundModulesLoad(() => 'later')).toBe('later');
  });

  it("still runs calls when reporting a module's failure throws", async () => {
    const { ɵloadBackgroundModules, afterBackgroundModulesLoad } = await load({
      reportError: () => {
        throw new Error('reporter failed');
      },
    });
    ɵloadBackgroundModules([
      ['aaaaaaaaaa', 'src/app/a.ts', () => Promise.reject(new Error('boom'))],
    ]);

    await expect(afterBackgroundModulesLoad(() => 'ran')).resolves.toBe('ran');
    expect(afterBackgroundModulesLoad(() => 'later')).toBe('later');
  });

  // An entry that awaits its bootstrap at top level never finishes loading on
  // the background thread, where bootstrapApplication()'s promise never
  // settles.
  it("stops waiting for the app's entry once it bootstraps, though its load never settles", async () => {
    const {
      ɵloadBackgroundModules,
      afterBackgroundModulesLoad,
      markAppEntryBootstrapped,
    } = await load();
    const other = deferred();
    ɵloadBackgroundModules([
      ['aaaaaaaaaa', 'src/app/a.ts', other.load],
      ['mmmmmmmmmm', 'src/main.ts', () => new Promise(() => {}), true],
    ]);
    const run = vi.fn(() => 'ran');

    const result = afterBackgroundModulesLoad(run);
    other.settle();
    await settle();
    expect(run).not.toHaveBeenCalled();
    markAppEntryBootstrapped();

    await expect(result).resolves.toBe('ran');
    expect(afterBackgroundModulesLoad(() => 'later')).toBe('later');
  });

  it("still waits for a module that isn't the app's entry when the entry bootstraps", async () => {
    const {
      ɵloadBackgroundModules,
      afterBackgroundModulesLoad,
      markAppEntryBootstrapped,
    } = await load();
    const other = deferred();
    ɵloadBackgroundModules([
      ['aaaaaaaaaa', 'src/app/a.ts', other.load],
      ['mmmmmmmmmm', 'src/main.ts', () => new Promise(() => {}), true],
    ]);
    const run = vi.fn(() => 'ran');

    const result = afterBackgroundModulesLoad(run);
    markAppEntryBootstrapped();
    await settle();
    expect(run).not.toHaveBeenCalled();
    other.settle();

    await expect(result).resolves.toBe('ran');
  });

  it('takes a bootstrap before any module loads as nothing to wait for', async () => {
    const { markAppEntryBootstrapped, afterBackgroundModulesLoad } =
      await load();

    expect(() => markAppEntryBootstrapped()).not.toThrow();
    expect(afterBackgroundModulesLoad(() => 'ran')).toBe('ran');
  });

  // A hot update runs the entry again while the first round may be loading.
  it('waits for the latest round when the entry runs again', async () => {
    const { ɵloadBackgroundModules, afterBackgroundModulesLoad } = await load();
    const first = deferred();
    const second = deferred();
    ɵloadBackgroundModules([['aaaaaaaaaa', 'src/app/a.ts', first.load]]);
    ɵloadBackgroundModules([['aaaaaaaaaa', 'src/app/a.ts', second.load]]);
    first.settle();
    await settle();
    const run = vi.fn(() => 'ran');

    const result = afterBackgroundModulesLoad(run);
    await settle();
    expect(run).not.toHaveBeenCalled();
    second.settle();

    await expect(result).resolves.toBe('ran');
  });
});

// Issue #1494: calls stop waiting for the app's entry when it bootstraps, but
// an entry that doesn't await its bootstrap may still define a function after
// it.
describe('afterAppEntryDefines', () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /**
   * Loads an app entry that bootstraps at once, and finishes loading, or
   * fails, when the test says.
   */
  const loadEntry = async () => {
    const modules = await load();
    let finish!: (failure?: Error) => void;
    modules.ɵloadBackgroundModules([
      [
        'mmmmmmmmmm',
        'src/main.ts',
        () =>
          new Promise<void>((resolve, reject) => {
            modules.markAppEntryBootstrapped();
            finish = (failure) => (failure ? reject(failure) : resolve());
          }),
        true,
      ],
    ]);
    await settle();
    return { ...modules, finish };
  };

  it("runs at once for a module that isn't the app's entry, or no module", async () => {
    const { ɵloadBackgroundModules, afterAppEntryDefines } = await load();
    ɵloadBackgroundModules([
      ['aaaaaaaaaa', 'src/app/a.ts', () => new Promise(() => {})],
    ]);

    for (const id of ['aaaaaaaaaa:0', 'dddddddddd:0', '__angular_bg_0']) {
      expect(
        afterAppEntryDefines(
          id,
          () => false,
          () => 'ran',
        ),
      ).toBe('ran');
    }
  });

  it('runs at once when the value is defined, or the entry has loaded', async () => {
    const { afterAppEntryDefines, finish } = await loadEntry();

    expect(
      afterAppEntryDefines(
        'mmmmmmmmmm:0',
        () => true,
        () => 'ran',
      ),
    ).toBe('ran');
    finish();
    await settle();
    expect(
      afterAppEntryDefines(
        'mmmmmmmmmm:1',
        () => false,
        () => 'ran',
      ),
    ).toBe('ran');
  });

  it('runs every call held for the value once it is defined', async () => {
    const { afterAppEntryDefines, noteBackgroundValueDefined } =
      await loadEntry();
    const run = vi.fn(() => 'ran');

    const first = afterAppEntryDefines('mmmmmmmmmm:0', () => false, run);
    const second = afterAppEntryDefines('mmmmmmmmmm:0', () => false, run);
    noteBackgroundValueDefined('mmmmmmmmmm:1');
    await settle();
    expect(run).not.toHaveBeenCalled();
    noteBackgroundValueDefined('mmmmmmmmmm:0');
    // Not yet: the code below the definition runs first.
    expect(run).not.toHaveBeenCalled();
    // A second definition before they run doesn't run them twice.
    noteBackgroundValueDefined('mmmmmmmmmm:0');

    await expect(first).resolves.toBe('ran');
    await expect(second).resolves.toBe('ran');
    expect(run).toHaveBeenCalledTimes(2);
    // Nothing waits for it any more.
    noteBackgroundValueDefined('mmmmmmmmmm:0');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('runs the held calls when the entry finishes loading or fails, and passes on what they throw', async () => {
    for (const failure of [undefined, new Error('boom')]) {
      const { afterAppEntryDefines, finish } = await loadEntry();

      const result = afterAppEntryDefines(
        'mmmmmmmmmm:0',
        () => false,
        () => {
          throw new Error('not found');
        },
      );
      finish(failure);

      await expect(result).rejects.toThrow('not found');
    }
  });

  it('gives up after the timeout, and the error says why the entry never defined the value', async () => {
    const {
      afterAppEntryDefines,
      describeBackgroundModuleOf,
      APP_ENTRY_DEFINE_TIMEOUT_MS,
    } = await loadEntry();
    vi.useFakeTimers();
    const run = vi.fn(() => describeBackgroundModuleOf('mmmmmmmmmm:0'));

    const result = afterAppEntryDefines('mmmmmmmmmm:0', () => false, run);
    vi.advanceTimersByTime(APP_ENTRY_DEFINE_TIMEOUT_MS - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    await expect(result).resolves.toBe(
      " It's defined in src/main.ts, which hadn't defined it on the " +
        'background thread after the call waited 10 seconds for it: it has ' +
        'called bootstrapApplication() but not finished loading there. Code below ' +
        'an awaited bootstrapApplication() never runs on that thread, where ' +
        'its promise never settles: create background functions and ' +
        'MainThreadRefs above the bootstrapApplication() call.',
    );
  });
});
