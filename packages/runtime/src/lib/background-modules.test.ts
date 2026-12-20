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

  // Issue #1578: a module that imports an entry that awaits its bootstrap
  // never finishes loading either, and held every call for good. A call to
  // one of its values waits for that value instead (afterAppEntryDefines).
  it('stops waiting for every module once the entry bootstraps, though one that imports it never settles', async () => {
    const {
      ɵloadBackgroundModules,
      afterBackgroundModulesLoad,
      markAppEntryBootstrapped,
    } = await load();
    ɵloadBackgroundModules([
      ['aaaaaaaaaa', 'src/app/a.ts', () => new Promise(() => {})],
      ['mmmmmmmmmm', 'src/main.ts', () => new Promise(() => {}), true],
    ]);
    const run = vi.fn(() => 'ran');

    const result = afterBackgroundModulesLoad(run);
    await settle();
    expect(run).not.toHaveBeenCalled();
    markAppEntryBootstrapped();

    await expect(result).resolves.toBe('ran');
    expect(afterBackgroundModulesLoad(() => 'later')).toBe('later');
  });

  it("still waits for every module until the app's entry bootstraps", async () => {
    const { ɵloadBackgroundModules, afterBackgroundModulesLoad } = await load();
    const other = deferred();
    ɵloadBackgroundModules([
      ['aaaaaaaaaa', 'src/app/a.ts', other.load],
      ['mmmmmmmmmm', 'src/main.ts', () => Promise.resolve(), true],
    ]);
    const run = vi.fn(() => 'ran');

    const result = afterBackgroundModulesLoad(run);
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

  /**
   * Loads `src/app/a.ts`, then an app entry that bootstraps as its import()
   * is called, so the module is still loading when it does, then
   * `src/app/c.ts`, which starts loading after the bootstrap. Each module
   * finishes loading, or fails, when the test says.
   */
  const loadWithOthers = async () => {
    const modules = await load();
    const finishers: Record<string, (failure?: Error) => void> = {};
    const loadUntilFinished = (name: string) => () =>
      new Promise<void>((resolve, reject) => {
        finishers[name] = (failure) => (failure ? reject(failure) : resolve());
      });
    modules.ɵloadBackgroundModules([
      ['aaaaaaaaaa', 'src/app/a.ts', loadUntilFinished('a')],
      [
        'mmmmmmmmmm',
        'src/main.ts',
        () => {
          modules.markAppEntryBootstrapped();
          return new Promise(() => {});
        },
        true,
      ],
      ['cccccccccc', 'src/app/c.ts', loadUntilFinished('c')],
    ]);
    await settle();
    return { ...modules, finish: finishers };
  };

  // Issue #1578: such a module may import the entry, and never load, or
  // await something of its own at top level. A function it defined above the
  // await may read what it sets up below, so the call waits for the module,
  // not just the function, as it did before the entry bootstrapped.
  it('holds a call to a value of a module still loading when the entry bootstrapped until the module loads, even once the value is defined', async () => {
    const {
      afterAppEntryDefines,
      afterBackgroundModulesLoad,
      noteBackgroundValueDefined,
      finish,
    } = await loadWithOthers();
    const run = vi.fn(() => 'ran');

    expect(afterBackgroundModulesLoad(() => 'free')).toBe('free');
    const defined = afterAppEntryDefines('aaaaaaaaaa:0', () => true, run);
    const failed = afterAppEntryDefines('aaaaaaaaaa:1', () => false, run);
    const later = afterAppEntryDefines('cccccccccc:0', () => false, run);
    noteBackgroundValueDefined('aaaaaaaaaa:1');
    await settle();
    expect(run).not.toHaveBeenCalled();
    finish['a']!(new Error('boom'));
    await expect(defined).resolves.toBe('ran');
    await expect(failed).resolves.toBe('ran');
    expect(run).toHaveBeenCalledTimes(2);
    finish['c']!();
    await expect(later).resolves.toBe('ran');
    // Loaded, it holds nothing.
    expect(
      afterAppEntryDefines(
        'cccccccccc:1',
        () => false,
        () => 'at once',
      ),
    ).toBe('at once');
  });

  // A hot update runs the background entry again, but not an entry it didn't
  // change: that one's import() is the first round's, which never settles,
  // and it doesn't bootstrap again.
  it('takes the entry as bootstrapped in a round that starts after it bootstrapped', async () => {
    const {
      ɵloadBackgroundModules,
      afterBackgroundModulesLoad,
      afterAppEntryDefines,
      markAppEntryBootstrapped,
    } = await load();
    const entry = new Promise<void>(() => {});
    ɵloadBackgroundModules([
      ['aaaaaaaaaa', 'src/app/a.ts', () => Promise.resolve()],
      ['mmmmmmmmmm', 'src/main.ts', () => entry, true],
    ]);
    markAppEntryBootstrapped();
    await settle();
    let reloaded!: () => void;
    ɵloadBackgroundModules([
      [
        'aaaaaaaaaa',
        'src/app/a.ts',
        () => new Promise<void>((resolve) => (reloaded = resolve)),
      ],
      ['mmmmmmmmmm', 'src/main.ts', () => entry, true],
    ]);

    await expect(afterBackgroundModulesLoad(() => 'ran')).resolves.toBe('ran');
    // Its modules are still loading, as after a bootstrap in the round.
    const run = vi.fn(() => 'ran');
    const held = afterAppEntryDefines('aaaaaaaaaa:0', () => true, run);
    await settle();
    expect(run).not.toHaveBeenCalled();
    reloaded();
    await expect(held).resolves.toBe('ran');
  });

  it("gives up after the timeout on a module that isn't the entry, and the error says why it may never define the value", async () => {
    const {
      afterAppEntryDefines,
      describeBackgroundModuleOf,
      APP_ENTRY_DEFINE_TIMEOUT_MS,
    } = await loadWithOthers();
    vi.useFakeTimers();
    const run = vi.fn(() => describeBackgroundModuleOf('aaaaaaaaaa:0'));

    const result = afterAppEntryDefines('aaaaaaaaaa:0', () => false, run);
    vi.advanceTimersByTime(APP_ENTRY_DEFINE_TIMEOUT_MS - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    await expect(result).resolves.toBe(
      " It's defined in src/app/a.ts, which hadn't finished loading on the " +
        'background thread after the call waited 10 seconds for it, since ' +
        "the app's entry called bootstrapApplication(). A module that " +
        "imports the app's entry, directly or through another file, never " +
        'runs on that thread when the entry awaits bootstrapApplication(), ' +
        'whose promise never settles there: move what it imports from the ' +
        'entry into a file of its own. Otherwise, a top-level await in it, ' +
        "or in a file it imports, hasn't settled, and a call doesn't run " +
        'what it defines before it has.',
    );
  });

  // A hot update that replaces the entry runs it again, and it bootstraps
  // again: until then, the IDs it defines hold the old run's values.
  it('waits for the entry to bootstrap again in a round after an update replaced it', async () => {
    const {
      ɵloadBackgroundModules,
      ɵnoteAppEntryReplaced,
      afterBackgroundModulesLoad,
      afterAppEntryDefines,
      markAppEntryBootstrapped,
    } = await load();
    const entry = () => new Promise<void>(() => {});
    ɵloadBackgroundModules([['mmmmmmmmmm', 'src/main.ts', entry, true]]);
    markAppEntryBootstrapped();
    await settle();
    ɵnoteAppEntryReplaced();
    ɵloadBackgroundModules([['mmmmmmmmmm', 'src/main.ts', entry, true]]);
    const run = vi.fn(() => 'ran');

    const result = afterBackgroundModulesLoad(() =>
      // The old run's function is still registered under the ID.
      afterAppEntryDefines('mmmmmmmmmm:0', () => true, run),
    );
    await settle();
    expect(run).not.toHaveBeenCalled();
    markAppEntryBootstrapped();

    await expect(result).resolves.toBe('ran');
  });

  // Its setup below the await may not be there: running it could fail in a
  // way that points nowhere near the cause.
  it("fails a call to a value a module that isn't the entry defined, once it times out still loading, without running it", async () => {
    const { afterAppEntryDefines, APP_ENTRY_DEFINE_TIMEOUT_MS } =
      await loadWithOthers();
    vi.useFakeTimers();
    const run = vi.fn(() => 'ran');

    const result = afterAppEntryDefines('aaaaaaaaaa:0', () => true, run);
    vi.advanceTimersByTime(APP_ENTRY_DEFINE_TIMEOUT_MS);

    await expect(result).rejects.toThrow(
      "[angular-lynx] aaaaaaaaaa:0 isn't ready. It's defined in src/app/a.ts, which hadn't finished loading",
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("gives each round's load of a module a token of its own", async () => {
    const { ɵloadBackgroundModules, backgroundModuleRoundOf } =
      await loadWithOthers();
    const first = backgroundModuleRoundOf('aaaaaaaaaa:0');

    expect(first).toBeDefined();
    expect(backgroundModuleRoundOf('aaaaaaaaaa:1')).toBe(first);
    expect(backgroundModuleRoundOf('cccccccccc:0')).not.toBe(first);
    expect(backgroundModuleRoundOf('dddddddddd:0')).toBeUndefined();
    ɵloadBackgroundModules([
      ['aaaaaaaaaa', 'src/app/a.ts', () => new Promise(() => {})],
    ]);
    expect(backgroundModuleRoundOf('aaaaaaaaaa:0')).not.toBe(first);
  });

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

// Issue #1591: a hot update takes away the values of the module's run it
// replaced, so a call can't find them.
describe('noteBackgroundValueRun', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * A run of a module, as webpack's `import.meta.webpackHot` is one.
   */
  const moduleRun = () => {
    const handlers: Array<() => void> = [];
    return {
      run: {
        active: true,
        dispose: (handler: () => void) => handlers.push(handler),
      },
      replace: () => handlers.forEach((handler) => handler()),
    };
  };

  it('forgets the value when an update replaces the run that defined it', async () => {
    const { noteBackgroundValueRun } = await load();
    const first = moduleRun();
    const forget = vi.fn();
    noteBackgroundValueRun('3f9a1c2b7d:0', first.run, forget);

    first.replace();

    expect(forget).toHaveBeenCalledOnce();
  });

  it('keeps a value defined since by another run, or by none', async () => {
    const { noteBackgroundValueRun } = await load();
    const first = moduleRun();
    const forgetFirst = vi.fn();
    noteBackgroundValueRun('3f9a1c2b7d:0', first.run, forgetFirst);
    noteBackgroundValueRun('3f9a1c2b7d:0', moduleRun().run, vi.fn());
    const unowned = moduleRun();
    const forgetUnowned = vi.fn();
    noteBackgroundValueRun('3f9a1c2b7d:1', unowned.run, forgetUnowned);
    noteBackgroundValueRun('3f9a1c2b7d:1', undefined, vi.fn());

    first.replace();
    unowned.replace();

    expect(forgetFirst).not.toHaveBeenCalled();
    expect(forgetUnowned).not.toHaveBeenCalled();
  });
});
