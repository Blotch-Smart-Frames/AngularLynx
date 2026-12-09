/**
 * The build's CSS lowering as a public entry,
 * `@blotch/rsbuild-plugin-angular-lynx/postcss`: the PostCSS plugins that
 * turn web CSS and Tailwind 4's output into CSS Lynx reads, for a project
 * that runs them itself, such as a test that proves a stylesheet it writes
 * survives the build. It imports nothing but PostCSS and its parsers, so it
 * needs neither Angular's build nor rspeedy.
 *
 * The build adds each plugin with its own `apply*` call in
 * plugin-angular-lynx.ts; postcss.test.ts holds this list to theirs.
 */
import type { AcceptedPlugin } from 'postcss';
import { attributeSelectorsForLynx } from './attribute-selectors.js';
import { colorSchemeForLynx } from './color-scheme.js';
import { displayForLynx } from './display.js';
import { nestedCalcForLynx } from './nested-calc.js';
import { safeAreaForLynx } from './safe-area.js';
import { tailwindForLynx } from './tailwind-v4/index.js';
import { textInheritanceForLynx } from './text-inheritance.js';
import { textScaleForLynx } from './text-scale.js';
import { typeSelectorsForLynx } from './type-selectors.js';

export type PostcssForLynxOptions = {
  /**
   * The bundle the CSS is for, as the build names its environments: `lynx`
   * for the native bundle, `web` for the web preview. Only `lynx` makes the
   * page's px font size `sp`, which follows the phone's text size.
   */
  environment: 'lynx' | 'web';
  /**
   * Lower every stylesheet as Tailwind 4 output. The build lowers only the
   * stylesheets `@tailwindcss/postcss` compiled, which it marks; set this for
   * CSS from Tailwind's own `compile()`, which carries no mark.
   */
  assumeTailwind?: boolean;
};

/**
 * The PostCSS plugins the build runs on an environment's stylesheets, in the
 * build's order. Run them after Tailwind, if the CSS uses it:
 * `postcss([tailwindcss(), ...postcssPluginsForLynx({ environment: 'lynx' })])`.
 */
export const postcssPluginsForLynx = ({
  environment,
  assumeTailwind = false,
}: PostcssForLynxOptions): AcceptedPlugin[] => [
  tailwindForLynx({ assumeTailwind }),
  colorSchemeForLynx(),
  attributeSelectorsForLynx(),
  typeSelectorsForLynx(),
  displayForLynx(),
  safeAreaForLynx(),
  nestedCalcForLynx(),
  textInheritanceForLynx(),
  // Last, as in the build, where Rsbuild runs an environment's own PostCSS
  // hooks after the ones every environment shares. It rewrites declarations,
  // which PostCSS visits before any plugin's OnceExit, so its place in the
  // list doesn't change the output.
  ...(environment === 'lynx' ? [textScaleForLynx()] : []),
];
