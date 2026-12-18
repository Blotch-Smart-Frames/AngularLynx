import type { Rule } from 'postcss';
import selectorParser from 'postcss-selector-parser';
import {
  pageVariableLookup,
  type RawTiming,
  timingOnPage,
  VARIABLE_NAME,
} from './animation-timing.js';
import { specificityOf } from './specificity.js';

/**
 * The page's custom properties, for the runtime to resolve the animation and
 * transition timings that hold a `var()` (see animation-timing.ts).
 *
 * A theme times its animations with variables, so each platform can have its
 * own: `.animate-rise { animation: rise var(--ds-duration-quick) both }`,
 * with the value set on `page` and a platform's own on
 * `page.platform-android`. Tailwind 4's `animate-*` utilities read its theme
 * the same way (`animation: var(--animate-spin)`, set on `:root`). The build
 * can't know which value applies, as the runtime gives `page` its platform's
 * class and `dark` only as the app runs (the runtime's page-platform.ts and
 * page-color-scheme.ts). So it gives the runtime the values the page's own
 * rules set, and the runtime picks them by the page's classes when Angular
 * reads a timing (its lynx-element/animation-timing.ts).
 *
 * Only a rule for the page itself counts: `page` or `:root` (Lynx matches it
 * on the page), with classes (`page.dark`, `page.platform-ios.dark`) or
 * classes the page must not have (`page:not(.dark)`, which the build makes
 * of a light `prefers-color-scheme` query, see color-scheme.ts), at the top
 * level of a stylesheet. A variable that any other rule sets (an element's,
 * one inside `@media`, a state's) may have another value on the element
 * that animates, which the runtime can't tell without matching that rule, so
 * the index marks it unknown, and the runtime reads no timing from it.
 */

/**
 * A page rule's value of a custom property: the value as written, its rank
 * (the selector's specificity, with IMPORTANT_RANK added for an
 * `!important` one), the stylesheet it's in, and the classes the page needs
 * for it to apply, a class the page must not have marked with a leading
 * `!`, left out when there are none. The entries of a variable come in
 * stylesheet order, so of two with the same rank in one stylesheet, the
 * later wins.
 */
export type PageVariableEntry =
  | [value: string, rank: number, sheet: number]
  | [value: string, rank: number, sheet: number, classes: string[]];

/**
 * The page's custom properties that the timings read, by name, each with
 * the page rules' values of it, or null where a rule the runtime can't
 * follow sets it too.
 */
export type PageVariables = Record<string, PageVariableEntry[] | null>;

/**
 * The classes a selector requires of the page, with a `!` before one it
 * must not have, or undefined for a selector that isn't for the page alone:
 * one compound of `page` or `:root`, classes and `:not(.class)`.
 */
const pageClassesOf = (
  selector: selectorParser.Selector,
): string[] | undefined => {
  let page = false;
  const classes: string[] = [];
  for (const node of selector.nodes) {
    if (node.type === 'tag' && node.value.toLowerCase() === 'page') {
      page = true;
    } else if (
      node.type === 'pseudo' &&
      node.value.toLowerCase() === ':root' &&
      node.nodes.length === 0
    ) {
      page = true;
    } else if (node.type === 'class') classes.push(node.value);
    else if (node.type === 'pseudo' && node.value.toLowerCase() === ':not') {
      // One argument of one class.
      const only =
        node.nodes.length === 1 && node.nodes[0]!.nodes.length === 1
          ? node.nodes[0]!.nodes[0]
          : undefined;
      if (only?.type !== 'class') return undefined;
      classes.push(`!${only.value}`);
    } else if (node.type !== 'comment') return undefined;
  }
  return page ? classes : undefined;
};

/**
 * The custom properties a rule declares, by name: the last of each, unless
 * an earlier one is `!important`, as a browser takes them.
 */
const customPropertiesOf = (
  rule: Rule,
): Map<string, { value: string; important: boolean }> => {
  const found = new Map<string, { value: string; important: boolean }>();
  rule.each((node) => {
    if (node.type !== 'decl' || !node.prop.startsWith('--')) return;
    // PostCSS leaves it undefined on a declaration without `!important`.
    const important = node.important === true;
    if (found.get(node.prop)?.important && !important) return;
    found.set(node.prop, { value: node.value.trim(), important });
  });
  return found;
};

/**
 * Collects the custom properties of a stylesheet's rules, in their order
 * (see PageVariables), for pageVariablesFor.
 */
export class PageVariableCollector {
  readonly #variables = new Map<string, PageVariableEntry[] | null>();

  /**
   * Adds what a rule of stylesheet `sheet` sets. `importantRank` is what an
   * `!important` value adds to its rank (style-index.ts's IMPORTANT_RANK).
   */
  add(rule: Rule, sheet: number, importantRank: number): void {
    const properties = customPropertiesOf(rule);
    if (!properties.size) return;
    let selectors: selectorParser.Selector[] = [];
    try {
      selectorParser((root) => {
        selectors = root.nodes;
      }).processSync(rule.selector);
    } catch {
      // A selector PostCSS can't parse styles nothing Lynx can match.
      return;
    }
    for (const selector of selectors) {
      // A page rule inside `@media` or another rule applies only where the
      // runtime can't tell.
      const classes =
        rule.parent?.type === 'root' ? pageClassesOf(selector) : undefined;
      for (const [name, { value, important }] of properties) {
        const entries = this.#variables.get(name);
        if (entries === null) continue;
        if (classes === undefined) {
          this.#variables.set(name, null);
          continue;
        }
        const rank = specificityOf(selector) + (important ? importantRank : 0);
        const entry: PageVariableEntry = classes.length
          ? [value, rank, sheet, classes]
          : [value, rank, sheet];
        if (entries) entries.push(entry);
        else this.#variables.set(name, [entry]);
      }
    }
  }

  /**
   * The variables the timings in `values` read, and those the variables
   * read in turn, or undefined when they read none: an app whose timings
   * hold no `var()` carries no table.
   */
  pageVariablesFor(values: Iterable<string>): PageVariables | undefined {
    const table: PageVariables = {};
    const visited = new Set<string>();
    const visit = (value: string): void => {
      // Every variable it names, a fallback's too.
      for (const [, name] of value.matchAll(VARIABLE_NAME)) {
        if (visited.has(name!)) continue;
        visited.add(name!);
        const entries = this.#variables.get(name!);
        if (entries === undefined) continue;
        table[name!] = entries;
        for (const [entry] of entries ?? []) visit(entry);
      }
    };
    for (const value of values) visit(value);
    return Object.keys(table).length ? table : undefined;
  }
}

/**
 * The most page classes whose combinations the build tries for one timing,
 * 2^10 states. A theme names a few (`dark`, a platform's); past this the
 * build warns rather than slow down.
 */
const MAX_STATE_CLASSES = 10;

/**
 * Whether a timing that holds a `var()` resolves from the page's variables
 * on some page: for some combination of the classes their rules name, the
 * runtime's own resolution (timingOnPage) gives it a value. The build warns
 * about the classes of a timing that doesn't (see animate-classes.ts),
 * which the runtime answers as no animation. Each state's variables are
 * resolved once, for every timing.
 */
export const timingResolver = (
  table: PageVariables = {},
): ((property: number, timing: RawTiming) => boolean) => {
  const states = new Map<string, (name: string) => string | null | undefined>();
  const lookupFor = (present: readonly string[]) => {
    const key = present.join(' ');
    let lookup = states.get(key);
    if (!lookup) {
      const has = new Set(present);
      lookup = pageVariableLookup(table, (name) => has.has(name));
      states.set(key, lookup);
    }
    return lookup;
  };
  /**
   * The classes the rules of the variables a value reads name, and of
   * those their values read in turn.
   */
  const classesOf = (raw: string): string[] => {
    const classes = new Set<string>();
    const visited = new Set<string>();
    const values = [raw];
    for (const value of values) {
      for (const [, name] of value.matchAll(VARIABLE_NAME)) {
        if (visited.has(name!)) continue;
        visited.add(name!);
        for (const [entry, , , required] of table[name!] ?? []) {
          values.push(entry);
          for (const token of required ?? []) {
            classes.add(token.replace(/^!/, ''));
          }
        }
      }
    }
    return [...classes].sort();
  };
  return (property, timing) => {
    const classes = classesOf(timing[0]);
    if (classes.length > MAX_STATE_CLASSES) return false;
    for (let state = 0; state < 2 ** classes.length; state++) {
      // Sorted, so a state has one key whichever timing asks.
      const present = classes.filter((_, i) => state & (1 << i));
      if (timingOnPage(property, timing, lookupFor(present)) !== null) {
        return true;
      }
    }
    return false;
  };
};
