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

  it('warns about nothing without animation rules', () => {
    expect(
      unresolvedAnimateClassWarnings(
        classes,
        styleIndexOf(['.a { color: red }']),
      ),
    ).toEqual([]);
  });
});
