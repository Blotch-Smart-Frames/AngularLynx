// @vitest-environment jsdom
import '@angular/compiler';
import {
  ErrorHandler,
  Injector,
  provideZonelessChangeDetection,
  runInInjectionContext,
  signal,
  type WritableSignal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { LynxNativeModule } from '../native-module/native-module';
import { DataChanges } from './data-changes';

type Listener = (change?: unknown) => void;

/**
 * A module and the host's event emitter, with the {@link DataChanges} of an
 * app that may read the module's data while `permitted` says so.
 */
const setup = (
  options: {
    readonly permitted?: WritableSignal<boolean>;
    readonly emitter?: null;
  } = {},
) => {
  const module = { watch: vi.fn(), unwatch: vi.fn() };
  vi.stubGlobal('NativeModules', { TheModule: module });
  const listeners = new Set<Listener>();
  const emitter = {
    addListener: vi.fn((_name: string, listener: Listener) => {
      listeners.add(listener);
    }),
    removeListener: vi.fn((_name: string, listener: Listener) => {
      listeners.delete(listener);
    }),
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
    ],
  });
  const changes = runInInjectionContext(
    TestBed.inject(Injector),
    () => new DataChanges('TheModule', options.permitted),
  );
  return {
    module,
    emitter,
    listeners,
    handleError,
    changes,
    emit: (change?: unknown) => {
      for (const listener of Array.from(listeners)) listener(change);
    },
  };
};

/**
 * Lets the effects run and the calls to the module through.
 */
const settle = async () => {
  TestBed.tick();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve));
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

describe('DataChanges', () => {
  it('watches while something is subscribed, and emits for its own watch', async () => {
    const { module, emitter, changes, emit } = setup();
    const [first, second] = [vi.fn(), vi.fn()];
    const one = changes.watch({ data: ['steps'] }).subscribe(first);
    changes.watch().subscribe(second);
    await settle();
    expect(module.watch.mock.calls.map(([, options]) => options)).toEqual([
      { data: ['steps'] },
      {},
    ]);
    const [id, other] = module.watch.mock.calls.map(([id]) => id);
    expect(id).not.toBe(other);
    expect(emitter.addListener).toHaveBeenCalledTimes(1);
    expect(emitter.addListener.mock.calls[0]![0]).toBe('angularLynxDataChange');

    emit({ module: 'TheModule', id });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    // Another module's, one for no watch, and one that says nothing.
    emit({ module: 'Other', id });
    emit({ module: 'TheModule', id: -1 });
    emit();
    expect(first).toHaveBeenCalledTimes(1);

    one.unsubscribe();
    await settle();
    expect(module.unwatch.mock.calls.map(([id]) => id)).toEqual([id]);
    emit({ module: 'TheModule', id });
    expect(first).toHaveBeenCalledTimes(1);
  });

  it('keeps its watches apart from those of another instance for the module', async () => {
    const { module, changes, emit } = setup();
    // As a service that an environment injector of its own provides again.
    const again = runInInjectionContext(
      TestBed.inject(Injector),
      () => new DataChanges('TheModule'),
    );
    const [first, second] = [vi.fn(), vi.fn()];
    changes.watch().subscribe(first);
    const scoped = again.watch().subscribe(second);
    await settle();
    const [id, other] = module.watch.mock.calls.map(([id]) => id);
    emit({ module: 'TheModule', id });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    scoped.unsubscribe();
    await settle();
    expect(module.unwatch.mock.calls.map(([id]) => id)).toEqual([other]);
    expect(other).not.toBe(id);
  });

  it('waits for the permission, and stops while the person takes it back', async () => {
    const permitted = signal(false);
    const { module, changes } = setup({ permitted });
    const subscription = changes.watch().subscribe();
    await settle();
    expect(module.watch).not.toHaveBeenCalled();
    permitted.set(true);
    await settle();
    expect(module.watch).toHaveBeenCalledTimes(1);
    permitted.set(false);
    await settle();
    expect(module.unwatch).toHaveBeenCalledTimes(1);
    // Nothing is watched, so there's nothing to stop.
    subscription.unsubscribe();
    await settle();
    expect(module.unwatch).toHaveBeenCalledTimes(1);
  });

  it('completes and stops watching when the app is destroyed', async () => {
    const { module, listeners, changes, emit } = setup();
    const next = vi.fn();
    const complete = vi.fn();
    const watch = changes.watch();
    watch.subscribe({ next, complete });
    await settle();
    const [listener] = Array.from(listeners);
    const id = module.watch.mock.calls[0]![0];
    TestBed.resetTestingModule();
    expect(complete).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve));
    expect(module.unwatch).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
    // The relay keeps the function it was sent.
    listener!({ module: 'TheModule', id });
    emit({ module: 'TheModule', id });
    expect(next).not.toHaveBeenCalled();
    const late = vi.fn();
    watch.subscribe({ complete: late });
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('stays quiet on a host without the module or global events', async () => {
    const { changes, handleError } = setup({ emitter: null });
    vi.stubGlobal('NativeModules', {});
    const next = vi.fn();
    const subscription = changes.watch().subscribe({ next, error: next });
    await settle();
    subscription.unsubscribe();
    await settle();
    expect(next).not.toHaveBeenCalled();
    expect(handleError).not.toHaveBeenCalled();
  });

  it('watches nothing in the web preview, and still completes', async () => {
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    const { module, emitter, changes } = setup();
    const complete = vi.fn();
    changes.watch().subscribe().unsubscribe();
    changes.watch().subscribe({ complete });
    await settle();
    expect(module.watch).not.toHaveBeenCalled();
    expect(module.unwatch).not.toHaveBeenCalled();
    expect(emitter.addListener).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when the host refuses the listener', async () => {
    const { emitter, module, changes } = setup();
    const refuse = () => {
      throw new Error('No background thread.');
    };
    emitter.addListener.mockImplementation(refuse);
    emitter.removeListener.mockImplementation(refuse);
    changes.watch().subscribe();
    await settle();
    expect(module.watch).toHaveBeenCalledTimes(1);
    TestBed.resetTestingModule();
    await new Promise((resolve) => setTimeout(resolve));
    expect(module.unwatch).toHaveBeenCalledTimes(1);
  });
});
