import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { drawnTagsJson } from '../../../scripts/drawn-tags.mjs';
import { LYNX_DRAWN_TAGS, lynxElementOf } from './drawn-tags';

describe('lynxElementOf', () => {
  it('is the element itself for a Lynx element', () => {
    for (const tag of ['view', 'text', 'image', 'scroll-view', 'list-item']) {
      expect(lynxElementOf(tag)).toBe(tag);
    }
  });

  it('is the Lynx element an HTML tag the runtime maps is drawn as', () => {
    expect(lynxElementOf('div')).toBe('view');
    expect(lynxElementOf('p')).toBe('text');
    expect(lynxElementOf('img')).toBe('image');
  });

  it('is undefined for a tag the runtime draws as a plain <view> in its place', () => {
    for (const tag of ['dialog', 'meter', 'table', 'path', 'app-card']) {
      expect(lynxElementOf(tag)).toBeUndefined();
    }
  });

  it('matches a tag by case, as createElement() does', () => {
    // An SVG child keeps its camel-case name, and falls back as <path> does.
    for (const tag of ['linearGradient', 'clipPath', 'foreignObject', 'DIV']) {
      expect(lynxElementOf(tag), tag).toBeUndefined();
    }
  });
});

describe('LYNX_DRAWN_TAGS', () => {
  it('is every tag lynxElementOf knows', () => {
    expect(LYNX_DRAWN_TAGS).toContain('view');
    expect(LYNX_DRAWN_TAGS).toContain('div');
    expect(LYNX_DRAWN_TAGS).not.toContain('dialog');
    for (const tag of LYNX_DRAWN_TAGS) {
      expect(lynxElementOf(tag), tag).toBeDefined();
    }
  });
});

describe('drawn-tags.json', () => {
  // Tools and the build plugin read the file, which can't load the runtime
  // (its bundle needs Angular's compiler in Node). It's generated from
  // LYNX_DRAWN_TAGS: run `npm run generate:drawn-tags -w packages/runtime`.
  it('is LYNX_DRAWN_TAGS, each with its Lynx element', () => {
    const file = fs.readFileSync(
      path.join(import.meta.dirname, '../../../drawn-tags.json'),
      'utf-8',
    );
    expect(file).toBe(drawnTagsJson(LYNX_DRAWN_TAGS, lynxElementOf));
    expect(JSON.parse(file)).toEqual(
      Object.fromEntries(
        [...LYNX_DRAWN_TAGS].map((tag) => [tag, lynxElementOf(tag)]),
      ),
    );
  });
});
