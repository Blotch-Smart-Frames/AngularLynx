import { describe, expect, it } from 'vitest';
import { bytesOf, isForgotten, readEntry, writeEntry } from './entries';

describe('readEntry', () => {
  it('reads when a value changed, and leaves what it cannot read', () => {
    expect(readEntry('{"version":1,"changed":0,"value":null}')).toMatchObject({
      changed: 0,
      value: null,
    });
    expect(readEntry('{"version":1,"changed":5}')).not.toHaveProperty('value');
    for (const text of [
      // A newer version of the app wrote it.
      '{"version":2,"changed":5,"value":1}',
      '{"version":1,"value":1}',
      '{"version":1,"changed":"5","value":1}',
      '{"version":1,"changed":5.5,"value":1}',
      '{"version":1,"changed":-1,"value":1}',
      '{"version":1,"chan',
      'null',
      '"text"',
      '',
    ]) {
      expect(readEntry(text)).toBeUndefined();
    }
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
