import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tailwindcss from '@tailwindcss/postcss';
import postcss from 'postcss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  applySticky,
  STACKING_CONTEXTS_STYLESHEET,
  STICKY_Z_INDEX,
  stickyForLynx,
} from './sticky';
import { tailwindForLynx } from './tailwind-v4/index';

const process = (css: string) =>
  postcss([stickyForLynx()]).process(css, { from: undefined }).css;

describe('STICKY_Z_INDEX', () => {
  // The runtime gives inline styles its own copy. A sticky element would
  // otherwise stack one way from a class and another from style="...".
  it("is the runtime's", () => {
    const source = fs.readFileSync(
      path.join(
        import.meta.dirname,
        '../../runtime/src/lib/lynx-element/sticky.ts',
      ),
      'utf-8',
    );
    expect(/STICKY_Z_INDEX = '([^']+)'/.exec(source)![1]).toBe(STICKY_Z_INDEX);
  });
});

describe('stickyForLynx', () => {
  it.each([
    // The issue's case: Tailwind's `sticky` with `top-0`.
    [
      '.a { position: sticky; top: 0 }',
      '.a { position: sticky; z-index: 1; top: 0 }',
    ],
    ['.a { position: STICKY }', '.a { position: STICKY; z-index: 1 }'],
    ['.a { POSITION: sticky }', '.a { POSITION: sticky; z-index: 1 }'],
    // The app's !important doesn't make the z-index beat its own elsewhere.
    [
      '.a { position: sticky !important }',
      '.a { position: sticky !important; z-index: 1 }',
    ],
    [
      '@media (min-width: 600px) { .a { width: 100%; position: sticky } }',
      '@media (min-width: 600px) { .a { width: 100%; position: sticky; z-index: 1 } }',
    ],
    // One z-index, however many times the rule says sticky.
    [
      '.a { position: sticky; position: sticky }',
      '.a { position: sticky; z-index: 1; position: sticky }',
    ],
  ])('gives %s a z-index', (css, expected) => {
    expect(process(css)).toBe(expected);
  });

  it.each([
    // The rule's own z-index, before or after, whatever its value.
    '.a { position: sticky; z-index: 10 }',
    '.a { z-index: 0; position: sticky }',
    '.a { position: sticky; Z-INDEX: auto }',
    '.a { position: relative }',
    '.a { position: fixed }',
    '.a { position: var(--position) }',
    // A custom property, which the app may read as anything.
    '.a { --position: sticky }',
    '@supports (position: sticky) { .a { color: red } }',
  ])('leaves %s alone', (css) => {
    expect(process(css)).toBe(css);
  });

  it('leaves a declaration outside a rule alone', () => {
    const root = postcss.parse('@page { position: sticky }');
    expect(postcss([stickyForLynx()]).process(root).css).toBe(
      '@page { position: sticky }',
    );
  });

  describe('with Tailwind 4', () => {
    let sourceDir: string;

    beforeAll(() => {
      sourceDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'angular-lynx-sticky-'),
      );
      fs.writeFileSync(
        path.join(sourceDir, 'app.html'),
        '<view class="sticky top-0"></view><view class="sticky z-20"></view>',
      );
    });

    afterAll(() => {
      fs.rmSync(sourceDir, { recursive: true, force: true });
    });

    // The plugin comes after Tailwind and its lowering, as in
    // plugin-angular-lynx.ts. Tailwind writes `z-20` in a rule of its own
    // after `sticky`'s, so it still wins over the z-index added here.
    it("gives Tailwind's sticky utility a z-index a z-* utility overrides", async () => {
      const { root } = await postcss([
        tailwindcss({ base: sourceDir }),
        tailwindForLynx(),
        stickyForLynx(),
      ]).process(
        `@import 'tailwindcss/utilities.css';\n@source "${sourceDir}";`,
        { from: path.join(globalThis.process.cwd(), 'styles.css') },
      );
      const rules = new Map<string, string>();
      root.walkRules((rule) => {
        if (['.sticky', '.z-20'].includes(rule.selector)) {
          rules.set(rule.selector, rule.nodes.map(String).join('; '));
        }
      });
      expect([...rules]).toEqual([
        ['.sticky', 'position: sticky; z-index: 1'],
        ['.z-20', 'z-index: 20'],
      ]);
    });
  });
});

describe('STACKING_CONTEXTS_STYLESHEET', () => {
  // Without it, Lynx puts the sticky element's view in the page, where it
  // stays put while the scroll view scrolls (see sticky.ts).
  it('gives scroll views and list items a z-index of 0, with a type selector', () => {
    const root = postcss.parse(
      fs.readFileSync(STACKING_CONTEXTS_STYLESHEET, 'utf-8'),
    );
    const rules: string[] = [];
    root.walkRules((rule) => {
      rules.push(`${rule.selectors.join(', ')} { ${rule.nodes.join('; ')} }`);
    });
    expect(rules).toEqual(['scroll-view, list-item { z-index: 0 }']);
  });
});

describe('applySticky', () => {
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
    applySticky(api as any);
    const addPlugins = vi.fn();
    hook!({}, { addPlugins });
    expect(addPlugins).toHaveBeenCalledWith(
      expect.objectContaining({ postcssPlugin: 'angular-lynx-sticky' }),
    );
  });
});
