import { createDOMException } from '../network/dom-exception';
import { fromWords } from '../network/words';

/**
 * `crypto.getRandomValues()` for Lynx's main thread, from the operating
 * system's secure random generator.
 *
 * Lynx's main thread has no secure random source of its own: PrimJS has
 * only `Math.random()`, and neither of Lynx's threads has `crypto`'s
 * methods (measured on Lynx 4.1, iOS and Android; the runtime's own
 * `crypto.randomUUID()` is built on `Math.random()`). What there is, in the
 * apps `ng build --platform` makes, is the shell's `AngularLynxShell`
 * module, which main-thread code can call synchronously (the shells turn on
 * Lynx's main-thread modules for WebGL). Its `getRandomValues(byteLength)`
 * answers from `SecRandomCopyBytes` on iOS and `java.security.SecureRandom`
 * on Android, the sources the platforms' own web views use for it.
 *
 * A host without that module (Lynx Explorer, an app embedding Lynx itself,
 * or a shell from before the method) has nothing secure to give, and the
 * background thread has nothing either. There `getRandomValues` stays
 * missing, as it was, so a library that needs real randomness finds none
 * and says so, rather than finding `Math.random()` under the name of a
 * secure generator.
 *
 * The shell is asked for `POOL_SIZE` bytes at a time, and the small requests
 * that most code makes (a UUID's 16 bytes, an id's 21) are served from them,
 * each byte once, zeroed as it's handed out: one module call then serves
 * many ids, where a call costs a few microseconds on Android and more on
 * iOS (see webgl-bridge.ts).
 */

/**
 * The most bytes one call may fill, as the Web Crypto spec says.
 */
export const MAX_RANDOM_BYTES = 65536;

/**
 * How many bytes are asked for to serve small requests.
 */
export const POOL_SIZE = 512;

/**
 * The shell's module, which has the method (see the description).
 */
export const SHELL_MODULE = 'AngularLynxShell';

/**
 * Fills a new array of `byteLength` bytes from a secure source.
 */
export type RandomSource = (byteLength: number) => Uint8Array;

/**
 * A module as main-thread code sees it (`lynx.module(name)`).
 */
type MainThreadModule = { invoke(method: string, ...args: unknown[]): unknown };

const INTEGER_ARRAYS: ReadonlySet<string> = new Set([
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'BigInt64Array',
  'BigUint64Array',
]);

const typedArrayName = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
)?.get as (this: unknown) => string | undefined;

/**
 * The shell's secure source, or null where the host has none: no
 * main-thread modules, no `AngularLynxShell`, or one whose
 * `getRandomValues` doesn't answer with the bytes asked for.
 */
export const shellRandomSource = (): RandomSource | null => {
  const lynxGlobal = (globalThis as { lynx?: { module?: unknown } }).lynx;
  if (typeof lynxGlobal?.module !== 'function') return null;
  let module: Partial<MainThreadModule> | undefined;
  try {
    module = (lynxGlobal.module as (name: string) => unknown)(SHELL_MODULE) as
      | Partial<MainThreadModule>
      | undefined;
  } catch {
    return null;
  }
  if (typeof module?.invoke !== 'function') return null;
  const shell = module as MainThreadModule;
  return (byteLength) => {
    const bytes = fromWords(shell.invoke('getRandomValues', byteLength));
    // Never fewer bytes than asked for, which would leave zeros where the
    // caller expects randomness.
    if (bytes.byteLength !== byteLength) {
      throw createDOMException(
        'The secure random source returned no bytes.',
        'OperationError',
      );
    }
    return bytes;
  };
};

/**
 * Serves small requests from bytes asked for `POOL_SIZE` at a time, and
 * larger ones straight from `source`.
 */
const pooled = (source: RandomSource): RandomSource => {
  let pool: Uint8Array = new Uint8Array(0);
  let used = 0;
  return (byteLength) => {
    if (byteLength > POOL_SIZE / 2) return source(byteLength);
    if (used + byteLength > pool.byteLength) {
      pool = source(POOL_SIZE);
      used = 0;
    }
    const bytes = pool.slice(used, used + byteLength);
    pool.fill(0, used, used + byteLength);
    used += byteLength;
    return bytes;
  };
};

/**
 * `crypto.getRandomValues()` over `source`: fills an integer typed array
 * with random bytes and returns it, with the Web Crypto spec's checks
 * (a TypeMismatchError for another kind of array, a QuotaExceededError for
 * more than 65,536 bytes).
 *
 * @param source - The secure source, asked for bytes as they're needed.
 * @returns The method.
 */
export const createGetRandomValues = (
  source: RandomSource,
): (<T extends ArrayBufferView | null>(array: T) => T) => {
  const take = pooled(source);
  // A rest parameter, as the platform's counts its arguments.
  return <T extends ArrayBufferView | null>(...args: [array?: T]): T => {
    if (args.length === 0) {
      throw new TypeError(
        "Failed to execute 'getRandomValues' on 'Crypto': 1 argument required, but only 0 present.",
      );
    }
    const [array] = args;
    if (!ArrayBuffer.isView(array)) {
      throw new TypeError(
        "Failed to execute 'getRandomValues' on 'Crypto': parameter 1 is not of type 'ArrayBufferView'.",
      );
    }
    const name = typedArrayName.call(array);
    if (name === undefined || !INTEGER_ARRAYS.has(name)) {
      throw createDOMException(
        `The provided ArrayBufferView is of type '${name ?? 'DataView'}', which is not an integer array type.`,
        'TypeMismatchError',
      );
    }
    if (array.byteLength > MAX_RANDOM_BYTES) {
      throw createDOMException(
        `The ArrayBufferView's byte length (${array.byteLength}) exceeds the number of bytes of entropy available via this API (${MAX_RANDOM_BYTES}).`,
        'QuotaExceededError',
      );
    }
    if (array.byteLength > 0) {
      new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(
        take(array.byteLength),
      );
    }
    return array as T;
  };
};
