import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  scanCompiledOutputForAnimateClasses,
  unresolvedAnimateClassWarnings,
} from './animate-classes.js';
import { styleIndexOf } from './style-index.js';

const file = path.join(process.cwd(), 'src/app/app.ts');

describe('scanCompiledOutputForAnimateClasses', () => {
  it("reads the classes of each static animate.enter and animate.leave in Angular's output", () => {
    const code = `
      i0.ɵɵanimateEnter("fade-in  slide");
      i0.ɵɵanimateLeave('fade-out');
      i0.ɵɵanimateEnter(ctx.classes);
      i0.ɵɵanimateLeaveListener(function () {});
    `;
    expect(
      scanCompiledOutputForAnimateClasses(
        new Map<string, string | Uint8Array>([
          [file, code],
          ['/app/other.ts', new TextEncoder().encode('ɵɵanimateLeave("x")')],
          ['/app/node_modules/lib/index.js', 'ɵɵanimateEnter("lib")'],
          ['/app/plain.ts', 'export const a = 1;'],
        ]),
      ),
    ).toEqual(
      new Map([
        [file, new Set(['fade-in', 'slide', 'fade-out'])],
        ['/app/other.ts', new Set(['x'])],
      ]),
    );
  });

  it('reads nothing from a call with no classes', () => {
    expect(
      scanCompiledOutputForAnimateClasses(
        new Map([[file, 'ɵɵanimateEnter("  ")']]),
      ).size,
    ).toBe(0);
  });
});

describe('unresolvedAnimateClassWarnings', () => {
  const classes = new Map([[file, new Set(['fade-in', 'fade-out', 'other'])]]);

  it("warns about the classes a rule sets a timing for that the runtime can't tell", () => {
    const index = styleIndexOf([
      '.fade-in { animation: fade 300ms }',
      '@media (min-width: 600px) { .fade-out { animation-duration: 1s } }',
      '.box { transition-duration: var(--d) }',
      '.fade-in { transition-duration: var(--d) }',
      'page { --d: 1s }',
    ]);
    const warnings = unresolvedAnimateClassWarnings(classes, index);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(path.join('src', 'app', 'app.ts'));
    expect(warnings[0]).toContain('"fade-out"');
  });

  // The runtime can't tell which stylesheet comes later in Lynx's, so it
  // reads no timing where their winning rules disagree.
  it('warns about a class whose stylesheets give it different timings', () => {
    const index = styleIndexOf([
      '.fade-in { animation: fade 300ms }',
      '.fade-in { animation: fade 500ms } .fade-out { animation: out 1s }',
      '.fade-out { animation: out 1s }',
    ]);
    const warnings = unresolvedAnimateClassWarnings(classes, index);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('"fade-in"');
  });

  it('takes the last rule in a stylesheet, as the runtime does', () => {
    const index = styleIndexOf([
      '.fade-in { animation-duration: 1s } .fade-in { animation-duration: 300ms }',
      '.fade-in { animation-duration: 300ms }',
    ]);
    expect(unresolvedAnimateClassWarnings(classes, index)).toEqual([]);
  });

  // The runtime resolves them from the page's values (see
  // page-variables.ts).
  it("doesn't warn about a var() timing whose variables the page sets", () => {
    const index = styleIndexOf([
      `page { --quick: 200ms; --enter: var(--quick) }
      page.platform-android { --quick: 150ms }
      .fade-in { animation: fade var(--enter) both }
      .fade-out { transition: opacity var(--missing, var(--quick)) }`,
      ':root { --animate-spin: spin 1s linear infinite } .other { animation: var(--animate-spin) }',
    ]);
    expect(unresolvedAnimateClassWarnings(classes, index)).toEqual([]);
  });

  it('warns about a var() timing whose variable no page rule sets', () => {
    const index = styleIndexOf([
      `.card { --set-elsewhere: 1s }
      page { --cycle: var(--cycle) }
      .fade-in { animation: fade var(--missing) both }
      .fade-out { animation-duration: var(--set-elsewhere, 1s) }
      .other { animation-duration: var(--cycle) }`,
    ]);
    const warnings = unresolvedAnimateClassWarnings(classes, index);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain('"fade-in"');
    expect(warnings[0]).toContain('a variable no page rule sets');
    expect(warnings[1]).toContain('"fade-out"');
    expect(warnings[2]).toContain('"other"');
    // An index with no page variables at all.
    expect(
      unresolvedAnimateClassWarnings(
        classes,
        styleIndexOf(['.fade-in { animation-duration: var(--d) }']),
      ),
    ).toHaveLength(1);
  });

  // The build resolves a timing as the runtime does (its
  // animation-timing.ts, the same code), on each state of the page the
  // variables' rules name, so it warns where the runtime gives no value.
  describe("warns where the runtime can't resolve a var() timing", () => {
    const warned = (...stylesheets: string[]) =>
      unresolvedAnimateClassWarnings(classes, styleIndexOf(stylesheets)).map(
        (warning) => /"([^"]+)"/.exec(warning)![1],
      );

    it('where two stylesheets give a variable different values', () => {
      expect(
        warned(
          'page { --d: 1s; --e: 1s } .fade-in { animation: fade var(--d) }',
          'page { --d: 2s; --e: 1s } .fade-out { animation: fade var(--e) }',
        ),
      ).toEqual(['fade-in']);
    });

    it('where its value is a CSS-wide keyword', () => {
      expect(
        warned(
          `page { --d: inherit }
          .fade-in { animation-duration: var(--d) }
          .fade-out { animation-duration: var(--x, inherit) }`,
        ),
      ).toEqual(['fade-in', 'fade-out']);
    });

    it('where no one state of the page sets every variable it reads', () => {
      expect(
        warned(
          `page.dark { --a: 1s; --c: 2s }
          page:not(.dark) { --b: 1s }
          page.platform-ios { --d: 1s }
          .fade-in { animation: fade var(--a) var(--b) }
          .fade-out { animation: fade var(--a) var(--c) }
          .other { animation: fade var(--a) var(--d) }`,
        ),
      ).toEqual(['fade-in']);
    });

    it('where a variable is in a cycle, through a fallback or not', () => {
      expect(
        warned(
          `page { --d: var(--d); --a: 200ms; --b: var(--a, var(--b)) }
          .fade-in { animation-duration: var(--d, 1s) }
          .fade-out { animation-duration: var(--b) }`,
        ),
      ).toEqual(['fade-in', 'fade-out']);
    });

    it("where a variable's value would run into what follows it", () => {
      expect(
        warned(
          `page { --n: 200; --t: 200ms }
          .fade-in { animation: fade var(--n)ms both }
          .fade-out { animation-duration: var(--n)ms }
          .other { animation: fade var(--t) both }`,
        ),
      ).toEqual(['fade-in', 'fade-out']);
    });

    it('but not where a variable reads another twice', () => {
      expect(
        warned(
          'page { --a: 1s; --b: var(--a) var(--a) } .fade-in { animation: fade var(--b) }',
        ),
      ).toEqual([]);
    });

    it('where the shorthand it makes is invalid', () => {
      expect(
        warned(
          'page { --d: slide 1s } .fade-in { animation: fade var(--d) both }',
        ),
      ).toEqual(['fade-in']);
    });

    // Each variable is resolved once for each state, not once for each
    // way to reach it: two rules a level, 40 levels deep, would be 2^40.
    it('in time, however long a chain of variables that never resolves', () => {
      const chain = Array.from(
        { length: 40 },
        (_, i) => `page.dark, page:not(.dark) { --v${i + 1}: var(--v${i}) }`,
      ).join('\n');
      expect(
        warned(`${chain} .fade-in { animation-duration: var(--v40) }`),
      ).toEqual(['fade-in']);
    });

    it("where the variables' rules name too many classes to try", () => {
      const rules = Array.from(
        { length: 11 },
        (_, i) => `page.c${i} { --d: 1s }`,
      ).join(' ');
      expect(
        warned(`${rules} .fade-in { animation-duration: var(--d) }`),
      ).toEqual(['fade-in']);
    });
  });

  it('warns about nothing without animation rules', () => {
    expect(
      unresolvedAnimateClassWarnings(
        classes,
        styleIndexOf(['.a { color: red }']),
      ),
    ).toEqual([]);
  });
});
