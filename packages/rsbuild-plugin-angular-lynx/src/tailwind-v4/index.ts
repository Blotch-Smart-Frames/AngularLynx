import fs from 'node:fs';
import postcss, {
  type AtRule,
  type Container,
  type Declaration,
  type Document,
  type PluginCreator,
  type Result,
  type Root,
  type Rule,
} from 'postcss';

import { isTranslucent, lowerColors } from './colors.js';
import {
  lowerDeclarations,
  lowerTransformVariables,
  TRANSFORM_DEFAULTS,
} from './declarations.js';
import { lowerSelectors } from './selectors.js';
import {
  completeKeyframes,
  flattenNesting,
  removeEmptyContainers,
  takePropertyRegistrations,
  unwrapLayers,
} from './structure.js';
import { startingValueRules } from './starting-values.js';
import { resolveNestedVariables } from './variables.js';

/**
 * The name `@tailwindcss/postcss` gives the dependencies it reports for a
 * stylesheet it compiled.
 */
const TAILWIND_POSTCSS = '@tailwindcss/postcss';

/** Tailwind's own stylesheets: Preflight, its theme and its utilities. */
export const TAILWIND_STYLESHEET = /[\\/]node_modules[\\/]tailwindcss[\\/]/;

/**
 * The CSS files a stylesheet read, from the `dependency` messages Tailwind 4
 * leaves for each file it imported or referenced (`@import`, `@reference`,
 * and the files those import), Tailwind's own left out.
 *
 * @param result - The stylesheet's PostCSS result.
 * @returns The files' paths.
 */
export const stylesheetsRead = (result: Result): string[] =>
  result.messages.flatMap((message) =>
    message.type === 'dependency' &&
    typeof message['file'] === 'string' &&
    /\.css$/i.test(message['file']) &&
    !TAILWIND_STYLESHEET.test(message['file'])
      ? [message['file']]
      : [],
  );

export type TailwindForLynxOptions = {
  /**
   * Lower the stylesheet even though `@tailwindcss/postcss` didn't compile
   * it: CSS from Tailwind's own `compile()`, which a test of a stylesheet's
   * Lynx output runs without PostCSS (see postcss.ts).
   */
  assumeTailwind?: boolean;
};

/**
 * A PostCSS plugin that makes the CSS Tailwind CSS 4 writes work on Lynx. It
 * runs after `@tailwindcss/postcss`, and only on the stylesheets Tailwind
 * compiled, so every other stylesheet reaches Lynx as it was written.
 *
 * Tailwind 4 writes CSS for current browsers: cascade layers, `@property`,
 * nesting, `oklch()` colors, `color-mix()`, logical properties and the
 * individual `translate`/`rotate`/`scale` properties. Lynx reads none of
 * them, and mostly drops them without a warning, while Lynx for Web passes
 * them to the browser, so the web preview looks right and the app doesn't.
 * Lynx's Tailwind preset avoids this for Tailwind 3 by changing the
 * utilities; Tailwind 4 has no switch to turn its core utilities off, so this
 * rewrites its output instead, into CSS with the same meaning that Lynx
 * reads, on native and on the web alike. See
 * investigations/lynx-vs-web-differences.md for what Lynx does with each.
 */
export const tailwindForLynx: PluginCreator<TailwindForLynxOptions> = ({
  assumeTailwind = false,
}: TailwindForLynxOptions = {}) => ({
  postcssPlugin: 'angular-lynx-tailwind',
  OnceExit(root, { result, rule }) {
    if (!assumeTailwind && !compiledByTailwind(result)) {
      return;
    }
    lowerForLynx(
      root,
      (selector) => rule({ selector }),
      (node, parent) => {
        const message: DroppedDeclarationMessage = {
          type: DROPPED_DECLARATION,
          plugin: 'angular-lynx-tailwind',
          node,
          selector: parent.selector,
        };
        result.messages.push(message);
      },
      (variable, _declaration, parent) => {
        const message: MissingColorChannelsMessage = {
          type: MISSING_COLOR_CHANNELS,
          plugin: 'angular-lynx-tailwind',
          variable,
          selector: parent.selector,
        };
        result.messages.push(message);
      },
      // A component stylesheet that `@reference`s the global styles gets
      // their theme but none of their rules, so the twins they set aren't in
      // it. They are on the page all the same, set by the global stylesheet.
      new Set(stylesheetsRead(result).flatMap(channelVariablesIn)),
    );
  },
});
tailwindForLynx.postcss = true;

/**
 * Whether `@tailwindcss/postcss` compiled this stylesheet.
 */
const compiledByTailwind = (result: Result): boolean =>
  result.messages.some((message) => message.plugin === TAILWIND_POSTCSS);

/**
 * The type of the message {@link tailwindForLynx} leaves in a stylesheet's
 * result for each declaration it drops as Lynx would, for `cssChecks` to
 * report the ones the app wrote (css-checks.ts): the declaration is gone
 * from the stylesheet by then.
 */
export const DROPPED_DECLARATION = 'angular-lynx-dropped-declaration';

/** The message {@link tailwindForLynx} leaves for a declaration it drops. */
export type DroppedDeclarationMessage = {
  readonly type: typeof DROPPED_DECLARATION;
  readonly plugin: 'angular-lynx-tailwind';
  readonly node: Declaration;
  /**
   * The selector of the rule it was in, as it was then. Removing the
   * declaration took away its parent, and plugins after this one rewrite the
   * rule's selector (attribute-selectors.ts writes `html[data-theme=dark]` as
   * `page` and a class). `cssChecks` reads it to tell a utility Tailwind
   * generated from a rule the app wrote.
   */
  readonly selector: string;
};

/**
 * The type of the message {@link tailwindForLynx} leaves in a stylesheet's
 * result for each opacity modifier of a color variable (`bg-brand/50` of
 * `--color-brand: var(--brand)`) that stays a `color-mix()`, which Lynx
 * drops, because the stylesheet sets no `-rgb` channel variable for the
 * color (see colors.ts). `cssChecks` reports the color, with the line that
 * would lower it (css-checks.ts).
 */
export const MISSING_COLOR_CHANNELS = 'angular-lynx-missing-color-channels';

/** The message {@link tailwindForLynx} leaves for such a modifier. */
export type MissingColorChannelsMessage = {
  readonly type: typeof MISSING_COLOR_CHANNELS;
  readonly plugin: 'angular-lynx-tailwind';
  /** The color variable, whose `-rgb` twin would lower the modifier. */
  readonly variable: string;
  /** The selector of the rule the modifier is in, as it was then. */
  readonly selector: string;
};

/**
 * Lowers a stylesheet Tailwind 4 compiled. `createRule` makes the rule that
 * holds the variables' starting values, `onDrop` hears of each declaration
 * dropped because Lynx doesn't take it, with the rule it was in, and
 * `onMissingChannels` of each color variable whose opacity modifier stays a
 * `color-mix()` for want of its channel variable, with the declaration and
 * the rule. `importedChannelVariables` are the colors the stylesheets it read
 * set a `-rgb` channel variable for, which its own rules may not.
 */
export const lowerForLynx = (
  root: Root,
  createRule: (selector: string) => Rule,
  onDrop: (declaration: Declaration, rule: Rule) => void,
  onMissingChannels: (
    variable: string,
    declaration: Declaration,
    rule: Rule,
  ) => void,
  importedChannelVariables: ReadonlySet<string> = new Set(),
): void => {
  flattenNesting(root);
  unwrapLayers(root);
  const registrations = takePropertyRegistrations(root);
  const defaults = new Map(registrations);
  const channelVariables = new Set([
    ...colorChannelVariables(root),
    ...importedChannelVariables,
  ]);
  // Reported once the variables are resolved, which can lower the mix.
  const missing: Array<[string, Declaration, Rule]> = [];
  root.walkRules((rule) => {
    const inKeyframes =
      rule.parent?.type === 'atrule' && /keyframes$/i.test(rule.parent.name);
    if (!inKeyframes && !lowerSelectors(rule)) {
      rule.remove();
      return;
    }
    const lowered = lowerDeclarations(
      rule,
      channelVariables,
      onDrop,
      (variable, declaration) => {
        if (!fallbackHasOpacity(declaration, rule)) {
          missing.push([variable, declaration, rule]);
        }
      },
    );
    if (lowered.composesTransform) {
      for (const [name, value] of TRANSFORM_DEFAULTS) {
        if (!defaults.has(name)) {
          defaults.set(name, value);
        }
      }
    }
  });
  resolveNestedVariables(root, registrations);
  // Resolving can leave a mix of a literal color where there was a mix of a
  // variable (`--tw-gradient-from` of `from-black/50`), which only now can
  // be lowered. Only a mix that makes the color translucent is: a shadow
  // color is a mix even without a modifier (`shadow-brand`, at the 100% its
  // alpha variable resolves to), and lowering that gives the opaque color,
  // which the fallback before its @supports already draws, and would stop
  // it following the theme (`page.dark`).
  root.walkDecls(/^--/, (declaration) => {
    const lowered = lowerColors(declaration.value, channelVariables);
    if (
      isTranslucent(lowered) ||
      !declaration.value.includes('color-mix(') ||
      lowered.includes('color-mix(')
    ) {
      declaration.value = lowered;
    }
  });
  unwrapLoweredColorMixSupports(root);
  for (const [variable, declaration, rule] of missing) {
    if (declaration.value.includes('color-mix(')) {
      onMissingChannels(variable, declaration, rule);
    }
  }
  lowerTransformVariables(root);
  completeKeyframes(root);
  removeEmptyContainers(root);
  // The variables' starting values, on the elements that read them (see
  // startingValueRules), before every rule that could set them.
  const startingValues = startingValueRules(root, defaults).map(
    ({ selectors, variables }) => {
      const startingRule = createRule(selectors.join(', '));
      for (const name of variables) {
        startingRule.append({ prop: name, value: defaults.get(name)! });
      }
      return startingRule;
    },
  );
  if (startingValues.length > 0) {
    const imports = root.nodes.filter(
      (node) => node.type === 'atrule' && /^(charset|import)$/i.test(node.name),
    );
    if (imports.length > 0) {
      imports[imports.length - 1]!.after(startingValues);
    } else {
      root.prepend(startingValues);
    }
  }
};

/**
 * The colors the stylesheet sets a `-rgb` channel variable for, without the
 * suffix: `--primary` for `--primary-rgb: 24, 24, 27`, which the @blotch/ui
 * theme sets beside each color. One in `@theme` doesn't count: Tailwind
 * leaves a theme variable out of its output unless a utility of the same
 * stylesheet reads it, or the block is `@theme static`.
 */
const colorChannelVariables = (root: Root): Set<string> => {
  const names = new Set<string>();
  root.walkDecls(/^--.+-rgb$/, (declaration) => {
    if (!inTheme(declaration)) {
      names.add(declaration.prop.slice(0, -'-rgb'.length));
    }
  });
  return names;
};

/**
 * Whether a declaration is in an `@theme` block whose variables Tailwind
 * writes only when a utility reads them.
 */
const inTheme = (declaration: Declaration): boolean => {
  for (
    let node: Container | Document | undefined = declaration.parent;
    node;
    node = node.parent
  ) {
    if (
      node.type === 'atrule' &&
      /^theme$/i.test((node as AtRule).name) &&
      !/\bstatic\b/i.test((node as AtRule).params)
    ) {
      return true;
    }
  }
  return false;
};

/**
 * The channel variables each stylesheet read sets, by its path, with the
 * time and size it had then: one stylesheet, such as the global styles, is
 * read by every component stylesheet that `@reference`s it, in each
 * environment, and is read again only once it changes (under `ng serve`).
 */
const channelVariablesRead = new Map<
  string,
  { readonly stamp: string; readonly names: readonly string[] }
>();

/**
 * The colors a stylesheet the lowered one read sets a `-rgb` channel
 * variable for, as {@link colorChannelVariables} finds them; none when it
 * can't be read or parsed.
 *
 * @param file - The stylesheet's path.
 * @returns The colors, without the suffix.
 */
const channelVariablesIn = (file: string): readonly string[] => {
  const stats = fs.statSync(file, { throwIfNoEntry: false });
  if (!stats) {
    return [];
  }
  const stamp = `${stats.mtimeMs}:${stats.size}`;
  const read = channelVariablesRead.get(file);
  if (read?.stamp === stamp) {
    return read.names;
  }
  let names: readonly string[] = [];
  try {
    names = [
      ...colorChannelVariables(postcss.parse(fs.readFileSync(file, 'utf-8'))),
    ];
  } catch {
    // Not CSS that PostCSS parses: its twins stay unknown, and a modifier
    // that needs one is reported as missing it.
  }
  channelVariablesRead.set(file, { stamp, names });
  return names;
};

/**
 * Whether Lynx draws a modifier's opacity anyway, from the fallback before
 * the `@supports (color: color-mix(…))` block Tailwind puts its mix in. For
 * a theme color whose value Tailwind knows (`--color-black: #000`), the
 * fallback is the mix of that value, which colors.ts lowers to `rgba()`; for
 * a color that is a variable, it's the variable, without the opacity.
 *
 * @param declaration - The declaration with the mix, already lowered.
 * @param rule - Its rule.
 * @returns Whether the fallback sets the property to a translucent color.
 */
const fallbackHasOpacity = (declaration: Declaration, rule: Rule): boolean => {
  const block = rule.parent;
  if (block?.type !== 'atrule' || !/^supports$/i.test((block as AtRule).name)) {
    return false;
  }
  const fallback = block.prev();
  if (fallback?.type !== 'rule' || fallback.selector !== rule.selector) {
    return false;
  }
  let translucent = false;
  fallback.each((node) => {
    if (node.type === 'decl' && node.prop === declaration.prop) {
      translucent = isTranslucent(node.value);
    }
  });
  return translucent;
};

/**
 * Unwraps an `@supports (color: color-mix(…))` block once it holds no
 * `color-mix()`. Tailwind puts an opacity modifier's `color-mix()` in one,
 * after a fallback without the opacity; Lynx passes no `@supports`. Once the
 * mix is `rgba()` (see colors.ts), unwrapping it makes the rule apply, after
 * the fallback, so it wins.
 */
const unwrapLoweredColorMixSupports = (root: Root): void => {
  root.walkAtRules(/^supports$/i, (atRule) => {
    // A statement (no block) has nothing to unwrap.
    if (!atRule.params.includes('color-mix(') || !atRule.nodes) {
      return;
    }
    let mixes = false;
    atRule.walkDecls((declaration) => {
      mixes ||= declaration.value.includes('color-mix(');
    });
    if (!mixes) {
      atRule.replaceWith(atRule.nodes);
    }
  });
};
