import fs from 'node:fs';
import path from 'node:path';
import type { RsbuildPluginAPI, Rspack } from '@lynx-js/rspeedy';
import type {
  AtRule,
  Declaration,
  Document,
  Plugin,
  Root,
  Rule,
} from 'postcss';
import { packageOf } from './script-checks.js';
import {
  DROPPED_DECLARATION,
  type DroppedDeclarationMessage,
} from './tailwind-v4/index.js';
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

/** Tailwind's own stylesheets: Preflight, its theme and its utilities. */
const TAILWIND_STYLESHEET = /[\\/]node_modules[\\/]tailwindcss[\\/]/;

/**
 * The line Tailwind 3 gives the rules it generates (`@tailwind utilities`),
 * and Tailwind 4 its utilities, in its own utilities.css.
 */
const TAILWIND_DIRECTIVE = /^\s*@tailwind\b/;

/** A place in a file: its line and column, each from 1. */
export type Position = { readonly line: number; readonly column: number };

/** A declaration Lynx drops, and where it was written. */
export type CssFinding = {
  /** The property, in lower case. */
  readonly property: string;
  /** What Lynx drops it for. */
  readonly reason: UnsupportedInLynx;
  /** For a `'keyword'`, the keyword, in lower case. */
  readonly value?: string;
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
 * kept until rspack's module graph says which stylesheets the bundle holds.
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
 * What a stylesheet's check reads besides its declarations: the files'
 * text, and the CSS files the stylesheet's own text was made from.
 */
type StylesheetContext = {
  /** The stylesheet PostCSS ran on. */
  readonly stylesheet: string;
  /** A file's text, as PostCSS reads it, or `undefined` if it can't be read. */
  readonly textOf: (file: string) => string | undefined;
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
};

/**
 * Where a declaration was written: through the stylesheet's source map when
 * it has one, and otherwise in the stylesheet PostCSS read. `undefined` for
 * one Tailwind generated, which the app didn't write: Preflight, the theme,
 * and utilities, which Tailwind writes for any word in the source that names
 * one, and which the Tailwind 4 lowering drops anyway.
 *
 * @param declaration - The declaration.
 * @param finding - What it sets, to look for it by.
 * @param context - The stylesheet's.
 * @returns The file and, when known, the place in it.
 */
const whereWritten = (
  declaration: Declaration,
  finding: Pick<CssFinding, 'property' | 'value'>,
  { stylesheet, textOf, written, placed }: StylesheetContext,
): { file: string; start?: Position } | undefined => {
  const input = declaration.source?.input;
  const start = declaration.source?.start;
  if (!input || !start) return { file: stylesheet };
  const file = input.file ?? stylesheet;
  if (
    TAILWIND_STYLESHEET.test(file) ||
    // PostCSS's start is a line of the text it parsed.
    TAILWIND_DIRECTIVE.test(input.css.split('\n')[start.line - 1]!)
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
  // A preprocessor's output, without a map back to its source, or a
  // component's styles as Angular compiled them: their lines aren't the
  // author's, and they're looked for when the problem is reported.
  if (!/\.css$/i.test(file) || COMPONENT_STYLESHEET.test(file)) {
    return { file };
  }
  if (textOf(file) === input.css) {
    placed.add(`${file}:${start.line}:${start.column}`);
    return { file, start: { line: start.line, column: start.column } };
  }
  // Text the file doesn't hold: Tailwind 4 in a production build minifies
  // what it compiled with Lightning CSS and parses that again, so every
  // declaration, its utilities' included, claims the stylesheet. It's the
  // app's only if a file the stylesheet was made from declares it at a
  // place no other declaration was placed at.
  for (const candidate of written) {
    const place = placesDeclaring(textOf(candidate) ?? '', finding).find(
      ({ line, column }) => !placed.has(`${candidate}:${line}:${column}`),
    );
    if (place) {
      placed.add(`${candidate}:${place.line}:${place.column}`);
      return { file: candidate, start: place };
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
 * @returns The finding, or `undefined`.
 */
const findingFor = (
  declaration: Declaration,
  context: StylesheetContext,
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
  const where = whereWritten(declaration, what, context);
  return where && { ...what, ...where };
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
    const texts = new Map<string, string | undefined>();
    const textOf = (file: string): string | undefined => {
      if (!texts.has(file)) {
        // PostCSS leaves out a byte order mark, as this must to compare.
        texts.set(file, read(file)?.replace(/^\uFEFF/, ''));
      }
      return texts.get(file);
    };
    const context: StylesheetContext = {
      stylesheet,
      textOf,
      placed: new Set(),
      written: [
        stylesheet,
        ...result.messages.flatMap((message) =>
          message.type === 'dependency' &&
          typeof message['file'] === 'string' &&
          /\.css$/i.test(message['file']) &&
          !TAILWIND_STYLESHEET.test(message['file'])
            ? [message['file']]
            : [],
        ),
      ],
    };
    const findings: CssFinding[] = [];
    const check = (declaration: Declaration): void => {
      const finding = findingFor(declaration, context);
      if (finding) findings.push(finding);
    };
    root.walkDecls(check);
    for (const message of result.messages) {
      if (message.type === DROPPED_DECLARATION) {
        check((message as DroppedDeclarationMessage).node);
      }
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
 * Each place `text` declares `property` (with `value`, for a keyword),
 * outside `/* … *\/` comments.
 *
 * @param text - A stylesheet, or a file with its non-CSS text blanked.
 * @param finding - What to look for.
 * @returns The places, in order.
 */
const placesDeclaring = (
  text: string,
  { property, value }: Pick<CssFinding, 'property' | 'value'>,
): Position[] => {
  const pattern = new RegExp(
    `(?<![\\w-])${escapeRegExp(property)}\\s*:${value === undefined ? '' : `\\s*${escapeRegExp(value)}(?![\\w-])`}`,
    'gi',
  );
  const searched = text.replaceAll(/\/\*[\s\S]*?\*\//g, (comment) =>
    blank(comment),
  );
  return [...searched.matchAll(pattern)].map(({ index }) => {
    const lines = text.slice(0, index).split('\n');
    return { line: lines.length, column: lines[lines.length - 1]!.length + 1 };
  });
};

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

/** A component's inline `styles`: a string, or an array of them. */
const INLINE_STYLES =
  /\bstyles\s*:\s*(?:\[[\s\S]*?\]|`(?:\\[\s\S]|[^`\\])*`|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*")/g;

/** A component's `styleUrl` or `styleUrls`. */
const STYLE_URLS = /\bstyleUrls?\s*:\s*(\[[\s\S]*?\]|'[^']*'|"[^"]*")/g;

/**
 * The places a component's styles are written, with their text: its own
 * file, with all but its inline `styles` blanked out, then each stylesheet
 * its `styleUrl` or `styleUrls` names. A library's compiled component holds
 * its styles inline.
 *
 * @param component - The component's file.
 * @returns Each place and its text, in that order.
 */
const componentStyleSources = (
  component: string,
): Array<{ file: string; text: string }> => {
  const source = read(component);
  if (source === undefined) return [];
  let inline = '';
  let end = 0;
  for (const match of source.matchAll(INLINE_STYLES)) {
    inline += blank(source.slice(end, match.index)) + match[0];
    end = match.index + match[0].length;
  }
  const sources = [{ file: component, text: inline }];
  for (const [, urls] of source.matchAll(STYLE_URLS)) {
    for (const [, url] of urls!.matchAll(/['"]([^'"]+)['"]/g)) {
      const file = path.resolve(path.dirname(component), url!);
      const text = read(file);
      if (text !== undefined) sources.push({ file, text });
    }
  }
  return sources;
};

/**
 * Where its author wrote each finding: a component's stylesheet becomes the
 * component's inline styles or the stylesheet it names, and a finding without
 * a place gets the first place in its file that declares it, if any does.
 *
 * @param findings - The bundle's findings.
 * @param components - The component that imports each component stylesheet.
 * @returns The findings, located.
 */
export const locateFindings = (
  findings: readonly CssFinding[],
  components: ReadonlyMap<string, string>,
): CssFinding[] =>
  findings.map((finding) => {
    if (finding.start) return finding;
    const component = components.get(path.normalize(finding.file));
    const sources = component
      ? componentStyleSources(component)
      : [{ file: finding.file, text: read(finding.file) ?? '' }];
    for (const { file, text } of sources) {
      const [start] = placesDeclaring(text, finding);
      if (start) return { ...finding, file, start };
    }
    return { ...finding, file: component ?? finding.file };
  });

/** The findings of one property (and keyword) in one file. */
export type CssProblem = {
  readonly file: string;
  readonly property: string;
  readonly reason: UnsupportedInLynx;
  readonly value?: string;
  /** How many times the file declares it. */
  readonly count: number;
  /** The lines it's declared on, where known, in order. */
  readonly lines: readonly number[];
  /** Where the file first declares it, when that's known. */
  readonly start?: Position;
};

/**
 * Groups the findings into one problem per file and property, or file,
 * property and keyword, in the order each is first found.
 *
 * @param findings - The located findings.
 * @returns The problems.
 */
export const groupFindings = (
  findings: readonly CssFinding[],
): CssProblem[] => {
  const problems = new Map<
    string,
    { problem: Omit<CssProblem, 'lines'>; lines: Set<number> }
  >();
  for (const { file, property, reason, value, start } of findings) {
    const key = JSON.stringify([file, property, value]);
    const entry = problems.get(key) ?? {
      problem: {
        file,
        property,
        reason,
        ...(value === undefined ? {} : { value }),
        count: 0,
      },
      lines: new Set<number>(),
    };
    const first = entry.problem.start;
    entry.problem = {
      ...entry.problem,
      count: entry.problem.count + 1,
      ...(start && (!first || start.line < first.line) ? { start } : {}),
    };
    if (start) entry.lines.add(start.line);
    problems.set(key, entry);
  }
  return [...problems.values()].map(({ problem, lines }) => ({
    ...problem,
    lines: [...lines].sort((a, b) => a - b),
  }));
};

/**
 * What to write instead of a property Lynx doesn't have, where Lynx has
 * something that does the same.
 */
const FIXES: Readonly<Record<string, string>> = {
  float: 'Lay the elements out with flex instead.',
  clear: 'Lay the elements out with flex instead.',
  'table-layout': 'Lay the elements out with flex or grid instead.',
  'border-collapse': 'Lay the elements out with flex or grid instead.',
  'border-spacing': 'Lay the elements out with flex or grid instead.',
  'column-count': 'Lay the elements out with flex or grid instead.',
  'column-width': 'Lay the elements out with flex or grid instead.',
  columns: 'Lay the elements out with flex or grid instead.',
  'text-transform': "Change the text's case where the component sets it.",
  'object-fit':
    "Set the <image>'s mode attribute instead: aspectFit, aspectFill, scaleToFill or center.",
  '-webkit-line-clamp': 'Set the <text> element’s text-maxline instead.',
};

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
 * has it, and the fix. rspack prints the file and place above it.
 *
 * @param problems - The bundle's ({@link groupFindings}).
 * @returns One message per problem, in `problems`' order.
 */
export const cssCheckMessages = (
  problems: readonly CssProblem[],
): CssCheckMessage[] =>
  problems.map(({ file, property, reason, value, count, lines, start }) => {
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
    const fix =
      reason === 'keyword'
        ? ` It takes ${list([...LYNX_KEYWORDS.get(property)!], 'or')}.`
        : FIXES[property]
          ? ` ${FIXES[property]}`
          : '';
    const pkg = packageOf(file);
    const who = pkg
      ? ` The CSS is ${pkg}'s, so its authors can make that change.`
      : '';
    return {
      message: `${what}, so the native bundle leaves it out and it does nothing on the phone.${times}${fix}${who}`,
      file,
      ...(start ? { start } : {}),
    };
  });

/** A module as rspack's `finishModules` passes it. */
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
 * bundle, from the stylesheets in rspack's module graph once it's built
 * (`finishModules`), so a stylesheet left out of this build doesn't count.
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
   * Reports the bundle's findings after each build of its modules.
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
      compilation.hooks.finishModules.tap(PLUGIN_NAME, (modules) => {
        // Each stylesheet once: each thread's layer, and css-extract, has a
        // module for it.
        const stylesheets = new Set<string>();
        const components = new Map<string, string>();
        for (const module of modules as Iterable<BundledModule>) {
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
