// @vitest-environment jsdom
import '@angular/compiler';
import {
  ErrorHandler,
  inject,
  Injector,
  provideAppInitializer,
  provideZonelessChangeDetection,
  runInInjectionContext,
  type Signal,
  signal,
  ɵENABLE_ROOT_COMPONENT_BOOTSTRAP,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { LynxAppState } from '../app-state/app-state';
import { LynxNativeModule } from '../native-module/native-module';
import {
  LynxBackgroundRefresh,
  provideBackgroundRefresh,
} from './background-refresh';

type Done = (answer?: unknown) => void;

/**
 * The shell's module, with a refresh waiting for each id in `waiting`.
 */
const stubModule = (waiting: number[] = [], status: unknown = 'available') => {
  const answer = (...args: unknown[]) => (args.at(-1) as Done)({ status });
  const module = {
    status: vi.fn(answer),
    start: vi.fn(answer),
    stop: vi.fn(answer),
    take: vi.fn((done: Done) => {
      const id = waiting.shift();
      done(id === undefined ? {} : { id });
    }),
    finish: vi.fn((_id: number, _succeeded: boolean, done: Done) => done({})),
  };
  vi.stubGlobal('NativeModules', { AngularLynxBackgroundRefresh: module });
  return module;
};

/**
 * Starts an app whose providers have a function for each of `refreshes`, and
 * whose host has the emitter unless it's `null`.
 */
const start = (
  refreshes: readonly (() => unknown)[],
  options: {
    readonly emitter?: null;
    readonly refuses?: true;
    readonly initializer?: () => Promise<void>;
    readonly active?: Signal<boolean>;
  } = {},
) => {
  const listeners = new Set<() => void>();
  const refuse = () => {
    throw new Error('No background thread.');
  };
  const emitter = {
    addListener: options.refuses
      ? refuse
      : (_name: string, listener: () => void) => void listeners.add(listener),
    removeListener: options.refuses
      ? refuse
      : (_name: string, listener: () => void) =>
          void listeners.delete(listener),
  };
  const handleError = vi.fn();
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: ErrorHandler, useValue: { handleError } },
      {
        provide: LynxNativeModule,
        useValue: {
          getJSModule: () => (options.emitter === null ? undefined : emitter),
        },
      },
      ...(options.active
        ? [{ provide: LynxAppState, useValue: { active: options.active } }]
        : []),
      ...(options.initializer
        ? [provideAppInitializer(options.initializer)]
        : []),
      ...refreshes.map((refresh) => provideBackgroundRefresh(refresh)),
    ],
  });
  const injector = TestBed.inject(Injector);
  return {
    injector,
    listeners,
    handleError,
    emit: () => {
      for (const listener of Array.from(listeners)) listener();
    },
  };
};

const settle = async () => {
  for (let i = 0; i < 4; i++) {
    TestBed.tick();
    await new Promise((resolve) => setTimeout(resolve));
  }
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

describe('provideBackgroundRefresh', () => {
  it('runs what the app was started for, and each refresh after', async () => {
    const waiting = [7];
    const module = stubModule(waiting);
    const injected = vi.fn();
    const { emit } = start([
      async () => {
        injected(inject(Injector));
        await Promise.resolve();
      },
    ]);
    await settle();
    expect(injected).toHaveBeenCalledTimes(1);
    expect(module.finish.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      [7, true],
    ]);
    waiting.push(8);
    emit();
    await settle();
    expect(module.finish).toHaveBeenCalledTimes(2);
    // An event with nothing waiting, such as one another page took.
    emit();
    await settle();
    expect(injected).toHaveBeenCalledTimes(2);
  });

  it('reports what fails, runs the others, and says it failed', async () => {
    const module = stubModule([1]);
    const other = vi.fn();
    const { handleError } = start([
      () => {
        throw new Error('Broken.');
      },
      () => Promise.reject(new Error('Offline.')),
      other,
    ]);
    await settle();
    expect(handleError.mock.calls.map(([error]) => error.message)).toEqual([
      'Broken.',
      'Offline.',
    ]);
    expect(other).toHaveBeenCalledTimes(1);
    expect(module.finish.mock.calls[0]!.slice(0, 2)).toEqual([1, false]);
  });

  it("ends the refresh when the app's ErrorHandler throws too", async () => {
    const module = stubModule([1]);
    const { handleError } = start([
      () => Promise.reject(new Error('Offline.')),
    ]);
    handleError.mockImplementation((error) => {
      throw error;
    });
    await settle();
    expect(handleError).toHaveBeenCalledTimes(1);
    expect(module.finish.mock.calls[0]!.slice(0, 2)).toEqual([1, false]);
  });

  it("waits for the app's initializers", async () => {
    stubModule([1]);
    let signedIn!: () => void;
    const refresh = vi.fn();
    start([refresh], {
      initializer: () =>
        new Promise<void>((resolve) => {
          signedIn = resolve;
        }),
    });
    await settle();
    expect(refresh).not.toHaveBeenCalled();
    signedIn();
    await settle();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('runs in an app one of whose initializers failed', async () => {
    const module = stubModule([1]);
    start([vi.fn()], { initializer: () => Promise.reject(new Error('No.')) });
    await settle();
    expect(module.finish.mock.calls[0]!.slice(0, 2)).toEqual([1, true]);
  });

  it('takes nothing once the app is destroyed', async () => {
    const waiting: number[] = [];
    const module = stubModule(waiting);
    const { listeners } = start([vi.fn()]);
    await settle();
    const [listener] = Array.from(listeners);
    module.take.mockClear();
    TestBed.resetTestingModule();
    await new Promise((resolve) => setTimeout(resolve));
    expect(listeners.size).toBe(0);
    listener!();
    await new Promise((resolve) => setTimeout(resolve));
    expect(module.take).not.toHaveBeenCalled();
  });

  it("doesn't run one it took as the app was destroyed, and ends it", async () => {
    const module = stubModule();
    let answer!: Done;
    module.take.mockImplementation((done) => {
      answer = done;
    });
    const refresh = vi.fn();
    const { handleError } = start([refresh]);
    await settle();
    TestBed.resetTestingModule();
    answer({ id: 3 });
    await new Promise((resolve) => setTimeout(resolve));
    expect(refresh).not.toHaveBeenCalled();
    expect(handleError).not.toHaveBeenCalled();
    expect(module.finish.mock.calls[0]!.slice(0, 2)).toEqual([3, false]);
  });

  it.each([{ emitter: null }, { refuses: true }] as const)(
    'runs the first refresh on a host without global events: %j',
    async (options) => {
      const module = stubModule([1]);
      start([vi.fn()], options);
      await settle();
      expect(module.finish).toHaveBeenCalledTimes(1);
      TestBed.resetTestingModule();
      await new Promise((resolve) => setTimeout(resolve));
    },
  );

  it('does nothing without the module, or in the web preview', async () => {
    vi.stubGlobal('NativeModules', {});
    const refresh = vi.fn();
    start([refresh]);
    await settle();
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    const module = stubModule([1]);
    expect(start([refresh]).listeners.size).toBe(0);
    await settle();
    expect(module.take).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('has Angular make the root component, unless the shell started the app with no screen', () => {
    stubModule();
    const makesRoot = () =>
      start([vi.fn()]).injector.get(ɵENABLE_ROOT_COMPONENT_BOOTSTRAP);
    vi.stubGlobal('lynx', undefined);
    expect(makesRoot()).toBe(true);
    vi.stubGlobal('lynx', {});
    expect(makesRoot()).toBe(true);
    vi.stubGlobal('lynx', { __globalProps: { appState: 'background' } });
    expect(makesRoot()).toBe(true);
    vi.stubGlobal('lynx', { __globalProps: { headless: true } });
    expect(makesRoot()).toBe(false);
  });
});

describe('LynxBackgroundRefresh', () => {
  const create = (active?: Signal<boolean>) => {
    const { injector } = start([], { active });
    return runInInjectionContext(injector, () => inject(LynxBackgroundRefresh));
  };

  it('reads whether the phone can run the app', async () => {
    stubModule([], 'denied');
    const refresh = create();
    expect(refresh.status()).toBe('unsupported');
    await settle();
    expect(refresh.status()).toBe('denied');
  });

  it('reads it in the background too, where a refresh started the app, and again as the app comes to the front', async () => {
    const module = stubModule();
    const active = signal(false);
    const refresh = create(active);
    await settle();
    expect(refresh.status()).toBe('available');
    expect(module.status).toHaveBeenCalledTimes(1);
    active.set(true);
    await settle();
    expect(module.status).toHaveBeenCalledTimes(2);
    active.set(false);
    await settle();
    expect(module.status).toHaveBeenCalledTimes(2);
  });

  it('turns the refreshes on, every hour unless told, and off', async () => {
    const module = stubModule();
    const refresh = create();
    await expect(refresh.start()).resolves.toBe('available');
    await expect(refresh.start({ every: 15 })).resolves.toBe('available');
    expect(module.start.mock.calls.map(([minutes]) => minutes)).toEqual([
      60, 15,
    ]);
    expect(refresh.status()).toBe('available');
    await refresh.stop();
    expect(module.stop).toHaveBeenCalledTimes(1);
  });

  it.each([14, 0, -60, 20.5, NaN, Infinity])(
    'refuses every %j',
    async (every) => {
      const module = stubModule();
      expect(() => create().start({ every })).toThrow(RangeError);
      expect(module.start).not.toHaveBeenCalled();
    },
  );

  it('is unsupported without the module, in the web preview, and for an answer it does not know', async () => {
    vi.stubGlobal('NativeModules', {});
    await expect(create().start()).resolves.toBe('unsupported');
    stubModule([], 'someday');
    await expect(create().start()).resolves.toBe('unsupported');
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    stubModule();
    await expect(create().start()).resolves.toBe('unsupported');
  });
});
