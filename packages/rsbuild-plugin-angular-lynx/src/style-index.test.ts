// cspell:ignoreRegExp /_ngattr_[A-Za-z0-9_-]+/g
import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { attributeSelectorsForLynx } from './attribute-selectors';
import {
  IMPORTANT_RANK,
  LAYOUT_FLAG,
  OUTRANKING_TEXT_FLAG,
  RELATIVE_SIZE_FLAG,
  SMALLER_FLAG,
  VERTICAL_ALIGN_FLAG,
  parseVerticalAlign,
  styleIndexOf,
  styleIndexStatement,
} from './style-index';

const COLOR = 1;

/**
 * `css` with its attribute selectors turned into classes, as the build does.
 */
const rewrite = (css: string): string =>
  postcss([attributeSelectorsForLynx()]).process(css, { from: undefined }).css;
const FONT_SIZE = 1 << 2;

describe('styleIndexOf', () => {
  it('lists the tokens each rule requires, and what it sets', () => {
    expect(
      styleIndexOf([
        '.row { display: flex } .title { color: red; font-size: 20px; margin: 0 }',
      ]).rules,
    ).toEqual([
      [['row'], LAYOUT_FLAG],
      [['title'], COLOR | FONT_SIZE],
    ]);
  });

  it('takes the last compound of each selector, with its classes, id and tag', () => {
    expect(
      styleIndexOf([
        '.card > .head.big, #main view, ._nghost-abc { color: red }',
      ]).rules,
    ).toEqual([
      [['big', 'head'], COLOR, [['>', ['card']]]],
      [['<view>'], COLOR, [[' ', ['#main']]]],
      [['_nghost-abc'], COLOR],
    ]);
  });

  // Issue #652: the runtime checks them for a Lynx <text> around an inline
  // tag, where counting a rule that doesn't apply lets the tag take its
  // ancestors' text style.
  it('keeps what each selector requires of the ancestors, nearest first', () => {
    expect(
      styleIndexOf([
        '.page .card > .head .total, ._nghost-x .total._ngcontent-x { font-size: 2px }',
      ]).rules,
    ).toEqual([
      [
        ['total'],
        FONT_SIZE,
        [
          [' ', ['head']],
          ['>', ['card']],
          [' ', ['page']],
        ],
      ],
      [['_ngcontent-x', 'total'], FONT_SIZE, [[' ', ['_nghost-x']]]],
    ]);
  });

  it('stops at a sibling, and leaves out an outer ancestor it can’t check', () => {
    expect(
      styleIndexOf([
        '.a + .b .c, .d ~ .e, [data-x] .f, :root .g { color: red }',
      ]).rules,
    ).toEqual([
      [['c'], COLOR, [[' ', ['b']]]],
      [['e'], COLOR],
      [['f'], COLOR],
      [['g'], COLOR],
    ]);
  });

  it('requires no ancestor of a nested rule that starts with a combinator', () => {
    expect(styleIndexOf(['.a { > .b { color: red } }']).rules).toEqual([
      [['b'], COLOR],
    ]);
  });

  it('marks a rule that applies only in a state, such as :active', () => {
    expect(
      styleIndexOf([
        '.a:active, .b:hover .c, .d:first-child, .e:not(:focus) { color: red }',
      ]).rules,
    ).toEqual([
      [['a'], COLOR, [], 1],
      [['c'], COLOR, [[' ', ['b']]], 1],
      [['d'], COLOR],
      [['e'], COLOR],
    ]);
  });

  it('requires nothing of an element for a selector it can’t check', () => {
    expect(
      styleIndexOf(['* { color: red } :root { color: blue }']).rules,
    ).toEqual([[[], COLOR]]);
  });

  it('leaves out what it can’t check of a compound, and comments', () => {
    expect(
      styleIndexOf(['.a[data-x]::before { /* note */ color: red }']).rules,
    ).toEqual([[['a'], COLOR]]);
  });

  it('counts an id', () => {
    expect(styleIndexOf(['#main { color: red }']).rules).toEqual([
      [['#main'], COLOR],
    ]);
  });

  it('reads a nested rule by its own selector', () => {
    expect(styleIndexOf(['.a { .b { color: red } }']).rules).toEqual([
      [['b'], COLOR],
    ]);
  });

  it('merges the rules that require the same', () => {
    expect(
      styleIndexOf([
        '.a { color: red }',
        '.a::before { font-size: 2px }',
        '.x .a { color: red }',
        '.x .a { font-size: 2px }',
        '.a:active { font-size: 2px }',
      ]).rules,
    ).toEqual([
      [['a'], COLOR | FONT_SIZE],
      [['a'], COLOR | FONT_SIZE, [[' ', ['x']]]],
      [['a'], FONT_SIZE, [], 1],
    ]);
  });

  it.each([
    ['display: flex', LAYOUT_FLAG],
    ['display: grid', LAYOUT_FLAG],
    ['display: var(--d)', LAYOUT_FLAG],
    ['linear-orientation: horizontal', LAYOUT_FLAG],
    ['linear-direction: row', LAYOUT_FLAG],
    ['display: linear', 0],
    ['display: block', 0],
    ['display: none', 0],
    ['linear-orientation: vertical', 0],
    ['--angular-lynx-color: red', 0],
    // The build's <small> rule (issue #663): a size read from the parent's
    // variable, which has no copy, gets SMALLER_FLAG in place of FONT_SIZE.
    [
      'font-size: calc(var(--angular-lynx-font-size, 14px) / 1.2)',
      SMALLER_FLAG,
    ],
    [
      'font-size: calc(var( --angular-lynx-font-size,14px ) /1.2 )',
      SMALLER_FLAG,
    ],
    // Another divisor isn't one the runtime can divide by again.
    ['font-size: calc(var(--angular-lynx-font-size, 14px) / 2)', FONT_SIZE],
    ['font-size: calc(var(--angular-lynx-font-size, 14px) / 1.25)', FONT_SIZE],
    ['font-size: calc(var(--a) / 1.2)', FONT_SIZE],
    // Nor is another fallback, or none: where no ancestor sets the variable,
    // the runtime's classes divide 14px again.
    ['font-size: calc(var(--angular-lynx-font-size, 24px) / 1.2)', FONT_SIZE],
    ['font-size: calc(var(--angular-lynx-font-size) / 1.2)', FONT_SIZE],
    // Nor is a size that adds to the variable before dividing it.
    [
      'font-size: calc((var(--angular-lynx-font-size, 14px) + 12px) / 1.2)',
      FONT_SIZE,
    ],
    ['font-size: calc(var(--angular-lynx-font-size) * 2 / 1.2)', FONT_SIZE],
    ['font-size: var(--angular-lynx-font-size-x)', FONT_SIZE],
    // A size relative to the parent's, whose copy is `1em` (issue #701).
    ['font-size: 2em', FONT_SIZE | RELATIVE_SIZE_FLAG],
    ['font-size: 80%', FONT_SIZE | RELATIVE_SIZE_FLAG],
    ['font-size: 1.25rem', FONT_SIZE],
    // A rule that sets the variable itself keeps its value, not `1em`.
    ['font-size: 2em; --angular-lynx-font-size: 20px', FONT_SIZE],
    // Any vertical-align, whose distance is in verticalAligns (issue #715).
    ['vertical-align: 0.4em', VERTICAL_ALIGN_FLAG],
    ['vertical-align: super', VERTICAL_ALIGN_FLAG],
  ])('counts %s as %s', (declaration, flags) => {
    expect(styleIndexOf([`.a { ${declaration} }`]).rules).toEqual(
      flags ? [[['a'], flags]] : [],
    );
  });

  it('leaves out keyframes, font faces and CSS it can’t parse', () => {
    expect(
      styleIndexOf([
        '@keyframes x { from { color: red } } @font-face { font-family: A }',
        '.a { color: ',
        '.b[ { color: red }',
        '.c) { color: red }',
      ]).rules,
    ).toEqual([]);
  });
});

// Issue #1429: a rule naming `text` with more than types can win over an
// HTML text tag's own rules on Lynx, so the runtime gives the tag the class
// that restores its own value where one applies.
describe('OUTRANKING_TEXT_FLAG', () => {
  it.each([
    [
      '.card text { color: red }',
      [['<text>'], COLOR | OUTRANKING_TEXT_FLAG, [[' ', ['card']]]],
    ],
    ['text.a { color: red }', [['<text>', 'a'], COLOR | OUTRANKING_TEXT_FLAG]],
    [
      '#a > text { color: red }',
      [['<text>'], COLOR | OUTRANKING_TEXT_FLAG, [['>', ['#a']]]],
    ],
    [
      'text:first-child { color: red }',
      [['<text>'], COLOR | OUTRANKING_TEXT_FLAG],
    ],
    // Types alone lose to the tag's own rules, which have a class.
    ['view > text { color: red }', [['<text>'], COLOR, [['>', ['<view>']]]]],
    ['text:where(.a) { color: red }', [['<text>'], COLOR]],
    // Only a rule for a Lynx <text>, and only one that sets a text style.
    ['.card .a { color: red }', [['a'], COLOR, [[' ', ['card']]]]],
    ['text .a { color: red }', [['a'], COLOR, [[' ', ['<text>']]]]],
    ['text.a { display: flex }', [['<text>', 'a'], LAYOUT_FLAG]],
  ])('marks %s as needed', (css, rule) => {
    expect(styleIndexOf([css]).rules).toEqual([rule]);
  });

  it('marks only the selectors of a list that can outrank', () => {
    expect(
      styleIndexOf(['view > text, .card text { font-size: 2px }']).rules,
    ).toEqual([
      [['<text>'], FONT_SIZE, [['>', ['<view>']]]],
      [['<text>'], FONT_SIZE | OUTRANKING_TEXT_FLAG, [[' ', ['card']]]],
    ]);
  });
});

describe('styleIndexStatement', () => {
  it('hands the index to the runtime as a global', () => {
    expect(styleIndexStatement({ rules: [[['a'], 1]] })).toBe(
      'globalThis["__angularLynxStyleIndex"]={"rules":[[["a"],1]]};',
    );
  });
});

describe('SMALLER_FLAG', () => {
  // The runtime reads the bit, so the two must agree (both sit above the
  // text properties' bits and LAYOUT_FLAG).
  it("is the runtime's bit", () => {
    const runtime = fs.readFileSync(
      path.join(
        import.meta.dirname,
        '../../runtime/src/lib/lynx-element/text-flow.ts',
      ),
      'utf-8',
    );
    expect(runtime).toContain('export const SMALLER_FLAG = LAYOUT_FLAG << 1;');
    expect(SMALLER_FLAG).toBe(LAYOUT_FLAG << 1);
  });

  // The runtime gives text inside nested <small>s a class of the build's for
  // its level, up to its MAX_SMALLER_LEVELS (issue #663). Each must be in the
  // build's stylesheet, dividing by 1.2 once for each level.
  it('has a class for each level of <small> the runtime names', () => {
    const runtime = fs.readFileSync(
      path.join(
        import.meta.dirname,
        '../../runtime/src/lib/lynx-element/text-flow.ts',
      ),
      'utf-8',
    );
    const max = Number(/MAX_SMALLER_LEVELS = (\d+);/.exec(runtime)![1]);
    const prefix = /SMALLER_CLASS_PREFIX = '([^']+)'/.exec(runtime)![1];
    const css = fs.readFileSync(
      path.join(import.meta.dirname, 'styles/html-text-tags.css'),
      'utf-8',
    );
    const classes = [
      ...css.matchAll(/\.(_ngsmaller-\d+) \{\s*font-size: ([^;]+);/g),
    ].map(([, name, value]) => [name, value]);
    expect(classes).toEqual(
      Array.from({ length: max }, (_, i) => [
        `${prefix}${i + 1}`,
        `calc(var(--angular-lynx-font-size, 14px) / ${Number(
          (1.2 ** (i + 1)).toFixed(5),
        )})`,
      ]),
    );
  });
});

describe('verticalAligns', () => {
  const verticalAligns = (...stylesheets: string[]) =>
    styleIndexOf(stylesheets).verticalAligns;

  it('is left out where no rule sets a vertical-align', () => {
    expect(styleIndexOf(['.a { color: red }'])).toEqual({
      rules: [[['a'], COLOR]],
    });
  });

  // Issue #715: the runtime moves the tags inside by the distance, so it
  // needs its value, not just a flag.
  it('lists each rule’s distance, specificity and place', () => {
    expect(
      verticalAligns(
        '.exp { vertical-align: 0.5em } .note > .mark { vertical-align: -3px }',
        '#main .x { vertical-align: super }',
      ),
    ).toEqual([
      [['exp'], [], [0.5, 0], 1000, 0, 0],
      [['mark'], [['>', ['note']]], [0, -3], 2000, 0, 1],
      [['x'], [[' ', ['#main']]], null, 1001000, 1, 2],
    ]);
  });

  it('takes the last declaration of a rule', () => {
    expect(
      verticalAligns(
        '.a { vertical-align: 1px; color: red; vertical-align: 0.2em }',
      ),
    ).toEqual([[['a'], [], [0.2, 0], 1000, 0, 0]]);
  });

  it('keeps apart rules the flags merge', () => {
    expect(
      verticalAligns(
        '.a { vertical-align: 1px }',
        '.a { vertical-align: 2px }',
      ),
    ).toEqual([
      [['a'], [], [0, 1], 1000, 0, 0],
      [['a'], [], [0, 2], 1000, 1, 1],
    ]);
  });

  // The runtime may count such a rule for an element it doesn't style, or
  // can't rank it against the others.
  it.each([
    ['an attribute', '.a[data-x]'],
    ['a structural pseudo-class', '.a:first-child'],
    ['a sibling', '.b + .a'],
    ['an ancestor it can’t check', ':root .a'],
    // Each `*` requires an ancestor (review of #735).
    ['ancestors of any kind', '* > * > .a'],
  ])('can’t copy the distance of a rule with %s', (_, selector) => {
    expect(
      verticalAligns(`${selector} { vertical-align: 1px }`)![0]![2],
    ).toBeNull();
  });

  it.each([
    ['an !important one', '.a { vertical-align: 1px !important }'],
    [
      'one in a @media',
      '@media (min-width: 1px) { .a { vertical-align: 1px } }',
    ],
    ['a nested one', '.b { .a { vertical-align: 1px } }'],
  ])('can’t copy the distance of %s', (_, css) => {
    expect(verticalAligns(css)![0]![2]).toBeNull();
  });

  it('copies the distance of a rule for any element', () => {
    expect(
      verticalAligns(
        '* { vertical-align: 1px }',
        '.b * .a { vertical-align: 2px }',
      ),
    ).toEqual([
      [[], [], [0, 1], 0, 0, 0],
      [
        ['a'],
        [
          [' ', []],
          [' ', ['b']],
        ],
        [0, 2],
        2000,
        1,
        1,
      ],
    ]);
  });

  // Neither moves the element's text as it usually draws.
  it('leaves out a state’s rule and a pseudo-element’s', () => {
    expect(
      verticalAligns(
        '.a:active { vertical-align: 1px } .b::before, .c:after { vertical-align: 1px }',
      ),
    ).toBeUndefined();
  });

  it.each([
    ['.a', 1000],
    ['view', 1],
    ['#a.b view', 1001001],
    ['.a:first-child', 2000],
    ['.a:where(.b, #c)', 1000],
    ['.a:is(.b, #c)', 1001000],
    ['.a:not(.b.c)', 3000],
    ['.a:not(:where(#b))', 1000],
  ])('ranks %s at %s', (selector, specificity) => {
    expect(verticalAligns(`${selector} { vertical-align: 1px }`)![0]![3]).toBe(
      specificity,
    );
  });
});

describe('the vertical-align flag', () => {
  const runtime = (): string =>
    fs.readFileSync(
      path.join(
        import.meta.dirname,
        '../../runtime/src/lib/lynx-element/text-flow.ts',
      ),
      'utf-8',
    );

  // The runtime reads the bit, so the two must agree.
  it("is the runtime's bit", () => {
    expect(runtime()).toContain(
      'export const VERTICAL_ALIGN_FLAG = SMALLER_FLAG << 1;',
    );
    expect(VERTICAL_ALIGN_FLAG).toBe(SMALLER_FLAG << 1);
  });

  it("has the runtime's relative size bit", () => {
    expect(runtime()).toContain(
      'export const RELATIVE_SIZE_FLAG = VERTICAL_ALIGN_FLAG << 1;',
    );
    expect(RELATIVE_SIZE_FLAG).toBe(VERTICAL_ALIGN_FLAG << 1);
  });

  // The runtime reads an inline vertical-align as the build reads a rule's.
  it("has the runtime's outranking text bit", () => {
    expect(runtime()).toContain(
      'export const OUTRANKING_TEXT_FLAG = RELATIVE_SIZE_FLAG << 1;',
    );
    expect(OUTRANKING_TEXT_FLAG).toBe(RELATIVE_SIZE_FLAG << 1);
  });

  it('reads a distance as the runtime does', () => {
    const own = fs.readFileSync(
      path.join(import.meta.dirname, 'style-index.ts'),
      'utf-8',
    );
    const body = (source: string): string =>
      /export const parseVerticalAlign = [\s\S]*?\n};\n/.exec(source)![0];
    expect(body(runtime())).toBe(body(own));
  });

  it.each([
    ['0.4em', [0.4, 0]],
    [' -0.24EM ', [-0.24, 0]],
    ['.5em', [0.5, 0]],
    ['+3px', [0, 3]],
    ['-0em', [0, 0]],
    ['0', [0, 0]],
    ['baseline', [0, 0]],
    ['super', null],
    ['50%', null],
    ['1rem', null],
    ['calc(1em + 2px)', null],
  ])('reads %s as %j', (value, distance) => {
    expect(parseVerticalAlign(value)).toEqual(distance);
  });

  // The build's <sup> and <sub> rules (issue #682), merged with their
  // smaller size's rule, as both name the tag.
  it('moves the build’s <sup> and <sub>', () => {
    const css = fs.readFileSync(
      path.join(import.meta.dirname, 'styles/html-text-tags.css'),
      'utf-8',
    );
    const index = styleIndexOf([css]);
    expect(index.rules).toEqual(
      expect.arrayContaining([
        [['<sup>'], SMALLER_FLAG | VERTICAL_ALIGN_FLAG],
        [['<sub>'], SMALLER_FLAG | VERTICAL_ALIGN_FLAG],
      ]),
    );
    expect(index.verticalAligns).toEqual([
      [['<sub>'], [], [-0.24, 0], 1, 0, 0],
      [['<sup>'], [], [0.4, 0], 1, 0, 1],
    ]);
  });
});

describe('quotes (issue #821)', () => {
  const quotes = (...stylesheets: string[]) => styleIndexOf(stylesheets).quotes;

  it('is left out where no rule sets quotes', () => {
    expect(styleIndexOf(['.a { color: red }']).quotes).toBeUndefined();
  });

  it('lists each rule’s value, specificity and place', () => {
    expect(
      quotes(
        "._ngtag-q { quotes: '«' '»' '‹' '›' } .card ._ngtag-q { quotes: none }",
        '.plain { quotes: auto; color: red }',
      ),
    ).toEqual([
      [['_ngtag-q'], [], "'«' '»' '‹' '›'", 1000, 0, 0],
      [['_ngtag-q'], [[' ', ['card']]], 'none', 2000, 0, 1],
      [['plain'], [], 'auto', 1000, 1, 2],
    ]);
    // It sets none of the flags.
    expect(styleIndexOf(['.plain { quotes: auto }']).rules).toEqual([]);
  });

  it('ranks an !important one above any other', () => {
    expect(quotes('.a { quotes: none !important }')).toEqual([
      [['a'], [], 'none', 1000 + IMPORTANT_RANK, 0, 0],
    ]);
  });

  it('takes the last declaration a browser keeps', () => {
    expect(
      quotes(
        `.a { quotes: '1' '1'; quotes: '2'; quotes: var(--q); quotes: 12px }`,
        `.b { quotes: none !important; quotes: auto }`,
        `.c { quotes: "\\"" '\\'' "a" 'b' }`,
      ),
    ).toEqual([
      [['a'], [], "'1' '1'", 1000, 0, 0],
      [['b'], [], 'none', 1000 + IMPORTANT_RANK, 1, 1],
      [['c'], [], `"\\"" '\\'' "a" 'b'`, 1000, 2, 2],
    ]);
    // A no-break space is no whitespace in CSS, but part of a word, so it
    // doesn't take the place of the `none` before it.
    expect(
      quotes(`.a { quotes: none; quotes: \u00a0auto; quotes: '«'\u00a0'»' }`),
    ).toEqual([[['a'], [], 'none', 1000, 0, 0]]);
    expect(quotes(`.a { quotes: '«'\t'»' }`)![0]![2]).toBe(`'«'\t'»'`);
    // A rule with none it keeps isn't listed.
    expect(quotes(`.a { quotes: 'x' }`)).toBeUndefined();
  });

  it.each([
    ['an attribute', '.a[data-x]'],
    ['a sibling', '.b + .a'],
  ])('can’t tell the value of a rule with %s', (_, selector) => {
    expect(quotes(`${selector} { quotes: none }`)![0]![2]).toBeNull();
  });

  it.each([
    ['one in a @media', '@media (min-width: 1px) { .a { quotes: none } }'],
    ['a nested one', '.b { .a { quotes: none } }'],
  ])('can’t tell the value of %s', (_, css) => {
    expect(quotes(css)![0]![2]).toBeNull();
  });

  it('leaves out a state’s rule and a pseudo-element’s', () => {
    expect(
      quotes('.a:active { quotes: none } .a::before { quotes: none }'),
    ).toBeUndefined();
  });

  // The runtime reads the rank, so the two must agree.
  it('ranks !important as the runtime does', () => {
    const runtime = fs.readFileSync(
      path.join(
        import.meta.dirname,
        '../../runtime/src/lib/lynx-element/text-flow.ts',
      ),
      'utf-8',
    );
    expect(runtime).toContain('export const IMPORTANT_RANK = 1e9;');
    expect(IMPORTANT_RANK).toBe(1e9);
  });
});

describe('animations (animate.enter and animate.leave)', () => {
  const animations = (...stylesheets: string[]) =>
    styleIndexOf(stylesheets).animations;

  it('is left out where no rule sets an animation or transition', () => {
    expect(animations('.a { color: red }')).toBeUndefined();
  });

  it("indexes each property a rule's subject sets, with its place in the cascade", () => {
    expect(
      animations(
        '.a { color: red; animation: fade 300ms } .b.c, .d > .e { transition-duration: 200ms !important }',
        '#x { animation-name: spin }',
      ),
    ).toEqual([
      [['a'], [], 0, 'fade', 1000, 0, 0],
      [['a'], [], 1, '300ms', 1000, 0, 1],
      [['a'], [], 2, '0s', 1000, 0, 2],
      [['a'], [], 3, '1', 1000, 0, 3],
      [['b', 'c'], [], 5, '200ms', 2000 + IMPORTANT_RANK, 0, 4],
      [['e'], [['>', ['d']]], 5, '200ms', 2000 + IMPORTANT_RANK, 0, 5],
      [['#x'], [], 0, 'spin', 1000000, 1, 6],
    ]);
  });

  it("indexes as unknown what the runtime can't place: @media, nesting, a selector it can't check", () => {
    const values = (css: string) => animations(css)!.map((entry) => entry[3]);
    expect(
      values('@media (min-width: 1px) { .a { animation-duration: 1s } }'),
    ).toEqual([null]);
    expect(values('.p { .a { animation-duration: 1s } }')).toEqual([null]);
    expect(values('.a:not(.b) { animation-duration: 1s }')).toEqual([null]);
    expect(
      values('@media (min-width: 1px) { .a { animation-duration: var(--d) } }'),
    ).toEqual([null]);
  });

  // After a null value, which a runtime from before reads as a timing it
  // can't tell, as it always has, rather than an array for a string.
  it('keeps a var() timing as written, for the runtime to resolve', () => {
    expect(
      animations('.a { animation-duration: var(--d); transition: var(--t) }'),
    ).toEqual([
      [['a'], [], 1, null, 1000, 0, 0, ['var(--d)']],
      [['a'], [], 4, null, 1000, 0, 1, ['var(--t)', 1]],
      [['a'], [], 5, null, 1000, 0, 2, ['var(--t)', 1]],
      [['a'], [], 6, null, 1000, 0, 3, ['var(--t)', 1]],
    ]);
  });

  it('leaves out a state’s rule, a pseudo-element’s and a keyframe’s', () => {
    expect(
      animations(
        '.a:active { animation-duration: 1s } .a::before { animation-duration: 1s } @keyframes k { from { transition-duration: 1s } }',
      ),
    ).toBeUndefined();
  });
});

describe('pageVariables (var() timings)', () => {
  const pageVariables = (...stylesheets: string[]) =>
    styleIndexOf(stylesheets).pageVariables;

  it('is left out where no timing uses var()', () => {
    expect(
      pageVariables('page { --d: 200ms } .a { animation: fade 300ms }'),
    ).toBeUndefined();
    expect(pageVariables('page { --d: 200ms }')).toBeUndefined();
  });

  // Each entry: the value, its rank (the selector's specificity), the
  // stylesheet, and the classes the page needs, in stylesheet order.
  it('lists the values the page and its variants give the variables a timing reads', () => {
    expect(
      pageVariables(
        `page { --ds-duration-quick: 200ms; --ds-ease-enter: ease-out; --unused: 1s }
        page.platform-android { --ds-duration-quick: 150ms }
        page.dark { --ds-ease-enter: linear }
        page.platform-ios.dark { --ds-duration-quick: 250ms !important }
        .animate-rise { animation: rise var(--ds-duration-quick) var(--ds-ease-enter) both }`,
        ':root { --ds-duration-quick: 100ms }',
      ),
    ).toEqual({
      '--ds-duration-quick': [
        ['200ms', 1, 0],
        ['150ms', 1001, 0, ['platform-android']],
        ['250ms', 2001 + IMPORTANT_RANK, 0, ['platform-ios', 'dark']],
        ['100ms', 1000, 1],
      ],
      '--ds-ease-enter': [
        ['ease-out', 1, 0],
        ['linear', 1001, 0, ['dark']],
      ],
    });
  });

  // `@media (prefers-color-scheme: light)` becomes `page:not(.dark)`.
  it('marks a class the page must not have', () => {
    expect(
      pageVariables(
        'page:not(.dark) { --d: 1s } .a { animation-duration: var(--d) }',
      ),
    ).toEqual({ '--d': [['1s', 1001, 0, ['!dark']]] });
  });

  it('takes a rule’s last value of a variable, unless an earlier one is !important', () => {
    expect(
      pageVariables(
        'page { --d: 1s; --d: 2s; --e: 1s !important; --e: 2s } .a { animation: var(--d) var(--e) }',
      ),
    ).toEqual({
      '--d': [['2s', 1, 0]],
      '--e': [['1s', 1 + IMPORTANT_RANK, 0]],
    });
  });

  it('follows the variables a variable reads, and a fallback’s', () => {
    expect(
      pageVariables(
        `page { --quick: 200ms; --enter: var(--quick); --slow: 1s; --other: 2s }
        .a { animation-duration: var(--enter), var(--x, var(--slow)) }`,
      ),
    ).toEqual({
      '--quick': [['200ms', 1, 0]],
      '--enter': [['var(--quick)', 1, 0]],
      '--slow': [['1s', 1, 0]],
    });
  });

  // An element under `.card` reads its value, which the runtime can't tell
  // without matching `.card`, so it reads none.
  it("marks as unknown a variable set where the runtime can't follow it", () => {
    expect(
      pageVariables(
        `page { --a: 1s; --b: 1s; --c: 1s; --d: 1s }
        .card { --a: 2s }
        @media (min-width: 600px) { page { --b: 2s } }
        page > view { --c: 2s }
        page:active { --d: 2s }
        .x { animation-duration: var(--a), var(--b), var(--c), var(--d) }`,
      ),
    ).toEqual({ '--a': null, '--b': null, '--c': null, '--d': null });
  });

  it('counts only a page selector it can check all of', () => {
    const variablesOf = (selector: string) =>
      pageVariables(
        `${selector} { --d: 1s } .x { animation-duration: var(--d) }`,
      )?.['--d'];
    expect(variablesOf('page/* a comment */.dark')).toEqual([
      ['1s', 1001, 0, ['dark']],
    ]);
    for (const selector of [
      'page:not(.a, .b)',
      'page:not()',
      'page:not(.a.b)',
      'page:not(view)',
      'page::before',
      '.dark',
    ]) {
      expect(variablesOf(selector)).toBeNull();
    }
    // A selector it can't parse styles nothing.
    expect(variablesOf('a!b')).toBeUndefined();
  });

  // Tailwind 4's theme is on `:root`, and its utilities read it.
  it("reads Tailwind's animate-* utilities from its :root theme", () => {
    const index = styleIndexOf([
      ':root { --animate-spin: spin 1s linear infinite; --spacing: 0.25rem } .animate-spin { animation: var(--animate-spin) }',
    ]);
    expect(index.pageVariables).toEqual({
      '--animate-spin': [['spin 1s linear infinite', 1000, 0]],
    });
    expect(index.animations![1]).toEqual([
      ['animate-spin'],
      [],
      1,
      null,
      1000,
      0,
      1,
      ['var(--animate-spin)', 1],
    ]);
  });
});

describe('attributes', () => {
  it('is left out where no rule has an attribute selector’s class', () => {
    expect(styleIndexOf(['.a { color: red; }']).attributes).toBeUndefined();
  });

  it('lists the condition of each class, by attribute, once', () => {
    const css = rewrite(`.btn[disabled] { opacity: 0.5; }
:root[data-theme='dark'] .card { color: white; }
[data-theme=light] .card, .x[disabled] { color: black; }
[aria-expanded="true" i] > .icon { transform: rotate(90deg); }
.a:not([data-theme^=hi]) { color: red; }
@media (min-width: 1px) { [lang|=en] { color: blue; } }`);
    expect(styleIndexOf([css]).attributes).toEqual({
      'aria-expanded': [['_ngattr_aria-expanded_Etrue_I', '=', 'true', 1]],
      'data-theme': [
        ['_ngattr_data-theme_Edark', '=', 'dark'],
        ['_ngattr_data-theme_Elight', '=', 'light'],
        ['_ngattr_data-theme_Phi', '^=', 'hi'],
      ],
      disabled: [['_ngattr_disabled']],
      lang: [['_ngattr_lang_Den', '|=', 'en']],
    });
  });

  it('lists an attribute named as an Object property, as any other', () => {
    expect(
      styleIndexOf([rewrite('[constructor] { color: red; }')]).attributes,
    ).toEqual({ constructor: [['_ngattr_constructor']] });
  });

  it('leaves out a class it can’t read a condition from', () => {
    expect(
      styleIndexOf(['._ngattr_x_Zq { color: red; }']).attributes,
    ).toBeUndefined();
  });

  it('reads the classes the same in whatever order the stylesheets come', () => {
    const a = rewrite('[data-x=a] { color: red; }');
    const b = rewrite('[data-x=b] { color: red; } [data-y] { color: red; }');
    expect(JSON.stringify(styleIndexOf([a, b]).attributes)).toBe(
      JSON.stringify(styleIndexOf([b, a]).attributes),
    );
  });

  it('counts an attribute selector’s class for the text styles, as any class', () => {
    expect(
      styleIndexOf([rewrite('[data-tone=muted] { color: gray; }')]).rules,
    ).toEqual([[['_ngattr_data-tone_Emuted'], COLOR]]);
  });

  it('adds nothing to the statement of an app without attribute selectors', () => {
    expect(styleIndexStatement(styleIndexOf(['.a { color: red; }']))).toBe(
      'globalThis["__angularLynxStyleIndex"]={"rules":[[["a"],1]]};',
    );
  });
});

describe('displays and visibilities (display: none on iOS)', () => {
  const index = (...stylesheets: string[]) => styleIndexOf(stylesheets);

  it('is left out where no rule sets display or visibility', () => {
    const { displays, visibilities } = index('.a { color: red }');
    expect(displays).toBeUndefined();
    expect(visibilities).toBeUndefined();
  });

  it("indexes each rule's display, 1 for none, with its place in the cascade", () => {
    expect(
      index(
        '.hidden { display: none } .a.b, .c > .d { display: flex !important }',
        '#x { display: NONE; color: red }',
      ).displays,
    ).toEqual([
      [['hidden'], [], 1, 1000, 0, 0],
      [['a', 'b'], [], 0, 2000 + IMPORTANT_RANK, 0, 1],
      [['d'], [['>', ['c']]], 0, 2000 + IMPORTANT_RANK, 0, 2],
      [['#x'], [], 1, 1000000, 1, 3],
    ]);
  });

  it('takes the display a browser keeps: the last, an !important one first', () => {
    expect(
      index(
        '.a { display: none; display: flex }',
        '.b { display: none !important; display: flex }',
      ).displays,
    ).toEqual([
      [['a'], [], 0, 1000, 0, 0],
      [['b'], [], 1, 1000 + IMPORTANT_RANK, 1, 1],
    ]);
  });

  it.each([
    ['a var()', '.a { display: var(--d) }'],
    ['a CSS-wide keyword', '.a { display: inherit }'],
    ['an attribute', '.a[data-x] { display: none }'],
    ['a sibling', '.b + .a { display: none }'],
    ['one in a @media', '@media (min-width: 1px) { .a { display: none } }'],
    ['a nested one', '.b { .a { display: none } }'],
  ])('can’t tell the display of %s', (_, css) => {
    expect(index(css).displays![0]![2]).toBeNull();
  });

  it('leaves out a state’s rule and a pseudo-element’s', () => {
    const { displays, visibilities } = index(
      '.a:active { display: none; visibility: hidden }',
      '.a::before { display: none; visibility: hidden }',
    );
    expect(displays).toBeUndefined();
    expect(visibilities).toBeUndefined();
  });

  it('indexes each rule that sets visibility, wherever it is', () => {
    expect(
      index(
        '.a { visibility: visible } .b { visibility: hidden !important }',
        '@media (min-width: 1px) { .c .d { visibility: collapse } }',
      ).visibilities,
    ).toEqual([
      [['a'], [], 1000, 0, 0],
      [['b'], [], 1000 + IMPORTANT_RANK, 0, 1],
      [['d'], [[' ', ['c']]], 2000, 1, 2],
    ]);
  });

  it('ranks a rule with any !important visibility above the rest', () => {
    expect(
      index('.a { visibility: hidden !important; visibility: visible }')
        .visibilities,
    ).toEqual([[['a'], [], 1000 + IMPORTANT_RANK, 0, 0]]);
  });

  it('indexes a rule that sets both in each list', () => {
    const { displays, visibilities, rules } = index(
      '.a { display: none; visibility: hidden }',
    );
    expect(displays).toEqual([[['a'], [], 1, 1000, 0, 0]]);
    expect(visibilities).toEqual([[['a'], [], 1000, 0, 0]]);
    // `none` lays out no children, so it's no layout rule.
    expect(rules).toEqual([]);
  });
});
