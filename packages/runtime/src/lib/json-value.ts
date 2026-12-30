/** What JSON can hold. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/**
 * `T` when JSON can hold it, also when it's an `interface`, which TypeScript
 * doesn't take for a {@link JsonValue}. A field that isn't JSON, such as a
 * `Date` or a function, becomes `never`, so passing one doesn't compile.
 */
export type JsonCompatible<T> = T extends JsonValue
  ? T
  : T extends (...args: never[]) => unknown
    ? never
    : T extends object
      ? { [K in keyof T]: JsonCompatible<T[K]> | Extract<T[K], undefined> }
      : never;

/**
 * The value as JSON, checked as it's written, so what native code gets is what
 * the app passed at the time of the call. `JSON.stringify()` alone leaves out
 * or replaces what JSON can't hold, and the other side would get something the
 * app never sent.
 *
 * @param rule - The start of the error for a value JSON can't hold, such as
 * "A watch can only be sent what JSON can hold".
 */
export const toJson = (value: unknown, rule: string): string =>
  JSON.stringify(
    value,
    function (this: Record<string, unknown>, key, written: unknown) {
      // As it was before a toJSON() of its own, which a Date has: Swift and
      // Kotlin each read dates their own way, so the app picks one.
      const given = this[key];
      const isObject = typeof given === 'object' && given !== null;
      const tag = Object.prototype.toString.call(given);
      if (
        (isObject && !Array.isArray(given) && tag !== '[object Object]') ||
        // Left out of an object, as JSON does. In an array it would become
        // null, and alone it's nothing to send.
        (written === undefined && (key === '' || Array.isArray(this))) ||
        typeof written === 'function' ||
        typeof written === 'symbol' ||
        typeof written === 'bigint' ||
        (typeof written === 'number' && !Number.isFinite(written))
      ) {
        const kind = isObject
          ? tag.slice('[object '.length, -1)
          : typeof written === 'number'
            ? String(written)
            : typeof written;
        throw new TypeError(
          `${rule}, and ${key === '' ? 'the value' : `"${key}"`} is ${kind}.`,
        );
      }
      return written;
    },
  );
