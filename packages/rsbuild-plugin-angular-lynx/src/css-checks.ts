import fs from 'node:fs';
import path from 'node:path';
import type { RsbuildPluginAPI, Rspack } from '@lynx-js/rspeedy';
import postcss, {
  type AtRule,
  type Container,
  type Declaration,
  type Document,
  type Input,
  type Plugin,
  type Root,
  type Rule,
} from 'postcss';
import selectorParser from 'postcss-selector-parser';
import valueParser from 'postcss-value-parser';
import * as ts from 'typescript';
import { packageOf } from './script-checks.js';
import {
  DROPPED_DECLARATION,
  type DroppedDeclarationMessage,
  MISSING_COLOR_CHANNELS,
  type MissingColorChannelsMessage,
} from './tailwind-v4/index.js';
import { canonicalColor, colorChannels } from './tailwind-v4/colors.js';
import {
  LYNX_KEYWORDS,
  type UnsupportedInLynx,
  unsupportedInLynx,
} from './tailwind-v4/lynx-properties.js';

/**
 * How the build reports CSS, the app's or a package's, that Lynx leaves out
 * of the native bundle, so it does nothing on the phone:
 *
 * - `'warning'`, the default: as warnings, which leave the build passing.
 * - `'error'`: as errors, which fail it.
 * - `'off'`: not at all.
 *
 * The same levels as `elementChecks`, `intlChecks` and `scriptChecks`.
 */
export type CssChecks = 'warning' | 'error' | 'off';

/** The values `cssChecks` takes, for checking angular.json's. */
const LEVELS: readonly CssChecks[] = ['warning', 'error', 'off'];

/**
 * The level a build uses: the plugin's own option wins, as `scriptChecks`'
 * does, since a plain rspeedy app has no Angular CLI build options to set it
 * in. Otherwise angular.json's `cssChecks` build option, and `'warning'`
 * without either.
 *
 * @param option - The plugin's `cssChecks` option.
 * @param buildOptions - The Angular CLI's build options, under `ng build` or
 *   `ng serve`.
 * @returns The level to report at.
 * @throws When the level is none of the three, which a JavaScript config
 *   can pass.
 */
export const resolveCssChecks = (
  option: CssChecks | undefined,
  buildOptions: Readonly<Record<string, unknown>> | undefined,
): CssChecks => {
  const value = option ?? buildOptions?.['cssChecks'] ?? 'warning';
  if (!LEVELS.includes(value as CssChecks)) {
    // A plain rspeedy app's lynx.config.ts may be JavaScript, which nothing
    // type-checks.
    throw new Error(
      `pluginAngularLynx(): cssChecks must be 'warning', 'error' or 'off', not ${JSON.stringify(value)}.`,
    );
  }
  return value as CssChecks;
};

/**
 * The properties Lynx doesn't have that the runtime applies itself, from the
 * build's style index (see style-index.ts): `quotes`, the marks it draws for
 * a `<q>` (issue #821).
 */
const PROPERTIES_THE_RUNTIME_APPLIES: ReadonlySet<string> = new Set(['quotes']);

/**
 * The at-rules whose declarations are descriptors rather than properties,
 * such as `@font-face`'s `src`, which Lynx reads there.
 */
const DESCRIPTOR_AT_RULES =
  /^(?:font-face|property|counter-style|page|font-feature-values|font-palette-values)$/i;

/**
 * Where Angular's build writes each component's styles (see
 * component-styles.ts), which the check traces back to the component.
 */
const COMPONENT_STYLESHEET = /[\\/]\.cache[\\/]angular-lynx-css[\\/]/;

/**
 * The class of the component whose styles a component stylesheet holds, in
 * its name: the module's path, the class, the stylesheet's index and, for a
 * library's, a hash of its text (see writeModuleStylesheets()).
 */
const COMPONENT_CLASS = /\.([^./\\]+)\.\d+(?:\.[\da-f]{10})?\.css$/;

/** Tailwind's own stylesheets: Preflight, its theme and its utilities. */
const TAILWIND_STYLESHEET = /[\\/]node_modules[\\/]tailwindcss[\\/]/;

/**
 * The directive whose place Tailwind 3 gives the rules it generates
 * (`@tailwind utilities`), and Tailwind 4 its utilities, in its own
 * utilities.css.
 */
const TAILWIND_DIRECTIVE = /^@tailwind\b/;

/** A place in a file: its line and column, each from 1. */
export type Position = { readonly line: number; readonly column: number };

/**
 * What a finding's CSS does nothing on the phone for: a property or keyword
 * Lynx drops (see unsupportedInLynx()), or `'channels'`, a color whose
 * opacity modifiers stay a `color-mix()`, which Lynx drops, because the
 * stylesheet sets no `-rgb` channel variable for it (see
 * tailwind-v4/colors.ts).
 */
export type CssFindingReason = UnsupportedInLynx | 'channels';

/**
 * A declaration Lynx drops, and where it was written; or, for `'channels'`,
 * a color variable whose opacity modifiers Lynx drops, and where the
 * stylesheet sets it.
 */
export type CssFinding = {
  /** The property, in lower case, or for `'channels'` the color variable. */
  readonly property: string;
  /** What Lynx drops it for. */
  readonly reason: CssFindingReason;
  /** For a `'keyword'`, the keyword, in lower case. */
  readonly value?: string;
  /**
   * For `'channels'`, the classes (or, naming none, the selectors) of the
   * rules whose opacity modifier needs the channel variable.
   */
  readonly uses?: readonly string[];
  /**
   * For `'channels'`, when the stylesheet sets the color, the channel
   * variable's value if it sets it to one opaque color (`225, 29, 72` for
   * `#e11d48`), and otherwise `null`.
   */
  readonly channels?: string | null;
  /** The stylesheet it was written in. */
  readonly file: string;
  /**
   * Where it is there, when that's known: not in a preprocessor's output
   * without a source map, or in a component's stylesheet, which the problem
   * is looked for in the component's styles when it's reported.
   */
  readonly start?: Position;
};

/**
 * The findings of each stylesheet the `lynx` environment's PostCSS ran on,
 * kept until rspack's chunks say which stylesheets the bundle holds.
 */
export type CssFindingCollector = {
  /** Keeps a stylesheet's findings, in place of any it had. */
  record(stylesheet: string, findings: readonly CssFinding[]): void;
  /** Whether the stylesheet has findings. */
  has(stylesheet: string): boolean;
  /** The findings of these stylesheets, in their order. */
  findingsIn(stylesheets: Iterable<string>): CssFinding[];
};

/**
 * Creates a {@link CssFindingCollector}.
 *
 * @returns An empty collector.
 */
export const createCssFindingCollector = (): CssFindingCollector => {
  const found = new Map<string, readonly CssFinding[]>();
  return {
    record(stylesheet, findings) {
      const key = path.normalize(stylesheet);
      if (findings.length > 0) found.set(key, findings);
      else found.delete(key);
    },
    has(stylesheet) {
      return found.has(path.normalize(stylesheet));
    },
    findingsIn(stylesheets) {
      return [...stylesheets].flatMap(
        (stylesheet) => found.get(path.normalize(stylesheet)) ?? [],
      );
    },
  };
};

/**
 * A function that computes each key's value once, and then returns it again.
 *
 * @param compute - Computes a key's value.
 * @returns The function.
 */
const memoize = <K, V>(compute: (key: K) => V): ((key: K) => V) => {
  const values = new Map<K, V>();
  return (key) => {
    if (!values.has(key)) values.set(key, compute(key));
    return values.get(key) as V;
  };
};

/** A declaration a file holds, as PostCSS parses it. */
type WrittenDeclaration = {
  /** The property, in lower case. */
  readonly property: string;
  /** The value, in lower case, without `!important`. */
  readonly value: string;
  readonly start: Position;
  /** The offset it starts at in the text PostCSS parsed. */
  readonly offset: number;
  /**
   * The names its rules' selectors and its `@utility` give what it styles
   * ({@link namesAround}), or `undefined` when they could be any.
   */
  readonly names: ReadonlySet<string> | undefined;
  /** The static `@utility` it's in, if it is in one ({@link utilityAround}). */
  readonly utility: string | undefined;
};

/**
 * The pseudo-classes and pseudo-elements whose arguments are selectors. Any
 * other's are something else, such as `:nth-child(2n + 1)`'s, which
 * postcss-selector-parser reads as the tags `2n` and `1`, and Lightning CSS
 * writes as `odd`.
 */
const SELECTOR_PSEUDOS =
  /^:{1,2}(?:is|where|not|has|matches|-webkit-any|-moz-any|host|host-context|slotted)$/i;

/**
 * The classes, ids and tags a selector names, anywhere in it that holds a
 * selector, such as inside a `:not()`.
 *
 * @param selector - The selector, or a list of them.
 * @returns The names, tags in lower case, or `undefined` when
 *   postcss-selector-parser can't parse it.
 */
const selectorNames = (selector: string): string[] | undefined => {
  const names: string[] = [];
  const collect = (
    container: selectorParser.Container<string | undefined>,
  ): void => {
    container.each((node) => {
      if (node.type === 'class' || node.type === 'id') names.push(node.value);
      if (node.type === 'tag') names.push(node.value.toLowerCase());
      if (node.type === 'pseudo' && !SELECTOR_PSEUDOS.test(node.value)) {
        return;
      }
      if (selectorParser.isContainer(node)) collect(node);
    });
  };
  try {
    selectorParser(collect).processSync(selector);
  } catch {
    return undefined;
  }
  return names;
};

/**
 * The class a rule styles: the first class of its selector's last compound,
 * after what a variant adds before it, so `ios:bg-brand/50` for
 * `page.platform-ios .ios\:bg-brand\/50`.
 *
 * @param selector - The rule's selector.
 * @returns The class, or the selector when it's a list, its last compound
 *   has no class, or it can't be parsed.
 */
const classStyled = (selector: string): string => {
  let found: string | undefined;
  try {
    selectorParser((selectors) => {
      const nodes = selectors.length === 1 ? selectors.first.nodes : [];
      const subject = nodes.slice(
        nodes.reduce(
          (start, { type }, index) =>
            type === 'combinator' ? index + 1 : start,
          0,
        ),
      );
      found = subject.find(({ type }) => type === 'class')?.value;
    }).processSync(selector);
  } catch {
    // A selector postcss-selector-parser can't read names itself.
  }
  return found ?? selector;
};

/**
 * The names a selector gives what it styles.
 *
 * @param selector - The selector.
 * @returns Its names ({@link selectorNames}), or `undefined` when they could
 *   be any: it names nothing, or can't be parsed.
 */
const namesOf = (selector: string): ReadonlySet<string> | undefined => {
  const found = selectorNames(selector);
  return found?.length ? new Set(found) : undefined;
};

/**
 * The static `@utility` a declaration is in: Tailwind 4 writes its
 * declarations under the utility's class, and also under any rule that
 * `@apply`s it.
 *
 * @param parent - The declaration's parent.
 * @returns The utility's name, or `undefined` outside one or in a functional
 *   one (`tab-*`).
 */
const utilityAround = (
  parent: Container | Document | undefined,
): string | undefined => {
  for (let node = parent; node; node = node.parent as typeof parent) {
    if (
      node.type === 'atrule' &&
      (node as AtRule).name.toLowerCase() === 'utility'
    ) {
      const name = (node as AtRule).params.trim();
      return name.includes('*') ? undefined : name;
    }
  }
  return undefined;
};

/**
 * The utilities stylesheets `@apply`, which Tailwind 4 writes under the
 * class of the rule that applies them, so their declarations may be any
 * rule's.
 *
 * @param texts - The stylesheets' text.
 * @returns Each name an `@apply` names, also without its variants and
 *   `!important` ({@link asWritten}).
 */
const utilitiesApplied = (
  texts: readonly (string | undefined)[],
): ReadonlySet<string> => {
  const applied = new Set<string>();
  for (const text of texts) {
    let root: Root;
    try {
      root = postcss.parse(text ?? '');
    } catch {
      continue;
    }
    root.walkAtRules(/^apply$/i, ({ params }) => {
      for (const name of asWritten(new Set(params.trim().split(/\s+/)))!) {
        applied.add(name);
      }
    });
  }
  return applied;
};

/**
 * The names the rules around a declaration give what it styles: their
 * selectors' classes, ids and tags ({@link selectorNames}), and a static
 * `@utility`'s name, the class Tailwind 4 writes its declarations under.
 * Lightning CSS rewrites a selector's spaces and merges rules, but keeps
 * their names, so a declaration it wrote is the author's only if both name
 * something in common: a utility Tailwind generated (`.float-left`) isn't
 * one the app wrote that sets the same (`@utility pin-left { float: left }`,
 * or a rule in a file `@reference` reads), when the app's never reached the
 * output.
 *
 * @param parent - The declaration's parent.
 * @returns The names, or `undefined` when they could be any: no rule around
 *   it names anything (`:root`, `*`), a selector can't be parsed, a
 *   functional `@utility` (`tab-*`), whose classes are its name and a value,
 *   or a keyframe, whose selector is a time.
 */
const namesAround = (
  parent: Container | Document | undefined,
): ReadonlySet<string> | undefined => {
  const names = new Set<string>();
  for (let node = parent; node; node = node.parent as typeof parent) {
    if (node.type === 'rule') {
      const found = selectorNames((node as Rule).selector);
      if (!found) return undefined;
      for (const name of found) names.add(name);
    } else if (node.type === 'atrule') {
      const { name, params } = node as AtRule;
      if (/keyframes$/i.test(name)) return undefined;
      if (name.toLowerCase() === 'utility') {
        if (params.includes('*')) return undefined;
        names.add(params.trim());
      }
    }
  }
  return names.size > 0 ? names : undefined;
};

/**
 * The names a written declaration's own may match in the output: each name,
 * a tag the build wrote as a class (`._ngtag-div`, see type-selectors.ts) as
 * the tag, and a utility's class with variants (`hover:pin-left`) or
 * `!important` (`pin-left!`) as each of its parts, so the `@utility` it's of
 * matches it.
 *
 * @param names - The names around a declaration in the output.
 * @returns The names to match, or `undefined` for any.
 */
const asWritten = (
  names: ReadonlySet<string> | undefined,
): ReadonlySet<string> | undefined =>
  names &&
  new Set(
    [...names].flatMap((name) => [
      name,
      name.replace(/^_ngtag-/, ''),
      ...name.split(':').map((part) => part.replace(/^!+|!+$/g, '')),
    ]),
  );

/**
 * Whether two declarations' rules could be the same one: they name something
 * in common, or either's names could be any.
 *
 * @param written - The names around the declaration written.
 * @param output - The names it may match in the output ({@link asWritten}).
 * @returns Whether they could.
 */
const sameRule = (
  written: ReadonlySet<string> | undefined,
  output: ReadonlySet<string> | undefined,
): boolean =>
  !written || !output || [...written].some((name) => output.has(name));

/**
 * Whether a declaration sets what a finding is about: its property, with its
 * keyword for a `'keyword'`.
 *
 * @param declaration - The declaration.
 * @param finding - The finding.
 * @returns Whether it does.
 */
const declares = (
  { property, value }: WrittenDeclaration,
  finding: Pick<CssFinding, 'property' | 'value'>,
): boolean =>
  property === finding.property &&
  (finding.value === undefined || value === finding.value);

/**
 * The declarations a stylesheet holds, so that text inside a string or a
 * comment isn't taken for one.
 *
 * @param text - The stylesheet's text.
 * @returns Its declarations, in order, or `undefined` when PostCSS can't
 *   parse it.
 */
const declarationsIn = (text: string): WrittenDeclaration[] | undefined => {
  let root: Root;
  try {
    root = postcss.parse(text);
  } catch {
    return undefined;
  }
  const declarations: WrittenDeclaration[] = [];
  root.walkDecls(({ prop, value, source, parent }) => {
    // PostCSS gives each declaration it parses the place it starts at.
    const { line, column, offset } = source!.start!;
    declarations.push({
      property: prop.toLowerCase(),
      value: value.trim().toLowerCase(),
      start: { line, column },
      offset,
      names: namesAround(parent),
      utility: utilityAround(parent),
    });
  });
  return declarations;
};

/**
 * The properties whose grammar fills in a value left out by repeating one
 * written: the box sides (`margin: 1px 2px` is `1px 2px 1px 2px`), a pair
 * whose second value is the first (`gap: 1px` is `1px 1px`), and the
 * logical pairs (`margin-block: 1px` is `1px 1px`). Lightning CSS writes
 * their values without the repeats, so only for these does `1px 1px` mean
 * `1px`; for any other, such as `counter-increment: a a`, which counts
 * twice, it doesn't. `border-radius` repeats on each side of its slash, as
 * the comma- and slash-separated runs are taken apart separately.
 */
const REPEATED_SIDES: ReadonlySet<string> = new Set([
  'margin',
  'margin-block',
  'margin-inline',
  'padding',
  'padding-block',
  'padding-inline',
  'inset',
  'inset-block',
  'inset-inline',
  'scroll-margin',
  'scroll-margin-block',
  'scroll-margin-inline',
  'scroll-padding',
  'scroll-padding-block',
  'scroll-padding-inline',
  'border-width',
  'border-block-width',
  'border-inline-width',
  'border-style',
  'border-block-style',
  'border-inline-style',
  'border-color',
  'border-block-color',
  'border-inline-color',
  'border-radius',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-right-radius',
  'border-bottom-left-radius',
  'border-start-start-radius',
  'border-start-end-radius',
  'border-end-start-radius',
  'border-end-end-radius',
  'border-image-slice',
  'border-image-width',
  'border-image-outset',
  'border-image-repeat',
  'mask-border-slice',
  'mask-border-width',
  'mask-border-outset',
  'mask-border-repeat',
  'border-spacing',
  'gap',
  'grid-gap',
  'place-content',
  'place-items',
  'place-self',
  'overflow',
  'overscroll-behavior',
  'contain-intrinsic-size',
]);

/**
 * Values with the ones CSS fills in for those left out, the way it fills in
 * box sides: a fourth repeats the second, a third the first, and a second
 * the first. So `1px 1px` is `1px`, `1px 2px 1px 2px` is `1px 2px` and
 * `1px 2px 3px 2px` is `1px 2px 3px`, for a property in REPEATED_SIDES.
 *
 * @param values - Up to four values, in order.
 * @returns The fewest that say the same.
 */
const withoutRepeats = (values: readonly string[]): string[] => {
  const kept = [...values];
  while (
    kept.length > 1 &&
    kept.length <= 4 &&
    kept[kept.length - 1] === kept[Math.max(0, kept.length - 3)]
  ) {
    kept.pop();
  }
  return kept;
};

/**
 * The properties whose values can hold a color: those named for one
 * (`accent-color`, `border-top-color`, …), the shorthands and image-valued
 * properties that can include one (`background`, `border`, `box-shadow`,
 * a gradient in `mask-image`, …), and custom properties, whose values can
 * be anything. Elsewhere a color's name is an identifier (`counter-increment:
 * aqua` names a counter), so it is compared as written.
 */
const TAKES_COLOR =
  /^--|color$|^(?:-webkit-)?(?:background(?:-image)?|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?|border-image(?:-source)?|outline|box-shadow|text-shadow|text-decoration|text-emphasis|column-rule|fill|stroke|filter|backdrop-filter|mask(?:-image)?|list-style-image|text-stroke)$/;

/**
 * A value as a minifier may write it, to compare one the author wrote with
 * one Lightning CSS wrote (the npm package Tailwind 4 minifies with): in
 * lower case, its numbers without the zeros and the unit that change
 * nothing (`0px 0.50em` is `0 .5em`), each color written one way (`white`
 * is `#fff`, see canonicalColor()) for a property in TAKES_COLOR, no value that repeats one CSS would
 * fill in (`margin: 1px 1px` is `1px`, see REPEATED_SIDES), and without
 * the spaces around commas and slashes or inside parentheses.
 *
 * What else Lightning CSS rewrites isn't followed: a value it leaves out as
 * the default (`list-style: disc inside` is `inside`), a keyword it writes
 * another way (`font: bold …` is `font: 700 …`), and a string it escapes
 * another way. Such a declaration matches nothing it was written as, so it
 * isn't reported, rather than reported for a declaration no one wrote.
 *
 * @param value - The value.
 * @param property - The property it is a value of.
 * @returns It, comparable.
 */
const comparable = (value: string, property: string): string => {
  const parsed = valueParser(value.trim().toLowerCase());
  const colors = TAKES_COLOR.test(property.toLowerCase());
  parsed.walk((node) => {
    const color = colors ? canonicalColor(node) : undefined;
    const number = node.type === 'word' && valueParser.unit(node.value);
    if (color) {
      // A word now, so the walk doesn't go into a function's arguments.
      Object.assign(node, { type: 'word', value: color });
    } else if (number) {
      const amount = Number(number.number);
      node.value = amount === 0 ? '0' : `${amount}${number.unit}`;
    } else if (node.type === 'space') {
      node.value = ' ';
    } else if (node.type === 'div' || node.type === 'function') {
      // The spaces around a comma or a slash, and inside parentheses.
      node.before = '';
      node.after = '';
      // A URL names a file, so nothing in it is a color or a number.
      if (node.type === 'function' && node.value === 'url') return false;
    }
    return undefined;
  });
  // Each run of values between commas and slashes, without repeats where
  // the property fills them in.
  const repeats = REPEATED_SIDES.has(property.toLowerCase());
  const runs: string[][] = [[]];
  const separators: string[] = [];
  for (const node of parsed.nodes) {
    if (node.type === 'div') {
      separators.push(node.value);
      runs.push([]);
    } else if (node.type !== 'space') {
      runs[runs.length - 1]!.push(valueParser.stringify(node));
    }
  }
  return runs
    .map(
      (run, index) =>
        (repeats ? withoutRepeats(run) : run).join(' ') +
        (separators[index] ?? ''),
    )
    .join('');
};

/**
 * What a stylesheet's check reads besides its declarations: the files'
 * text, and the CSS files the stylesheet's own text was made from.
 */
type StylesheetContext = {
  /** The stylesheet PostCSS ran on. */
  readonly stylesheet: string;
  /** A file's text, as PostCSS reads it, or `undefined` if it can't be read. */
  readonly textOf: (file: string) => string | undefined;
  /** A file's declarations ({@link declarationsIn}), none if it can't be read. */
  readonly declarationsOf: (file: string) => readonly WrittenDeclaration[];
  /** The lines of the text PostCSS parsed. */
  readonly linesOf: (input: Input) => readonly string[];
  /**
   * The stylesheet and the CSS files it imports that Tailwind 4 inlined (its
   * `dependency` messages), Tailwind's own left out.
   */
  readonly written: readonly string[];
  /**
   * The places (`file:line:column`) declarations have been placed at, so
   * each is placed at once: a utility of Tailwind's that sets what the app
   * also sets isn't the app's.
   */
  readonly placed: Set<string>;
  /** The utilities the {@link written} files `@apply` ({@link utilitiesApplied}). */
  readonly applied: () => ReadonlySet<string>;
};

/**
 * Where a declaration was written: through the stylesheet's source map when
 * it has one, and otherwise in the stylesheet PostCSS read. `undefined` for
 * one Tailwind generated, which the app didn't write: Preflight, the theme,
 * and utilities, which Tailwind writes for any word in the source that names
 * one, and which the Tailwind 4 lowering drops anyway.
 *
 * @param declaration - The declaration.
 * @param selector - For one the Tailwind 4 lowering dropped, the selector of
 *   the rule it was in.
 * @param finding - What it sets, to look for it by.
 * @param context - The stylesheet's.
 * @returns The file and, when known, the place in it.
 */
const whereWritten = (
  declaration: Declaration,
  selector: string | undefined,
  finding: Pick<CssFinding, 'property' | 'value'>,
  {
    stylesheet,
    textOf,
    declarationsOf,
    linesOf,
    written,
    placed,
    applied,
  }: StylesheetContext,
): { file: string; start?: Position } | undefined => {
  const input = declaration.source?.input;
  const start = declaration.source?.start;
  if (!input || !start) return { file: stylesheet };
  const file = input.file ?? stylesheet;
  if (
    TAILWIND_STYLESHEET.test(file) ||
    // PostCSS's start is a place in the text it parsed: the directive's,
    // not a rule written after it on its line.
    TAILWIND_DIRECTIVE.test(
      linesOf(input)[start.line - 1]!.slice(start.column - 1),
    )
  ) {
    return undefined;
  }
  const origin = input.map ? input.origin(start.line, start.column) : false;
  if (origin && origin.file) {
    return {
      file: origin.file,
      start: { line: origin.line, column: origin.column },
    };
  }
  // A preprocessor's output, without a map back to its source: its lines
  // aren't the author's, and they're looked for when the problem is
  // reported.
  if (!/\.css$/i.test(file)) return { file };
  /**
   * Where a declaration the author wrote is: at its place, except in a
   * component's styles as Angular compiled them, whose lines aren't the
   * author's either, so it's looked for in the component when the problem
   * is reported.
   *
   * @param place - The file.
   * @param where - The place in it.
   * @returns The file and, outside a component's styles, the place.
   */
  const at = (
    place: string,
    where: Position,
  ): { file: string; start?: Position } =>
    COMPONENT_STYLESHEET.test(place)
      ? { file: place }
      : { file: place, start: where };
  if (textOf(file) === input.css) {
    placed.add(`${file}:${start.line}:${start.column}`);
    return at(file, { line: start.line, column: start.column });
  }
  // Text the file doesn't hold: Tailwind 4 in a production build minifies
  // what it compiled with Lightning CSS and parses that again, so every
  // declaration, its utilities' included, claims the stylesheet, a
  // component's as much as a global one. It's the app's only if a file the
  // stylesheet was made from declares it, with the same value, in a rule
  // that names something the output's does, at a place no other declaration
  // was placed at: a utility that sets the property to another value, or
  // sets the same value under a class of its own, isn't the author's. A
  // utility the app wrote and `@apply`s may be under any rule's class.
  const value = comparable(declaration.value, declaration.prop);
  const names = asWritten(
    selector === undefined
      ? namesAround(declaration.parent)
      : namesOf(selector),
  );
  for (const candidate of written) {
    const declared = declarationsOf(candidate).find(
      (other) =>
        declares(other, finding) &&
        comparable(other.value, other.property) === value &&
        (sameRule(other.names, names) ||
          (other.utility !== undefined && applied().has(other.utility))) &&
        !placed.has(`${candidate}:${other.start.line}:${other.start.column}`),
    );
    if (declared) {
      const { line, column } = declared.start;
      placed.add(`${candidate}:${line}:${column}`);
      return at(candidate, declared.start);
    }
  }
  return undefined;
};

/**
 * The finding for a declaration, if Lynx drops it and the app or a package
 * wrote it.
 *
 * @param declaration - A declaration of the stylesheet, or one the Tailwind 4
 *   lowering dropped from it.
 * @param context - The stylesheet's.
 * @param selector - For one the lowering dropped, the selector of the rule
 *   it was in.
 * @returns The finding, or `undefined`.
 */
const findingFor = (
  declaration: Declaration,
  context: StylesheetContext,
  selector?: string,
): CssFinding | undefined => {
  const reason = unsupportedInLynx(declaration.prop, declaration.value);
  const property = declaration.prop.toLowerCase();
  if (!reason || PROPERTIES_THE_RUNTIME_APPLIES.has(property)) return undefined;
  let node = declaration.parent as AtRule | Rule | Root | Document | undefined;
  for (
    ;
    node;
    node = node.parent as AtRule | Rule | Root | Document | undefined
  ) {
    if (node.type === 'atrule' && DESCRIPTOR_AT_RULES.test(node.name)) {
      return undefined;
    }
  }
  const what = {
    property,
    reason,
    ...(reason === 'keyword'
      ? { value: declaration.value.trim().toLowerCase() }
      : {}),
  };
  const where = whereWritten(declaration, selector, what, context);
  return where && { ...what, ...where };
};

/**
 * The finding for a color variable whose opacity modifiers stay a
 * `color-mix()` for want of its `-rgb` channel variable: where the
 * stylesheet sets the color, which is where the channel variable goes, and
 * the channels, when it sets it to one opaque color. A color it doesn't set,
 * or sets only in Tailwind's own stylesheets, is the stylesheet's.
 *
 * @param root - The stylesheet, lowered.
 * @param variable - The color variable.
 * @param uses - The classes whose modifier needs it.
 * @param context - The stylesheet's.
 * @returns The finding.
 */
const channelsFinding = (
  root: Root,
  variable: string,
  uses: readonly string[],
  context: StylesheetContext,
): CssFinding => {
  const declarations: Declaration[] = [];
  root.walkDecls(variable, (declaration) => {
    declarations.push(declaration);
  });
  const values = new Set(declarations.map(({ value }) => colorChannels(value)));
  const [channels = null] = values.size === 1 ? values : [];
  const what = { property: variable, reason: 'channels' as const, uses };
  const where = (declarations[0] &&
    whereWritten(declarations[0], undefined, what, context)) ?? {
    file: context.stylesheet,
  };
  return {
    ...what,
    ...(declarations.length === 0 ? {} : { channels }),
    ...where,
  };
};

/**
 * A PostCSS plugin, last in the `lynx` environment's, that records each
 * declaration Lynx would drop from a stylesheet: those left once the build's
 * own lowering has run, and those the Tailwind 4 lowering dropped (which it
 * leaves in the result's messages).
 *
 * It runs on every stylesheet the environment builds, global or a
 * component's, Tailwind 3 or 4, after Tailwind has compiled it, so it sees
 * what reaches the phone. Lynx's own template encoder reports nothing while
 * the build turns on `enableCSSRule` (see angular-webpack-plugin.ts).
 *
 * @param collector - Where the findings go.
 * @returns The plugin.
 */
export const cssChecksForLynx = (collector: CssFindingCollector): Plugin => ({
  postcssPlugin: 'angular-lynx-css-checks',
  OnceExit(root, { result }) {
    const stylesheet = result.opts.from ?? root.source?.input.file;
    if (!stylesheet) return;
    // PostCSS leaves out a byte order mark, as this must to compare.
    const textOf = memoize((file: string) =>
      read(file)?.replace(/^\uFEFF/, ''),
    );
    const written = [
      stylesheet,
      ...result.messages.flatMap((message) =>
        message.type === 'dependency' &&
        typeof message['file'] === 'string' &&
        /\.css$/i.test(message['file']) &&
        !TAILWIND_STYLESHEET.test(message['file'])
          ? [message['file']]
          : [],
      ),
    ];
    let applied: ReadonlySet<string> | undefined;
    const context: StylesheetContext = {
      stylesheet,
      textOf,
      declarationsOf: memoize(
        (file: string) => declarationsIn(textOf(file) ?? '') ?? [],
      ),
      linesOf: memoize((input: Input) => input.css.split('\n')),
      placed: new Set(),
      written,
      // Read only when a utility's declaration is a candidate, and once.
      applied: () => (applied ??= utilitiesApplied(written.map(textOf))),
    };
    const findings: CssFinding[] = [];
    const check = (declaration: Declaration, selector?: string): void => {
      const finding = findingFor(declaration, context, selector);
      if (finding) findings.push(finding);
    };
    root.walkDecls((declaration) => check(declaration));
    // Each color whose channel variable is missing once, with every class
    // whose modifier needs it.
    const mixes = new Map<string, Set<string>>();
    for (const message of result.messages) {
      if (message.type === DROPPED_DECLARATION) {
        const { node, selector } = message as DroppedDeclarationMessage;
        check(node, selector);
      } else if (message.type === MISSING_COLOR_CHANNELS) {
        const { variable, selector } = message as MissingColorChannelsMessage;
        const uses = mixes.get(variable) ?? new Set<string>();
        uses.add(classStyled(selector));
        mixes.set(variable, uses);
      }
    }
    for (const [variable, uses] of mixes) {
      findings.push(channelsFinding(root, variable, [...uses], context));
    }
    collector.record(stylesheet, findings);
  },
});

/**
 * Escapes text for a regular expression.
 *
 * @param text - The text.
 * @returns A pattern that matches it.
 */
const escapeRegExp = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Blanks text out of a file, keeping its newlines, so a match's line in what
 * remains is its line in the file.
 *
 * @param text - The text.
 * @returns As many spaces and the same newlines.
 */
const blank = (text: string): string => text.replaceAll(/[^\n]/g, ' ');

/**
 * The offset each line of a text starts at, in order.
 *
 * @param text - The text.
 * @returns The offsets.
 */
const lineStartsOf = (text: string): number[] => [
  0,
  ...[...text.matchAll(/\n/g)].map(({ index }) => index + 1),
];

/**
 * A file's text, ready to look for declarations in: its `/* … *\/` comments
 * blanked out, and where each line starts.
 */
type SearchedText = {
  readonly text: string;
  /** The offset each line starts at, in order. */
  readonly lineStarts: readonly number[];
};

/**
 * Makes text ready to look for declarations in, once for all of them.
 *
 * @param text - A preprocessor's stylesheet.
 * @returns The text, searched.
 */
const searched = (text: string): SearchedText => ({
  text: text.replaceAll(/\/\*[\s\S]*?\*\//g, (comment) => blank(comment)),
  lineStarts: lineStartsOf(text),
});

/**
 * The line and column of an offset in text.
 *
 * @param lineStarts - The offset each of the text's lines starts at.
 * @param offset - The offset.
 * @returns Its place.
 */
const positionAt = (
  lineStarts: readonly number[],
  offset: number,
): Position => {
  // The last line that starts at or before the offset.
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (lineStarts[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return { line: low + 1, column: offset - lineStarts[low]! + 1 };
};

/**
 * The pattern of a declaration of `property` (with `value`, for a keyword),
 * in any case.
 *
 * @param finding - What to look for.
 * @returns The pattern's source.
 */
const declarationPattern = ({
  property,
  value,
}: Pick<CssFinding, 'property' | 'value'>): string =>
  `(?<![\\w-])${escapeRegExp(property)}\\s*:${value === undefined ? '' : `\\s*${escapeRegExp(value)}(?![\\w-])`}`;

/**
 * Each place text declares what a pattern matches, outside `/* … *\/`
 * comments.
 *
 * @param source - The text to look in.
 * @param pattern - A {@link declarationPattern}.
 * @returns The places, in order.
 */
const placesMatching = (
  { text, lineStarts }: SearchedText,
  pattern: string,
): Position[] =>
  [...text.matchAll(new RegExp(pattern, 'gi'))].map(({ index }) =>
    positionAt(lineStarts, index),
  );

/**
 * Reads a file, or `undefined` when it can't be read.
 *
 * @param file - The file.
 * @returns Its text.
 */
const read = (file: string): string | undefined => {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch {
    return undefined;
  }
};

/** A file a finding may have been written in. */
type StyleSource = {
  readonly file: string;
  /** Each place it declares what a finding sets, in order. */
  readonly places: (
    finding: Pick<CssFinding, 'property' | 'value'>,
  ) => readonly Position[];
  /**
   * Whether a part of it whose places aren't known, such as CSS PostCSS
   * can't parse, may declare what a finding sets.
   */
  readonly mayHide: (
    finding: Pick<CssFinding, 'property' | 'value'>,
  ) => boolean;
};

/**
 * A source whose declarations PostCSS parsed.
 *
 * @param file - The file.
 * @param declarations - Its declarations, at their places in it.
 * @param unplaced - The text of its parts whose declarations' places aren't
 *   known.
 * @returns The source.
 */
const parsedSource = (
  file: string,
  declarations: readonly WrittenDeclaration[],
  unplaced: readonly string[] = [],
): StyleSource => ({
  file,
  places: (finding) =>
    declarations
      .filter((declaration) => declares(declaration, finding))
      .map(({ start }) => start),
  mayHide: (finding) => {
    const pattern = new RegExp(declarationPattern(finding), 'i');
    // Without its comments, which PostCSS reads past (`float/**/: left`), but
    // with its strings, where `/*` opens none (`content: "/*"`). Either runs
    // to the end when unclosed: text kept can only cost a finding its line.
    return unplaced.some((text) =>
      pattern.test(
        text.replaceAll(
          /("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|\/\*[\s\S]*?(?:\*\/|$)/g,
          (_comment, string?: string) => string ?? '',
        ),
      ),
    );
  },
});

/**
 * A stylesheet as a source: its declarations, for CSS, and for a
 * preprocessor's syntax, which PostCSS may not parse, the places its text
 * declares each, outside comments.
 *
 * @param file - The stylesheet.
 * @param text - Its text.
 * @returns The source.
 */
const stylesheetSource = (file: string, text: string): StyleSource => {
  if (/\.css$/i.test(file)) {
    const declarations = declarationsIn(text);
    return declarations
      ? parsedSource(file, declarations)
      : parsedSource(file, [], [text]);
  }
  const searchedText = searched(text);
  const placesOf = memoize((pattern: string) =>
    placesMatching(searchedText, pattern),
  );
  return {
    file,
    places: (finding) => placesOf(declarationPattern(finding)),
    mayHide: () => false,
  };
};

/**
 * A piece of a string literal's source: an escape, or a character, with a
 * template's CRLF one piece, as the literal's value has one line feed for it.
 * The first group is a `\u{…}` escape's code point, and the second a line
 * continuation, which stands for nothing in the value.
 */
const LITERAL_PIECE =
  /\\(?:u\{([\da-f]+)\}|u[\da-f]{4}|x[\da-f]{2}|(\r\n|[\n\r\u2028\u2029])|[\s\S])|\r\n|[\s\S]/gi;

/**
 * The offset in a string literal's source of each UTF-16 unit of its value.
 *
 * @param raw - The source between its quotes or backticks.
 * @returns One offset per unit of the value, if the escapes are ones this
 *   follows.
 */
const sourceOffsets = (raw: string): number[] =>
  [...raw.matchAll(LITERAL_PIECE)].flatMap(
    ({ index, 1: codePoint, 2: continuation }) => {
      if (continuation !== undefined) return [];
      // A code point past U+FFFF is two units.
      const units =
        codePoint !== undefined && Number.parseInt(codePoint, 16) > 0xffff
          ? 2
          : 1;
      return Array.from({ length: units }, () => index);
    },
  );

/**
 * The declarations of an inline `styles` string, parsed as CSS, at their
 * places in the component's file.
 *
 * @param tree - The component's syntax tree.
 * @param literal - The string.
 * @returns The declarations, at the lines TypeScript counts (a CR, U+2028
 *   and U+2029 end one too), or `undefined` when an escape in the string is
 *   one this doesn't follow, such as an octal one, or PostCSS can't parse
 *   it.
 */
const inlineDeclarations = (
  tree: ts.SourceFile,
  literal: ts.StringLiteralLike,
): WrittenDeclaration[] | undefined => {
  const start = literal.getStart(tree) + 1;
  const offsets = sourceOffsets(tree.text.slice(start, literal.end - 1));
  if (offsets.length !== literal.text.length) return undefined;
  // PostCSS leaves out a byte order mark, and counts its offsets without it.
  const skipped = literal.text.startsWith('\uFEFF') ? 1 : 0;
  return declarationsIn(literal.text)?.map((declaration) => {
    const { line, character } = tree.getLineAndCharacterOfPosition(
      start + offsets[declaration.offset + skipped]!,
    );
    return { ...declaration, start: { line: line + 1, column: character + 1 } };
  });
};

/**
 * The name a call's callee goes by: `f` for `f()` and `a.f()`.
 *
 * @param call - The call.
 * @returns The name, or `undefined` for any other callee.
 */
const calleeName = ({ expression }: ts.CallExpression): string | undefined =>
  ts.isIdentifier(expression)
    ? expression.text
    : ts.isPropertyAccessExpression(expression)
      ? expression.name.text
      : undefined;

/**
 * The object literal a call to `name` takes first, such as a component's
 * metadata in `@Component({ … })`.
 *
 * @param node - A node, which may be the call.
 * @param name - The callee's name.
 * @returns The object literal, if the node is such a call.
 */
const metadataPassedTo = (
  node: ts.Node,
  name: RegExp,
): ts.ObjectLiteralExpression | undefined => {
  if (!ts.isCallExpression(node) || !name.test(calleeName(node) ?? '')) {
    return undefined;
  }
  const [metadata] = node.arguments;
  return metadata && ts.isObjectLiteralExpression(metadata)
    ? metadata
    : undefined;
};

/**
 * A property assignment's name, when it's a plain one.
 *
 * @param property - A property of an object literal.
 * @returns Its name, or `undefined`.
 */
const propertyName = (
  property: ts.ObjectLiteralElementLike,
): string | undefined =>
  ts.isPropertyAssignment(property) &&
  (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
    ? property.name.text
    : undefined;

/**
 * A component's metadata, where its styles are: the `@Component({ … })` of
 * its class, or for a compiled library, the `ɵɵdefineComponent({ … })` or
 * `ɵɵngDeclareComponent({ … })` whose `type` is its class.
 *
 * @param node - A node of the component's file.
 * @param className - The component's class.
 * @returns The metadata, if the node holds it.
 */
const metadataIn = (
  node: ts.Node,
  className: string,
): ts.ObjectLiteralExpression | undefined => {
  if (ts.isClassDeclaration(node) && node.name?.text === className) {
    for (const { expression } of ts.getDecorators(node) ?? []) {
      const metadata = metadataPassedTo(expression, /^Component$/);
      if (metadata) return metadata;
    }
  }
  const definition = metadataPassedTo(
    node,
    /^ɵɵ(?:defineComponent|ngDeclareComponent)$/,
  );
  const type = definition?.properties.find(
    (property) => propertyName(property) === 'type',
  ) as ts.PropertyAssignment | undefined;
  return type &&
    ts.isIdentifier(type.initializer) &&
    type.initializer.text === className
    ? definition
    : ts.forEachChild(node, (child) => metadataIn(child, className));
};

/**
 * The places a component's styles are written: its own file, with the
 * declarations of its `styles` strings, then each stylesheet its `styleUrl`
 * or `styleUrls` names. Only its own metadata counts, not another object
 * with a `styles`. A library's compiled component holds its styles inline.
 * The strings are read from the file's syntax tree, and parsed as CSS, so
 * neither a `]` in a selector such as `.card[data-active]` nor text in a
 * CSS string is taken for what they aren't.
 *
 * @param component - The component's file.
 * @returns For a component's class, each place, in that order: none when
 *   the file has no metadata for it.
 */
const componentStyleSources = (
  component: string,
): ((className: string) => StyleSource[]) => {
  const source = read(component);
  const tree =
    source === undefined
      ? undefined
      : ts.createSourceFile(component, source, ts.ScriptTarget.Latest);
  return memoize((className) => {
    const metadata = tree && metadataIn(tree, className);
    if (!metadata) return [];
    const inline: WrittenDeclaration[] = [];
    // The strings whose declarations' places aren't known.
    const unplaced: string[] = [];
    const urls: string[] = [];
    for (const property of metadata.properties) {
      const name = propertyName(property);
      if (!name) continue;
      const { initializer } = property as ts.PropertyAssignment;
      const strings = (
        ts.isArrayLiteralExpression(initializer)
          ? [...initializer.elements]
          : [initializer]
      ).filter(ts.isStringLiteralLike);
      if (name === 'styles') {
        for (const string of strings) {
          const declarations = inlineDeclarations(tree, string);
          if (declarations) inline.push(...declarations);
          else unplaced.push(string.text);
        }
      }
      if (/^styleUrls?$/.test(name)) {
        urls.push(...strings.map(({ text }) => text));
      }
    }
    const sources = [parsedSource(component, inline, unplaced)];
    for (const url of urls) {
      const file = path.resolve(path.dirname(component), url);
      const stylesheet = read(file);
      if (stylesheet !== undefined) {
        sources.push(stylesheetSource(file, stylesheet));
      }
    }
    return sources;
  });
};

/**
 * Where its author wrote each finding: a component's stylesheet becomes the
 * inline styles of the component it's of or the stylesheet it names, and a finding without
 * a place gets the first place in its file that declares it and that no
 * other finding of the file, or of the component, took, if any does. Once
 * each place is taken, the first again. A finding a part of the file whose
 * places aren't known may hold, such as a string with an escape this doesn't
 * follow or CSS PostCSS can't parse, gets the file without a line.
 *
 * Each file is read, and each declaration looked for in it, once.
 *
 * @param findings - The bundle's findings.
 * @param components - The component that imports each component stylesheet.
 * @returns The findings, located.
 */
export const locateFindings = (
  findings: readonly CssFinding[],
  components: ReadonlyMap<string, string>,
): CssFinding[] => {
  const sourcesOf = memoize(componentStyleSources);
  const stylesheetOf = memoize((file: string) =>
    stylesheetSource(file, read(file) ?? ''),
  );
  // The places (owner, file, line and column) a finding has taken.
  const taken = new Set<string>();
  return findings.map((finding) => {
    if (finding.start) return finding;
    const component = components.get(path.normalize(finding.file));
    const owner = component ?? finding.file;
    // A stylesheet whose name doesn't say its component's class has no
    // places to look in: the component, without a line.
    const className = COMPONENT_CLASS.exec(finding.file)?.[1];
    const sources = component
      ? className
        ? sourcesOf(component)(className)
        : []
      : [stylesheetOf(finding.file)];
    // A part whose places aren't known may be where it is: no line, rather
    // than another part's.
    if (sources.some(({ mayHide }) => mayHide(finding))) {
      return { ...finding, file: owner };
    }
    const candidates = sources.flatMap(({ file, places }) =>
      places(finding).map((start) => ({
        file,
        start,
        place: JSON.stringify([owner, file, start.line, start.column]),
      })),
    );
    const chosen =
      candidates.find(({ place }) => !taken.has(place)) ?? candidates[0];
    if (!chosen) return { ...finding, file: owner };
    taken.add(chosen.place);
    return { ...finding, file: chosen.file, start: chosen.start };
  });
};

/**
 * The findings of one property (and keyword) in one file, or of one color
 * variable without its channel variable, in any.
 */
export type CssProblem = {
  readonly file: string;
  readonly property: string;
  readonly reason: CssFindingReason;
  readonly value?: string;
  /** For `'channels'`, every finding's {@link CssFinding.uses}, once each. */
  readonly uses?: readonly string[];
  /**
   * For `'channels'`, the findings' {@link CssFinding.channels}, when every
   * finding that sets the color gives the same ones.
   */
  readonly channels?: string;
  /** How many times the file declares it. */
  readonly count: number;
  /** The lines it's declared on, where known, in order. */
  readonly lines: readonly number[];
  /** Where the file first declares it, when that's known. */
  readonly start?: Position;
};

/**
 * Groups the findings into one problem per file and property, or file,
 * property and keyword, in the order each is first found. A color variable
 * without its channel variable is one problem whichever stylesheets use it,
 * at the first place that sets it, with no lines: they would be other
 * files'.
 *
 * @param findings - The located findings.
 * @returns The problems.
 */
export const groupFindings = (
  findings: readonly CssFinding[],
): CssProblem[] => {
  const problems = new Map<
    string,
    {
      problem: Omit<CssProblem, 'lines'>;
      lines: Set<number>;
      colors: Set<string | null>;
    }
  >();
  for (const finding of findings) {
    const { file, property, reason, value, start } = finding;
    const channels = reason === 'channels';
    const key = JSON.stringify(
      channels ? [reason, property] : [file, property, value],
    );
    const entry = problems.get(key) ?? {
      problem: {
        file,
        property,
        reason,
        ...(value === undefined ? {} : { value }),
        count: 0,
      },
      lines: new Set<number>(),
      colors: new Set<string | null>(),
    };
    const first = entry.problem.start;
    const placed =
      start !== undefined &&
      (channels ? !first : !first || start.line < first.line);
    entry.problem = {
      ...entry.problem,
      count: entry.problem.count + 1,
      ...(placed ? { file, start } : {}),
      ...(channels
        ? {
            uses: [
              ...new Set([...(entry.problem.uses ?? []), ...finding.uses!]),
            ],
          }
        : {}),
    };
    if (start && !channels) entry.lines.add(start.line);
    if (finding.channels !== undefined) entry.colors.add(finding.channels);
    problems.set(key, entry);
  }
  return [...problems.values()].map(({ problem, lines, colors }) => {
    const [channels] = colors.size === 1 ? colors : [];
    return {
      ...problem,
      ...(typeof channels === 'string' ? { channels } : {}),
      lines: [...lines].sort((a, b) => a - b),
    };
  });
};

/**
 * What to write instead of a property Lynx doesn't have, where Lynx has
 * something that does the same.
 */
const FIXES: ReadonlyMap<string, string> = new Map([
  ['float', 'Lay the elements out with flex instead.'],
  ['clear', 'Lay the elements out with flex instead.'],
  ['table-layout', 'Lay the elements out with flex or grid instead.'],
  ['border-collapse', 'Lay the elements out with flex or grid instead.'],
  ['border-spacing', 'Lay the elements out with flex or grid instead.'],
  ['column-count', 'Lay the elements out with flex or grid instead.'],
  ['column-width', 'Lay the elements out with flex or grid instead.'],
  ['columns', 'Lay the elements out with flex or grid instead.'],
  ['text-transform', "Change the text's case where the component sets it."],
  [
    'object-fit',
    "Set the <image>'s mode attribute instead: aspectFit, aspectFill, scaleToFill or center.",
  ],
  ['-webkit-line-clamp', 'Set the <text> element’s text-maxline instead.'],
]);

/**
 * Two or more words, joined with commas and a last `and` or `or`.
 *
 * @param words - The words.
 * @param last - The word before the last one.
 * @returns The list.
 */
const list = (words: readonly string[], last: 'and' | 'or'): string =>
  `${words.slice(0, -1).join(', ')} ${last} ${words[words.length - 1]}`;

/** The most lines a message lists before saying how many more there are. */
const MAX_LINES = 5;

/** A problem's message, and the file and place it points at. */
export type CssCheckMessage = {
  readonly message: string;
  readonly file: string;
  readonly start?: Position;
};

/**
 * The message for each problem: what Lynx does with it, how often the file
 * has it, and the fix; for a color without its channel variable, the
 * classes and the line to add. rspack prints the file and place above it.
 *
 * @param problems - The bundle's ({@link groupFindings}).
 * @returns One message per problem, in `problems`' order.
 */
export const cssCheckMessages = (
  problems: readonly CssProblem[],
): CssCheckMessage[] =>
  problems.map((problem) => {
    const { file, start } = problem;
    const pkg = packageOf(file);
    const who = pkg
      ? ` The CSS is ${pkg}'s, so its authors can make that change.`
      : '';
    return {
      message: `${problem.reason === 'channels' ? channelsMessage(problem) : propertyMessage(problem)}${who}`,
      file,
      ...(start ? { start } : {}),
    };
  });

/**
 * The message for a property or keyword Lynx drops: what Lynx does with
 * it, how often the file has it, and the fix.
 *
 * @param problem - The problem.
 * @returns The message.
 */
const propertyMessage = ({
  property,
  reason,
  value,
  count,
  lines,
}: CssProblem): string => {
  const what =
    reason === 'property'
      ? `${property} isn't a property Lynx has`
      : `${property}: ${value} isn't a value Lynx's ${property} takes`;
  const shown = lines.slice(0, MAX_LINES).map(String);
  const more = lines.length - shown.length;
  const times =
    count > 1
      ? ` The file sets it ${count} times${
          lines.length > 1
            ? `, on lines ${list(more > 0 ? [...shown, `${more} more`] : shown, 'and')}`
            : ''
        }.`
      : '';
  const advice =
    reason === 'keyword'
      ? `It takes ${list([...LYNX_KEYWORDS.get(property)!], 'or')}.`
      : FIXES.get(property);
  const fix = advice ? ` ${advice}` : '';
  return `${what}, so the native bundle leaves it out and it does nothing on the phone.${times}${fix}`;
};

/**
 * The message for a color whose opacity modifiers need its channel
 * variable: the classes, what Lynx does with them, and the line to add,
 * with the channels when the stylesheet sets the color to one color.
 *
 * @param problem - The problem.
 * @returns The message.
 */
const channelsMessage = ({ property, uses, channels }: CssProblem): string => {
  const shown = uses!.slice(0, MAX_LINES);
  const more = uses!.length - shown.length;
  const names = more > 0 ? [...shown, `${more} more`] : shown;
  const one = uses!.length === 1;
  const twin = `${property}-rgb`;
  const where = '(in a rule, not in @theme)';
  const set =
    channels === undefined
      ? `Set ${twin} beside each ${property} ${where} to that color's red, green and blue with commas, such as \`${twin}: 24, 24, 27\``
      : `Set \`${twin}: ${channels}\` beside ${property} ${where}`;
  return `${one ? names[0] : list(names, 'and')} ${one ? 'makes' : 'make'} ${property} translucent with color-mix(), which Lynx can't read, so the phone draws ${one ? 'it without its' : 'them without their'} opacity. ${set}, and the build writes rgba(var(${twin}), …) instead, which Lynx reads.`;
};

/** A module of one of rspack's chunks. */
type BundledModule = { nameForCondition(): string | null | undefined };

/**
 * The file of the module that imports a component's stylesheet: the
 * component. css-extract's own module for the stylesheet is issued by the
 * stylesheet's module, which is the same file, so the walk goes on past it.
 *
 * @param moduleGraph - The compilation's.
 * @param module - The stylesheet's module.
 * @returns The component's file, if a module imports it.
 */
const importerOf = (
  moduleGraph: Pick<Rspack.ModuleGraph, 'getIssuer'>,
  module: BundledModule,
): string | undefined => {
  const file = module.nameForCondition();
  for (
    let issuer = moduleGraph.getIssuer(module as Rspack.Module) as
      | BundledModule
      | null
      | undefined;
    issuer;
    issuer = moduleGraph.getIssuer(
      issuer as Rspack.Module,
    ) as BundledModule | null
  ) {
    const issuerFile = issuer.nameForCondition();
    if (issuerFile && issuerFile !== file) return issuerFile;
  }
  return undefined;
};

const PLUGIN_NAME = 'lynx:angular:css-checks';

export type CssChecksOptions = {
  readonly collector: CssFindingCollector;
  readonly level: Exclude<CssChecks, 'off'>;
  readonly rootPath: string;
};

/**
 * Reports, for the `lynx` environment, the CSS Lynx leaves out of the native
 * bundle, from the stylesheets in the bundle's chunks once rspack has settled
 * which modules each holds (`optimizeChunkModules`). A stylesheet left out of
 * the bundle doesn't count: one only a module the app doesn't use imports,
 * from a package without side effects, is built, and then left out.
 *
 * A stylesheet rspack takes from its persistent cache isn't run through
 * PostCSS again, so the collector never hears about it. With that cache on,
 * nothing is reported, as with `scriptChecks`: a check that sees only some
 * stylesheets would come and go.
 */
export class CssChecksPlugin {
  readonly #options: CssChecksOptions;

  /**
   * Creates the plugin.
   *
   * @param options - The collector the PostCSS plugin fills, the level and
   *   the project's folder.
   */
  constructor(options: CssChecksOptions) {
    this.#options = options;
  }

  /**
   * Reports the bundle's findings after each build, once its chunks are
   * settled.
   *
   * @param compiler - The `lynx` environment's compiler.
   */
  apply(compiler: Rspack.Compiler): void {
    const cache = compiler.options.cache;
    if (
      typeof cache === 'object' &&
      cache !== null &&
      cache.type === 'persistent'
    ) {
      return;
    }
    const { collector, level, rootPath } = this.#options;
    compiler.hooks.thisCompilation.tap(PLUGIN_NAME, (compilation) => {
      compilation.hooks.optimizeChunkModules.tap(PLUGIN_NAME, (chunks) => {
        // Each stylesheet once: each thread's layer, and css-extract, has a
        // module for it, and a chunk can share a module with another.
        const stylesheets = new Set<string>();
        const components = new Map<string, string>();
        const modules = [...chunks].flatMap((chunk) => [
          ...(compilation.chunkGraph.getChunkModulesIterable(
            chunk,
          ) as Iterable<BundledModule>),
        ]);
        for (const module of modules) {
          const file = module.nameForCondition();
          if (!file || !collector.has(file)) continue;
          stylesheets.add(file);
          const component = COMPONENT_STYLESHEET.test(file)
            ? importerOf(compilation.moduleGraph, module)
            : undefined;
          if (component) components.set(path.normalize(file), component);
        }
        const problems = groupFindings(
          locateFindings(collector.findingsIn(stylesheets), components),
        );
        const reports =
          level === 'error' ? compilation.errors : compilation.warnings;
        for (const { message, file, start } of cssCheckMessages(problems)) {
          // rspack types a WebpackError as a plain Error, but prints the file
          // and place it names (relative to the project) above the message.
          // The stack would point into this plugin.
          reports.push(
            Object.assign(new compiler.webpack.WebpackError(message), {
              name: level === 'error' ? 'CssCheckError' : 'CssCheckWarning',
              hideStack: true,
              file: path.relative(rootPath, file).split(path.sep).join('/'),
              ...(start ? { loc: { start } } : {}),
            }) as never,
          );
        }
      });
    });
  }
}

/**
 * Adds the check to the `lynx` environment, unless `level` is `'off'`: its
 * PostCSS plugin, after the build's own (call it after applyTextScale and
 * applyTextInheritance), and the rspack plugin that reports what it finds.
 * The `web` environment runs in a browser, which applies the CSS.
 *
 * @param api - The plugin API.
 * @param options - The level, and the collector the two share.
 */
export const applyCssChecks = (
  api: Pick<
    RsbuildPluginAPI,
    'modifyEnvironmentConfig' | 'modifyBundlerChain' | 'context'
  >,
  {
    level,
    collector,
  }: { readonly level: CssChecks; readonly collector: CssFindingCollector },
): void => {
  if (level === 'off') return;
  const rootPath = api.context.rootPath;
  api.modifyEnvironmentConfig((config, { name, mergeEnvironmentConfig }) =>
    name === 'lynx'
      ? mergeEnvironmentConfig(config, {
          tools: {
            postcss: (_options, { addPlugins }) => {
              addPlugins(cssChecksForLynx(collector));
            },
          },
        })
      : config,
  );
  api.modifyBundlerChain((chain, { environment }) => {
    if (environment.name !== 'lynx') return;
    chain
      .plugin(PLUGIN_NAME)
      .use(CssChecksPlugin, [{ collector, level, rootPath }]);
  });
};
