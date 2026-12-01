import { isMainThread } from '../background-call';
import { LynxEventTarget } from '../global-events/lynx-event-target';
import { createGetRandomValues, shellRandomSource } from './random-values';
import { lynxStructuredClone } from './structured-clone';

/**
 * Gives Lynx's main thread `structuredClone()` (structured-clone.ts).
 *
 * Apps don't call this: the build plugin calls it at the top of every
 * main-thread module that names `structuredClone`, so it's in the bundle
 * only when something can call it (see network/enable.ts's ɵenableFetch()).
 * A module that reaches it by a name built at runtime can call this first.
 * Calling it again changes nothing.
 *
 * On Lynx for Web the main thread is a browser frame, which has its own, so
 * there it does nothing and the build drops the runtime's. Where the engine
 * has one, it keeps it.
 */
export const ɵenableStructuredClone = (): void => {
  if (__WEB__ || !isMainThread()) return;
  const target = globalThis as unknown as Record<string, unknown>;
  if (typeof target['structuredClone'] === 'undefined') {
    target['structuredClone'] = lynxStructuredClone;
  }
};

/**
 * Gives Lynx's main thread `EventTarget`, which can be made and extended
 * (global-events/lynx-event-target.ts).
 *
 * Apps don't call this: the build plugin calls it at the top of every
 * main-thread module that names `EventTarget` (see ɵenableStructuredClone()).
 * The `document` and `window` stand-ins keep their own listeners
 * (global-events), which this doesn't change.
 */
export const ɵenableEventTarget = (): void => {
  if (__WEB__ || !isMainThread()) return;
  const target = globalThis as unknown as Record<string, unknown>;
  if (typeof target['EventTarget'] !== 'undefined') return;
  // `Object.prototype.toString` and a console name it as the DOM's. Set
  // here rather than beside the class: a statement at the class's module
  // level would keep the class in every app's bundle.
  if (
    !Object.prototype.hasOwnProperty.call(
      LynxEventTarget.prototype,
      Symbol.toStringTag,
    )
  ) {
    Object.defineProperty(LynxEventTarget.prototype, Symbol.toStringTag, {
      value: 'EventTarget',
      configurable: true,
    });
  }
  target['EventTarget'] = LynxEventTarget;
};

/**
 * Whether ɵenableGetRandomValues() has looked for a source already.
 */
let lookedForRandomSource = false;

/**
 * Gives Lynx's main thread `crypto.getRandomValues()`, from the shell's
 * secure random source, where there is one (random-values.ts).
 *
 * Apps don't call this: the build plugin calls it at the top of every
 * main-thread module that names `getRandomValues` (see
 * ɵenableStructuredClone()). It asks the shell for its first bytes as it
 * installs the method, so a host without the source is found out then: there
 * it warns once on the console and installs nothing, rather than install a
 * method that would throw, or answer from `Math.random()`.
 */
export const ɵenableGetRandomValues = (): void => {
  if (__WEB__ || !isMainThread()) return;
  const target = globalThis as unknown as {
    crypto?: { getRandomValues?: unknown };
  };
  if (typeof target.crypto?.getRandomValues === 'function') return;
  if (lookedForRandomSource) return;
  lookedForRandomSource = true;
  const source = shellRandomSource();
  let getRandomValues: ReturnType<typeof createGetRandomValues> | null = null;
  if (source) {
    try {
      getRandomValues = createGetRandomValues(source);
      // Fills the pool, and proves the shell has the method.
      getRandomValues(new Uint8Array(1));
    } catch {
      getRandomValues = null;
    }
  }
  if (!getRandomValues) {
    console.warn(
      '[angular-lynx] crypto.getRandomValues() is not available: this host ' +
        "has no secure random source on Lynx's main thread. Apps built " +
        'with `ng build --platform` (or served with `ng serve --platform`) ' +
        "have one, from their shell's AngularLynxShell module; Lynx " +
        'Explorer and other hosts do not.',
    );
    return;
  }
  target.crypto ??= {};
  Object.defineProperty(target.crypto, 'getRandomValues', {
    value: getRandomValues,
    writable: true,
    enumerable: true,
    configurable: true,
  });
};

/**
 * Lets a test look for the random source again, as a new app does.
 */
export const resetRandomSourceForTesting = (): void => {
  lookedForRandomSource = false;
};
