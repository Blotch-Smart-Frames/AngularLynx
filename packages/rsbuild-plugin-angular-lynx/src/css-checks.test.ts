// cspell:words EAEE
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import postcss, { type AcceptedPlugin, type Plugin } from 'postcss';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  applyCssChecks,
  createCssFindingCollector,
  type CssChecks,
  CssChecksPlugin,
  cssCheckMessages,
  cssChecksForLynx,
  type CssFinding,
  groupFindings,
  locateFindings,
  resolveCssChecks,
} from './css-checks.js';
import { attributeSelectorsForLynx } from './attribute-selectors.js';
import { tailwindForLynx } from './tailwind-v4/index.js';

/** A folder of the files a test writes, removed when the tests end. */
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'css-checks-'));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

/**
 * Writes a file into the test folder.
 *
 * @param name - Its path in the folder.
 * @param text - Its text.
 * @returns Its absolute path.
 */
const write = (name: string, text: string): string => {
  const file = path.join(folder, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};

/**
 * The component that imports each component stylesheet, keyed by the
 * stylesheet's normalized path, as the reporter keys it.
 *
 * @param entries - Each stylesheet and its component.
 * @returns The map.
 */
const componentsOf = (
  entries: ReadonlyArray<readonly [string, string]>,
): Map<string, string> =>
  new Map(
    entries.map(([stylesheet, component]) => [
      path.normalize(stylesheet),
      component,
    ]),
  );

/**
 * The file Angular's build writes a component's styles to: the module's
 * path, the component's class and the stylesheet's index.
 *
 * @param module - The module's path, with `__` for each separator.
 * @param className - The component's class.
 * @param index - The stylesheet's index among the component's.
 * @returns Its path.
 */
const cacheOf = (module: string, className: string, index = 0): string =>
  `/app/node_modules/.cache/angular-lynx-css/${module}.${className}.${index}.css`;

/**
 * The findings the check records for a stylesheet, run through PostCSS
 * after `before`, as the build's own plugins run before it.
 *
 * @param css - The stylesheet's text, as PostCSS gets it.
 * @param from - Its file.
 * @param before - The plugins that run first.
 * @returns What the collector holds for it.
 */
const check = async (
  css: string,
  from: string | undefined,
  before: AcceptedPlugin[] = [],
): Promise<CssFinding[]> => {
  const collector = createCssFindingCollector();
  await postcss([...before, cssChecksForLynx(collector)]).process(css, {
    from,
  });
  return from ? collector.findingsIn([from]) : [];
};

describe('resolveCssChecks', () => {
  it("is 'warning' unless something says otherwise", () => {
    expect(resolveCssChecks(undefined, undefined)).toBe('warning');
    expect(resolveCssChecks(undefined, {})).toBe('warning');
  });

  it("takes angular.json's build option, and the plugin's over it", () => {
    expect(resolveCssChecks(undefined, { cssChecks: 'error' })).toBe('error');
    expect(resolveCssChecks('off', { cssChecks: 'error' })).toBe('off');
  });

  it('refuses a level it doesn’t know', () => {
    expect(() => resolveCssChecks(undefined, { cssChecks: 'loud' })).toThrow(
      `pluginAngularLynx(): cssChecks must be 'warning', 'error' or 'off', not "loud".`,
    );
  });
});

describe('createCssFindingCollector', () => {
  const float: CssFinding = {
    property: 'float',
    reason: 'property',
    file: '/app/a.css',
  };

  it('keeps each stylesheet’s findings, in place of the last', () => {
    const collector = createCssFindingCollector();
    collector.record('/app/a.css', [float]);
    collector.record('/app/b.css', [{ ...float, file: '/app/b.css' }]);
    expect(collector.has('/app/./a.css')).toBe(true);
    expect(
      collector.findingsIn(['/app/b.css', '/app/a.css', '/app/c.css']),
    ).toEqual([{ ...float, file: '/app/b.css' }, float]);
    collector.record('/app/a.css', []);
    expect(collector.has('/app/a.css')).toBe(false);
  });
});

describe('cssChecksForLynx', () => {
  it('finds the properties Lynx lacks and the keywords it doesn’t take, where they’re written', async () => {
    const css = [
      '.a {',
      '  float: left;',
      '  display: inline;',
      '  display: flex;',
      '  --gap: 4px;',
      '  white-space: inherit;',
      '  width: var(--w);',
      '  quotes: "«" "»";',
      '  -webkit-line-clamp: 2;',
      '}',
      '@font-face { font-family: X; src: url(x.ttf); font-display: swap; }',
      '@media (min-width: 600px) { .b { FLOAT: Right; } }',
    ].join('\n');
    const file = write('src/plain.css', css);
    expect(await check(css, file)).toEqual([
      {
        property: 'float',
        reason: 'property',
        file,
        start: { line: 2, column: 3 },
      },
      {
        property: 'display',
        reason: 'keyword',
        value: 'inline',
        file,
        start: { line: 3, column: 3 },
      },
      {
        property: '-webkit-line-clamp',
        reason: 'property',
        file,
        start: { line: 9, column: 3 },
      },
      {
        property: 'float',
        reason: 'property',
        file,
        start: { line: 12, column: 34 },
      },
    ]);
  });

  it('reads a file that starts with a byte order mark', async () => {
    const file = write('src/bom.css', '﻿.a { float: left; }');
    expect(await check('﻿.a { float: left; }', file)).toEqual([
      {
        property: 'float',
        reason: 'property',
        file,
        start: { line: 1, column: 6 },
      },
    ]);
  });

  it('records nothing for CSS that comes from no file', async () => {
    const collector = createCssFindingCollector();
    const record = vi.spyOn(collector, 'record');
    const result = await postcss([cssChecksForLynx(collector)]).process(
      '.a { float: left; }',
      { from: undefined },
    );
    expect(result.css).toBe('.a { float: left; }');
    expect(record).not.toHaveBeenCalled();
  });

  it('places a declaration a plugin wrote in the stylesheet', async () => {
    const add: Plugin = {
      postcssPlugin: 'add',
      Once(root) {
        root.append(
          postcss
            .rule({ selector: '.added' })
            .append({ prop: 'float', value: 'left' }),
        );
      },
    };
    expect(await check('', '/app/src/empty.css', [add])).toEqual([
      { property: 'float', reason: 'property', file: '/app/src/empty.css' },
    ]);
  });

  it('looks for a declaration a plugin parsed from no file in the stylesheet', async () => {
    const add: Plugin = {
      postcssPlugin: 'add',
      Once(root) {
        root.append(postcss.parse('.added { float: left; }'));
      },
    };
    const css = '.mine {\n  float: left;\n}\n';
    const file = write('src/parsed.css', css);
    expect(await check(css, file, [add])).toEqual([
      {
        property: 'float',
        reason: 'property',
        file,
        start: { line: 2, column: 3 },
      },
    ]);
  });

  it('leaves out what Tailwind generated: rules at a @tailwind directive, and its own stylesheets', async () => {
    // Tailwind 3 gives what it generates the source of its directive.
    const generate: Plugin = {
      postcssPlugin: 'generate',
      Once(root) {
        root.walkAtRules('tailwind', (directive) => {
          directive.replaceWith(
            postcss
              .rule({ selector: '.uppercase', source: directive.source })
              .append({
                prop: 'text-transform',
                value: 'uppercase',
                source: directive.source,
              }),
          );
        });
      },
    };
    // A rule on the directive's line is the app's all the same.
    const css =
      '@tailwind utilities; .same { float: left; }\n.mine { float: left; }';
    const file = write('src/tailwind-3.css', css);
    expect(await check(css, file, [generate])).toEqual([
      {
        property: 'float',
        reason: 'property',
        file,
        start: { line: 1, column: 30 },
      },
      {
        property: 'float',
        reason: 'property',
        file,
        start: { line: 2, column: 9 },
      },
    ]);
    expect(
      await check(
        'html { -webkit-text-size-adjust: 100%; }',
        '/app/node_modules/tailwindcss/index.css',
      ),
    ).toEqual([]);
  });

  it('places a declaration through the stylesheet’s source map, and leaves one it doesn’t map', async () => {
    const less = path.join(folder, 'src/map.less');
    const css = '.a {\n  float: left;\n  widows: 2;\n}';
    const collector = createCssFindingCollector();
    // Line 2 of the CSS is line 3 of the .less file; line 3 isn't mapped.
    await postcss([cssChecksForLynx(collector)]).process(css, {
      from: path.join(folder, 'src/map.css'),
      map: {
        prev: {
          version: 3,
          sources: ['map.less'],
          names: [],
          mappings: 'AAAA;EAEE',
        },
      },
    });
    expect(collector.findingsIn([path.join(folder, 'src/map.css')])).toEqual([
      {
        property: 'float',
        reason: 'property',
        file: less,
        start: { line: 3, column: 3 },
      },
    ]);
  });

  it('leaves the line of a preprocessor’s output, or of a component’s styles, to be looked for', async () => {
    expect(await check('.a { float: left; }', '/app/src/a.scss')).toEqual([
      { property: 'float', reason: 'property', file: '/app/src/a.scss' },
    ]);
    const cached = write(
      'node_modules/.cache/angular-lynx-css/src__a.A.0.css',
      '.a { float: left; }',
    );
    expect(await check('.a { float: left; }', cached)).toEqual([
      { property: 'float', reason: 'property', file: cached },
    ]);
  });

  it('leaves out a utility Tailwind 4 generated in a component’s styles, and keeps what the component declares', async () => {
    // A production build: what Tailwind compiled, minified and parsed again
    // with the component stylesheet's name, and no map back to it.
    const cached = write(
      'node_modules/.cache/angular-lynx-css/src__tw.Tw.0.css',
      '@import "tailwindcss";\n@source inline("float-none");\n.mine { float: right; }\n',
    );
    const imported = write(
      'src/imported.css',
      '.imported {\n  float: left;\n}\n',
    );
    const dependencies: Plugin = {
      postcssPlugin: 'dependencies',
      Once(_root, { result }) {
        result.messages.push({
          type: 'dependency',
          plugin: 'test',
          file: imported,
        });
      },
    };
    const minified = (...rules: string[]): Promise<CssFinding[]> =>
      check(rules.join(''), cached, [dependencies]);
    // The utilities set float too, to values no one wrote.
    expect(
      await minified(
        '.float-none{float:none}',
        '.imported{float:left}',
        '.mine{float:right}',
        '.float-start{float:inline-start}',
      ),
    ).toEqual([
      {
        property: 'float',
        reason: 'property',
        file: imported,
        start: { line: 2, column: 3 },
      },
      // Looked for in the component when it's reported.
      { property: 'float', reason: 'property', file: cached },
    ]);
    // Without the declarations the build kept, nothing is the author's.
    expect(
      await minified(
        '.float-none{float:none}',
        '.float-start{float:inline-start}',
      ),
    ).toEqual([]);
  });

  it('takes a generated declaration for no author’s that sets another value, and an authored one for its author’s, however the minifier wrote its value', async () => {
    // Tailwind 4's @reference reads a file without adding its CSS.
    const referenced = write(
      'src/referenced.css',
      '.unused {\n  float: right;\n}\n',
    );
    const file = write(
      'src/kept.css',
      '@import "tailwindcss";\n@reference "./referenced.css";\n.kept {\n  border-spacing: 0px 0.50EM;\n  float: Right;\n  -webkit-line-clamp: var( --lines , 2 );\n}\n.short {\n  border-spacing: 1px 1px;\n  inset: 0px auto 0 auto;\n  scroll-margin: 1px 2px 3px 2px;\n  accent-color: white;\n}\n.tint {\n  accent-color: rgba(0,0,0,0.5);\n  will-change: transform , opacity;\n}\n',
    );
    const dependencies: Plugin = {
      postcssPlugin: 'dependencies',
      Once(_root, { result }) {
        result.messages.push({
          type: 'dependency',
          plugin: 'test',
          file: referenced,
        });
      },
    };
    expect(
      await check('.float-left{float:left}', file, [dependencies]),
    ).toEqual([]);
    expect(
      await check(
        '.float-left{float:left}.kept{border-spacing:0 .5em;float:Right;-webkit-line-clamp:var(--lines,2)}.short{border-spacing:1px;inset:0 auto;scroll-margin:1px 2px 3px;accent-color:#fff}.tint{accent-color:#00000080;will-change:transform, opacity}',
        file,
        [dependencies],
      ),
    ).toEqual([
      {
        property: 'border-spacing',
        reason: 'property',
        file,
        start: { line: 4, column: 3 },
      },
      {
        property: 'float',
        reason: 'property',
        file,
        start: { line: 5, column: 3 },
      },
      {
        property: '-webkit-line-clamp',
        reason: 'property',
        file,
        start: { line: 6, column: 3 },
      },
      // Lightning CSS writes a side or a pair that repeats once, and a color
      // in its shortest form.
      ...[
        ['border-spacing', 9],
        ['inset', 10],
        ['scroll-margin', 11],
        ['accent-color', 12],
        ['accent-color', 15],
        ['will-change', 16],
      ].map(([property, line]) => ({
        property,
        reason: 'property',
        file,
        start: { line, column: 3 },
      })),
    ]);
  });

  it('takes repeats out of a value only for a property whose omitted sides repeat', async () => {
    const referenced = write(
      'src/counters.css',
      '.unused {\n  counter-increment: a a;\n}\n',
    );
    const file = write(
      'src/spacing.css',
      '@import "tailwindcss";\n@reference "./counters.css";\n.gap {\n  border-spacing: 1px 1px;\n}\n',
    );
    const dependencies: Plugin = {
      postcssPlugin: 'dependencies',
      Once(_root, { result }) {
        result.messages.push({
          type: 'dependency',
          plugin: 'test',
          file: referenced,
        });
      },
    };
    // `counter-increment: a a` counts `a` up twice, so it isn't `a`.
    expect(
      await check(
        '.\\[counter-increment\\:a\\]{counter-increment:a}.gap{border-spacing:1px}',
        file,
        [dependencies],
      ),
    ).toEqual([
      {
        property: 'border-spacing',
        reason: 'property',
        file,
        start: { line: 4, column: 3 },
      },
    ]);
  });

  it('takes a generated declaration that sets the same value as one the app wrote for no author’s, unless their rules name something in common', async () => {
    // An unused utility of the app's, a rule in a file @reference reads, and
    // utilities that set what they set, each with no rule of the app's: in
    // Tailwind 4's production build, without source maps, every declaration
    // claims the stylesheet.
    const referenced = write(
      'src/referenced-rules.css',
      '.card .pin {\n  float: left;\n}\n@media print {\n  div.boxed {\n    float: right;\n  }\n}\n.pin:: {\n  clear: left;\n}\n:nth-child(2n + 1) {\n  clear: right;\n}\n:not(.lone) {\n  clear: none;\n}\nhtml[data-theme=dark] {\n  float: none;\n  color: red;\n}\nhtml:root[data-theme=light] {\n  float: inherit;\n  color: blue;\n}\n',
    );
    const file = write(
      'src/utilities.css',
      '@import "tailwindcss";\n@reference "./referenced-rules.css";\n@utility pin-left {\n  float: left;\n}\n@utility tab-* {\n  clear: both;\n  tab-size: --value(integer);\n}\n:root {\n  text-transform: uppercase;\n}\n@keyframes spin {\n  from {\n    -webkit-line-clamp: 2;\n  }\n}\n',
    );
    const dependencies: Plugin = {
      postcssPlugin: 'dependencies',
      Once(_root, { result }) {
        result.messages.push({
          type: 'dependency',
          plugin: 'test',
          file: referenced,
        });
      },
    };
    /**
     * The findings for Tailwind's output, as the build runs: lowered, which
     * drops each of these declarations, with the rule it was in, and then
     * its attribute selectors rewritten.
     *
     * @param css - What Tailwind wrote, minified.
     * @returns The findings.
     */
    const built = (css: string): Promise<CssFinding[]> =>
      check(css, file, [
        dependencies,
        tailwindForLynx({ assumeTailwind: true }),
        attributeSelectorsForLynx(),
      ]);
    /**
     * A finding of a property, at a line.
     *
     * @param line - The line.
     * @param property - The property.
     * @param where - The file.
     * @returns The finding.
     */
    const at = (
      line: number,
      property = 'float',
      where = file,
    ): CssFinding => ({
      property,
      reason: 'property',
      file: where,
      start: { line, column: 3 },
    });
    expect(
      await built('.float-left{float:left}.float-right{float:right}'),
    ).toEqual([]);
    // The utility, as Tailwind writes it with a variant or !important, and
    // the rules the referenced file wrote.
    expect(await built('.hover\\:pin-left:hover{float:left}')).toEqual([at(4)]);
    expect(await built('.pin-left\\!{float:left!important}')).toEqual([at(4)]);
    expect(
      await built(
        '.card .pin{float:left}@media print{._ngtag-div.boxed{float:right}}',
      ),
    ).toEqual([
      at(2, 'float', referenced),
      {
        ...at(6, 'float', referenced),
        start: { line: 6, column: 5 },
      },
    ]);
    // The names in a selector's arguments, as the lowering found them before
    // the attribute selectors were rewritten (`html[…]` is `page` and a
    // class after), but not an `:nth-child()`'s, which Lightning CSS writes
    // another way.
    expect(await built('.other{clear:none}')).toEqual([]);
    expect(
      await built(
        ':not(.lone){clear:none}:nth-child(odd){clear:right}html[data-theme=dark]{color:red;float:none}html:root[data-theme=light]{color:#00f;float:inherit}',
      ),
    ).toEqual([
      at(16, 'clear', referenced),
      at(13, 'clear', referenced),
      at(19, 'float', referenced),
      at(23, 'float', referenced),
    ]);
    // A functional utility's classes are its name and a value, a rule that
    // names nothing, or that postcss-selector-parser can't read, can match
    // anything, and a keyframe's selector is a time: each may be the
    // output's, whatever its rule.
    expect(await built('.clear-left{clear:left}')).toEqual([
      at(10, 'clear', referenced),
    ]);
    expect(
      await built(
        '.clear-both{clear:both}.uppercase{text-transform:uppercase}@keyframes spin{0%{-webkit-line-clamp:2}}',
      ),
    ).toEqual([
      at(7, 'clear'),
      at(11, 'text-transform'),
      { ...at(15, '-webkit-line-clamp'), start: { line: 15, column: 5 } },
    ]);
  });

  it('takes a utility the app @applies for its author’s under any rule', async () => {
    const file = write(
      'src/applied.css',
      '@import "tailwindcss";\n@utility stick-left {\n  float: left;\n}\n.btn {\n  @apply hover:stick-left;\n}\n',
    );
    const dependencies: Plugin = {
      postcssPlugin: 'dependencies',
      Once(_root, { result }) {
        // One that can't be parsed, and one that can't be read, apply nothing.
        for (const dependency of [
          write('src/unclosed.css', '.a {'),
          '/app/src/missing.css',
        ]) {
          result.messages.push({
            type: 'dependency',
            plugin: 'test',
            file: dependency,
          });
        }
      },
    };
    expect(
      await check('.btn:hover{float:left}', file, [
        dependencies,
        tailwindForLynx({ assumeTailwind: true }),
      ]),
    ).toEqual([
      {
        property: 'float',
        reason: 'property',
        file,
        start: { line: 3, column: 3 },
      },
    ]);
  });

  it('reads a color name as a color only for a property that takes one', async () => {
    const referenced = write(
      'src/names.css',
      '.named {\n  counter-increment: aqua;\n  list-style: aqua;\n  list-style-image: url(aqua);\n  accent-color: aqua;\n}\n',
    );
    const file = write(
      'src/names-used.css',
      '@import "tailwindcss";\n@reference "./names.css";\n',
    );
    const dependencies: Plugin = {
      postcssPlugin: 'dependencies',
      Once(_root, { result }) {
        result.messages.push({
          type: 'dependency',
          plugin: 'test',
          file: referenced,
        });
      },
    };
    // `aqua` and `cyan` are one color, but two counters, two counter styles
    // and two files.
    expect(
      await check(
        '.named{counter-increment:cyan;list-style:cyan;list-style-image:url(cyan);accent-color:cyan}',
        file,
        [dependencies],
      ),
    ).toEqual([
      expect.objectContaining({ property: 'accent-color', file: referenced }),
    ]);
  });

  it('finishes when a file it reads declares a color too large to evaluate', async () => {
    const referenced = write(
      'src/huge.css',
      '.unused {\n  accent-color: oklab(.5 1e400 1);\n  accent-color: oklab(.5 1.7e308 1.7e308);\n}\n',
    );
    const file = write(
      'src/accent.css',
      '@import "tailwindcss";\n@reference "./huge.css";\n',
    );
    const dependencies: Plugin = {
      postcssPlugin: 'dependencies',
      Once(_root, { result }) {
        result.messages.push({
          type: 'dependency',
          plugin: 'test',
          file: referenced,
        });
      },
    };
    expect(
      await check('.\\[accent-color\\:red\\]{accent-color:red}', file, [
        dependencies,
      ]),
    ).toEqual([]);
  });

  it('reports what the Tailwind 4 lowering dropped, where the app wrote it', async () => {
    const css = '.a {\n  float: left;\n  translate: 1px;\n}';
    const file = write('src/tailwind-4.css', css);
    expect(
      await check(css, file, [tailwindForLynx({ assumeTailwind: true })]),
    ).toEqual([
      {
        property: 'float',
        reason: 'property',
        file,
        start: { line: 2, column: 3 },
      },
    ]);
  });

  it('finds each color an opacity modifier needs a channel variable for, once a stylesheet, where the stylesheet sets it', async () => {
    // On page, as the guide sets it: a variable set on :root resolves in a
    // custom property (the ring's), which then needs no channel variable.
    const css = [
      'page {',
      '  --brand: #e11d48;',
      '  --ok: red;',
      '  --ok-rgb: 255, 0, 0;',
      '}',
      '.bg-brand\\/50 { background-color: color-mix(in oklab, var(--brand) 50%, transparent); }',
      '.ring-brand\\/50 { --tw-ring-color: color-mix(in oklab, var(--brand) 50%, transparent); }',
      '.bg-brand\\/50:active { color: color-mix(in oklab, var(--brand) 20%, transparent); }',
      '.bg-ok\\/50 { background-color: color-mix(in oklab, var(--ok) 50%, transparent); }',
      '.bg-black\\/50 { background-color: color-mix(in oklab, #000 50%, transparent); }',
    ].join('\n');
    const file = write('src/brand.css', css);
    expect(
      await check(css, file, [tailwindForLynx({ assumeTailwind: true })]),
    ).toEqual([
      {
        property: '--brand',
        reason: 'channels',
        uses: ['bg-brand/50', 'ring-brand/50'],
        channels: '225, 29, 72',
        file,
        start: { line: 2, column: 3 },
      },
    ]);
  });

  it('names the class a variant styles, not the page or ancestor it adds, and otherwise the selector', async () => {
    const mix = 'color-mix(in oklab, var(--brand) 50%, transparent)';
    const css = [
      ':root { --brand: #e11d48; }',
      `page.platform-ios .ios\\:bg-brand\\/50 { background-color: ${mix}; }`,
      `page.platform-android .android\\:bg-brand\\/50 { background-color: ${mix}; }`,
      `.ui-active > .parent-ui-active\\:bg-brand\\/50 { background-color: ${mix}; }`,
      `.a, .b { color: ${mix}; }`,
      `page.dark view { color: ${mix}; }`,
      `.c:: { color: ${mix}; }`,
    ].join('\n');
    const file = write('src/variants.css', css);
    expect(
      await check(css, file, [tailwindForLynx({ assumeTailwind: true })]),
    ).toEqual([
      {
        property: '--brand',
        reason: 'channels',
        uses: [
          'ios:bg-brand/50',
          'android:bg-brand/50',
          'parent-ui-active:bg-brand/50',
          '.a, .b',
          'page.dark view',
          '.c::',
        ],
        channels: '225, 29, 72',
        file,
        start: { line: 1, column: 9 },
      },
    ]);
  });

  it('gives a color set to several colors no channels, and one the stylesheet doesn’t set no place', async () => {
    const css = [
      ':root {',
      '  --a: #fff;',
      '  --b: var(--c);',
      '  --e: #fff;',
      '}',
      'page.dark {',
      '  --a: #000;',
      '  --e: white;',
      '}',
      '.x { color: color-mix(in oklab, var(--a) 50%, transparent); background-color: color-mix(in oklab, var(--b) 50%, transparent); border-color: color-mix(in oklab, var(--d) 50%, transparent); }',
      '* { outline-color: color-mix(in oklab, var(--d) 50%, transparent); }',
      '.y { color: color-mix(in oklab, var(--e) 50%, transparent); }',
    ].join('\n');
    const file = write('src/several.css', css);
    expect(
      await check(css, file, [tailwindForLynx({ assumeTailwind: true })]),
    ).toEqual([
      {
        property: '--a',
        reason: 'channels',
        uses: ['x'],
        channels: null,
        file,
        start: { line: 2, column: 3 },
      },
      {
        property: '--b',
        reason: 'channels',
        uses: ['x'],
        channels: null,
        file,
        start: { line: 3, column: 3 },
      },
      { property: '--d', reason: 'channels', uses: ['x', '*'], file },
      {
        property: '--e',
        reason: 'channels',
        uses: ['y'],
        channels: '255, 255, 255',
        file,
        start: { line: 4, column: 3 },
      },
    ]);
  });

  it('leaves the place of a color it can’t find where the stylesheet was written to be looked for', async () => {
    // A production build's minified text, which the file doesn't hold.
    const file = write('src/minified.css', '.other { color: red }');
    expect(
      await check(
        ':root{--g:#e11d48}.y{color:color-mix(in oklab,var(--g) 50%,transparent)}',
        file,
        [tailwindForLynx({ assumeTailwind: true })],
      ),
    ).toEqual([
      {
        property: '--g',
        reason: 'channels',
        uses: ['y'],
        channels: '225, 29, 72',
        file,
      },
    ]);
  });

  it('looks for a declaration whose text the file doesn’t hold in the files the stylesheet was made from, each place once', async () => {
    // Tailwind 4's production build: minified, and parsed again with the
    // stylesheet's name, its utilities' declarations included.
    const file = write(
      'src/optimized.css',
      "@import './theme.css';\n/* float: left; */\n.mine {\n  float: left;\n}\n",
    );
    const theme = write('src/theme.css', '.theme { float:left }');
    const dependencies: Plugin = {
      postcssPlugin: 'dependencies',
      Once(_root, { result }) {
        for (const dependency of [
          theme,
          '/app/node_modules/tailwindcss/index.css',
          '/app/src/app.ts',
          '/app/src/missing.css',
        ]) {
          result.messages.push({
            type: 'dependency',
            plugin: 'test',
            file: dependency,
          });
        }
        result.messages.push({
          type: 'dir-dependency',
          plugin: 'test',
          dir: '/app',
        });
      },
    };
    expect(
      await check(
        '.uppercase{text-transform:uppercase}.mine{float:left}.theme{float:left}.float-left{float:left}',
        file,
        [dependencies],
      ),
    ).toEqual([
      {
        property: 'float',
        reason: 'property',
        file,
        start: { line: 4, column: 3 },
      },
      {
        property: 'float',
        reason: 'property',
        file: theme,
        start: { line: 1, column: 10 },
      },
    ]);
  });

  it('takes no text inside a CSS string, or a file it can’t parse, for a declaration, and a keyword’s with its value', async () => {
    const file = write(
      'src/quoted.css',
      '.q::before {\n  content: "float: left";\n}\n[title="float:left"] {\n  color: red;\n}\n.k {\n  position: relative;\n  position: STATIC;\n}\n',
    );
    const broken = write('src/broken.css', '.b { float: left');
    const dependencies: Plugin = {
      postcssPlugin: 'dependencies',
      Once(_root, { result }) {
        result.messages.push({
          type: 'dependency',
          plugin: 'test',
          file: broken,
        });
      },
    };
    expect(
      await check(
        '.q:before{content:"float: left"}[title="float:left"]{color:red}.float-left{float:left}.k{position:relative;position:static}',
        file,
        [dependencies],
      ),
    ).toEqual([
      // A keyword is looked for with its value.
      {
        property: 'position',
        reason: 'keyword',
        value: 'static',
        file,
        start: { line: 9, column: 3 },
      },
    ]);
  });
});

describe('locateFindings', () => {
  const component = write(
    'src/app/card.ts',
    [
      "import { Component } from '@angular/core';",
      "const layout = { float: 'left' };",
      '@Component({',
      '  styles: [`',
      '    /* widows: 2; */',
      '    .a { float: left; }',
      '  `],',
      "  styleUrls: ['./card.css', './missing.css'],",
      '})',
      'export class Card {}',
    ].join('\n'),
  );
  const stylesheet = write('src/app/card.css', '.b {\n  position: static;\n}');
  const single = write(
    'src/app/single.ts',
    "@Component({ styleUrl: './card.css', styles: '.c { word-spacing: 1px }' })\nexport class Single {}",
  );
  const cache = cacheOf('src__app__card', 'Card');
  const singleCache = cacheOf('src__app__single', 'Single');
  const goneCache = cacheOf('src__gone', 'Gone');
  const components = componentsOf([
    [cache, component],
    [singleCache, single],
    [goneCache, '/app/src/gone.ts'],
  ]);

  it('places a component stylesheet’s finding in its inline styles, then in its styleUrls', () => {
    expect(
      locateFindings(
        [
          { property: 'float', reason: 'property', file: cache },
          {
            property: 'position',
            reason: 'keyword',
            value: 'static',
            file: cache,
          },
          { property: 'widows', reason: 'property', file: cache },
          {
            property: 'word-spacing',
            reason: 'property',
            file: singleCache,
          },
          {
            property: 'position',
            reason: 'keyword',
            value: 'static',
            file: singleCache,
          },
          {
            property: 'float',
            reason: 'property',
            file: goneCache,
          },
        ],
        components,
      ),
    ).toEqual([
      {
        property: 'float',
        reason: 'property',
        file: component,
        start: { line: 6, column: 10 },
      },
      {
        property: 'position',
        reason: 'keyword',
        value: 'static',
        file: stylesheet,
        start: { line: 2, column: 3 },
      },
      // Only in a comment: the component's, without a place.
      { property: 'widows', reason: 'property', file: component },
      {
        property: 'word-spacing',
        reason: 'property',
        file: single,
        start: { line: 1, column: 52 },
      },
      {
        property: 'position',
        reason: 'keyword',
        value: 'static',
        file: stylesheet,
        start: { line: 2, column: 3 },
      },
      { property: 'float', reason: 'property', file: '/app/src/gone.ts' },
    ]);
  });

  it('reads inline styles whose selectors hold brackets, and leaves styles that aren’t text', () => {
    const bracketed = write(
      'src/app/bracketed.ts',
      [
        "const shared = '.x { float: left }';",
        '@Component({',
        '  selector: `app-card[data-x]`,',
        '  styles: [shared, `.card[data-active] { color: red }`, `${shared}`],',
        '})',
        'export class Bracketed {}',
        '@Component({',
        "  'styles': '.d { float: left; }',",
        '  styleUrls: [`./card.css`, shared],',
        '  [styles]: 1,',
        '})',
        'export class Quoted {}',
      ].join('\n'),
    );
    const stylesheets = componentsOf([
      [cacheOf('src__app__bracketed', 'Bracketed'), bracketed],
      [cacheOf('src__app__bracketed', 'Quoted'), bracketed],
    ]);
    const from =
      (className: string) =>
      (finding: Omit<CssFinding, 'file'>): CssFinding => ({
        ...finding,
        file: cacheOf('src__app__bracketed', className),
      });
    expect(
      locateFindings(
        [
          from('Quoted')({ property: 'float', reason: 'property' }),
          from('Quoted')({
            property: 'position',
            reason: 'keyword',
            value: 'static',
          }),
          from('Bracketed')({
            property: 'color',
            reason: 'keyword',
            value: 'red',
          }),
        ],
        stylesheets,
      ),
    ).toEqual([
      {
        property: 'float',
        reason: 'property',
        file: bracketed,
        start: { line: 8, column: 19 },
      },
      {
        property: 'position',
        reason: 'keyword',
        value: 'static',
        file: stylesheet,
        start: { line: 2, column: 3 },
      },
      {
        property: 'color',
        reason: 'keyword',
        value: 'red',
        file: bracketed,
        start: { line: 4, column: 42 },
      },
    ]);
  });

  it('places a finding in a component’s inline styles at a declaration, not at text in a CSS string', () => {
    const strings = write(
      'src/app/strings.ts',
      [
        '@Component({',
        '  styles: [`',
        '    .label { content: "float: left"; }',
        '    .card { float: right; }',
        '  `],',
        '})',
        'export class Strings {}',
      ].join('\n'),
    );
    const escaped = write(
      'src/app/escaped.ts',
      String.raw`@Component({
  styles: ['.e::before { content: "\u{1F600}\u{e9}\u00e9\x41" }\n.e {\
float: left }', ` +
        '`\r\n.f {\r\n  widows: 2 }`' +
        String.raw`],
})
export class Escaped {}`,
    );
    const octal = write(
      'src/app/octal.ts',
      '@Component({ styles: [\'.o::before { content: "\\012" } .o { float: left }\'] })\nexport class Octal {}',
    );
    const broken = write(
      'src/app/broken.ts',
      "@Component({ styles: ['.b { float: left'], styleUrl: './broken.css' })\nexport class Broken {}",
    );
    write('src/app/broken.css', '.b { float: left');
    const cache = (name: string): string => cacheOf(`src__app__${name}`, name);
    expect(
      locateFindings(
        [
          { property: 'float', reason: 'property', file: cache('Strings') },
          { property: 'float', reason: 'property', file: cache('Escaped') },
          { property: 'widows', reason: 'property', file: cache('Escaped') },
          { property: 'float', reason: 'property', file: cache('Octal') },
          { property: 'float', reason: 'property', file: cache('Broken') },
        ],
        componentsOf([
          [cache('Strings'), strings],
          [cache('Escaped'), escaped],
          [cache('Octal'), octal],
          [cache('Broken'), broken],
        ]),
      ),
    ).toEqual([
      {
        property: 'float',
        reason: 'property',
        file: strings,
        start: { line: 4, column: 13 },
      },
      // Past escapes and a line continuation in a string, and a template's
      // line breaks, which may be CRLF.
      {
        property: 'float',
        reason: 'property',
        file: escaped,
        start: { line: 3, column: 1 },
      },
      {
        property: 'widows',
        reason: 'property',
        file: escaped,
        start: { line: 5, column: 3 },
      },
      // An escape this can't follow, or CSS PostCSS can't parse: the
      // component, without a line.
      { property: 'float', reason: 'property', file: octal },
      { property: 'float', reason: 'property', file: broken },
    ]);
  });

  it('gives no line to a finding a part of the component it can’t follow may hold, rather than another part’s', () => {
    const mixed = write(
      'src/app/mixed.ts',
      [
        '@Component({',
        "  styles: ['.o::before { content: \"\\012\" } .o { float: left }', '.p { float: right; widows: 2 }'],",
        '})',
        'export class Mixed {}',
      ].join('\n'),
    );
    const linked = write(
      'src/app/linked.ts',
      "@Component({ styles: '.q { float: left }', styleUrl: './linked.css' })\nexport class Linked {}",
    );
    write('src/app/linked.css', '.r { float: left');
    const commented = write(
      'src/app/commented.ts',
      "@Component({ styles: ['.o::before { content: \"\\012\" } .o { float/* side */: left }', '.p { float: right }'] })\nexport class Commented {}",
    );
    const quoted = write(
      'src/app/quoted.ts',
      "@Component({ styles: ['.o::before { content: \"\\012 /*\" } .o { float: left }', '.p { float: right }'] })\nexport class Quoted {}",
    );
    const cache = (name: string, index = 0): string =>
      cacheOf(`src__app__${name}`, name, index);
    expect(
      locateFindings(
        [
          { property: 'float', reason: 'property', file: cache('Mixed') },
          { property: 'float', reason: 'property', file: cache('Mixed', 1) },
          { property: 'widows', reason: 'property', file: cache('Mixed', 1) },
          { property: 'float', reason: 'property', file: cache('Linked') },
          { property: 'float', reason: 'property', file: cache('Commented') },
          { property: 'float', reason: 'property', file: cache('Quoted') },
        ],
        componentsOf([
          [cache('Mixed'), mixed],
          [cache('Mixed', 1), mixed],
          [cache('Linked'), linked],
          [cache('Commented'), commented],
          [cache('Commented', 1), commented],
          [cache('Quoted'), quoted],
          [cache('Quoted', 1), quoted],
        ]),
      ),
    ).toEqual([
      // The octal escape's string may be where either float is.
      { property: 'float', reason: 'property', file: mixed },
      { property: 'float', reason: 'property', file: mixed },
      // It can't hold widows, which keeps its place.
      {
        property: 'widows',
        reason: 'property',
        file: mixed,
        start: { line: 2, column: 85 },
      },
      // Nor a stylesheet PostCSS can't parse.
      { property: 'float', reason: 'property', file: linked },
      // A comment between the property and its colon doesn't hide it.
      { property: 'float', reason: 'property', file: commented },
      // Nor does a comment's opening inside a string.
      { property: 'float', reason: 'property', file: quoted },
    ]);
  });

  it('reads the styles of the component a stylesheet is of alone, in its decorator or its compiled definition', () => {
    const owned = write(
      'src/app/owned.ts',
      [
        "const example = { styles: ['.example { float: left; widows: 2 }'] };",
        "@Component({ ...base, styles: ['.real { float: right }'] })",
        'export class Owned {}',
        "@Component({ styles: ['.other { widows: 2 }'] })",
        'export class Other {}',
        "@Bare @Injectable({ styles: ['.x { float: left }'] }) export class Plain {}",
        '@Component(metadata) export class Indirect {}',
        'export default class {}',
      ].join('\n'),
    );
    const library = write(
      'node_modules/kit/fesm2022/kit.mjs',
      [
        "i0.ɵɵdefineComponent({ type: Unrelated, styles: ['.u{widows:2}'] });",
        "i0.ɵɵdefineComponent({ type: kit.Kit, styles: ['.v{widows:2}'] });",
        "i0['ɵɵdefineComponent']({ type: Kit, styles: ['.w{widows:2}'] });",
        'i0.ɵɵdefineComponent(definition);',
        "i0.ɵɵdefineComponent({ styles: ['.n{widows:2}'] });",
        'class Kit {}',
        "Kit.ɵcmp = i0.ɵɵdefineComponent({ type: Kit, styles: ['.kit{float:left}'] });",
        'class Partial {}',
        "i0.ɵɵngDeclareComponent({ minVersion: '14.0.0', type: Partial, styles: ['.p{widows:2}'] });",
      ].join('\n'),
    );
    const of = (file: string): CssFinding[] => [
      { property: 'float', reason: 'property', file },
      { property: 'widows', reason: 'property', file },
    ];
    const odd = '/app/node_modules/.cache/angular-lynx-css/odd.css';
    expect(
      locateFindings(
        [
          ...of(cacheOf('src__app__owned', 'Owned')),
          ...of(cacheOf('src__app__owned', 'Plain')),
          ...of(cacheOf('src__app__owned', 'Indirect')),
          ...of(odd),
          ...of(cacheOf('node_modules__kit__fesm2022__kit', 'Kit', 0)),
          ...of(
            `${cacheOf('node_modules__kit__fesm2022__kit', 'Partial', 0).slice(0, -4)}.0123456789.css`,
          ),
        ],
        componentsOf([
          [cacheOf('src__app__owned', 'Owned'), owned],
          [cacheOf('src__app__owned', 'Plain'), owned],
          [cacheOf('src__app__owned', 'Indirect'), owned],
          [odd, owned],
          [cacheOf('node_modules__kit__fesm2022__kit', 'Kit', 0), library],
          [
            `${cacheOf('node_modules__kit__fesm2022__kit', 'Partial', 0).slice(0, -4)}.0123456789.css`,
            library,
          ],
        ]),
      ),
    ).toEqual([
      // Owned's own styles, not the object above it, nor Other's.
      {
        property: 'float',
        reason: 'property',
        file: owned,
        start: { line: 2, column: 41 },
      },
      { property: 'widows', reason: 'property', file: owned },
      // A class with no @Component({ … }), and a stylesheet whose component
      // its name doesn't say: the file, without a line.
      { property: 'float', reason: 'property', file: owned },
      { property: 'widows', reason: 'property', file: owned },
      { property: 'float', reason: 'property', file: owned },
      { property: 'widows', reason: 'property', file: owned },
      { property: 'float', reason: 'property', file: owned },
      { property: 'widows', reason: 'property', file: owned },
      // A library's compiled definitions, by the class they define.
      {
        property: 'float',
        reason: 'property',
        file: library,
        start: { line: 7, column: 61 },
      },
      { property: 'widows', reason: 'property', file: library },
      { property: 'float', reason: 'property', file: library },
      {
        property: 'widows',
        reason: 'property',
        file: library,
        start: { line: 9, column: 77 },
      },
    ]);
  });

  it('places an inline declaration past a byte order mark, and on lines TypeScript counts', () => {
    const bom = write(
      'src/app/bom.ts',
      "@Component({ styles: ['\\uFEFF.a { float: left }'] })\nexport class Bom {}",
    );
    const breaks = write(
      'src/app/breaks.ts',
      "// one\u2028// two\u2029@Component({\r  styles: ['.c { float: left }'],\r\n})\nexport class Breaks {}",
    );
    expect(
      locateFindings(
        [
          {
            property: 'float',
            reason: 'property',
            file: cacheOf('src__app__bom', 'Bom'),
          },
          {
            property: 'float',
            reason: 'property',
            file: cacheOf('src__app__breaks', 'Breaks'),
          },
        ],
        componentsOf([
          [cacheOf('src__app__bom', 'Bom'), bom],
          [cacheOf('src__app__breaks', 'Breaks'), breaks],
        ]),
      ),
    ).toEqual([
      {
        property: 'float',
        reason: 'property',
        file: bom,
        start: { line: 1, column: 35 },
      },
      {
        property: 'float',
        reason: 'property',
        file: breaks,
        start: { line: 4, column: 18 },
      },
    ]);
  });

  it('places each of a file’s repeated declarations at a line of its own', () => {
    const repeated = write(
      'src/app/repeated.ts',
      [
        '@Component({',
        '  styles: `',
        '    .a { float: left; }',
        '    .b { float: right; }',
        '  `,',
        '})',
        'export class Repeated {}',
      ].join('\n'),
    );
    const scss = write('src/repeated.scss', '.a {\n  float: left;\n}\n');
    const first = cacheOf('src__app__repeated', 'Repeated');
    const second = cacheOf('src__app__repeated', 'Repeated', 1);
    const stylesheets = componentsOf([
      [first, repeated],
      [second, repeated],
    ]);
    const float = (file: string): CssFinding => ({
      property: 'float',
      reason: 'property',
      file,
    });
    const at = (file: string, line: number, column: number): CssFinding => ({
      ...float(file),
      start: { line, column },
    });
    expect(
      locateFindings(
        [
          float(first),
          float(second),
          // More than the component declares: the first place again.
          float(second),
          float(scss),
          float(scss),
        ],
        stylesheets,
      ),
    ).toEqual([
      at(repeated, 3, 10),
      at(repeated, 4, 10),
      at(repeated, 3, 10),
      at(scss, 2, 3),
      at(scss, 2, 3),
    ]);
  });

  it('looks for the place in a preprocessor’s file, outside its comments, and keeps a finding that has one', () => {
    const scss = write(
      'src/a.scss',
      '/* float: left; */ $x: 1;\n.a {\n  float: left;\n  position: static;\n}',
    );
    const placed: CssFinding = {
      property: 'float',
      reason: 'property',
      file: '/app/src/a.css',
      start: { line: 1, column: 1 },
    };
    expect(
      locateFindings(
        [
          { property: 'float', reason: 'property', file: scss },
          {
            property: 'position',
            reason: 'keyword',
            value: 'static',
            file: scss,
          },
          { property: 'float', reason: 'property', file: '/app/src/gone.scss' },
          placed,
        ],
        new Map(),
      ),
    ).toEqual([
      {
        property: 'float',
        reason: 'property',
        file: scss,
        start: { line: 3, column: 3 },
      },
      {
        property: 'position',
        reason: 'keyword',
        value: 'static',
        file: scss,
        start: { line: 4, column: 3 },
      },
      { property: 'float', reason: 'property', file: '/app/src/gone.scss' },
      placed,
    ]);
  });
});

describe('groupFindings', () => {
  it('makes one problem per file, property and keyword, with each line once', () => {
    const at = (line: number) => ({ line, column: 3 });
    expect(
      groupFindings([
        {
          property: 'float',
          reason: 'property',
          file: '/app/a.css',
          start: at(9),
        },
        {
          property: 'float',
          reason: 'property',
          file: '/app/a.css',
          start: at(4),
        },
        {
          property: 'float',
          reason: 'property',
          file: '/app/a.css',
          start: at(9),
        },
        { property: 'float', reason: 'property', file: '/app/a.css' },
        { property: 'float', reason: 'property', file: '/app/b.css' },
        {
          property: 'display',
          reason: 'keyword',
          value: 'inline',
          file: '/app/a.css',
          start: at(2),
        },
        {
          property: 'display',
          reason: 'keyword',
          value: 'table',
          file: '/app/a.css',
        },
      ]),
    ).toEqual([
      {
        file: '/app/a.css',
        property: 'float',
        reason: 'property',
        count: 4,
        lines: [4, 9],
        start: at(4),
      },
      {
        file: '/app/b.css',
        property: 'float',
        reason: 'property',
        count: 1,
        lines: [],
      },
      {
        file: '/app/a.css',
        property: 'display',
        reason: 'keyword',
        value: 'inline',
        count: 1,
        lines: [2],
        start: at(2),
      },
      {
        file: '/app/a.css',
        property: 'display',
        reason: 'keyword',
        value: 'table',
        count: 1,
        lines: [],
      },
    ]);
  });
});

describe('groupFindings of colors without channels', () => {
  it('makes one problem per color, whichever stylesheets use it, at the first place that sets it', () => {
    const start = { line: 4, column: 3 };
    expect(
      groupFindings([
        {
          property: '--brand',
          reason: 'channels',
          uses: ['bg-brand/50'],
          file: '/app/src/a.css',
        },
        {
          property: '--brand',
          reason: 'channels',
          uses: ['text-brand/30', 'bg-brand/50'],
          channels: '225, 29, 72',
          file: '/app/src/styles.css',
          start,
        },
        {
          property: '--brand',
          reason: 'channels',
          uses: ['ring-brand/50'],
          channels: '0, 0, 0',
          file: '/app/src/b.css',
          start: { line: 1, column: 1 },
        },
        {
          property: '--other',
          reason: 'channels',
          uses: ['bg-other/50'],
          file: '/app/src/a.css',
        },
      ]),
    ).toEqual([
      {
        file: '/app/src/styles.css',
        property: '--brand',
        reason: 'channels',
        uses: ['bg-brand/50', 'text-brand/30', 'ring-brand/50'],
        count: 3,
        lines: [],
        start,
      },
      {
        file: '/app/src/a.css',
        property: '--other',
        reason: 'channels',
        uses: ['bg-other/50'],
        count: 1,
        lines: [],
      },
    ]);
  });

  it('gives the channels only when every stylesheet that sets the color sets it to them', () => {
    const at = (
      property: string,
      file: string,
      channels?: string | null,
    ): CssFinding => ({
      property,
      reason: 'channels',
      uses: [`bg${property}/50`],
      ...(channels === undefined ? {} : { channels }),
      file: `/app/src/${file}.css`,
      ...(channels === undefined ? {} : { start: { line: 1, column: 1 } }),
    });
    const channelsOf = (findings: CssFinding[]) =>
      groupFindings(findings).map(({ channels }) => channels);
    // Set to several colors in one, and to one in another.
    expect(
      channelsOf([at('--a', 'a', null), at('--a', 'b', '225, 29, 72')]),
    ).toEqual([undefined]);
    expect(
      channelsOf([at('--a', 'a', '225, 29, 72'), at('--a', 'b', null)]),
    ).toEqual([undefined]);
    // Set to the same color in two, and not set in a third.
    expect(
      channelsOf([
        at('--a', 'a', '225, 29, 72'),
        at('--a', 'b'),
        at('--a', 'c', '225, 29, 72'),
      ]),
    ).toEqual(['225, 29, 72']);
  });
});

describe('cssCheckMessages', () => {
  const start = { line: 4, column: 3 };

  it('says what Lynx does with it and the fix, when Lynx has one', () => {
    expect(
      cssCheckMessages([
        {
          file: '/app/a.css',
          property: 'float',
          reason: 'property',
          count: 1,
          lines: [4],
          start,
        },
        {
          file: '/app/a.css',
          property: 'widows',
          reason: 'property',
          count: 1,
          lines: [],
        },
        {
          file: '/app/a.css',
          property: 'constructor',
          reason: 'property',
          count: 1,
          lines: [],
        },
        {
          file: '/app/a.css',
          property: 'position',
          reason: 'keyword',
          value: 'static',
          count: 1,
          lines: [4],
          start,
        },
      ]),
    ).toEqual([
      {
        message:
          "float isn't a property Lynx has, so the native bundle leaves it out and it does nothing on the phone. Lay the elements out with flex instead.",
        file: '/app/a.css',
        start,
      },
      {
        message:
          "widows isn't a property Lynx has, so the native bundle leaves it out and it does nothing on the phone.",
        file: '/app/a.css',
      },
      // A name an object inherits isn't a property with a fix.
      {
        message:
          "constructor isn't a property Lynx has, so the native bundle leaves it out and it does nothing on the phone.",
        file: '/app/a.css',
      },
      {
        message:
          "position: static isn't a value Lynx's position takes, so the native bundle leaves it out and it does nothing on the phone. It takes absolute, relative, fixed or sticky.",
        file: '/app/a.css',
        start,
      },
    ]);
  });

  it('says how often the file sets it, and on which lines', () => {
    const messages = cssCheckMessages([
      {
        file: '/app/a.css',
        property: 'widows',
        reason: 'property',
        count: 2,
        lines: [4],
      },
      {
        file: '/app/a.css',
        property: 'widows',
        reason: 'property',
        count: 2,
        lines: [4, 8],
      },
      {
        file: '/app/a.css',
        property: 'widows',
        reason: 'property',
        count: 7,
        lines: [1, 2, 3, 4, 5, 6, 7],
      },
    ]).map(({ message }) => message.split('phone.')[1]);
    expect(messages).toEqual([
      ' The file sets it 2 times.',
      ' The file sets it 2 times, on lines 4 and 8.',
      ' The file sets it 7 times, on lines 1, 2, 3, 4, 5 and 2 more.',
    ]);
  });

  it('says which classes need a color’s channel variable, and the line to add', () => {
    expect(
      cssCheckMessages([
        {
          file: '/app/src/styles.css',
          property: '--ds-color-brand',
          reason: 'channels',
          uses: ['bg-brand/50'],
          channels: '225, 29, 72',
          count: 1,
          lines: [],
          start,
        },
        {
          file: '/app/src/styles.css',
          property: '--brand',
          reason: 'channels',
          uses: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
          count: 2,
          lines: [],
        },
        {
          file: '/app/src/styles.css',
          property: '--brand',
          reason: 'channels',
          uses: ['a', 'b'],
          count: 1,
          lines: [],
        },
      ]),
    ).toEqual([
      {
        message:
          "bg-brand/50 makes --ds-color-brand translucent with color-mix(), which Lynx can't read, so the phone draws it without its opacity. Set `--ds-color-brand-rgb: 225, 29, 72` beside --ds-color-brand (in a rule, not in @theme), and the build writes rgba(var(--ds-color-brand-rgb), …) instead, which Lynx reads.",
        file: '/app/src/styles.css',
        start,
      },
      {
        message:
          "a, b, c, d, e and 2 more make --brand translucent with color-mix(), which Lynx can't read, so the phone draws them without their opacity. Set --brand-rgb beside each --brand (in a rule, not in @theme) to that color's red, green and blue with commas, such as `--brand-rgb: 24, 24, 27`, and the build writes rgba(var(--brand-rgb), …) instead, which Lynx reads.",
        file: '/app/src/styles.css',
      },
      {
        message:
          "a and b make --brand translucent with color-mix(), which Lynx can't read, so the phone draws them without their opacity. Set --brand-rgb beside each --brand (in a rule, not in @theme) to that color's red, green and blue with commas, such as `--brand-rgb: 24, 24, 27`, and the build writes rgba(var(--brand-rgb), …) instead, which Lynx reads.",
        file: '/app/src/styles.css',
      },
    ]);
  });

  it('says whose a package’s CSS is', () => {
    expect(
      cssCheckMessages([
        {
          file: '/app/node_modules/@scope/kit/dist/kit.css',
          property: 'widows',
          reason: 'property',
          count: 1,
          lines: [],
        },
      ])[0]?.message,
    ).toContain(
      " The CSS is @scope/kit's, so its authors can make that change.",
    );
  });
});

type Module = { nameForCondition(): string | null | undefined };

type Chunk = { readonly modules: Module[] };

/**
 * Runs CssChecksPlugin over a compilation whose chunks hold `modules`.
 *
 * @param modules - The modules of the compilation's chunk.
 * @param options - The collector, level, cache, each module's issuer, the
 *   modules no chunk holds, and the chunks, in place of the one.
 * @returns The compilation, with what the plugin reported.
 */
const runPlugin = (
  modules: Module[],
  {
    collector,
    level = 'warning',
    cache,
    issuers = new Map(),
    dropped = [],
    chunks = [{ modules }],
  }: {
    collector: ReturnType<typeof createCssFindingCollector>;
    level?: Exclude<CssChecks, 'off'>;
    cache?: unknown;
    issuers?: Map<Module, Module>;
    dropped?: Module[];
    chunks?: Chunk[];
  },
) => {
  let optimizeChunkModules:
    | ((chunks: Chunk[], modules: Module[]) => void)
    | undefined;
  const compilation = {
    errors: [] as Error[],
    warnings: [] as Error[],
    moduleGraph: { getIssuer: (module: Module) => issuers.get(module) ?? null },
    chunkGraph: { getChunkModulesIterable: (chunk: Chunk) => chunk.modules },
    hooks: {
      optimizeChunkModules: {
        tap: (_: string, fn: (chunks: Chunk[], modules: Module[]) => void) => {
          optimizeChunkModules = fn;
        },
      },
    },
  };
  const compiler = {
    options: { cache },
    webpack: { WebpackError: class extends Error {} },
    hooks: {
      thisCompilation: {
        tap: (_: string, fn: (c: typeof compilation) => void) =>
          fn(compilation),
      },
    },
  };
  new CssChecksPlugin({ collector, level, rootPath: '/app' }).apply(
    compiler as never,
  );
  optimizeChunkModules?.(
    chunks,
    chunks.flatMap((chunk) => chunk.modules).concat(dropped),
  );
  return compilation;
};

const module = (file: string | undefined): Module => ({
  nameForCondition: () => file,
});

describe('CssChecksPlugin', () => {
  const collector = createCssFindingCollector();
  collector.record('/app/src/styles.css', [
    {
      property: 'float',
      reason: 'property',
      file: '/app/src/styles.css',
      start: { line: 3, column: 3 },
    },
  ]);
  const card = write(
    'src/app/plugin-card.ts',
    "@Component({ styles: '.a { widows: 2 }' })\nexport class Card {}",
  );
  const cached =
    '/app/node_modules/.cache/angular-lynx-css/src__app__card.Card.0.css';
  collector.record(cached, [
    { property: 'widows', reason: 'property', file: cached },
  ]);

  it('warns about the bundle’s stylesheets, at the file and place', () => {
    const { warnings, errors } = runPlugin(
      [
        module('/app/src/styles.css'),
        module('/app/src/styles.css'),
        module('/app/src/app.ts'),
        module(undefined),
      ],
      { collector },
    );
    expect(errors).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      name: 'CssCheckWarning',
      hideStack: true,
      file: 'src/styles.css',
      loc: { start: { line: 3, column: 3 } },
    });
    expect(warnings[0]?.message).toContain("float isn't a property Lynx has");
  });

  it('leaves out a stylesheet no chunk holds, and counts one in two chunks once', () => {
    // A side-effect-free package's module the app doesn't use: rspack builds
    // it, and the stylesheet it imports, then leaves both out of the bundle.
    const unused = createCssFindingCollector();
    unused.record('/app/node_modules/kit/unused.css', [
      {
        property: 'float',
        reason: 'property',
        file: '/app/node_modules/kit/unused.css',
      },
    ]);
    expect(
      runPlugin([], {
        collector: unused,
        level: 'error',
        dropped: [module('/app/node_modules/kit/unused.css')],
      }).errors,
    ).toEqual([]);
    const { warnings } = runPlugin([], {
      collector,
      chunks: [
        { modules: [module('/app/src/styles.css')] },
        { modules: [module('/app/src/styles.css')] },
      ],
    });
    expect(warnings).toHaveLength(1);
    // Collected twice, the file would set it 2 times.
    expect(warnings[0]?.message).toBe(
      "float isn't a property Lynx has, so the native bundle leaves it out and it does nothing on the phone. Lay the elements out with flex instead.",
    );
  });

  it("fails the build with 'error'", () => {
    const { warnings, errors } = runPlugin([module('/app/src/styles.css')], {
      collector,
      level: 'error',
    });
    expect(warnings).toEqual([]);
    expect(errors[0]?.name).toBe('CssCheckError');
  });

  it('places a component’s stylesheet in the component that imports it, past css-extract’s module', () => {
    const stylesheet = module(cached);
    const extracted = module(cached);
    const component = module(card);
    const { warnings } = runPlugin([extracted], {
      collector,
      issuers: new Map([
        [extracted, stylesheet],
        [stylesheet, component],
      ]),
    });
    expect(warnings[0]).toMatchObject({
      // The reporter prints forward slashes, whatever the platform's are.
      file: path.relative('/app', card).split(path.sep).join('/'),
      loc: { start: { line: 1, column: 28 } },
    });
  });

  it('leaves a component’s stylesheet nothing imports, or nothing named, where it is', () => {
    const orphan = module(cached);
    const { warnings } = runPlugin([orphan], {
      collector,
      issuers: new Map([[orphan, module(undefined)]]),
    });
    expect(warnings[0]).toMatchObject({
      file: 'node_modules/.cache/angular-lynx-css/src__app__card.Card.0.css',
    });
    expect(warnings[0]).not.toHaveProperty('loc');
  });

  it('says nothing with rspack’s persistent cache, whose stylesheets aren’t run through PostCSS again', () => {
    const { warnings } = runPlugin([module('/app/src/styles.css')], {
      collector,
      cache: { type: 'persistent' },
    });
    expect(warnings).toEqual([]);
  });
});

describe('applyCssChecks', () => {
  type EnvironmentHandler = (
    config: object,
    utils: {
      name: string;
      mergeEnvironmentConfig: (...configs: object[]) => object;
    },
  ) => object;
  type ChainHandler = (
    chain: unknown,
    utils: { environment: { name: string } },
  ) => void;

  const apply = (level: CssChecks) => {
    const api = {
      modifyEnvironmentConfig: vi.fn<(handler: EnvironmentHandler) => void>(),
      modifyBundlerChain: vi.fn<(handler: ChainHandler) => void>(),
      context: { rootPath: '/app' },
    };
    applyCssChecks(api as never, {
      level,
      collector: createCssFindingCollector(),
    });
    return api;
  };

  it('adds the PostCSS plugin and the reporter to the lynx environment alone', () => {
    const api = apply('error');
    const environment = api.modifyEnvironmentConfig.mock.calls[0]![0];
    const config = {};
    expect(
      environment(config, { name: 'web', mergeEnvironmentConfig: () => ({}) }),
    ).toBe(config);
    const merged = environment(config, {
      name: 'lynx',
      mergeEnvironmentConfig: (_config, override) => override,
    }) as {
      tools: {
        postcss: (
          options: object,
          utils: { addPlugins: (plugin: Plugin) => void },
        ) => void;
      };
    };
    const plugins: Plugin[] = [];
    merged.tools.postcss({}, { addPlugins: (plugin) => plugins.push(plugin) });
    expect(plugins.map(({ postcssPlugin }) => postcssPlugin)).toEqual([
      'angular-lynx-css-checks',
    ]);

    const chainHandler = api.modifyBundlerChain.mock.calls[0]![0];
    const use = vi.fn();
    const chain = { plugin: vi.fn(() => ({ use })) };
    chainHandler(chain, { environment: { name: 'web' } });
    expect(chain.plugin).not.toHaveBeenCalled();
    chainHandler(chain, { environment: { name: 'lynx' } });
    expect(use).toHaveBeenCalledWith(CssChecksPlugin, [
      expect.objectContaining({ level: 'error', rootPath: '/app' }),
    ]);
  });

  it("adds nothing at 'off'", () => {
    const api = apply('off');
    expect(api.modifyEnvironmentConfig).not.toHaveBeenCalled();
    expect(api.modifyBundlerChain).not.toHaveBeenCalled();
  });
});
