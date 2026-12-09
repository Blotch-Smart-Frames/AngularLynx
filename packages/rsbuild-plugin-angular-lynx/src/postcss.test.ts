import { compile } from 'tailwindcss';
import postcss, { type AcceptedPlugin } from 'postcss';
import { describe, expect, it } from 'vitest';
import { applyAttributeSelectors } from './attribute-selectors';
import { applyColorScheme } from './color-scheme';
import { applyDisplay } from './display';
import { applyNestedCalc } from './nested-calc';
import { postcssPluginsForLynx } from './postcss';
import { applySafeArea } from './safe-area';
import { applyTailwind } from './tailwind';
import { applyTextInheritance } from './text-inheritance';
import { applyTextScale } from './text-scale';
import { applyTypeSelectors } from './type-selectors';

/**
 * `css` with its whitespace collapsed, to compare rules, not formatting.
 */
const squash = (css: string) => css.replaceAll(/\s+/g, ' ').trim();

const names = (plugins: AcceptedPlugin[]) =>
  plugins.map((plugin) => (plugin as { postcssPlugin: string }).postcssPlugin);

type PostcssHook = (
  options: { postcssOptions?: object },
  utils: { addPlugins: (plugin: AcceptedPlugin) => void },
) => void;

/**
 * The PostCSS plugins the build gives an environment: each `apply*` call
 * that pluginAngularLynx makes, in its order, against an API that collects
 * the plugins they add.
 */
const buildPlugins = (environment: 'lynx' | 'web'): AcceptedPlugin[] => {
  const plugins: AcceptedPlugin[] = [];
  // Rsbuild runs an environment's own PostCSS hooks after the shared ones.
  const environmentConfigs: object[] = [];
  const run = (config: { tools?: { postcss?: PostcssHook } }) =>
    config.tools?.postcss?.(
      { postcssOptions: { plugins: [] } },
      { addPlugins: (plugin) => plugins.push(plugin) },
    );
  const api = {
    modifyRsbuildConfig: (
      handler: (
        config: object,
        utils: { mergeRsbuildConfig: (...configs: object[]) => object },
      ) => object,
    ) =>
      run(handler({}, { mergeRsbuildConfig: (_config, override) => override })),
    modifyEnvironmentConfig: (
      handler: (
        config: object,
        utils: {
          name: string;
          mergeEnvironmentConfig: (...configs: object[]) => object;
        },
      ) => object,
    ) =>
      environmentConfigs.push(
        handler(
          {},
          {
            name: environment,
            mergeEnvironmentConfig: (_config, override) => override,
          },
        ),
      ),
    logger: { warn: () => {} },
  } as never;
  // In plugin-angular-lynx.ts's order.
  applyTailwind(api);
  applyColorScheme(api);
  applyAttributeSelectors(api);
  applyTypeSelectors(api);
  applyDisplay(api);
  applySafeArea(api);
  applyTextScale(api);
  applyNestedCalc(api);
  applyTextInheritance(api);
  environmentConfigs.forEach(run);
  return plugins;
};

describe('postcssPluginsForLynx', () => {
  it.each(['lynx', 'web'] as const)(
    'lists the plugins the build gives the %s environment, in its order',
    (environment) => {
      expect(names(postcssPluginsForLynx({ environment }))).toEqual(
        names(buildPlugins(environment)),
      );
    },
  );

  it('makes the page font size follow the text size only on native', async () => {
    const css = 'page { font-size: 16px; }';
    const lower = async (environment: 'lynx' | 'web') =>
      squash(
        (
          await postcss(postcssPluginsForLynx({ environment })).process(css, {
            from: undefined,
          })
        ).css,
      );
    expect(await lower('lynx')).toContain('font-size: 16sp');
    expect(await lower('web')).toContain('font-size: 16px');
  });

  // A test that renders a theme with Tailwind's own compile() has no
  // @tailwindcss/postcss to mark the stylesheet as Tailwind's.
  it("leaves CSS from Tailwind's compile() alone unless told it is Tailwind's", async () => {
    const compiler = await compile(
      `@theme { --color-brand: rgba(24, 24, 27, 1); }
:root { --color-brand-rgb: 24, 24, 27; }
@tailwind utilities;`,
    );
    const css = compiler.build(['bg-brand/50']);
    const lower = async (assumeTailwind?: boolean) =>
      squash(
        (
          await postcss(
            postcssPluginsForLynx({ environment: 'lynx', assumeTailwind }),
          ).process(css, { from: undefined })
        ).css,
      );
    expect(await lower()).toContain('color-mix(');
    const lowered = await lower(true);
    expect(lowered).toContain(
      '.bg-brand\\/50 { background-color: rgba(var(--color-brand-rgb), 0.5) }',
    );
    expect(lowered).not.toContain('color-mix(');
  });

  // The plugins run together: the dark rule colorSchemeForLynx writes gets
  // the copy for the HTML text tags that textInheritanceForLynx adds.
  it("runs the plugins over each other's output", async () => {
    const result = await postcss(
      postcssPluginsForLynx({ environment: 'web' }),
    ).process('@media (prefers-color-scheme: dark) { .a { color: #fff; } }', {
      from: undefined,
    });
    expect(squash(result.css)).toBe(
      'page.dark .a { color: #fff; } page.dark .a._nginherit { --angular-lynx-color: #fff; }',
    );
  });
});
