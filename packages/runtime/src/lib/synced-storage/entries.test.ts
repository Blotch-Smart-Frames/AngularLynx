import { describe, expect, it } from 'vitest';
import {
  bytesOf,
  isForgotten,
  newest,
  newestOf,
  readEntry,
  writeEntry,
} from './entries';
import cases from './newest-cases.json';

describe('newest', () => {
  // Android's shell is tested with the same ones (SyncedValuesTest.kt).
  it.each(cases)('keeps $keeps', ({ ours, theirs, kept }) => {
    expect(newest(ours, theirs)).toBe(kept === 'ours' ? ours : theirs);
  });

  it('keeps the same one whichever of two it had first', () => {
    const readable = cases
      .flatMap(({ ours, theirs }) => [ours, theirs])
      .filter((text) => readEntry(text));
    for (const a of readable) {
      for (const b of readable) expect(newest(a, b)).toBe(newest(b, a));
    }
  });
});

describe('newestOf', () => {
  it('takes the only one there is', () => {
    expect(newestOf({})).toBeUndefined();
    expect(newestOf({ synced: 'a' })).toBe('a');
    expect(newestOf({ kept: 'b' })).toBe('b');
  });
});

describe('writeEntry', () => {
  it('says when it changed, and the value as it came', () => {
    expect(writeEntry(5, undefined, '{"a":1}')).toBe(
      '{"version":1,"changed":5,"value":{"a":1}}',
    );
    expect(writeEntry(5, undefined, undefined)).toBe(
      '{"version":1,"changed":5}',
    );
  });

  it('comes after the one it replaces on a phone whose clock is behind', () => {
    const current = { changed: 100, value: 'theirs' };
    expect(readEntry(writeEntry(5, current, '"ours"'))).toMatchObject({
      changed: 101,
    });
    expect(readEntry(writeEntry(100, current, '"ours"'))).toMatchObject({
      changed: 101,
    });
    expect(readEntry(writeEntry(200, current, '"ours"'))).toMatchObject({
      changed: 200,
    });
  });
});

describe('isForgotten', () => {
  const now = Date.UTC(2027, 0, 1);

  it('forgets a removed key after months, and a value never', () => {
    expect(isForgotten({ changed: Date.UTC(2026, 5, 1) }, now)).toBe(true);
    expect(isForgotten({ changed: Date.UTC(2026, 11, 1) }, now)).toBe(false);
    expect(isForgotten({ changed: 0, value: null }, now)).toBe(false);
  });
});

describe('bytesOf', () => {
  it.each(['', 'units', 'é', '€', '😀', 'a é € 😀'])('counts %j', (text) => {
    expect(bytesOf(text)).toBe(new TextEncoder().encode(text).length);
  });
});
