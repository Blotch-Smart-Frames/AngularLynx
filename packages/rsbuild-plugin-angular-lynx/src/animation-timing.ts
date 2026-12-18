import type { Rule } from 'postcss';

/**
 * The CSS properties Angular's `animate.enter` and `animate.leave` read with
 * `getComputedStyle()` to tell how long an element's animations and
 * transitions run (`determineLongestAnimation` in `@angular/core`). Lynx's
 * main thread has no computed styles, so the build gives the runtime each
 * rule's values of these, in the style index's `animations` (see
 * style-index.ts), and the runtime answers `getComputedStyle()` with them (its
 * lynx-element/text-flow.ts, which has a copy of this list, kept the same by
 * a test, and animation-timing.ts). An entry names its property by its place
 * here.
 */
export const ANIMATION_TIMING_PROPERTIES = [
  'animation-name',
  'animation-duration',
  'animation-delay',
  'animation-iteration-count',
  'transition-property',
  'transition-duration',
  'transition-delay',
] as const;

export type AnimationTimingProperty =
  (typeof ANIMATION_TIMING_PROPERTIES)[number];

/** The longhands each shorthand sets, in the list's order. */
const ANIMATION_LONGHANDS = ANIMATION_TIMING_PROPERTIES.slice(0, 4);
const TRANSITION_LONGHANDS = ANIMATION_TIMING_PROPERTIES.slice(4);

/**
 * A property's value as a rule gives it: a comma list as the runtime
 * answers it, null where the build can't know it (a CSS-wide keyword), or
 * one holding a `var()`, as written, for the runtime to resolve from the
 * page's variables (see page-variables.ts): alone for a longhand's own
 * value, and with a 1 for the shorthand's whole value, which the runtime
 * expands once it has the variables' values (see longhandsOf). The style
 * index keeps the last apart from the value (see AnimationTimingRule).
 */
export type AnimationTimingValue =
  | string
  | null
  | [raw: string]
  | [raw: string, shorthand: 1];

/** A value with a custom property in it. */
const VARIABLE = /var\(/i;

// #region shorthands and variables
// The runtime's lynx-element/animation-timing.ts has the same code, kept
// the same by a test: the runtime expands a shorthand that holds a `var()`
// once it has the page's values of the variables, and the build resolves
// them the same way, to warn about a timing the runtime can't resolve.

const TIME = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:ms|s)$/i;
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/**
 * The keywords of `animation` and `transition` that are neither a name nor a
 * time, by the role each fills: a timing function, a direction, a fill mode
 * or a play state. A token that's none of these, nor a time or a count, is
 * the animation's name or the transition's property.
 */
const KEYWORD_ROLES = new Map<string, string>([
  ['ease', 'timing'],
  ['ease-in', 'timing'],
  ['ease-out', 'timing'],
  ['ease-in-out', 'timing'],
  ['linear', 'timing'],
  ['step-start', 'timing'],
  ['step-end', 'timing'],
  ['normal', 'direction'],
  ['reverse', 'direction'],
  ['alternate', 'direction'],
  ['alternate-reverse', 'direction'],
  ['none', 'fill'],
  ['forwards', 'fill'],
  ['backwards', 'fill'],
  ['both', 'fill'],
  ['running', 'play-state'],
  ['paused', 'play-state'],
]);

/** A timing function written as a function: `cubic-bezier(…)` and the rest. */
const TIMING_FUNCTION = /^(?:cubic-bezier|steps|linear)\(/i;

/** `transition-behavior`'s values, which a `transition` layer can name. */
const TRANSITION_BEHAVIORS = new Set(['normal', 'allow-discrete']);

/**
 * Splits a value at its top-level commas or whitespace, leaving those inside
 * a function's parentheses (`cubic-bezier(0, 0, 1, 1)`) alone.
 */
export const splitTopLevel = (
  value: string,
  separator: ',' | ' ',
): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of value) {
    if (char === '(') depth++;
    else if (char === ')') depth--;
    const splits =
      depth === 0 && (separator === ',' ? char === ',' : /\s/.test(char));
    if (splits) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
};

/**
 * The longhands one layer of an `animation` shorthand sets: the first time
 * is the duration and the second the delay, a number or `infinite` is the
 * iteration count, a keyword fills the first of its roles still empty (see
 * KEYWORD_ROLES), and the token left over is the name, as CSS reads it:
 * in `3s none backwards`, `none` is the fill mode and `backwards` the name.
 * A layer with no name names `none`. Null for a layer CSS finds invalid:
 * a second name or count, or a third time.
 */
const animationLayer = (layer: string): string[] | null => {
  let name: string | undefined;
  const times: string[] = [];
  let count: string | undefined;
  const filled = new Set<string>();
  for (const token of splitTopLevel(layer, ' ')) {
    const lower = token.toLowerCase();
    const role = TIMING_FUNCTION.test(token)
      ? 'timing'
      : KEYWORD_ROLES.get(lower);
    if (TIME.test(token)) times.push(token);
    else if (lower === 'infinite' || NUMBER.test(token)) {
      if (count !== undefined) return null;
      count = lower;
    } else if (role !== undefined && !filled.has(role)) filled.add(role);
    else if (name === undefined) name = token;
    else return null;
  }
  if (times.length > 2) return null;
  return [name ?? 'none', times[0] ?? '0s', times[1] ?? '0s', count ?? '1'];
};

/**
 * The longhands one layer of a `transition` shorthand sets: the first time
 * is the duration and the second the delay, and the token that isn't a
 * keyword is the property (`all` when there's none). Null for a layer CSS
 * finds invalid: a second property, or a third time.
 */
const transitionLayer = (layer: string): string[] | null => {
  let property: string | undefined;
  const times: string[] = [];
  for (const token of splitTopLevel(layer, ' ')) {
    const lower = token.toLowerCase();
    if (TIME.test(token)) times.push(token);
    else if (
      KEYWORD_ROLES.get(lower) === 'timing' ||
      TIMING_FUNCTION.test(token) ||
      TRANSITION_BEHAVIORS.has(lower)
    ) {
      continue;
    } else if (property === undefined) property = lower;
    else return null;
  }
  if (times.length > 2) return null;
  return [property ?? 'all', times[0] ?? '0s', times[1] ?? '0s'];
};

/**
 * What an `animation` shorthand's value (or with `transition`, a
 * `transition` one's) sets each of its longhands to, in their order, as
 * comma lists, or null when CSS finds a layer invalid.
 */
export const longhandsOf = (
  value: string,
  transition: boolean,
): string[] | null => {
  const layers = splitTopLevel(value, ',').map(
    transition ? transitionLayer : animationLayer,
  );
  if (layers.some((layer) => layer === null)) return null;
  return (transition ? [0, 1, 2] : [0, 1, 2, 3]).map((i) =>
    layers.map((layer) => layer![i]).join(', '),
  );
};

/** A character a name can hold, which can't come before a `var(`. */
const NAME_CHARACTER = /[\w-]/;

/**
 * A value with each `var(--name, fallback)` in it replaced by what `lookup`
 * gives the variable, as CSS substitutes them: undefined from `lookup` for
 * a variable that isn't set, where the fallback (substituted in turn) stands
 * in, and null for one whose value can't be told, which makes the whole
 * value null, fallback or not. Undefined when a variable that isn't set has
 * no fallback: CSS then takes the property as unset.
 */
export const substituteVariables = (
  value: string,
  lookup: (name: string) => string | null | undefined,
): string | null | undefined => {
  const lower = value.toLowerCase();
  let result = '';
  let at = 0;
  for (let start = lower.indexOf('var(', at); start !== -1;) {
    if (start > 0 && NAME_CHARACTER.test(value[start - 1]!)) {
      start = lower.indexOf('var(', start + 4);
      continue;
    }
    // The closing parenthesis, past those of a function in the fallback.
    // CSS closes what the value leaves open at its end.
    let depth = 1;
    let end = start + 4;
    for (; end < value.length && depth > 0; end++) {
      if (value[end] === '(') depth++;
      else if (value[end] === ')') depth--;
    }
    const inner = value.slice(start + 4, depth ? end : end - 1);
    // A name can't hold a comma, so the first one starts the fallback.
    const comma = inner.indexOf(',');
    let substituted = lookup(
      (comma === -1 ? inner : inner.slice(0, comma)).trim(),
    );
    if (substituted === undefined && comma !== -1) {
      substituted = substituteVariables(inner.slice(comma + 1).trim(), lookup);
    }
    if (substituted === null || substituted === undefined) return substituted;
    // CSS substitutes tokens, not text: `var(--n)ms` with `--n: 200` is a
    // number and then a name, not a time. A space keeps them apart, where
    // the value doesn't already.
    const before = start > 0 && !/[\s,()]/.test(value[start - 1]!) ? ' ' : '';
    const after = end < value.length && !/[\s,)]/.test(value[end]!) ? ' ' : '';
    result += value.slice(at, start) + before + substituted + after;
    at = end;
    start = lower.indexOf('var(', at);
  }
  return result + value.slice(at);
};

/** The name of each variable a value reads, a fallback's too. */
export const VARIABLE_NAME = /var\(\s*(--[^\s,)]+)/gi;

/** The CSS-wide keywords, which neither the build nor the runtime resolves. */
export const CSS_WIDE = /^(?:initial|inherit|unset|revert|revert-layer)$/i;

/**
 * A timing as written, holding a `var()`: a longhand's own value, or with a
 * 1, its shorthand's whole value (see the build plugin's
 * AnimationTimingValue).
 */
export type RawTiming = readonly [raw: string, shorthand?: 1];

/**
 * The page's variables, as the build gives them (see the build plugin's
 * PageVariables): by name, each page rule's value, rank, stylesheet and the
 * classes the page needs (`!` before one it must not have), or null where a
 * rule the runtime can't follow sets it too.
 */
type VariableTable = Readonly<
  Record<
    string,
    | readonly (readonly [
        value: string,
        rank: number,
        sheet: number,
        classes?: readonly string[],
      ])[]
    | null
  >
>;

/**
 * The value of the page rule that wins the cascade for a variable on a page
 * with `has`'s classes: the highest rank, and of those the last in each
 * stylesheet. Undefined where none applies, and null where the winners of
 * two stylesheets differ: the runtime can't tell which stylesheet comes
 * later in Lynx's, as for the rules of the index (see cascadeWinners in
 * the runtime's text-flow.ts).
 */
const winningValue = (
  entries: NonNullable<VariableTable[string]>,
  has: (name: string) => boolean,
): string | null | undefined => {
  let rank = -1;
  const winners = new Map<number, string>();
  for (const [value, entryRank, sheet, required] of entries) {
    if (
      entryRank < rank ||
      !(required ?? []).every((token) =>
        token.startsWith('!') ? !has(token.slice(1)) : has(token),
      )
    ) {
      continue;
    }
    if (entryRank > rank) {
      rank = entryRank;
      winners.clear();
    }
    // In stylesheet order, so a later one replaces it.
    winners.set(sheet, value);
  }
  const values = new Set(winners.values());
  if (values.size > 1) return null;
  const [value] = values;
  return value;
};

/**
 * What each variable resolves to on a page with `has`'s classes, as
 * substituteVariables takes it: its value, undefined where it's unset (no
 * rule that applies sets it, or its value reads a variable that's unset
 * with no fallback), and null where it can't be told: another rule sets it
 * too, the stylesheets disagree, its value is a CSS-wide keyword, which CSS
 * applies to the variable rather than substituting, or it's in a cycle.
 * A cycle counts what a fallback reads even where the fallback isn't used,
 * as CSS does, and CSS would take its variables as unset, but a page that
 * has one is broken, so it's left unknown and the build warns. Each
 * variable is resolved once, so `has` must keep its answers.
 */
export const pageVariableLookup = (
  variables: VariableTable,
  has: (name: string) => boolean,
): ((name: string) => string | null | undefined) => {
  const winners = new Map<string, string | null | undefined>();
  const winnerOf = (name: string): string | null | undefined => {
    if (!winners.has(name)) {
      const entries = variables[name];
      winners.set(name, entries ? winningValue(entries, has) : entries);
    }
    return winners.get(name);
  };
  /**
   * Whether a variable's value reads, through the values of those it
   * reads, the variable again.
   */
  const inCycle = (name: string): boolean => {
    const queue = [name];
    const visited = new Set(queue);
    for (const at of queue) {
      for (const [, next] of (winnerOf(at) ?? '').matchAll(VARIABLE_NAME)) {
        if (next === name) return true;
        if (!visited.has(next!)) queue.push(next!);
        visited.add(next!);
      }
    }
    return false;
  };
  const resolved = new Map<string, string | null | undefined>();
  const lookup = (name: string): string | null | undefined => {
    if (resolved.has(name)) return resolved.get(name);
    const winner = winnerOf(name);
    // A variable outside any cycle reads only others outside one, so this
    // ends.
    const value =
      typeof winner !== 'string'
        ? winner
        : CSS_WIDE.test(winner.trim()) || inCycle(name)
          ? null
          : substituteVariables(winner, lookup);
    resolved.set(name, value);
    return value;
  };
  return lookup;
};

/**
 * The value a timing that holds a `var()` has on the page, for the
 * property at `property` in ANIMATION_TIMING_PROPERTIES, with the variables
 * `lookup` gives (see pageVariableLookup), read as the build reads a value
 * it knows. Null where it can't be told, or where CSS would find it
 * invalid, which leaves the property at its initial value, no animation.
 */
export const timingOnPage = (
  property: number,
  [raw, shorthand]: RawTiming,
  lookup: (name: string) => string | null | undefined,
): string | null => {
  const substituted = substituteVariables(raw, lookup)?.trim();
  if (!substituted || CSS_WIDE.test(substituted)) return null;
  if (!shorthand) {
    // Each longhand's layer is one token, so two (`200 ms`) are invalid.
    const layers = splitTopLevel(substituted, ',');
    return layers.some((layer) => splitTopLevel(layer, ' ').length > 1)
      ? null
      : layers.join(', ');
  }
  const transition = property >= 4;
  return (
    longhandsOf(substituted, transition)?.[property - (transition ? 4 : 0)] ??
    null
  );
};
// #endregion

/**
 * What a shorthand's value sets each of its longhands to (see
 * AnimationTimingValue): null for each when the build can't know the value
 * (a CSS-wide keyword), the whole value for each when it holds a `var()`,
 * and undefined when CSS finds a layer invalid, which drops the whole
 * declaration, so an earlier one stands. A `var()` is valid until it's
 * substituted, so its declaration always stands.
 */
const expandShorthand = (
  transition: boolean,
  longhands: readonly AnimationTimingProperty[],
  value: string,
): Map<AnimationTimingProperty, AnimationTimingValue> | undefined => {
  const values = new Map<AnimationTimingProperty, AnimationTimingValue>();
  const trimmed = value.trim();
  if (CSS_WIDE.test(trimmed) || VARIABLE.test(value)) {
    const each: AnimationTimingValue = CSS_WIDE.test(trimmed)
      ? null
      : [trimmed, 1];
    for (const longhand of longhands) values.set(longhand, each);
    return values;
  }
  const expanded = longhandsOf(value, transition);
  if (!expanded) return undefined;
  longhands.forEach((longhand, i) => {
    values.set(longhand, expanded[i]!);
  });
  return values;
};

/**
 * A longhand's value as the index gives it (see AnimationTimingValue): a
 * comma list with one space after each comma.
 */
const longhandValue = (value: string): AnimationTimingValue =>
  CSS_WIDE.test(value.trim())
    ? null
    : VARIABLE.test(value)
      ? [value.trim()]
      : splitTopLevel(value, ',').join(', ');

/**
 * The values a rule's declarations give the properties Angular reads (see
 * ANIMATION_TIMING_PROPERTIES), by property, each with whether it's
 * `!important`: each shorthand expanded into its longhands, and a later
 * declaration in the rule replacing an earlier one, as in a browser, and an
 * invalid shorthand dropped. A value is null where the build can't know it,
 * and as written where it holds a `var()` (see AnimationTimingValue).
 */
export const animationTimingOf = (
  rule: Rule,
): Map<
  AnimationTimingProperty,
  { value: AnimationTimingValue; important: boolean }
> => {
  const values = new Map<
    AnimationTimingProperty,
    { value: AnimationTimingValue; important: boolean }
  >();
  const set = (
    property: AnimationTimingProperty,
    value: AnimationTimingValue,
    important: boolean,
  ): void => {
    // A normal declaration after an `!important` one doesn't win over it.
    if (values.get(property)?.important && !important) return;
    values.set(property, { value, important });
  };
  rule.each((node) => {
    if (node.type !== 'decl') return;
    const property = node.prop.toLowerCase();
    // PostCSS leaves it undefined on a declaration without `!important`.
    const important = node.important === true;
    if (property === 'animation' || property === 'transition') {
      const expanded =
        property === 'animation'
          ? expandShorthand(false, ANIMATION_LONGHANDS, node.value)
          : expandShorthand(true, TRANSITION_LONGHANDS, node.value);
      for (const [longhand, value] of expanded ?? []) {
        set(longhand, value, important);
      }
    } else if (
      (ANIMATION_TIMING_PROPERTIES as readonly string[]).includes(property)
    ) {
      set(
        property as AnimationTimingProperty,
        longhandValue(node.value),
        important,
      );
    }
  });
  return values;
};
