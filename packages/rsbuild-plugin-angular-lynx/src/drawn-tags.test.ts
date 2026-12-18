import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LYNX_ELEMENT_TAGS, WEB_TAG_ELEMENTS } from './drawn-tags.js';

/**
 * A file of the runtime's lynx-document folder, as text.
 */
const runtimeSource = (file: string): string =>
  fs.readFileSync(
    path.join(import.meta.dirname, '../../runtime/src/lib/lynx-document', file),
    'utf-8',
  );

/**
 * The quoted tags in a list, counted against its entries so a change of
 * quote style in the runtime fails here, instead of checking none.
 */
const quoted = (list: string): string[] => {
  const tags = [...list.matchAll(/'([^']+)'/g)].map(([, tag]) => tag!);
  expect(tags.length).toBe(list.split(',').filter((t) => t.trim()).length);
  return tags;
};

// The lists come from drawn-tags.json, which the runtime writes from these
// tables. Read here from the runtime's sources, they're the tables the
// plugin's hand-written copies were checked against before.
describe('LYNX_ELEMENT_TAGS', () => {
  // The runtime marks every element whose tag isn't in its list. A Lynx tag
  // missing here would have its selectors rewritten to a class no element
  // has.
  it("is the runtime's list", () => {
    const tags = quoted(
      /LYNX_ELEMENT_TAGS[^=]*= new Set\(\[([^\]]*)\]/.exec(
        runtimeSource('element-tags.ts'),
      )![1]!,
    );
    expect(tags).toContain('view');
    expect([...LYNX_ELEMENT_TAGS].sort()).toEqual(tags.sort());
  });
});

describe('WEB_TAG_ELEMENTS', () => {
  it("is the runtime's list of the HTML tags it renders as Lynx elements", () => {
    const source = runtimeSource('web-tags.ts');
    const listed = (name: string): string[] =>
      quoted(new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(source)![1]!);

    expect(Object.fromEntries(WEB_TAG_ELEMENTS)).toEqual(
      Object.fromEntries([
        ...listed('TEXT_TAGS').map((tag) => [tag, 'text']),
        ...listed('VIEW_TAGS').map((tag) => [tag, 'view']),
        ['img', 'image'],
      ]),
    );
    expect(WEB_TAG_ELEMENTS.get('div')).toBe('view');
  });
});
