// LynxElement's checks for a plain new element (#rulesUnread, #appendRow)
// read a dozen fields one by one only once #unusual says one of them may
// have been set. A write that gives one of them a value other than its start
// and doesn't set #unusual would let an element that isn't plain through
// them, and nothing an app does would show it at once: the paths differ in
// work a later change reads. So this reads the class itself, as the check
// for the elements' tags does (see element-tags.test.ts).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Each field #unusual stands for, with the value it starts with. */
const STARTS: Record<string, string> = {
  folded: 'false',
  inlineFlow: 'false',
  webText: 'false',
  passesTextStyles: 'false',
  passedSizeSeen: 'undefined',
  quoteMarks: 'null',
  holdsQuote: 'false',
  staticBlock: 'null',
  destroyed: 'false',
  paintingDead: 'false',
  hasFlow: 'false',
};

const source = readFileSync(
  new URL('./lynx-element.ts', import.meta.url),
  'utf-8',
);
const lines = source.split('\n');

/** Every write to one of the fields, after its declaration. */
const writes = lines.flatMap((line, index) => {
  const match = /(\w+)\.#(\w+) = (.+);$/.exec(line);
  if (!match || !(match[2]! in STARTS)) return [];
  const [, target, field, value] = match;
  return [{ index, target: target!, field: field!, value: value! }];
});

describe('LynxElement#unusual', () => {
  it('starts false, as each field it stands for starts at its start', () => {
    expect(source).toContain('  #unusual = false;\n');
    for (const [field, start] of Object.entries(STARTS)) {
      expect(source).toMatch(
        new RegExp(`\\n  #${field}(: [^=]+)? = ${start};\\n`),
      );
    }
  });

  it('finds the writes', () => {
    // A write this test's pattern misses, as one split over two lines,
    // would go unchecked: the count says when one is added or changed.
    expect(writes).toHaveLength(25);
  });

  it('is set by every write that gives a field another value than its start', () => {
    const unmarked = writes
      .filter(({ field, value }) => value !== STARTS[field])
      .filter(({ index, target }) => {
        // On the same element, in the next lines: after the write, or in
        // the block a write in an `if` opens.
        const after = lines.slice(index + 1, index + 3).join('\n');
        return !after.includes(`${target}.#unusual = true;`);
      })
      .map(({ index }) => `${index + 1}: ${lines[index]!.trim()}`);
    expect(unmarked).toEqual([]);
  });
});
