import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LynxEventTarget } from '../global-events/lynx-event-target';
import { toWords } from '../network/words';
import {
  resetRandomSourceForTesting,
  ɵenableEventTarget,
  ɵenableGetRandomValues,
  ɵenableStructuredClone,
} from './enable';
import { lynxStructuredClone } from './structured-clone';

beforeEach(() => {
  resetRandomSourceForTesting();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * Lynx's main thread, which has none of the three.
 */
const mainThread = (): void => {
  vi.stubGlobal('__MAIN_THREAD__', true);
  vi.stubGlobal('__WEB__', false);
  vi.stubGlobal('structuredClone', undefined);
  vi.stubGlobal('EventTarget', undefined);
  // The runtime's own crypto, which has only randomUUID (dom-globals.ts).
  vi.stubGlobal('crypto', { randomUUID: () => 'uuid' });
};

/**
 * A shell whose module answers getRandomValues with 7s.
 */
const shell = () => {
  const invoke = vi.fn((_method: string, byteLength: number) =>
    toWords(new Uint8Array(byteLength).fill(7)),
  );
  vi.stubGlobal('lynx', { module: () => ({ invoke }) });
  return invoke;
};

describe('ɵenableStructuredClone', () => {
  it('gives the main thread structuredClone', () => {
    mainThread();
    ɵenableStructuredClone();
    expect(globalThis.structuredClone).toBe(lynxStructuredClone);
  });

  it('leaves an engine its own, the background thread and the web preview alone', () => {
    const own = () => 'own';
    mainThread();
    vi.stubGlobal('structuredClone', own);
    ɵenableStructuredClone();
    expect(globalThis.structuredClone).toBe(own);

    mainThread();
    vi.stubGlobal('__MAIN_THREAD__', false);
    ɵenableStructuredClone();
    expect(globalThis.structuredClone).toBeUndefined();

    mainThread();
    vi.stubGlobal('__WEB__', true);
    ɵenableStructuredClone();
    expect(globalThis.structuredClone).toBeUndefined();
  });
});

describe('ɵenableEventTarget', () => {
  it('gives the main thread EventTarget', () => {
    mainThread();
    ɵenableEventTarget();
    // Each module that names it calls it again.
    ɵenableEventTarget();
    expect(globalThis.EventTarget).toBe(LynxEventTarget);
    expect(Object.prototype.toString.call(new LynxEventTarget())).toBe(
      '[object EventTarget]',
    );
  });

  it('leaves an engine its own, the background thread and the web preview alone', () => {
    class Own {}
    mainThread();
    vi.stubGlobal('EventTarget', Own);
    ɵenableEventTarget();
    expect(globalThis.EventTarget).toBe(Own);

    mainThread();
    vi.stubGlobal('__MAIN_THREAD__', false);
    ɵenableEventTarget();
    expect(globalThis.EventTarget).toBeUndefined();

    mainThread();
    vi.stubGlobal('__WEB__', true);
    ɵenableEventTarget();
    expect(globalThis.EventTarget).toBeUndefined();
  });
});

describe('ɵenableEventTarget, in a realm that loses its EventTarget', () => {
  it('installs it again, tagged once', () => {
    mainThread();
    ɵenableEventTarget();
    vi.stubGlobal('EventTarget', undefined);
    ɵenableEventTarget();
    expect(globalThis.EventTarget).toBe(LynxEventTarget);
    expect(Object.getOwnPropertySymbols(LynxEventTarget.prototype)).toEqual([
      Symbol.toStringTag,
    ]);
  });
});

describe('ɵenableGetRandomValues', () => {
  it("adds getRandomValues to the main thread's crypto, from the shell", () => {
    mainThread();
    const invoke = shell();
    ɵenableGetRandomValues();
    const bytes = crypto.getRandomValues(new Uint8Array(4));
    expect([...bytes]).toEqual([7, 7, 7, 7]);
    // The pool was filled as it was installed, and served this.
    expect(invoke).toHaveBeenCalledTimes(1);
    // The runtime's randomUUID stays.
    expect(crypto.randomUUID()).toBe('uuid');
    // An app can still put its own in place.
    const own = vi.fn();
    (crypto as { getRandomValues: unknown }).getRandomValues = own;
    expect(crypto.getRandomValues).toBe(own);
  });

  it('makes crypto where there is none', () => {
    mainThread();
    vi.stubGlobal('crypto', undefined);
    shell();
    ɵenableGetRandomValues();
    expect(typeof crypto.getRandomValues).toBe('function');
  });

  it('installs nothing, and says why once, without a secure source', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mainThread();
    vi.stubGlobal('lynx', {});
    ɵenableGetRandomValues();
    ɵenableGetRandomValues();
    expect(
      (globalThis.crypto as { getRandomValues?: unknown }).getRandomValues,
    ).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('no secure random source');
  });

  it('installs nothing for a shell from before the method', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mainThread();
    vi.stubGlobal('lynx', { module: () => ({ invoke: () => undefined }) });
    ɵenableGetRandomValues();
    expect(
      (globalThis.crypto as { getRandomValues?: unknown }).getRandomValues,
    ).toBeUndefined();
  });

  it('leaves an engine its own, the background thread and the web preview alone', () => {
    const own = vi.fn();
    mainThread();
    vi.stubGlobal('crypto', { getRandomValues: own });
    const invoke = shell();
    ɵenableGetRandomValues();
    expect(crypto.getRandomValues).toBe(own);

    mainThread();
    vi.stubGlobal('__MAIN_THREAD__', false);
    ɵenableGetRandomValues();
    mainThread();
    vi.stubGlobal('__WEB__', true);
    ɵenableGetRandomValues();
    expect(
      (globalThis.crypto as { getRandomValues?: unknown }).getRandomValues,
    ).toBeUndefined();
    expect(invoke).not.toHaveBeenCalled();
  });
});
