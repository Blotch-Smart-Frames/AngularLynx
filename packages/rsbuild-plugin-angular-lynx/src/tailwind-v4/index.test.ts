import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tailwindcss from '@tailwindcss/postcss';
import postcss, { type AcceptedPlugin, type Rule } from 'postcss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { styleIndexOf } from '../style-index';
import {
  lowerForLynx,
  MISSING_COLOR_CHANNELS,
  type MissingColorChannelsMessage,
  tailwindForLynx,
} from './index';

describe('tailwindForLynx', () => {
  let sourceDir: string;

  beforeAll(() => {
    // An app's templates, which Tailwind reads through `@source`.
    sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-tw4-'));
    fs.writeFileSync(
      path.join(sourceDir, 'app.html'),
      `<view class="bg-red-500 bg-black/50 px-4 border translate-x-2 rotate-45
        space-y-2 inset-0 opacity-50 hover:bg-blue-500 md:flex animate-spin
        rounded-full uppercase blur-sm"></view>`,
    );
  });

  afterAll(() => {
    fs.rmSync(sourceDir, { recursive: true, force: true });
  });

  /**
   * Compiles a stylesheet with Tailwind 4 and the plugin, from this package,
   * which has Tailwind 4 installed (the workspace's other packages use 3).
   */
  const compile = async (css: string, plugins?: AcceptedPlugin[]) =>
    (
      await postcss(
        plugins ?? [tailwindcss({ base: sourceDir }), tailwindForLynx()],
      ).process(`${css}\n@source "${sourceDir}";`, {
        from: path.join(process.cwd(), 'styles.css'),
      })
    ).root;

  const STYLESHEET = `@layer theme, base, components, utilities;
@import 'tailwindcss/theme.css' layer(theme);
@import 'tailwindcss/utilities.css' layer(utilities);`;

  /**
   * The declarations of the top-level rules with this selector.
   */
  const declarationsOf = (root: postcss.Root, selector: string) =>
    root.nodes
      .filter((node): node is Rule => node.type === 'rule')
      .filter((rule) => rule.selector === selector)
      .flatMap((rule) => rule.nodes.map((node) => node.toString()));

  const rules = (root: postcss.Root) =>
    root.nodes.filter((node): node is Rule => node.type === 'rule');

  it('leaves no CSS that Lynx drops', async () => {
    // A rule only a shadow host matches goes, as Lynx would drop it.
    const css = (await compile(`${STYLESHEET}\n:host { --x: 1; }`)).toString();

    expect(css).not.toMatch(/@layer|@property|oklch\(|:host|:where\(|&/);
    // The only color-mix() left is in an @supports that Lynx never passes.
    expect(css.replace(/@supports[^{]*\{[^}]*\{[^}]*\}\s*\}/g, '')).not.toMatch(
      /color-mix\(/,
    );
  });

  // Issue #1286: under ng serve, Tailwind doesn't run Lightning CSS, so the
  // layers arrive in the order the stylesheet imports them. The registry's
  // theme gives bordered elements a color in the base layer after the
  // utilities' import, and a utility must still win over it, as in ng build.
  it('puts a base rule imported after the utilities before them, as the cascade does', async () => {
    const root = await compile(
      `${STYLESHEET}\n@layer base { .bg-red-500 { background-color: gray; } }`,
    );

    expect(declarationsOf(root, '.bg-red-500').slice(-1)[0]).toMatch(
      /^background-color: (?!gray)/,
    );
    expect(declarationsOf(root, '.bg-red-500')[0]).toBe(
      'background-color: gray',
    );
  });

  it('rewrites the utilities into CSS with the same meaning', async () => {
    const root = await compile(STYLESHEET);

    expect(declarationsOf(root, '.bg-black\\/50')).toEqual([
      'background-color: rgba(0, 0, 0, 0.5)',
    ]);
    expect(declarationsOf(root, '.px-4')).toEqual([
      'padding-left: calc(var(--spacing) * 4)',
      'padding-right: calc(var(--spacing) * 4)',
    ]);
    expect(declarationsOf(root, '.opacity-50')).toEqual(['opacity: 0.5']);
    // The last: before it, the rule that starts its other variables (see
    // the starting values' tests below).
    const translate = rules(root).filter(
      ({ selector }) => selector === '.translate-x-2',
    );
    expect(translate[translate.length - 1]?.nodes.map(String)).toEqual([
      '--tw-translate-x: 0.5rem',
      expect.stringMatching(/^transform: translate3d\(/),
    ]);
    expect(declarationsOf(root, '.space-y-2 > * + *')).toContainEqual(
      expect.stringMatching(/^margin-top: /),
    );
    expect(declarationsOf(root, '.rounded-full')).toEqual([
      'border-radius: 9999px',
    ]);
    expect(declarationsOf(root, '.uppercase')).toEqual([]);
    expect(declarationsOf(root, '.blur-sm')[0]).toBe('--tw-blur: blur(8px)');
    expect(declarationsOf(root, ':root')).toContainEqual(
      '--color-red-500: rgb(251, 44, 54)',
    );
  });

  // `animate-spin` reads its timing from the theme's `--animate-spin`, which
  // the runtime resolves from the page's variables for animate.enter and
  // animate.leave (see style-index.ts).
  it("indexes animate-spin's timing with the theme variable it reads", async () => {
    const index = styleIndexOf([(await compile(STYLESHEET)).toString()]);
    expect(index.pageVariables).toEqual({
      '--animate-spin': [['spin 1s linear infinite', 1000, 0]],
    });
    expect(
      index.animations!.filter(([tokens]) => tokens[0] === 'animate-spin'),
    ).toContainEqual([
      ['animate-spin'],
      [],
      1,
      null,
      1000,
      0,
      expect.any(Number),
      ['var(--animate-spin)', 1],
    ]);
  });

  it("starts the elements that read Tailwind's variables with the ones they read", async () => {
    const root = await compile(`@charset "utf-8";\n${STYLESHEET}`);
    const charset = root.nodes.find((node) => node.type === 'atrule')!;

    expect(charset.toString()).toBe('@charset "utf-8"');
    // Not every element: setting custom properties costs an element at each
    // flush, whether it reads them or not.
    expect(rules(root).map(({ selector }) => selector)).not.toContain('*');
    const starting = (selector: string) =>
      rules(root)
        .find((rule) => rule.selectors.includes(selector))
        ?.nodes.map(String);
    expect((charset.next() as Rule).nodes.map(String)).toEqual(
      starting((charset.next() as Rule).selectors[0]!),
    );
    expect(starting('.border')).toEqual(['--tw-border-style: solid']);
    // Every transform variable but the one it sets.
    expect(starting('.translate-x-2')).toEqual(
      expect.arrayContaining(['--tw-rotate: 0deg', '--tw-scale-x: 1']),
    );
    expect(starting('.translate-x-2')).not.toContainEqual(
      expect.stringMatching(/^--tw-translate-x:/),
    );
  });

  it('writes the starting values first when there is nothing before them', async () => {
    const root = await compile(STYLESHEET);
    expect(root.first?.type).toBe('rule');
    expect(
      (root.first as Rule).nodes.every((node) =>
        String(node).startsWith('--tw-'),
      ),
    ).toBe(true);
  });

  it('adds no starting values when nothing needs them', async () => {
    const root = await compile(
      `@import 'tailwindcss/theme.css' layer(theme);\n.a { @apply text-red-500; }`,
    );
    expect(
      rules(root).flatMap((rule) => rule.nodes.map(String)),
    ).not.toContainEqual(expect.stringMatching(/^--tw-/));
  });

  it("writes the @blotch/ui theme's opacity modifiers with its channel variables", async () => {
    fs.writeFileSync(
      path.join(sourceDir, 'theme.html'),
      '<view class="bg-primary/50 shadow-primary/20 bg-black/50"></view>',
    );
    const theme = path.resolve('../ui/src/lib/theme/tailwind.css');
    const root = await compile(
      `${STYLESHEET}\n@import '${theme}';\npage { --primary: rgba(24, 24, 27, 1); --primary-rgb: 24, 24, 27; }`,
    );

    // The rgba() rule follows the fallback, now that it's out of @supports.
    expect(declarationsOf(root, '.bg-primary\\/50')).toEqual([
      'background-color: var(--primary)',
      'background-color: rgba(var(--primary-rgb), 0.5)',
    ]);
    // A shadow color's mix with its alpha variable stays in @supports, which
    // Lynx never passes: the shadow takes the color without the opacity.
    expect(declarationsOf(root, '.shadow-primary\\/20')).toEqual([
      '--tw-shadow-color: var(--primary)',
    ]);
    const supports = root.nodes.filter(
      (node) => node.type === 'atrule' && node.toString().includes('shadow'),
    );
    expect(supports.map(String).join()).toContain('color-mix(');
  });

  it('leaves a message for each opacity modifier of a color whose channel variable the stylesheet lacks', async () => {
    fs.writeFileSync(
      path.join(sourceDir, 'brand.html'),
      `<view class="bg-brand/50 ring-brand/50 from-brand/50 text-brand/30
        shadow-brand/20 bg-tint/50 bg-ruby/50"></view>`,
    );
    const { root, messages } = await postcss([
      tailwindcss({ base: sourceDir }),
      tailwindForLynx(),
    ]).process(
      `${STYLESHEET}
@theme inline {
  --color-brand: var(--ds-color-brand);
  --color-tint: var(--ds-color-tint);
  --color-ruby: #e11d48;
}
:root {
  --ds-color-brand: #e11d48;
  --ds-color-tint: #2563eb;
  --ds-color-tint-rgb: 37, 99, 235;
}
@source "${sourceDir}";`,
      { from: path.join(process.cwd(), 'styles.css') },
    );

    // Each modifier of --ds-color-brand but the shadow's, whose outer mix
    // with its alpha variable would stay with the channels too, and those
    // that set a custom property (from-, ring-): resolving the variable
    // there gives the mix :root's literal color, which is then lowered.
    expect(
      messages
        .filter(({ type }) => type === MISSING_COLOR_CHANNELS)
        .map((message) => {
          const { plugin, variable, selector } =
            message as MissingColorChannelsMessage;
          return { plugin, variable, selector };
        }),
    ).toEqual(
      ['.bg-brand\\/50', '.text-brand\\/30'].map((selector) => ({
        plugin: 'angular-lynx-tailwind',
        variable: '--ds-color-brand',
        selector,
      })),
    );
    // With its channel variable, the modifier is lowered; a literal color's
    // modifier is lowered with none.
    expect(declarationsOf(root, '.bg-tint\\/50')).toEqual([
      'background-color: var(--ds-color-tint)',
      'background-color: rgba(var(--ds-color-tint-rgb), 0.5)',
    ]);
    expect(declarationsOf(root, '.bg-ruby\\/50')).toEqual([
      'background-color: rgba(225, 29, 72, 0.5)',
    ]);
    expect(declarationsOf(root, '.from-brand\\/50')).toContainEqual(
      '--tw-gradient-from: rgba(225, 29, 72, 0.5)',
    );
  });

  // A component stylesheet `@reference`s the global styles for their theme,
  // and Tailwind emits none of their rules, so the twins aren't in its
  // output: the lowering reads them from the stylesheets Tailwind read.
  it("lowers a component stylesheet's opacity modifier with the channel variables of the stylesheets it references", async () => {
    const tailwind = path.resolve('node_modules/tailwindcss');
    // The twins are in a stylesheet the global one imports, in a rule; one
    // in @theme, which Tailwind leaves out of the global stylesheet's output
    // when no utility reads it, doesn't count.
    const theme = path.join(sourceDir, 'reference-theme.css');
    const writeTheme = (twins: string) =>
      fs.writeFileSync(
        theme,
        `@theme inline {
  --color-brand: var(--ds-color-brand);
  --color-tint: var(--ds-color-tint);
}
@theme { --ds-color-tint-rgb: 37, 99, 235; }
page {
  --ds-color-brand: #e11d48;
  --ds-color-tint: #2563eb;${twins}
}`,
      );
    writeTheme('\n  --ds-color-brand-rgb: 225, 29, 72;');
    const global = path.join(sourceDir, 'reference-styles.css');
    fs.writeFileSync(
      global,
      `@layer theme, base, components, utilities;
@import '${tailwind}/theme.css' layer(theme);
@import '${tailwind}/utilities.css' layer(utilities);
@import '${theme}';`,
    );
    const component = async () => {
      const { root, messages } = await postcss([
        tailwindcss({ base: sourceDir }),
        tailwindForLynx(),
      ]).process(
        `@reference '${global}';
.card { @apply bg-brand/50; }
.badge { @apply bg-tint/50; }`,
        { from: path.join(sourceDir, 'card.component.css') },
      );
      return {
        card: declarationsOf(root, '.card'),
        badge: declarationsOf(root, '.badge'),
        missing: messages
          .filter(({ type }) => type === MISSING_COLOR_CHANNELS)
          .map((message) => (message as MissingColorChannelsMessage).variable),
      };
    };

    expect(await component()).toEqual({
      card: [
        'background-color: var(--ds-color-brand)',
        'background-color: rgba(var(--ds-color-brand-rgb), 0.5)',
      ],
      badge: ['background-color: var(--ds-color-tint)'],
      missing: ['--ds-color-tint'],
    });

    // A change to the theme reaches the next compile, as under ng serve,
    // where Tailwind's dependency messages make rspack compile it again.
    writeTheme('');
    const later = new Date(Date.now() + 2000);
    fs.utimesSync(theme, later, later);
    expect(await component()).toEqual({
      card: ['background-color: var(--ds-color-brand)'],
      badge: ['background-color: var(--ds-color-tint)'],
      missing: ['--ds-color-brand', '--ds-color-tint'],
    });
  });

  it('reads the channel variables of each CSS file a stylesheet read that it can, outside a @theme that Tailwind leaves out', async () => {
    const file = (name: string, css: string) => {
      const filePath = path.join(sourceDir, name);
      fs.writeFileSync(filePath, css);
      return filePath;
    };
    const files = [
      file('static.css', '@theme static { --a-rgb: 1, 2, 3; }'),
      file('inline.css', '@theme inline { --b-rgb: 1, 2, 3; }'),
      file('broken.css', 'page { --c-rgb: 1, 2, 3;'),
      file('script.js', '--d-rgb: 1, 2, 3;'),
      path.join(sourceDir, 'missing.css'),
    ];
    const dependencies: AcceptedPlugin = {
      postcssPlugin: 'dependencies',
      Once(_root, { result }) {
        for (const dependency of files) {
          result.messages.push({
            type: 'dependency',
            plugin: 'test',
            file: dependency,
          });
        }
      },
    };
    const mix = (name: string) =>
      `.${name} { color: color-mix(in oklab, var(--${name}) 50%, transparent); }`;
    const { css } = await postcss([
      dependencies,
      tailwindForLynx({ assumeTailwind: true }),
    ]).process(['a', 'b', 'c', 'd'].map(mix).join('\n'), {
      from: path.join(sourceDir, 'component.css'),
    });

    expect(css.trim().split('\n')).toEqual([
      '.a { color: rgba(var(--a-rgb), 0.5); }',
      mix('b'),
      mix('c'),
      mix('d'),
    ]);
  });

  // A shadow color is a mix with an alpha variable even without a modifier.
  // Resolving the variables makes a :root color's mix 100% of a literal,
  // which is the color itself: lowering it would only stop it following the
  // theme, which its fallback before the @supports does.
  it("lowers a shadow color's mix of a :root color only when its modifier makes it translucent", async () => {
    fs.writeFileSync(
      path.join(sourceDir, 'shadow.html'),
      `<view class="shadow-lg shadow-brand shadow-brand/20 inset-shadow-sm
        inset-shadow-brand drop-shadow-lg drop-shadow-brand shadow-page"></view>`,
    );
    const root = await compile(`${STYLESHEET}
@theme inline {
  --color-brand: var(--ds-brand);
  --color-page: var(--ds-page);
}
:root { --ds-brand: #e11d48; }
page { --ds-page: #2563eb; }`);
    const shadowColors = (selector: string) =>
      declarationsOf(root, selector).filter((declaration) =>
        /^--tw-(?:inset-|drop-)?shadow-color:/.test(declaration),
      );

    expect(shadowColors('.shadow-brand')).toEqual([
      '--tw-shadow-color: var(--ds-brand)',
    ]);
    expect(shadowColors('.inset-shadow-brand')).toEqual([
      '--tw-inset-shadow-color: var(--ds-brand)',
    ]);
    expect(shadowColors('.drop-shadow-brand')).toEqual([
      '--tw-drop-shadow-color: var(--ds-brand)',
    ]);
    expect(shadowColors('.shadow-brand\\/20')).toEqual([
      '--tw-shadow-color: var(--ds-brand)',
      '--tw-shadow-color: rgba(225, 29, 72, 0.2)',
    ]);
    // A color set on page isn't resolved, so its shadow is as before.
    expect(shadowColors('.shadow-page')).toEqual([
      '--tw-shadow-color: var(--ds-page)',
    ]);
  });

  it("gives the Lynx preset's utilities and variants through @blotch/angular-lynx/tailwind.css", async () => {
    fs.writeFileSync(
      path.join(sourceDir, 'lynx.html'),
      `<view class="linear display-relative lynx-rtl solo-translate-x-4
        -solo-translate-y-1/2 solo-rotate-45 -solo-skew-x-[3deg] solo-scale-50
        ui-open:bg-red-500 parent-ui-checked:flex group-ui-open:flex
        group-ui-side-left/menu:flex peer-ui-disabled:hidden in-ui-busy:flex"></view>`,
    );
    const stylesheet = path.resolve('../runtime/tailwind.css');
    const root = await compile(`${STYLESHEET}\n@import '${stylesheet}';`);

    expect(declarationsOf(root, '.linear')).toEqual(['display: linear']);
    expect(declarationsOf(root, '.display-relative')).toEqual([
      'display: relative',
    ]);
    expect(declarationsOf(root, '.lynx-rtl')).toEqual(['direction: lynx-rtl']);
    // One transform function each, with its calc() folded.
    expect(declarationsOf(root, '.solo-translate-x-4')).toEqual([
      'transform: translateX(1rem)',
    ]);
    expect(declarationsOf(root, '.-solo-translate-y-1\\/2')).toEqual([
      'transform: translateY(-50%)',
    ]);
    expect(declarationsOf(root, '.solo-rotate-45')).toEqual([
      'transform: rotate(45deg)',
    ]);
    expect(declarationsOf(root, '.-solo-skew-x-\\[3deg\\]')).toEqual([
      'transform: skewX(-3deg)',
    ]);
    expect(declarationsOf(root, '.solo-scale-50')).toEqual([
      'transform: scale(0.5)',
    ]);
    // The selectors the preset writes, which Lynx matches.
    expect(declarationsOf(root, '.ui-open\\:bg-red-500.ui-open')).toEqual([
      'background-color: var(--color-red-500)',
    ]);
    expect(
      declarationsOf(root, '.ui-checked > .parent-ui-checked\\:flex'),
    ).toEqual(['display: flex']);
    expect(
      declarationsOf(root, '.group.ui-open .group-ui-open\\:flex'),
    ).toEqual(['display: flex']);
    expect(
      declarationsOf(
        root,
        '.group\\/menu.ui-side-left .group-ui-side-left\\/menu\\:flex',
      ),
    ).toEqual(['display: flex']);
    expect(
      declarationsOf(root, '.peer.ui-disabled ~ .peer-ui-disabled\\:hidden'),
    ).toEqual(['display: none']);
    expect(declarationsOf(root, '.ui-busy .in-ui-busy\\:flex')).toEqual([
      'display: flex',
    ]);
  });

  // The runtime gives `page` the platform's class, as it gives it `dark`.
  it('styles each platform through the variants of @blotch/angular-lynx/tailwind.css', async () => {
    fs.writeFileSync(
      path.join(sourceDir, 'platform.html'),
      `<view class="ios:rounded-xl android:rounded-sm web:hidden"></view>`,
    );
    const stylesheet = path.resolve('../runtime/tailwind.css');
    const root = await compile(`${STYLESHEET}\n@import '${stylesheet}';`);

    expect(declarationsOf(root, 'page.platform-ios .ios\\:rounded-xl')).toEqual(
      ['border-radius: var(--radius-xl)'],
    );
    expect(
      declarationsOf(root, 'page.platform-android .android\\:rounded-sm'),
    ).toEqual(['border-radius: var(--radius-sm)']);
    expect(declarationsOf(root, 'page.platform-web .web\\:hidden')).toEqual([
      'display: none',
    ]);
  });

  it('leaves a stylesheet that Tailwind 4 did not compile alone', async () => {
    const css = '@layer x { .a { padding-inline: 1px; } }';
    expect((await compile(css, [tailwindForLynx()])).toString()).toContain(css);
  });
});

describe('lowerForLynx', () => {
  it('leaves an @supports statement without a block alone', () => {
    const root = postcss.parse(
      '@supports (color: color-mix(in lab, red, red));',
    );
    lowerForLynx(
      root,
      (selector) => postcss.rule({ selector }),
      () => {},
      () => {},
    );
    expect(root.toString()).toBe(
      '@supports (color: color-mix(in lab, red, red));',
    );
  });

  // resolveNestedVariables() puts a theme value in place of a variable
  // inside a function, which can turn a mix of a variable into a mix of a
  // literal, after the colors were lowered.
  it('lowers a color mix that resolving its variable leaves with a literal color', () => {
    const supports = '@supports (color: color-mix(in lab, red, red))';
    const root = postcss.parse(`
      :root { --color-black: #000; --ds-brand: #e11d48; }
      .from-black { --tw-gradient-from: rgba(0, 0, 0, 0.5); }
      ${supports} { .from-black { --tw-gradient-from: color-mix(in oklab, var(--color-black) 50%, transparent); } }
      .from-brand { --tw-gradient-from: var(--ds-brand); }
      ${supports} { .from-brand { --tw-gradient-from: color-mix(in oklab, var(--ds-brand) 50%, transparent); } }
      .from-page { --tw-gradient-from: var(--ds-page); }
      ${supports} { .from-page { --tw-gradient-from: color-mix(in oklab, var(--ds-page) 50%, transparent); } }
    `);
    const missing: string[] = [];
    lowerForLynx(
      root,
      (selector) => postcss.rule({ selector }),
      () => {},
      (variable, _declaration, rule) => {
        missing.push(`${variable} ${rule.selector}`);
      },
    );

    const gradients = root.nodes.flatMap((node) =>
      node.type === 'rule' && node.selector !== ':root'
        ? [`${node.selector} { ${node.nodes.map(String).join('; ')} }`]
        : [],
    );
    expect(gradients).toEqual([
      '.from-black { --tw-gradient-from: rgba(0, 0, 0, 0.5) }',
      '.from-black { --tw-gradient-from: rgba(0, 0, 0, 0.5) }',
      '.from-brand { --tw-gradient-from: var(--ds-brand) }',
      '.from-brand { --tw-gradient-from: rgba(225, 29, 72, 0.5) }',
      '.from-page { --tw-gradient-from: var(--ds-page) }',
    ]);
    // Only the mix of a variable the stylesheet's theme doesn't set is left,
    // in its @supports, and reported.
    expect(
      root.nodes.filter((node) => node.type === 'atrule').map(String),
    ).toEqual([
      `${supports} { .from-page { --tw-gradient-from: color-mix(in oklab, var(--ds-page) 50%, transparent); } }`,
    ]);
    expect(missing).toEqual(['--ds-page .from-page']);
  });

  it("reports a modifier's missing channels unless the fallback before its @supports has the opacity", () => {
    const mix = 'color-mix(in oklab, var(--x) 50%, transparent)';
    const root = postcss.parse(`
      .lowered { color: color-mix(in srgb, #000 50%, transparent); }
      @supports (color: color-mix(in lab, red, red)) { .lowered { color: ${mix}; } }
      .variable { color: var(--x); }
      @supports (color: color-mix(in lab, red, red)) { .variable { color: ${mix}; } }
      .opaque { color: #000; }
      @supports (color: color-mix(in lab, red, red)) { .opaque { color: ${mix}; } }
      .shorthand { border: 1px solid rgba(0, 0, 0, 0.5); }
      @supports (color: color-mix(in lab, red, red)) { .shorthand { border: 1px solid ${mix}; } }
      .opaque-shorthand { border: 1px solid #000; }
      @supports (color: color-mix(in lab, red, red)) { .opaque-shorthand { border: 1px solid ${mix}; } }
      .other { color: red; }
      @supports (color: color-mix(in lab, red, red)) { .another { color: ${mix}; } }
      @media (min-width: 2px) { @supports (color: color-mix(in lab, red, red)) { .first { color: ${mix}; } } }
      @media (min-width: 1px) { .media { color: ${mix}; } }
      .unmixed { background-color: red; }
      @supports (color: color-mix(in lab, red, red)) { .unmixed { color: ${mix}; } }
    `);
    const missing: string[] = [];
    lowerForLynx(
      root,
      (selector) => postcss.rule({ selector }),
      () => {},
      (variable, declaration, rule) => {
        missing.push(`${variable} ${declaration.prop} ${rule.selector}`);
      },
    );
    expect(missing).toEqual([
      '--x color .variable',
      '--x color .opaque',
      '--x border .opaque-shorthand',
      '--x color .another',
      '--x color .first',
      '--x color .media',
      '--x color .unmixed',
    ]);
  });
});
