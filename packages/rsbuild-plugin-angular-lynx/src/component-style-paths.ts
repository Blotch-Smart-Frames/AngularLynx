import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import valueParser, { type Node } from 'postcss-value-parser';

/**
 * The at-rules whose first argument names a file: CSS's `@import`, and
 * Tailwind 4's `@reference`, `@config`, `@plugin` and `@source`.
 */
const PATH_AT_RULES = new Set([
  'import',
  'reference',
  'config',
  'plugin',
  'source',
]);

/** A cheap check for CSS that names no file, which isn't parsed at all. */
const NAMES_A_FILE = /@(?:import|reference|config|plugin|source)\b|url\(/i;

/**
 * A URL that isn't relative to the stylesheet: one with a scheme (`data:`,
 * `https:`), a root-relative or protocol-relative one, a fragment (an SVG
 * filter's `url(#blur)`) or a webpack module request (`~pkg`).
 */
const NOT_RELATIVE_URL = /^(?:[a-z][a-z\d+.-]*:|[/#~])/i;

const isUrl = (node: valueParser.FunctionNode): boolean =>
  node.value.toLowerCase() === 'url';

/**
 * Rewrites the relative paths a stylesheet names so they resolve from `to`
 * rather than from `from`, the folder it was written in.
 *
 * The build compiles a component's stylesheets from the cache folder it
 * extracts them to (angular.ts), not from beside the component, so Tailwind
 * resolves `@reference "../styles.css"` and css-loader resolves `url(./a.png)`
 * from there. On the web, Angular resolves them from the component's
 * `styleUrl` file, or for inline `styles` its `.ts` file; rebasing them makes
 * the same paths work here.
 *
 * Setting PostCSS's `from` to the component's file instead would only fix
 * Tailwind's paths: css-loader resolves `url()` and a plain stylesheet's
 * `@import` from the folder of the file it loads.
 *
 * In an at-rule's string, a `./` or `../` path is rebased. So is a bare
 * `@source` path, which Tailwind scans from the stylesheet's folder, and a
 * bare `@import` that names a file beside the stylesheet, which esbuild
 * (Angular's web build) and css-loader look for there before node_modules:
 * rebased, it works under Tailwind 4 too, which would read the bare name as
 * a package. Any other bare name (`@import "tailwindcss"`,
 * `@reference "@blotch/ui/theme.css"`) names a package and is left alone. A
 * `url()` is rebased unless it's absolute or has a scheme, as css-loader
 * reads it.
 * CSS PostCSS can't parse comes back unchanged, for the stylesheet's own
 * compile to report.
 */
export const rebaseStylesheetPaths = (
  css: string,
  from: string,
  to: string,
): string => {
  if (!NAMES_A_FILE.test(css)) return css;
  let root: postcss.Root;
  try {
    root = postcss.parse(css);
  } catch {
    return css;
  }

  const rebase = (request: string): string => {
    const rebased = path
      .relative(to, path.resolve(from, request))
      .split(path.sep)
      .join('/');
    // Kept explicitly relative, so Tailwind doesn't take it for a package.
    return rebased.startsWith('../') ? rebased : `./${rebased}`;
  };
  /**
   * Whether an at-rule's path is relative to the stylesheet (see above).
   */
  const isRelative = (atRule: string, request: string): boolean => {
    if (/^\.\.?\//.test(request)) return true;
    if (path.isAbsolute(request)) return false;
    if (atRule === 'source') return true;
    return (
      atRule === 'import' &&
      fs
        .statSync(path.resolve(from, request), { throwIfNoEntry: false })
        ?.isFile() === true
    );
  };
  /**
   * Rebases an at-rule's path. Returns whether it changed.
   */
  const rebaseString = (
    atRule: string,
    node: valueParser.StringNode,
  ): boolean => {
    if (!isRelative(atRule, node.value)) return false;
    node.value = rebase(node.value);
    return true;
  };
  /**
   * Rebases a `url()`'s argument. Returns whether it changed.
   */
  const rebaseUrl = (node: valueParser.FunctionNode): boolean => {
    const [argument] = node.nodes;
    if (!argument || NOT_RELATIVE_URL.test(argument.value)) return false;
    argument.value = rebase(argument.value);
    return true;
  };

  let changed = false;
  root.walkAtRules((rule) => {
    const name = rule.name.toLowerCase();
    if (!PATH_AT_RULES.has(name)) return;
    const params = valueParser(rule.params);
    // The file comes first, after `@source not`.
    const [first] = params.nodes.filter(
      (node: Node) =>
        node.type !== 'space' &&
        node.type !== 'comment' &&
        !(name === 'source' && node.type === 'word' && node.value === 'not'),
    );
    const rebased =
      first?.type === 'string'
        ? rebaseString(name, first)
        : first?.type === 'function' && isUrl(first) && rebaseUrl(first);
    if (!rebased) return;
    rule.params = params.toString();
    changed = true;
  });
  root.walkDecls((declaration) => {
    if (!/url\(/i.test(declaration.value)) return;
    const value = valueParser(declaration.value);
    let rebased = false;
    value.walk((node) => {
      if (node.type !== 'function' || !isUrl(node)) return;
      rebased = rebaseUrl(node) || rebased;
      return false;
    });
    if (!rebased) return;
    declaration.value = value.toString();
    changed = true;
  });
  // Unchanged CSS is returned as it came, not as PostCSS writes it back.
  return changed ? root.toString() : css;
};
