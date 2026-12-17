import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tailwindcss from '@tailwindcss/postcss';
import postcss from 'postcss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { tailwindForLynx } from './tailwind-v4/index';
import {
  applyTextInheritance,
  FONT_FAMILY_CLASS,
  fontFamilySelector,
  INHERITANCE_CLASS,
  INHERITED_TEXT_PROPERTIES,
  isRelativeFontSize,
  LYNX_TEXT_INHERITANCE_CLASS,
  OWN_FONT_SIZE_VARIABLE,
  OWN_SIZE_DIVISOR_VARIABLE,
  OWN_SIZE_VARIABLE_CLASS,
  OWN_TEXT_STYLE_CLASS,
  ownFontSizeSelector,
  ownSizeVariableSelector,
  ownTextStyleSelector,
  scopedSelector,
  textInheritanceForLynx,
} from './text-inheritance';

const process = (css: string) =>
  postcss([textInheritanceForLynx()]).process(css, { from: undefined }).css;

/** The override that divides the size variable a tag sets itself. */
const D =
  '.card text._ngown-var { font-size: calc(var(--angular-lynx-font-size, 14px) / var(--angular-lynx-own-size-divisor)) }';

const runtimeTextFlow = (): string =>
  fs.readFileSync(
    path.join(
      import.meta.dirname,
      '../../runtime/src/lib/lynx-element/text-flow.ts',
    ),
    'utf-8',
  );

describe('INHERITED_TEXT_PROPERTIES', () => {
  // The runtime reads each property's variable, and the style index gives
  // each one the bit of its position: the two lists must agree.
  it("is the runtime's list", () => {
    const list = /INHERITED_TEXT_PROPERTIES[^=]*= \[([^\]]*)\]/.exec(
      runtimeTextFlow(),
    )![1]!;
    const properties = [...list.matchAll(/'([^']+)'/g)].map(([, p]) => p);
    expect(INHERITED_TEXT_PROPERTIES).toEqual(properties);
  });
});

describe('INHERITANCE_CLASS', () => {
  // The runtime gives elements the class the copies are narrowed to.
  it("is the runtime's class", () => {
    const value = /\bINHERITANCE_CLASS = '([^']+)'/.exec(runtimeTextFlow())![1];
    expect(INHERITANCE_CLASS).toBe(value);
  });
});

describe('LYNX_TEXT_INHERITANCE_CLASS', () => {
  // The runtime gives a Lynx <text> the class a `text` rule's copies are
  // narrowed to.
  it("is the runtime's class", () => {
    const value = /LYNX_TEXT_INHERITANCE_CLASS = '([^']+)'/.exec(
      runtimeTextFlow(),
    )![1];
    expect(LYNX_TEXT_INHERITANCE_CLASS).toBe(value);
  });
});

describe('FONT_FAMILY_CLASS', () => {
  // The runtime gives an element that inherits its family the class the
  // overrides of `text` rules are narrowed to.
  it("is the runtime's class", () => {
    const value = /FONT_FAMILY_CLASS = '([^']+)'/.exec(runtimeTextFlow())![1];
    expect(FONT_FAMILY_CLASS).toBe(value);
  });
});

describe('OWN_TEXT_STYLE_CLASS', () => {
  // The runtime gives an HTML text tag that a `text` rule may outrank the
  // class the overrides of those rules are narrowed to.
  it("is the runtime's class", () => {
    const value = /OWN_TEXT_STYLE_CLASS = '([^']+)'/.exec(
      runtimeTextFlow(),
    )![1];
    expect(OWN_TEXT_STYLE_CLASS).toBe(value);
  });
});

describe('OWN_SIZE_VARIABLE_CLASS', () => {
  // The runtime gives an HTML text tag that divides the size variable it
  // sets itself the class the divided overrides are narrowed to, and sets
  // the number they divide by.
  it("is the runtime's class", () => {
    const value = /OWN_SIZE_VARIABLE_CLASS = '([^']+)'/.exec(
      runtimeTextFlow(),
    )![1];
    expect(OWN_SIZE_VARIABLE_CLASS).toBe(value);
  });

  it("divides by the runtime's variable", () => {
    const value = /OWN_SIZE_DIVISOR_VARIABLE = '([^']+)'/.exec(
      runtimeTextFlow(),
    )![1];
    expect(OWN_SIZE_DIVISOR_VARIABLE).toBe(value);
  });
});

describe('isRelativeFontSize', () => {
  it.each([
    ['2em', true],
    ['.8EM', true],
    ['150%', true],
    ['calc(1.2em + 2px)', true],
    ['calc(100% - 2px)', true],
    ['1.25rem', false],
    ['18px', false],
    ['var(--size-2em)', false],
    ['var(--angular-lynx-font-size)', false],
  ])('reads %s as %s', (value, expected) => {
    expect(isRelativeFontSize(value)).toBe(expected);
  });

  // The runtime reads an inline size as the build reads a rule's.
  it('reads a size as the runtime does', () => {
    const own = fs.readFileSync(
      path.join(import.meta.dirname, 'text-inheritance.ts'),
      'utf-8',
    );
    const body = (source: string): string =>
      /export const isRelativeFontSize = [\s\S]*?;\n/.exec(source)![0];
    expect(body(runtimeTextFlow())).toBe(body(own));
  });
});

describe('scopedSelector', () => {
  it.each([
    ['.a', '.a._nginherit'],
    ['.a .b', '.a .b._nginherit'],
    ['.a > .b.c', '.a > .b.c._nginherit'],
    // A Lynx <text>, which an HTML text tag such as a <p> isn't on the web.
    ['view > text', 'view > text._nginherit-text'],
    ['text.a:active', 'text.a._nginherit-text:active'],
    ['view > text, .a', 'view > text._nginherit-text, .a._nginherit'],
    ['text .a', 'text .a._nginherit'],
    ['#id', '#id._nginherit'],
    // Ahead of the pseudo-classes, so it's a class of the same element.
    ['.a:active', '.a._nginherit:active'],
    ['.a:not(.b)', '.a._nginherit:not(.b)'],
    ['.a .b:first-child', '.a .b._nginherit:first-child'],
    [':hover', '._nginherit:hover'],
    ['*', '._nginherit'],
    ['.a > *', '.a > ._nginherit'],
    ['svg|*', 'svg|*._nginherit'],
    ['.a, .b', '.a._nginherit, .b._nginherit'],
    // The page, which keeps its copies one class below the others'.
    [':root', '._nginherit:root'],
    [':root, .a', '._nginherit:root, .a._nginherit'],
    // Nothing is inside a pseudo-element to read them.
    ['.a::placeholder', ''],
    ['.a, .b::placeholder', '.a._nginherit'],
    // One PostCSS can't parse is kept as it is.
    ['.a[', '.a['],
  ])('narrows %s to %s', (selector, expected) => {
    expect(scopedSelector(selector)).toBe(expected);
  });
});

describe('fontFamilySelector', () => {
  it.each([
    ['.card text', '.card text._ngfont'],
    ['text', 'text._ngfont'],
    ['view > text.a', 'view > text.a._ngfont'],
    ['TEXT', 'TEXT._ngfont'],
    // Ahead of the pseudo-classes, so it's a class of the same element.
    ['.card text:active', '.card text._ngfont:active'],
    // Only the selectors whose subject is a Lynx <text>: an HTML text tag
    // has its own rules, and `.a` is one of them when it matches.
    ['.card text, .a', '.card text._ngfont'],
    ['.a, view text', 'view text._ngfont'],
    ['text .a', ''],
    ['.a', ''],
    ['*', ''],
    // A pseudo-element has no family of its own to restore.
    ['text::selection', ''],
    // One PostCSS can't parse gets none.
    ['text[', ''],
  ])('narrows %s to %s', (selector, expected) => {
    expect(fontFamilySelector(selector)).toBe(expected);
  });
});

describe('ownSizeVariableSelector', () => {
  // The same selectors as ownTextStyleSelector keeps, with the other class.
  it.each([
    ['.card text', '.card text._ngown-var'],
    ['text:active', 'text._ngown-var:active'],
    ['.card text, .a', '.card text._ngown-var'],
    ['view > text', ''],
    ['.a', ''],
    ['text[', ''],
  ])('narrows %s to %s', (selector, expected) => {
    expect(ownSizeVariableSelector(selector)).toBe(expected);
  });
});

describe('ownTextStyleSelector', () => {
  it.each([
    ['.card text', '.card text._ngown'],
    ['text.a', 'text.a._ngown'],
    ['view > text.a', 'view > text.a._ngown'],
    ['TEXT#a', 'TEXT#a._ngown'],
    ['text[lang]', 'text[lang]._ngown'],
    // Ahead of the pseudo-classes, so it's a class of the same element.
    ['text:active', 'text._ngown:active'],
    ['text:first-child', 'text._ngown:first-child'],
    // Only the selectors whose subject is a Lynx <text> and that have more
    // than types: an HTML text tag's own rules have a class at least, which
    // wins over `view > text` anyway.
    ['.card text, .a', '.card text._ngown'],
    ['view > text, .card text', '.card text._ngown'],
    ['text', ''],
    ['view > text', ''],
    ['page view text', ''],
    ['text:where(.a)', ''],
    ['text .a', ''],
    ['.a', ''],
    ['*', ''],
    // A pseudo-element has no text style of the tag's to restore.
    ['.a text::selection', ''],
    // One PostCSS can't parse gets none.
    ['text[', ''],
  ])('narrows %s to %s', (selector, expected) => {
    expect(ownTextStyleSelector(selector)).toBe(expected);
  });
});

describe('ownFontSizeSelector', () => {
  it.each([
    ['.big', '.big._ngown'],
    ['.card ._ngtag-p', '.card ._ngtag-p._ngown'],
    ['*', '._ngown'],
    ['.a:active', '.a._ngown:active'],
    // A rule naming `text` isn't an HTML text tag's own on the web, and the
    // page is never one.
    ['.card text', ''],
    ['.big, .card text', '.big._ngown'],
    ['page', ''],
    [':root', ''],
    ['.a::placeholder', ''],
    ['.a[', ''],
  ])('narrows %s to %s', (selector, expected) => {
    expect(ownFontSizeSelector(selector)).toBe(expected);
  });
});

describe('textInheritanceForLynx', () => {
  it.each([
    [
      '.a { color: red }',
      '.a { color: red }.a._nginherit { --angular-lynx-color: red }',
    ],
    [
      '.a { font-size: 12px; line-height: 16px; margin: 0 }',
      '.a { font-size: 12px; line-height: 16px; margin: 0 }.a._nginherit { --angular-lynx-font-size: 12px; --angular-lynx-line-height: 16px }.a._ngown { --angular-lynx-own-font-size: 12px }',
    ],
    // The variable is a default for the element's descendants, so it isn't
    // important: one an element sets for itself still wins.
    [
      '.a { color: red !important }',
      '.a { color: red !important }.a._nginherit { --angular-lynx-color: red }',
    ],
    // Another variable whose name starts the same is no reason to skip it.
    [
      '.a { color: var(--angular-lynx-color-strong) }',
      '.a { color: var(--angular-lynx-color-strong) }.a._nginherit { --angular-lynx-color: var(--angular-lynx-color-strong) }',
    ],
    [
      '.a { COLOR: var(--primary) }',
      '.a { COLOR: var(--primary) }.a._nginherit { --angular-lynx-color: var(--primary) }',
    ],
    [
      '.a { /* why */ color: red }',
      '.a { /* why */ color: red }.a._nginherit { --angular-lynx-color: red }',
    ],
    // Right after the rule, in its at-rule, so the copies win over each
    // other as the declarations do.
    [
      '@media (min-width: 600px) { .a { text-align: center } }',
      '@media (min-width: 600px) { .a { text-align: center } .a._nginherit { --angular-lynx-text-align: center } }',
    ],
    [
      '.a { color: red } .b { color: blue }',
      '.a { color: red }.a._nginherit { --angular-lynx-color: red } .b { color: blue } .b._nginherit { --angular-lynx-color: blue }',
    ],
    // A rule that sets one variable itself keeps it, and gets the others.
    // Its copies' rule sets it too, so it competes with the other rules'
    // copies as it did. (The space before the `}`s was the custom
    // property's, as PostCSS reads it.)
    [
      '.a { color: red; font-size: 1px; --angular-lynx-color: blue }',
      '.a { color: red; font-size: 1px; --angular-lynx-color: blue }.a._nginherit { --angular-lynx-font-size: 1px; --angular-lynx-color: blue }.a._ngown { --angular-lynx-own-font-size: 1px}',
    ],
    [
      '.a { color: red; --angular-lynx-color: blue }',
      '.a { color: red; --angular-lynx-color: blue }.a._nginherit { --angular-lynx-color: blue }',
    ],
    // One that comes later wins over another rule's copy on an element with
    // both classes, as before.
    [
      '.a { color: red } .b { --angular-lynx-color: blue }',
      '.a { color: red }.a._nginherit { --angular-lynx-color: red } .b { --angular-lynx-color: blue } .b._nginherit { --angular-lynx-color: blue }',
    ],
    // It stays for a declaration that reads it on an element without the
    // class, such as a Lynx <text> with only its text inside.
    [
      '.a { --angular-lynx-color: red; color: var(--angular-lynx-color, blue) }',
      '.a { --angular-lynx-color: red; color: var(--angular-lynx-color, blue) }.a._nginherit { --angular-lynx-color: red }',
    ],
    // A relative size as `1em`, the size of the parent of the tag that
    // reads it: `2em` would make each tag twice its parent's size, which is
    // already the `<p>`'s (issue #701). Other properties keep theirs.
    [
      '.a { font-size: 2em; line-height: 1.5em }',
      '.a { font-size: 2em; line-height: 1.5em }.a._nginherit { --angular-lynx-font-size: 1em; --angular-lynx-line-height: 1.5em }.a._ngown { --angular-lynx-own-font-size: 2em }',
    ],
    [
      '.a { font-size: 150% !important }',
      '.a { font-size: 150% !important }.a._nginherit { --angular-lynx-font-size: 1em }.a._ngown { --angular-lynx-own-font-size: 150% }',
    ],
    [
      '.a { FONT-SIZE: calc(1.2em + 2px) }',
      '.a { FONT-SIZE: calc(1.2em + 2px) }.a._nginherit { --angular-lynx-font-size: 1em }.a._ngown { --angular-lynx-own-font-size: calc(1.2em + 2px) }',
    ],
    // The root's size isn't the parent's.
    [
      '.a { font-size: 1.25rem }',
      '.a { font-size: 1.25rem }.a._nginherit { --angular-lynx-font-size: 1.25rem }.a._ngown { --angular-lynx-own-font-size: 1.25rem }',
    ],
  ])('copies %s', (css, expected) => {
    expect(process(css)).toBe(expected);
  });

  // A `text` rule matches an HTML text tag on Lynx, which no `text` selector
  // does on the web. A tag inherits its family by a class, which a more
  // specific rule beats, so the rule's own selector with the class gives
  // the tag the family around it back (issue #1403).
  it.each([
    [
      '.card text { font-family: Arial }',
      '.card text { font-family: Arial }.card text._nginherit-text { --angular-lynx-font-family: Arial }.card text._ngfont { font-family: var(--angular-lynx-font-family) }.card text._ngown { font-family: var(--angular-lynx-font-family) }',
    ],
    // Only the family: every other property a tag inherits is inline.
    [
      '.card text { color: red; font-family: Arial; font-size: 12px }',
      '.card text { color: red; font-family: Arial; font-size: 12px }.card text._nginherit-text { --angular-lynx-color: red; --angular-lynx-font-family: Arial; --angular-lynx-font-size: 12px }.card text._ngfont { font-family: var(--angular-lynx-font-family) }.card text._ngown { color: var(--angular-lynx-color); font-family: var(--angular-lynx-font-family); font-size: var(--angular-lynx-own-font-size) }.card text._ngown-var { font-size: calc(var(--angular-lynx-font-size, 14px) / var(--angular-lynx-own-size-divisor)) }',
    ],
    [
      '.card text, .title { FONT-FAMILY: Georgia }',
      '.card text, .title { FONT-FAMILY: Georgia }.card text._nginherit-text, .title._nginherit { --angular-lynx-font-family: Georgia }.card text._ngfont { font-family: var(--angular-lynx-font-family) }.card text._ngown { font-family: var(--angular-lynx-font-family) }',
    ],
    // As important as the rule, which it has to win over.
    [
      '.card text { font-family: Arial !important }',
      '.card text { font-family: Arial !important }.card text._nginherit-text { --angular-lynx-font-family: Arial }.card text._ngfont { font-family: var(--angular-lynx-font-family) !important }.card text._ngown { font-family: var(--angular-lynx-font-family) !important }',
    ],
    // Arial comes first in a list that reads the variable, and is the family
    // when one with a fallback has no variable to read. (Neither has a copy,
    // which would refer to itself.)
    [
      '.card text { font-family: Arial, var(--angular-lynx-font-family) }',
      '.card text { font-family: Arial, var(--angular-lynx-font-family) }.card text._ngfont { font-family: var(--angular-lynx-font-family) }.card text._ngown { font-family: var(--angular-lynx-font-family) }',
    ],
    [
      '.card text { font-family: var(--angular-lynx-font-family, Arial) }',
      '.card text { font-family: var(--angular-lynx-font-family, Arial) }.card text._ngfont { font-family: var(--angular-lynx-font-family) }.card text._ngown { font-family: var(--angular-lynx-font-family) }',
    ],
    // The family that wins in the rule: an `!important` one over a later one.
    [
      '.card text { font-family: Arial !important; font-family: Courier }',
      '.card text { font-family: Arial !important; font-family: Courier }.card text._nginherit-text { --angular-lynx-font-family: Arial }.card text._ngfont { font-family: var(--angular-lynx-font-family) !important }.card text._ngown { font-family: var(--angular-lynx-font-family) !important }',
    ],
    // In the rule's at-rule, after the copies' rule.
    [
      '@media (min-width: 600px) { .card text { font-family: Arial } }',
      '@media (min-width: 600px) { .card text { font-family: Arial } .card text._nginherit-text { --angular-lynx-font-family: Arial } .card text._ngfont { font-family: var(--angular-lynx-font-family) } .card text._ngown { font-family: var(--angular-lynx-font-family) } }',
    ],
    // A rule that sets the variable itself still gets the override. (The
    // space before the `}` was the custom property's, as PostCSS reads it.)
    [
      'text { font-family: Arial; --angular-lynx-font-family: Georgia }',
      'text { font-family: Arial; --angular-lynx-font-family: Georgia }text._nginherit-text { --angular-lynx-font-family: Georgia }text._ngfont { font-family: var(--angular-lynx-font-family)}',
    ],
  ])('gives the family back to an HTML text tag after %s', (css, expected) => {
    expect(process(css)).toBe(expected);
  });

  it.each([
    // A rule for an HTML text tag, or any other element, is its own.
    '.card p { font-family: Arial }',
    '.card ._ngtag-p { font-family: Arial }',
    'text .a { font-family: Arial }',
    '.card text { color: red }',
    'text::selection { font-family: Arial }',
  ])('gives no override after %s', (css) => {
    expect(process(css)).not.toContain(FONT_FAMILY_CLASS);
  });

  // Its family is the override's already.
  it('gives no override after a rule whose family is the variable', () => {
    const css = '.card text { font-family: var(--angular-lynx-font-family) }';
    expect(process(css)).toBe(css);
  });

  it('leaves its overrides as they are', () => {
    const once = process('.card text { font-family: Arial }');
    expect(once.match(/_ngfont/g)).toHaveLength(1);
  });

  // A `text` rule with a class matches an HTML text tag on Lynx, which no
  // `text` selector does on the web, and wins over the tag's own rule for a
  // property both set: `.card text` over `.red`. The rule's own selector with
  // the class gives the tag its own value back, from the variable its own
  // rules' copies set (issue #1429).
  it.each([
    [
      '.card text { color: blue }',
      '.card text { color: blue }.card text._nginherit-text { --angular-lynx-color: blue }.card text._ngown { color: var(--angular-lynx-color) }',
    ],
    // Every inheritable property it sets, and none other.
    [
      '.card text { color: blue; margin: 0; LINE-HEIGHT: 2 }',
      '.card text { color: blue; margin: 0; LINE-HEIGHT: 2 }.card text._nginherit-text { --angular-lynx-color: blue; --angular-lynx-line-height: 2 }.card text._ngown { color: var(--angular-lynx-color); line-height: var(--angular-lynx-line-height) }',
    ],
    // As important as the declaration that wins in the rule.
    [
      '.card text { color: blue !important; color: green }',
      '.card text { color: blue !important; color: green }.card text._nginherit-text { --angular-lynx-color: blue }.card text._ngown { color: var(--angular-lynx-color) !important }',
    ],
    // A value that reads the variable still names one of its own, which
    // isn't the tag's. The variable alone is what the override reads.
    [
      '.card text { font-size: calc(var(--angular-lynx-font-size) * 2); color: var(--angular-lynx-color) }',
      '.card text { font-size: calc(var(--angular-lynx-font-size) * 2); color: var(--angular-lynx-color) }.card text._ngown { font-size: var(--angular-lynx-own-font-size) }.card text._ngown-var { font-size: calc(var(--angular-lynx-font-size, 14px) / var(--angular-lynx-own-size-divisor)) }',
    ],
    // Only the selectors with more than types.
    [
      'view > text, .card text { color: blue }',
      'view > text, .card text { color: blue }view > text._nginherit-text, .card text._nginherit-text { --angular-lynx-color: blue }.card text._ngown { color: var(--angular-lynx-color) }',
    ],
    // In the rule's at-rule, after the copies' rule.
    [
      '@media (min-width: 600px) { text.a { color: blue } }',
      '@media (min-width: 600px) { text.a { color: blue } text.a._nginherit-text { --angular-lynx-color: blue } text.a._ngown { color: var(--angular-lynx-color) } }',
    ],
  ])('gives an HTML text tag its own value back after %s', (css, expected) => {
    expect(process(css)).toBe(expected);
  });

  it.each([
    // Types alone lose to the tag's own rules, which have a class.
    'view > text { color: blue }',
    'text { color: blue }',
    // A rule for an HTML text tag, or any other element, is its own.
    '.card p { color: blue }',
    '.card ._ngtag-p { color: blue }',
    'text .a { color: blue }',
    '.card text { margin: 0 }',
    '.card text::selection { color: blue }',
    '.card text { color: var(--angular-lynx-color) }',
  ])('gives no own override after %s', (css) => {
    expect(process(css)).not.toContain(OWN_TEXT_STYLE_CLASS);
  });

  // An HTML text tag's own size, as its rule writes it, for the override of
  // a `text` rule that sets one: the size variable holds `1em` for a
  // relative size, so `.card text { font-size: 12px }` drew `<p
  // class="big">` in `.card` at the size around it, not twice that (issue
  // #1441).
  it.each([
    [
      '.card text { font-size: 12px } .big { font-size: 2em }',
      '.card text { font-size: 12px }.card text._nginherit-text { --angular-lynx-font-size: 12px }.card text._ngown { font-size: var(--angular-lynx-own-font-size) }.card text._ngown-var { font-size: calc(var(--angular-lynx-font-size, 14px) / var(--angular-lynx-own-size-divisor)) } .big { font-size: 2em } .big._nginherit { --angular-lynx-font-size: 1em } .big._ngown { --angular-lynx-own-font-size: 2em }',
    ],
    // Every size, so the copies win over each other as the sizes do, and
    // without `!important`, as the other copies.
    [
      '.fixed { font-size: 12px !important }',
      '.fixed { font-size: 12px !important }.fixed._nginherit { --angular-lynx-font-size: 12px }.fixed._ngown { --angular-lynx-own-font-size: 12px }',
    ],
    // The size that wins in the rule.
    [
      '.a { font-size: 2em; font-size: 150% }',
      '.a { font-size: 2em; font-size: 150% }.a._nginherit { --angular-lynx-font-size: 1em }.a._ngown { --angular-lynx-own-font-size: 150% }',
    ],
    // Only the selectors that could be a tag's own.
    [
      '.big, .card text { font-size: 2em }',
      '.big, .card text { font-size: 2em }.big._nginherit, .card text._nginherit-text { --angular-lynx-font-size: 1em }.card text._ngown { font-size: var(--angular-lynx-own-font-size) }.card text._ngown-var { font-size: calc(var(--angular-lynx-font-size, 14px) / var(--angular-lynx-own-size-divisor)) }.big._ngown { --angular-lynx-own-font-size: 2em }',
    ],
    [
      '@media (min-width: 600px) { .big { font-size: 2em } }',
      '@media (min-width: 600px) { .big { font-size: 2em } .big._nginherit { --angular-lynx-font-size: 1em } .big._ngown { --angular-lynx-own-font-size: 2em } }',
    ],
  ])('copies an HTML text tag’s own size after %s', (css, expected) => {
    expect(process(css)).toBe(expected);
  });

  it.each([
    // The size from above, not the one it makes: a `<small>`'s copy is in
    // styles/html-text-tags.css.
    '.a { font-size: calc(var(--angular-lynx-font-size, 14px) / 1.2) }',
    `.a { font-size: var(${OWN_FONT_SIZE_VARIABLE}) }`,
    'page { font-size: 16px }',
    ':root { font-size: 16px }',
    'text.a { font-size: 16px }',
  ])('copies no own size after %s', (css) => {
    expect(process(css)).not.toContain(`${OWN_FONT_SIZE_VARIABLE}:`);
  });

  it('leaves its own overrides as they are', () => {
    const once = process('.card text { color: blue }');
    expect(once.match(/_ngown/g)).toHaveLength(1);
    const size = process('.card text { font-size: 12px }');
    expect(size.match(/_ngown-var/g)).toHaveLength(1);
  });

  // A tag that sets the size variable itself and divides it, as a <small>
  // does, draws at that variable divided by 1.2 for each level, which a
  // custom property can't hold on Lynx: a `var()` inside a `calc()` there is
  // never resolved. So the size's override is followed by one narrowed to the
  // runtime's class for such a tag, which divides the variable in
  // `font-size` itself (issue #1496).
  it.each([
    [
      '.card text { font-size: 12px !important }',
      `.card text { font-size: 12px !important }.card text._nginherit-text { --angular-lynx-font-size: 12px }.card text._ngown { font-size: var(--angular-lynx-own-font-size) !important }${D.replace(' }', ' !important }')}`,
    ],
    [
      '@media (min-width: 600px) { .card text { font-size: 12px } }',
      `@media (min-width: 600px) { .card text { font-size: 12px } .card text._nginherit-text { --angular-lynx-font-size: 12px } .card text._ngown { font-size: var(--angular-lynx-own-font-size) } ${D} }`,
    ],
  ])(
    'divides the size variable of a tag that sets it after %s',
    (css, expected) => {
      expect(process(css)).toBe(expected);
    },
  );

  it.each([
    '.card text { color: blue }',
    `.card text { font-size: var(${OWN_FONT_SIZE_VARIABLE}) }`,
    'view > text { font-size: 12px }',
  ])('divides no size variable after %s', (css) => {
    expect(process(css)).not.toContain(OWN_SIZE_VARIABLE_CLASS);
  });

  it.each([
    '.a { margin: 0 }',
    // Nothing is inside a pseudo-element to read them.
    '.a::placeholder { color: gray }',
    '.a::placeholder { --angular-lynx-color: gray }',
    '@font-face { font-family: Inter; src: url(a.ttf) }',
    '@keyframes fade { from { color: red } to { color: blue } }',
    // A copy of a value that reads its own variable would refer to itself
    // (issue #649's `<small>`), so the text inside keeps the value above.
    '.a { font-size: calc(var(--angular-lynx-font-size, 14px) / 1.2) }',
    '.a { color: VAR( --angular-lynx-color) }',
  ])('leaves %s alone', (css) => {
    expect(process(css)).toBe(css);
  });

  describe('with Tailwind 4', () => {
    let sourceDir: string;

    beforeAll(() => {
      sourceDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'angular-lynx-inheritance-'),
      );
      fs.writeFileSync(
        path.join(sourceDir, 'app.html'),
        '<div class="text-red-500 text-sm font-bold"></div>',
      );
    });

    afterAll(() => {
      fs.rmSync(sourceDir, { recursive: true, force: true });
    });

    // Tailwind 4 writes oklch() colors, which its lowering turns into ones
    // Lynx reads at OnceExit. The plugin comes after it, as in
    // plugin-angular-lynx.ts, so the variable gets the color Lynx reads.
    it("copies Tailwind's utilities after the lowering", async () => {
      const { root } = await postcss([
        tailwindcss({ base: sourceDir }),
        tailwindForLynx(),
        textInheritanceForLynx(),
      ]).process(
        `@import 'tailwindcss/theme.css';\n@import 'tailwindcss/utilities.css';\n@source "${sourceDir}";`,
        { from: path.join(globalThis.process.cwd(), 'styles.css') },
      );
      const variables = new Map<string, string>();
      root.walkDecls(/^--angular-lynx-/, (declaration) => {
        variables.set(
          `${(declaration.parent as postcss.Rule).selector} ${declaration.prop}`,
          declaration.value,
        );
      });
      const color = variables.get(
        '.text-red-500._nginherit --angular-lynx-color',
      );
      expect(color).toBeDefined();
      expect(color).not.toContain('oklch');
      expect(
        variables.has('.text-sm._nginherit --angular-lynx-font-size'),
      ).toBe(true);
      expect(
        variables.has('.font-bold._nginherit --angular-lynx-font-weight'),
      ).toBe(true);
    });
  });
});

describe('applyTextInheritance', () => {
  it("adds the plugin to every environment's PostCSS plugins", () => {
    type PostcssHook = (
      options: object,
      utils: { addPlugins: (plugin: unknown) => void },
    ) => void;
    let hook: PostcssHook | undefined;
    const api = {
      modifyRsbuildConfig: (
        handler: (
          config: object,
          utils: { mergeRsbuildConfig: (...configs: object[]) => object },
        ) => { tools: { postcss: PostcssHook } },
      ) => {
        hook = handler(
          {},
          { mergeRsbuildConfig: (_config, override) => override },
        ).tools.postcss;
      },
    };
    applyTextInheritance(api as any);
    const addPlugins = vi.fn();
    hook!({}, { addPlugins });
    expect(addPlugins).toHaveBeenCalledWith(
      expect.objectContaining({
        postcssPlugin: 'angular-lynx-text-inheritance',
      }),
    );
  });
});
