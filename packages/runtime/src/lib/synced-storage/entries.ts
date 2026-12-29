/**
 * The version of the texts below, which a newer version of the app may write
 * otherwise. This one leaves a text of another version alone.
 */
const VERSION = 1;

/**
 * How long a removed key is remembered, in milliseconds. A phone that hasn't
 * been used for longer can bring its value back.
 */
const REMEMBERED_FOR = 180 * 24 * 60 * 60 * 1000;

/**
 * What a text under a key says: when it changed, in milliseconds since 1970,
 * and the app's value. Without a value, the app removed the key.
 */
export type Entry = { readonly changed: number; readonly value?: unknown };

/**
 * Reads a text under a key, or returns undefined for one it can't read: a
 * newer version of the app wrote it, other code did, or it's damaged.
 */
export const readEntry = (text: string): Entry | undefined => {
  let entry: { version?: unknown; changed?: unknown; value?: unknown } | null;
  try {
    entry = JSON.parse(text);
  } catch {
    return undefined;
  }
  const changed = entry?.changed;
  if (
    entry?.version !== VERSION ||
    !Number.isSafeInteger(changed) ||
    (changed as number) < 0
  ) {
    return undefined;
  }
  return entry as Entry;
};

/**
 * Whether the app has a value there, rather than having removed it.
 */
export const hasValue = (entry: Entry): boolean =>
  Object.hasOwn(entry, 'value');

/**
 * Whether it's been so long since the key was removed that no phone needs to
 * hear of it any more.
 */
export const isForgotten = (entry: Entry, now: number): boolean =>
  !hasValue(entry) && entry.changed < now - REMEMBERED_FOR;

/**
 * The text for a value that the app saves now, as JSON, or for a key it
 * removes. It says it changed after `current`, whatever the phone's clock
 * says: one that's behind would otherwise lose the person's own change.
 */
export const writeEntry = (
  now: number,
  current: Entry | undefined,
  json: string | undefined,
): string => {
  const changed = Math.max(now, (current?.changed ?? -1) + 1);
  const value = json === undefined ? '' : `,"value":${json}`;
  return `{"version":${VERSION},"changed":${changed}${value}}`;
};

/**
 * How many bytes a text takes in UTF-8, which the shells count in too.
 */
export const bytesOf = (text: string): number => {
  let bytes = text.length;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    // Each half of a pair counts 2, and both together are 4.
    if (unit >= 0x80) bytes++;
    if (unit >= 0x800 && (unit < 0xd800 || unit > 0xdfff)) bytes++;
  }
  return bytes;
};
