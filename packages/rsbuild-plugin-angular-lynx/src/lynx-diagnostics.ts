// cspell:words ɵɵelement ɵɵrepeater ɵɵelementStart ɵɵdomElement ɵɵdomElementStart
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * How the build reports the tags in templates that the runtime draws as a
 * plain `<view>`, because Lynx has no element for them (`<dialog>`,
 * `<table>`, an SVG `<path>`):
 *
 * - `'warning'`, the default: as warnings, which leave the build passing.
 * - `'error'`: as errors, which fail it.
 * - `'off'`: not at all.
 *
 * The same levels as `cssChecks`, `elementChecks` and `scriptChecks`.
 */
export type HtmlElementChecks = 'warning' | 'error' | 'off';

/** The values `htmlElementChecks` takes, for checking angular.json's. */
const LEVELS: readonly HtmlElementChecks[] = ['warning', 'error', 'off'];

/**
 * The level a build uses: the plugin's own option wins, as `cssChecks`'
 * does, since a plain rspeedy app has no Angular CLI build options to set it
 * in. Otherwise angular.json's `htmlElementChecks` build option, and
 * `'warning'` without either.
 *
 * @param option - The plugin's `htmlElementChecks` option.
 * @param buildOptions - The Angular CLI's build options, under `ng build` or
 *   `ng serve`.
 * @returns The level to report at.
 * @throws When the level is none of the three, which a JavaScript config
 *   can pass.
 */
export const resolveHtmlElementChecks = (
  option: HtmlElementChecks | undefined,
  buildOptions: Readonly<Record<string, unknown>> | undefined,
): HtmlElementChecks => {
  const value = option ?? buildOptions?.['htmlElementChecks'] ?? 'warning';
  if (!LEVELS.includes(value as HtmlElementChecks)) {
    // A plain rspeedy app's lynx.config.ts may be JavaScript, which nothing
    // type-checks.
    throw new Error(
      `pluginAngularLynx(): htmlElementChecks must be 'warning', 'error' or 'off', not ${JSON.stringify(value)}.`,
    );
  }
  return value as HtmlElementChecks;
};

const RUNTIME = '@blotch/angular-lynx';

/**
 * Reads the tags the runtime draws as a Lynx element, each with its element
 * (`div` a `view`, `view` itself), from `@blotch/angular-lynx/drawn-tags.json`
 * in the copy of the runtime the app at `root` resolves. The runtime writes
 * the file from its own list (LYNX_DRAWN_TAGS), so the build reports exactly
 * the tags the runtime it builds with falls back on.
 *
 * @param root - The app's directory.
 * @returns The tags and their elements, or undefined when the runtime or the
 *   file can't be read, or the file isn't an object of tags.
 */
export const readLynxDrawnTags = (
  root: string,
): ReadonlyMap<string, string> | undefined => {
  try {
    const file = createRequire(path.join(root, 'package.json')).resolve(
      `${RUNTIME}/drawn-tags.json`,
    );
    const tags: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (typeof tags !== 'object' || tags === null || Array.isArray(tags)) {
      return undefined;
    }
    const entries = Object.entries(tags);
    return entries.every(([, element]) => typeof element === 'string')
      ? new Map(entries as [string, string][])
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * What to write instead of some of the tags the runtime draws as a plain
 * `<view>`, each with its message: the Lynx element to use (null when there's
 * none). Every other such tag gets a message of its own (see
 * scanCompiledOutputForHtmlElements).
 *
 * Which tags are reported comes from the runtime (readLynxDrawnTags), not
 * from here: a tag the runtime draws needs no message, even if it's here.
 */
const HTML_ELEMENT_SUGGESTIONS: ReadonlyMap<string, string | null> = new Map(
  Object.entries({
    // A <details> doesn't open and close on Lynx.
    details: 'view',
    summary: 'text',
    // Text a <view> holds doesn't show, and <pre>'s spaces would collapse.
    pre: 'text',
    legend: 'text',
    caption: 'text',
    // Table elements → <view> (use flex/grid)
    table: 'view',
    thead: 'view',
    tbody: 'view',
    tfoot: 'view',
    tr: 'view',
    td: 'view',
    th: 'view',
    // No Lynx equivalent. (<video> and <canvas> are Lynx elements, and
    // <canvas> is the runtime's, with WebGL2.)
    select: null,
    option: null,
    audio: null,
    iframe: null,
    br: null,
  }),
);

/**
 * Extracts all element tag names from Angular AOT-compiled JS.
 *
 * Handles three patterns:
 * - ɵɵelementStart(idx, "tag") / ɵɵelement(idx, "tag"), and their
 *   ɵɵdomElementStart / ɵɵdomElement forms, which Angular emits instead for a
 *   component that uses no directives (no `imports`)
 * - Chained calls: ɵɵelementStart(0, "view", 1)(2, "list", 3)
 * - ɵɵrepeaterCreate insertion-point optimization (@for with single root element)
 */
const collectElementTags = (code: string): Set<string> => {
  const chainPattern =
    /ɵɵ(?:element|domElement)(?:Start)?\([^)]*\)(?:\([^)]*\))*/g;
  // Tags keep the case the template wrote them in: Angular passes an SVG
  // child such as `linearGradient` or `clipPath` to the renderer as it is.
  const tagExtractor = /\(\d+,\s*["']([a-zA-Z][a-zA-Z0-9-]*)["']/g;
  const repeaterPattern =
    /ɵɵrepeaterCreate\(\d+,\s*\w+,\s*\d+,\s*\d+,\s*["']([a-zA-Z][a-zA-Z0-9-]*)["']/g;

  const tags = new Set<string>();
  let match: RegExpExecArray | null;
  let tagMatch: RegExpExecArray | null;

  for (const chain of code.matchAll(chainPattern)) {
    tagExtractor.lastIndex = 0;
    while ((tagMatch = tagExtractor.exec(chain[0])) !== null) {
      tags.add(tagMatch[1]!);
    }
  }
  while ((match = repeaterPattern.exec(code)) !== null) {
    tags.add(match[1]!);
  }

  return tags;
};

export type LynxDiagnosticCategory =
  | 'html-element'
  | 'structural'
  // A text capped with text-maxline without an ellipsis (capped-text.ts).
  | 'text'
  // An @for in a <list recycle> that isn't recycled (list-recycle-template.ts).
  | 'list';

export type LynxDiagnostic = {
  file: string;
  message: string;
  category: LynxDiagnosticCategory;
  /**
   * Whether a stylesheet in the bundle makes the diagnostic moot. The app's
   * global stylesheets aren't known until rspack has built the module graph,
   * so the report checks them (createLynxDiagnosticsReporter).
   */
  excusedByStylesheet?: (css: string) => boolean;
};

/**
 * A component's selectors, as the compiler writes them in its definition:
 * `ɵɵdefineComponent({ type: Card, selectors: [["card"], ["", "card", ""]]`.
 * Each is an array whose first string is its tag, empty for one without,
 * followed by its attributes as name and value pairs, and by a number that
 * starts its classes or a `:not` (`["table", "appTable", ""]`,
 * `["card", 8, "wide"]`).
 */
const COMPONENT_SELECTORS =
  /ɵɵdefineComponent\(\{\s*type:\s*[\w$]+,\s*selectors:\s*\[((?:\s*\[[^\]]*\]\s*,?)*)\]/g;
/** A selector that is a tag alone, such as `["card"]` or `["appGrid"]`. */
const BARE_TAG_SELECTOR = /\[\s*["']([a-zA-Z][a-zA-Z0-9-]*)["']\s*\]/g;

/**
 * The tags the components the files define select bare, whose every
 * element is the component's host. A tag a component selects only with an
 * attribute, a class or a `:not` (`table[appTable]`) isn't one: a template's
 * `<table>` without the attribute is a table, drawn as a plain view.
 */
const componentTagsOf = (codes: readonly string[]): Set<string> =>
  new Set(
    codes.flatMap((code) =>
      [...code.matchAll(COMPONENT_SELECTORS)].flatMap(([, selectors]) =>
        [...selectors!.matchAll(BARE_TAG_SELECTOR)].map(([, tag]) => tag!),
      ),
    ),
  );

const codeOf = (contents: string | Uint8Array): string =>
  typeof contents === 'string' ? contents : Buffer.from(contents).toString();

/**
 * Scans Angular AOT-compiled output for the tags the runtime draws as a
 * plain `<view>` in their place: every tag without a hyphen that isn't one
 * it draws as a Lynx element (`drawnTags`), such as an HTML element Lynx has
 * none for (`<dialog>`, `<table>`), an SVG child (`<path>`,
 * `<linearGradient>`) or a misspelled tag. Tags are matched by case, as the
 * runtime matches them. The runtime warns about each on the device, as it
 * creates it.
 *
 * Angular's compiler emits ɵɵelementStart(idx, "tag") and ɵɵelement(idx, "tag")
 * for every template element, a `templateUrl`'s included, which this
 * regex-matches. Not reported: a tag with a hyphen (a component's host, a
 * custom element, a Lynx element such as `scroll-view`), and a component's
 * tag without one (`card`), whose host is meant to be a view, when the
 * compiled files define a component that selects the tag alone (not
 * `card[wide]`). `<ng-container>` and `<ng-template>` are compiled to other
 * instructions, and make no element.
 *
 * @param fileCache - The compiled files.
 * @param drawnTags - The tags the runtime draws, from readLynxDrawnTags.
 */
export const scanCompiledOutputForHtmlElements = (
  fileCache: Map<string, string | Uint8Array>,
  drawnTags: ReadonlyMap<string, string>,
): LynxDiagnostic[] => {
  const diagnostics: LynxDiagnostic[] = [];
  const codes = new Map(
    [...fileCache]
      .filter(([file]) => !file.includes('node_modules'))
      .map(([file, contents]) => [file, codeOf(contents)]),
  );
  const componentTags = componentTagsOf([...codes.values()]);

  for (const [file, code] of codes) {
    const fileName = path.relative(process.cwd(), file);

    for (const tag of collectElementTags(code)) {
      if (tag.includes('-') || drawnTags.has(tag) || componentTags.has(tag)) {
        continue;
      }
      // HTML's tags ignore case, but the runtime looks a tag up as the
      // template wrote it: a <DIV> is no <div>.
      const lowercase = tag.toLowerCase();
      const replacement = HTML_ELEMENT_SUGGESTIONS.get(lowercase);
      const message =
        lowercase !== tag && drawnTags.has(lowercase)
          ? `${fileName}: <${tag}> is drawn as a plain <view>: the runtime matches tags by case, so write <${lowercase}>.`
          : replacement === undefined
            ? `${fileName}: <${tag}> is not a Lynx element: the runtime draws it as a plain <view>.`
            : replacement === null
              ? `${fileName}: <${tag}> has no Lynx equivalent and will not render correctly.`
              : `${fileName}: <${tag}> is not a Lynx element. Use <${replacement}> instead.`;

      diagnostics.push({ file, message, category: 'html-element' });
    }
  }

  return diagnostics;
};

/**
 * Scans component source files for patterns that are unsupported in Lynx:
 * - ViewEncapsulation.ShadowDom (silently falls back to None)
 */
export const scanSourcesForUnsupportedPatterns = (
  fileNames: readonly string[],
): LynxDiagnostic[] => {
  const diagnostics: LynxDiagnostic[] = [];

  for (const filePath of fileNames) {
    if (filePath.includes('node_modules')) continue;

    let source: string;
    try {
      source = fs.readFileSync(filePath, 'utf-8');
    } catch {
      continue;
    }

    if (source.includes('ViewEncapsulation.ShadowDom')) {
      const fileName = path.relative(process.cwd(), filePath);
      diagnostics.push({
        file: filePath,
        message: `${fileName}: ViewEncapsulation.ShadowDom is not supported in Lynx (falls back to None). Use Emulated instead.`,
        category: 'structural',
      });
    }
  }

  return diagnostics;
};

/**
 * A component definition one of whose selectors is a `<list>`, which the
 * compiler writes as `selectors: [["list", "attr", ""], …]`: its host is the
 * list its template's items go in.
 */
const LIST_HOST_SELECTOR =
  /selectors:\s*\[\s*(?:\[[^\]]*\]\s*,\s*)*\[\s*["']list["']/;

/**
 * Scans the AOT compiled output for structural issues:
 * - <list-item> used without a <list> parent in the same component, or a
 *   `<list>` host
 *
 * Uses the same ɵɵelementStart/ɵɵelement pattern as HTML element detection
 * to identify element usage in compiled templates.
 */
export const scanCompiledOutputForStructuralIssues = (
  fileCache: Map<string, string | Uint8Array>,
): LynxDiagnostic[] => {
  const diagnostics: LynxDiagnostic[] = [];

  for (const [file, contents] of fileCache) {
    if (file.includes('node_modules')) continue;

    const code =
      typeof contents === 'string'
        ? contents
        : Buffer.from(contents).toString();

    const tags = collectElementTags(code);

    const fileName = path.relative(process.cwd(), file);

    // <list-item> without <list> in the same component, or as its host: a
    // component whose selector is `list[…]` puts its items in itself.
    if (
      tags.has('list-item') &&
      !tags.has('list') &&
      !LIST_HOST_SELECTOR.test(code)
    ) {
      diagnostics.push({
        file,
        message: `${fileName}: <list-item> used without a <list> parent. Wrap list items in a <list> element.`,
        category: 'structural',
      });
    }
  }

  return diagnostics;
};

/** A stylesheet's file, as the bundle names it. */
const STYLESHEET = /\.(?:css|scss|sass|less)$/;

/**
 * A module of the bundle, as rspack's `finishModules` hook passes it. Only its
 * file is needed: `nameForCondition()` is the resource path without the query.
 */
export type BundledModule = { nameForCondition(): string | undefined };

/**
 * The error rspack reports for a tag the runtime draws as a plain `<view>`,
 * under `htmlElementChecks: 'error'`. Pushing it into `compilation.errors`
 * is what fails the build. The stack would point into this plugin.
 */
const toHtmlElementError = ({
  message,
}: LynxDiagnostic): Error & { hideStack: boolean } =>
  Object.assign(new Error(message), {
    name: 'LynxHtmlElementError',
    hideStack: true,
  });

/**
 * Holds each Angular compile's Lynx diagnostics until rspack has built the
 * module graph, then reports the ones for files the bundle contains.
 *
 * Angular's program also takes in files reached only for their types, e.g.
 * through `import type { Widget } from '@shared/widgets'`: Angular compiles
 * them (so they're in its output) but the bundle never imports them. A shared
 * library holding web components next to its types would otherwise report
 * those components' `<div>`s, which the app never renders. rspack follows only
 * the imports left after types are removed, so its module graph is the set of
 * files that actually ship.
 *
 * The diagnostics are printed once per Angular compile, as they were before
 * this filter: a rebuild that doesn't recompile (e.g. a global CSS edit)
 * doesn't print them again. With `htmlElementChecks: 'error'`, the tags the
 * runtime draws as a plain view are errors instead, which every build until
 * the next compile returns, as Angular's own errors stay until then: a
 * rebuild that doesn't recompile still contains the template.
 *
 * @param htmlElementChecks - The level `htmlElementChecks` reports tags at.
 */
export const createLynxDiagnosticsReporter = (
  htmlElementChecks: HtmlElementChecks = 'warning',
) => {
  let pending: LynxDiagnostic[] | undefined;
  let latest: LynxDiagnostic[] = [];
  const isHtmlElement = (diagnostic: LynxDiagnostic): boolean =>
    diagnostic.category === 'html-element';
  return {
    /** Keeps the diagnostics of the Angular compile that just ran. */
    collect(diagnostics: LynxDiagnostic[]): void {
      pending = diagnostics;
      latest = diagnostics;
    },
    /**
     * Prints the kept diagnostics for the files among `modules`, and returns
     * the errors that fail the build.
     */
    report(modules: Iterable<BundledModule>): Error[] {
      const bundledFiles = new Set<string>();
      for (const module of modules) {
        const file = module.nameForCondition();
        if (file) bundledFiles.add(path.normalize(file));
      }
      const bundled = (diagnostic: LynxDiagnostic): boolean =>
        bundledFiles.has(path.normalize(diagnostic.file));
      const errors =
        htmlElementChecks === 'error'
          ? latest.filter(
              (diagnostic) => isHtmlElement(diagnostic) && bundled(diagnostic),
            )
          : [];
      if (!pending) return errors.map(toHtmlElementError);
      // Read only if a diagnostic asks, and then once.
      let stylesheets: string[] | undefined;
      const bundledStylesheets = (): string[] =>
        (stylesheets ??= [...bundledFiles]
          .filter((file) => STYLESHEET.test(file))
          .flatMap((file) => {
            try {
              return [fs.readFileSync(file, 'utf-8')];
            } catch {
              return [];
            }
          }));
      reportLynxDiagnostics(
        pending.filter(
          (diagnostic) =>
            bundled(diagnostic) &&
            !(htmlElementChecks !== 'warning' && isHtmlElement(diagnostic)) &&
            !(
              diagnostic.excusedByStylesheet &&
              bundledStylesheets().some(diagnostic.excusedByStylesheet)
            ),
        ),
      );
      pending = undefined;
      return errors.map(toHtmlElementError);
    },
  };
};

/**
 * Logs Lynx-specific diagnostics to the console, grouped by category.
 */
export const reportLynxDiagnostics = (diagnostics: LynxDiagnostic[]): void => {
  if (diagnostics.length === 0) return;

  const htmlWarnings = diagnostics.filter((d) => d.category === 'html-element');
  const structuralWarnings = diagnostics.filter(
    (d) => d.category === 'structural',
  );
  const textWarnings = diagnostics.filter((d) => d.category === 'text');
  const listWarnings = diagnostics.filter((d) => d.category === 'list');

  if (htmlWarnings.length > 0) {
    console.warn('[Lynx] HTML elements detected in templates:');
    for (const w of htmlWarnings) {
      console.warn(`  ${w.message}`);
    }
  }

  if (structuralWarnings.length > 0) {
    console.warn('[Lynx] Structural issues:');
    for (const w of structuralWarnings) {
      console.warn(`  ${w.message}`);
    }
  }

  if (textWarnings.length > 0) {
    console.warn(
      '[Lynx] Capped text without an ellipsis (text-maxline only sizes the box: Android draws the lines past it over what follows, and iOS cuts them off with no "…"):',
    );
    for (const w of textWarnings) {
      console.warn(`  ${w.message}`);
    }
  }

  if (listWarnings.length > 0) {
    console.warn(
      '[Lynx] <list recycle> items that are built up front, as @for builds them, rather than recycled:',
    );
    for (const w of listWarnings) {
      console.warn(`  ${w.message}`);
    }
  }
};
