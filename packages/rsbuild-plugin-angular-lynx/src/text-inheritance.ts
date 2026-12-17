import type { RsbuildPluginAPI } from '@lynx-js/rspeedy';
import type {
  AtRule,
  Container,
  Declaration,
  PluginCreator,
  Rule,
} from 'postcss';
import selectorParser from 'postcss-selector-parser';
import { specificityOf } from './specificity.js';

/**
 * The text properties an element takes from its parent, as on the web: the
 * list Lynx inherits with `enableCSSInheritance` turned on. A copy of
 * `INHERITED_TEXT_PROPERTIES` in the runtime's lynx-element/text-flow.ts,
 * which this package can't import (it runs in Node, the runtime in Lynx),
 * kept the same by a test: each property's bit in the style index (see
 * style-index.ts) is its position here.
 */
export const INHERITED_TEXT_PROPERTIES: readonly string[] = [
  'color',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'letter-spacing',
  'line-height',
  'text-align',
  'text-decoration',
  'text-shadow',
  'direction',
];

const INHERITED = new Set(INHERITED_TEXT_PROPERTIES);

/**
 * The CSS variable an inheritable property is copied to.
 */
export const inheritanceVariable = (property: string): string =>
  `--angular-lynx-${property}`;

const VARIABLES = new Set(INHERITED_TEXT_PROPERTIES.map(inheritanceVariable));

/**
 * Whether a declaration's value reads `variable`: `var(--x)` or
 * `var( --x, 14px)`, not `var(--x-y)`.
 */
const readsVariable = (value: string, variable: string): boolean =>
  new RegExp(`var\\(\\s*${variable}\\s*[,)]`, 'i').test(value);

/**
 * Whether a `font-size` is relative to the parent's size: a length in `em`
 * or a percentage, alone or in a `calc()`, but not `rem`, which is the
 * root's. A copy of `isRelativeFontSize` in the runtime's
 * lynx-element/text-flow.ts, kept the same by a test.
 */
export const isRelativeFontSize = (value: string): boolean =>
  /(?:^|[^\w.-])[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:em|%)(?![\w-])/i.test(value);

/**
 * The class the runtime gives each element that has an HTML text tag or
 * loose text inside it, the only elements whose copies anything reads. A copy
 * of `INHERITANCE_CLASS` in the runtime's lynx-element/text-flow.ts, kept the
 * same by a test.
 */
export const INHERITANCE_CLASS = '_nginherit';

/**
 * The class the runtime gives each Lynx `<text>` with INHERITANCE_CLASS, which
 * the copies of a rule naming `text` are narrowed to instead. A copy of
 * `LYNX_TEXT_INHERITANCE_CLASS` in the runtime's lynx-element/text-flow.ts,
 * kept the same by a test.
 *
 * An HTML text tag (`<p>`) is a `<text>` on Lynx, so `view > text` matches
 * it, but no `text` selector would on the web. The theme's
 * `view > text { color: var(--foreground) }` copied to `--foreground` on a
 * `<p>` hid the color of the view around it from the inline tags in the `<p>`
 * (issue #610). The runtime gives the class to Lynx `<text>`s alone, and one
 * class in place of the other keeps each copy's specificity what it was.
 */
export const LYNX_TEXT_INHERITANCE_CLASS = '_nginherit-text';

/**
 * The class the runtime gives each HTML text tag and anonymous `<text>` that
 * inherits its `font-family`, whose rule in the build's HTML text tag
 * stylesheet reads `--angular-lynx-font-family` (styles/html-text-tags.css).
 * A copy of `FONT_FAMILY_CLASS` in the runtime's lynx-element/text-flow.ts,
 * kept the same by a test.
 */
export const FONT_FAMILY_CLASS = '_ngfont';

/**
 * The class the runtime gives an HTML text tag whose own rules set a text
 * property that a rule naming `text`, which matches it on Lynx, sets too,
 * where that rule can win over them (see OUTRANKING_SPECIFICITY). Each such
 * rule is followed by one narrowed to the class, which gives the tag its own
 * value back (see restoreOwnTextStyles). A copy of `OWN_TEXT_STYLE_CLASS` in
 * the runtime's lynx-element/text-flow.ts, kept the same by a test.
 */
export const OWN_TEXT_STYLE_CLASS = '_ngown';

/**
 * The variable that holds an HTML text tag's own `font-size`, as its own
 * rules write it, for the overrides narrowed to OWN_TEXT_STYLE_CLASS (see
 * restoreOwnTextStyles). `--angular-lynx-font-size` can't: it holds the size
 * the tags inside take, which for a relative size is `1em` (issue #701), and
 * a `<small>`'s rule has no copy at all (issue #1441).
 */
export const OWN_FONT_SIZE_VARIABLE = '--angular-lynx-own-font-size';

/**
 * The class the runtime gives an HTML text tag with OWN_TEXT_STYLE_CLASS
 * that sets `--angular-lynx-font-size` in its own inline style and divides
 * it, as a `<small>`, `<sub>` or `<sup>`, or a tag inside one, does. Each
 * override that restores a size is followed by one narrowed to this class
 * that divides the variable (see restoreOwnTextStyles). A copy of
 * `OWN_SIZE_VARIABLE_CLASS` in the runtime's lynx-element/text-flow.ts, kept
 * the same by a test.
 */
export const OWN_SIZE_VARIABLE_CLASS = '_ngown-var';

/**
 * The number the runtime sets inline on a tag with OWN_SIZE_VARIABLE_CLASS:
 * 1.2 for each level of `<small>`, `<sub>` or `<sup>` that divides its size
 * variable, as the build's `_ngsmaller-*` classes and the tags' own rule
 * divide it. A copy of `OWN_SIZE_DIVISOR_VARIABLE` in the runtime's
 * lynx-element/text-flow.ts, kept the same by a test.
 */
export const OWN_SIZE_DIVISOR_VARIABLE = '--angular-lynx-own-size-divisor';

/**
 * The specificity (as specificityOf packs it) from which a rule naming
 * `text` can win over an HTML text tag's own rules: one class. Their
 * selectors have a class at least, as the build turns type selectors into
 * the runtime's tag classes (`p` into `._ngtag-p`), so one with types alone,
 * such as the theme's `view > text`, loses to them anyway. The style index
 * marks the same rules (OUTRANKING_TEXT_FLAG in style-index.ts), so the
 * runtime gives the class only where one of them applies.
 */
export const OUTRANKING_SPECIFICITY = 1000;

/**
 * Whether a compound selector names the Lynx `<text>` element.
 */
const namesText = (compound: selectorParser.Node[]): boolean =>
  compound.some(
    (node) => node.type === 'tag' && node.value.toLowerCase() === 'text',
  );

/**
 * Adds a class to a selector's subject: in place of `*`, or after the tag,
 * classes and id, ahead of the pseudo-classes, so it's a class of the same
 * element (`.a:active` becomes `.a._nginherit:active`).
 */
const addSubjectClass = (
  selector: selectorParser.Selector,
  compound: selectorParser.Node[],
  value: string,
): void => {
  const scope = selectorParser.className({ value });
  // `*` alone: `svg|*` never reaches Lynx's CSS as an element.
  const universal = compound.find(
    (node) => node.type === 'universal' && node.toString().trim() === '*',
  );
  if (universal) {
    universal.replaceWith(scope);
    return;
  }
  const firstPseudo = compound.find((node) => node.type === 'pseudo');
  if (firstPseudo) selector.insertBefore(firstPseudo, scope);
  else selector.append(scope);
};

/**
 * A selector's subject, its last compound, or null for one that styles a
 * pseudo-element (`::placeholder`), which nothing is inside to read a copy
 * and which has no font of its own.
 */
const subjectOf = (
  selector: selectorParser.Selector,
): selectorParser.Node[] | null => {
  const nodes = selector.nodes;
  let start = nodes.length;
  while (start > 0 && nodes[start - 1]!.type !== 'combinator') start--;
  const compound = nodes.slice(start);
  return compound.some(
    (node) => node.type === 'pseudo' && node.value.startsWith('::'),
  )
    ? null
    : compound;
};

/**
 * Narrows each selector in a list to the elements with INHERITANCE_CLASS:
 * `.a:active` becomes `.a._nginherit:active`, `*` becomes `._nginherit`, and
 * one naming `text` to LYNX_TEXT_INHERITANCE_CLASS (`view > text` becomes
 * `view > text._nginherit-text`). A
 * selector that styles a pseudo-element (`::placeholder`) goes, since nothing
 * is inside one to read the copies. `:root` is narrowed too, though it's one
 * element, so its copies stay one class below the others', as they were:
 * Lynx matches `._nginherit:root` on the page, and Lynx for Web moves the
 * `:root` it turns into `[part="page"]` to the front.
 */
const narrower = selectorParser((selectors) => {
  selectors.each((selector) => {
    const compound = subjectOf(selector);
    if (!compound) {
      selector.remove();
      return;
    }
    // A `text` tag names the Lynx element: an HTML text tag's selector names
    // the tag (`p`), or its class once type selectors are rewritten.
    addSubjectClass(
      selector,
      compound,
      namesText(compound) ? LYNX_TEXT_INHERITANCE_CLASS : INHERITANCE_CLASS,
    );
  });
});

/**
 * Keeps the selectors in a list whose subject names `text`, narrowed to the
 * elements with FONT_FAMILY_CLASS: `.card text` becomes `.card text._ngfont`,
 * and `.a` goes. See fontFamilyRestorer.
 */
const fontNarrower = selectorParser((selectors) => {
  selectors.each((selector) => {
    const compound = subjectOf(selector);
    if (!compound || !namesText(compound)) {
      selector.remove();
      return;
    }
    addSubjectClass(selector, compound, FONT_FAMILY_CLASS);
  });
});

/**
 * Keeps the selectors in a list whose subject names `text` and that can win
 * over an HTML text tag's own rules (see OUTRANKING_SPECIFICITY), narrowed
 * to the elements with OWN_TEXT_STYLE_CLASS: `.card text` becomes
 * `.card text._ngown`, and `view > text` and `.a` go. See
 * restoreOwnTextStyles.
 */
const ownNarrowerFor = (className: string) =>
  selectorParser((selectors) => {
    selectors.each((selector) => {
      const compound = subjectOf(selector);
      if (
        !compound ||
        !namesText(compound) ||
        specificityOf(selector) < OUTRANKING_SPECIFICITY
      ) {
        selector.remove();
        return;
      }
      addSubjectClass(selector, compound, className);
    });
  });

const ownNarrower = ownNarrowerFor(OWN_TEXT_STYLE_CLASS);

/**
 * The same as ownNarrower, narrowed to OWN_SIZE_VARIABLE_CLASS instead:
 * `.card text` becomes `.card text._ngown-var`. See restoreOwnTextStyles.
 */
const ownVariableNarrower = ownNarrowerFor(OWN_SIZE_VARIABLE_CLASS);

/**
 * Keeps the selectors in a list whose subject could be an HTML text tag on
 * the web, narrowed to the elements with OWN_TEXT_STYLE_CLASS: `.big`
 * becomes `.big._ngown`, and `.card text` goes, as do `page` and `:root`,
 * the page, which is never one. See restoreOwnFontSize.
 */
const ownSizeNarrower = selectorParser((selectors) => {
  selectors.each((selector) => {
    const compound = subjectOf(selector);
    if (
      !compound ||
      namesText(compound) ||
      compound.some(
        (node) =>
          (node.type === 'tag' && node.value.toLowerCase() === 'page') ||
          (node.type === 'pseudo' && node.value.toLowerCase() === ':root'),
      )
    ) {
      selector.remove();
      return;
    }
    addSubjectClass(selector, compound, OWN_TEXT_STYLE_CLASS);
  });
});

/**
 * The selector list of a rule's copies (see textInheritanceForLynx), or ''
 * if none of its selectors needs them. One PostCSS can't parse is kept as it
 * is: its copies cost what they did, but stay correct.
 */
export const scopedSelector = (selector: string): string => {
  try {
    return narrower.processSync(selector).trim();
  } catch {
    return selector;
  }
};

/**
 * The selector list of a `text` rule's family override (see
 * textInheritanceForLynx), or '' if none of its selectors names `text`. One
 * PostCSS can't parse gets none, as before the override.
 */
export const fontFamilySelector = (selector: string): string => {
  try {
    return fontNarrower.processSync(selector).trim();
  } catch {
    return '';
  }
};

/**
 * The selector list of a `text` rule's override of an HTML text tag's own
 * text styles (see restoreOwnTextStyles), or '' if none of its selectors
 * names `text` with more than types. One PostCSS can't parse gets none.
 */
export const ownTextStyleSelector = (selector: string): string => {
  try {
    return ownNarrower.processSync(selector).trim();
  } catch {
    return '';
  }
};

/**
 * The selector list of a `text` rule's override of the size of an HTML text
 * tag that divides the size variable it sets itself (see
 * restoreOwnTextStyles), or '' where ownTextStyleSelector is.
 */
export const ownSizeVariableSelector = (selector: string): string => {
  try {
    return ownVariableNarrower.processSync(selector).trim();
  } catch {
    return '';
  }
};

/**
 * The selector list of a rule's copy of its `font-size` for the HTML text
 * tags with OWN_TEXT_STYLE_CLASS (see restoreOwnFontSize), or '' if every
 * one of its selectors names `text`. One PostCSS can't parse gets none.
 */
export const ownFontSizeSelector = (selector: string): string => {
  try {
    return ownSizeNarrower.processSync(selector).trim();
  } catch {
    return '';
  }
};

/** The family FONT_FAMILY_CLASS's rule gives an element. */
const INHERITED_FONT_FAMILY = `var(${inheritanceVariable('font-family')})`;

/**
 * Whether `container` is inside an at-rule whose rules aren't selectors.
 */
const inNonSelectorAtRule = (container: Container): boolean => {
  for (
    let parent = container.parent;
    parent && parent.type !== 'root';
    parent = parent.parent
  ) {
    if (
      parent.type === 'atrule' &&
      /keyframes$|^font-face$|^page$|^property$/i.test((parent as AtRule).name)
    ) {
      return true;
    }
  }
  return false;
};

/**
 * Follows a rule naming `text` that sets a `font-family` with one that gives
 * the elements with FONT_FAMILY_CLASS the family around them back:
 * `.card text { font-family: Arial }` is followed by
 * `.card text._ngfont { font-family: var(--angular-lynx-font-family) }`.
 *
 * An HTML text tag (`<p>`) is a `<text>` on Lynx, so `.card text` matches
 * it, though on the web no `text` selector matches a `<p>`, which takes the
 * family of the text around it. The runtime gives each such tag every other
 * inherited value inline, which wins over any rule, but the family by
 * FONT_FAMILY_CLASS, since Lynx reads an inline `font-family: var(...)` as a
 * font's name (issue #1399). A class loses to a rule more specific than it,
 * and Lynx has no `!important`, so `.card text` drew a `<p>` inside `.card`
 * in Arial (issue #1403). The override is the rule's own selector and the
 * class, so it's more specific than the rule and comes after it, and wins
 * over it on Lynx and on the web alike. It reads only the variable, which
 * holds the family of the nearest ancestor that sets one: the rule's own
 * copy is narrowed to the Lynx `<text>`s with LYNX_TEXT_INHERITANCE_CLASS,
 * which an HTML text tag never has.
 *
 * The runtime gives the class only to the HTML text tags and to the
 * anonymous `<text>` it draws loose text in, which is no element on the web
 * either, and not to one whose own rules or inline style set a family. So
 * the rule still styles the Lynx `<text>`s an app writes. The runtime leaves
 * `<text>` and the class out of the tokens it matches an HTML text tag's own
 * rules by (LynxElement.#ruleTokens), so the override's place in the style
 * index changes nothing it reads.
 */
const restoreFontFamily = (
  rule: Rule,
  family: Declaration,
  narrowed: WeakSet<Rule>,
): void => {
  // A rule whose family is the variable alone is the override already. One
  // that only reads it, in a list (`Arial, var(--angular-lynx-font-family)`)
  // or with a fallback, still names a family of its own, and gets one.
  if (family.value.trim().toLowerCase() === INHERITED_FONT_FAMILY) return;
  const selector = fontFamilySelector(rule.selector);
  if (!selector) return;
  const override = rule.clone({ selector, nodes: [] });
  override.append(
    family.clone({ prop: 'font-family', value: INHERITED_FONT_FAMILY }),
  );
  narrowed.add(override);
  rule.after(override);
};

/**
 * Follows a rule naming `text` that sets inheritable text properties with
 * one that gives the elements with OWN_TEXT_STYLE_CLASS each of them from
 * its variable: `.card text { color: blue }` is followed by
 * `.card text._ngown { color: var(--angular-lynx-color) }`. `declarations`
 * holds the declaration that wins in the rule for each property.
 *
 * An HTML text tag (`<p>`) is a `<text>` on Lynx, so `.card text` matches
 * it, though on the web no `text` selector matches a `<p>`. For a property
 * the tag inherits, the runtime writes the inherited value inline, which
 * wins over any rule (or gives it FONT_FAMILY_CLASS, see
 * restoreFontFamily). For one its own rules set, it writes nothing, and the
 * more specific rule wins: `.card text` (a class and a type) over `.red`
 * (a class), so `<p class="red">` in `.card` drew in the text rule's color
 * (issue #1429). Lynx has no `!important`, and a class can't make the
 * tag's rule more specific than every `text` rule, as `.red` styles
 * elements of every kind.
 *
 * So the runtime gives the class to an HTML text tag whose own rules set a
 * property that such a rule applying to it sets too (see
 * OUTRANKING_TEXT_FLAG in style-index.ts), with INHERITANCE_CLASS, which
 * gives the tag the copies of its own rules: the variable holds the tag's
 * own value, as the copies win over each other as the declarations do
 * (see textInheritanceForLynx). The override is the rule's own selector
 * and the class, so it's more specific than the rule and comes after it,
 * and wins over it on Lynx and on the web alike. For a property the rule
 * sets but the tag's own rules don't, the variable holds the value from
 * above, which the tag inherits anyway. The copies of the rule itself are
 * narrowed to LYNX_TEXT_INHERITANCE_CLASS, which an HTML text tag never
 * has, so none of them is in the variable.
 *
 * `font-size` reads OWN_FONT_SIZE_VARIABLE instead, which the tag's own
 * rules set as they write it (see restoreOwnFontSize): the size variable
 * holds `1em` for a relative size, the size of the tag's parent, and
 * nothing of a `<small>`'s, whose rule reads it, so `.big { font-size: 2em
 * }` and a `<small>` both drew at the size around them (issue #1441).
 *
 * A tag that sets `--angular-lynx-font-size` in its own inline style and
 * divides it, as a `<small>` does, or a tag inside one by the runtime's
 * `_ngsmaller-*` class, draws at that variable divided by 1.2 for each
 * level. The override can't read that size from a custom property: Lynx
 * resolves no `var()` inside a `calc()` there. So a size's override is
 * followed by one narrowed to OWN_SIZE_VARIABLE_CLASS that divides the
 * variable in `font-size` itself, by OWN_SIZE_DIVISOR_VARIABLE, a number the
 * runtime sets inline on such a tag: `.card text._ngown-var { font-size:
 * calc(var(--angular-lynx-font-size, 14px) /
 * var(--angular-lynx-own-size-divisor)) }`. It's as specific as the override
 * and comes after it, so it wins on a tag with both classes. Without it,
 * `.card text { font-size: 12px }` drew a `<b style="--angular-lynx-font-size:
 * 30px">` in a `<small>` at 12px, or at 30px with `_ngown` for its color,
 * where it draws at 25px outside `.card` (issue #1496).
 *
 * A rule naming `text` with types alone, such as the theme's `view > text`,
 * loses to the tag's own rules anyway (see OUTRANKING_SPECIFICITY), and has
 * no override.
 */
/** The variable a `font-size` is copied to for the tags inside. */
const SIZE_VARIABLE = inheritanceVariable('font-size');

/**
 * The size OWN_SIZE_VARIABLE_CLASS's override gives a tag: its own size
 * variable, divided once for each level of `<small>`s, as the build's
 * `_ngsmaller-*` classes divide it (styles/html-text-tags.css).
 */
const DIVIDED_OWN_SIZE = `calc(var(${SIZE_VARIABLE}, 14px) / var(${OWN_SIZE_DIVISOR_VARIABLE}))`;

const restoreOwnTextStyles = (
  rule: Rule,
  declarations: ReadonlyMap<string, Declaration>,
  narrowed: WeakSet<Rule>,
): void => {
  const restored: Declaration[] = [];
  for (const [property, declaration] of declarations) {
    const value = `var(${
      property === 'font-size'
        ? OWN_FONT_SIZE_VARIABLE
        : inheritanceVariable(property)
    })`;
    // One that is the variable alone gives what the override would. Any
    // other value is overridden, even one that reads the variable (`Arial,
    // var(--angular-lynx-font-family)`): on the web, the rule doesn't style
    // the tag at all.
    if (declaration.value.trim().toLowerCase() === value) continue;
    restored.push(declaration.clone({ prop: property, value }));
  }
  if (!restored.length) return;
  const selector = ownTextStyleSelector(rule.selector);
  if (!selector) return;
  const override = rule.clone({ selector, nodes: [] });
  override.append(restored);
  narrowed.add(override);
  rule.after(override);
  const size = restored.find((declaration) => declaration.prop === 'font-size');
  if (!size) return;
  const divided = rule.clone({
    selector: ownSizeVariableSelector(rule.selector),
    nodes: [],
  });
  divided.append(size.clone({ value: DIVIDED_OWN_SIZE }));
  narrowed.add(divided);
  override.after(divided);
};

/**
 * Follows a rule that sets a `font-size` with one that copies it, as
 * written, to OWN_FONT_SIZE_VARIABLE for the HTML text tags with
 * OWN_TEXT_STYLE_CLASS: `.big { font-size: 2em }` is followed by
 * `.big._ngown { --angular-lynx-own-font-size: 2em }`, which the overrides
 * of the rules naming `text` read (see restoreOwnTextStyles).
 *
 * The size the tags inside take can't serve: its copy of `2em` is `1em`
 * (see textInheritanceForLynx), so `.card text._ngown { font-size:
 * var(--angular-lynx-font-size) }` drew `<p class="big">` in `.card` at the
 * size around it, where the web draws twice that (issue #1441). Only the
 * tag reads its own copy, through its override: a tag inside that has the
 * class too gets the variable back from the build's `._ngown` rule (see
 * styles/html-text-tags.css), or a rule of its own here. With the build's
 * `font-size` inheritance, `2em` from a `var()` is twice the size of the
 * tag's parent, as on the web (issue #701).
 *
 * Every size gets the copy, not only a relative one, so the copies win over
 * each other as the declarations do: `.big` and a later `.fixed { font-size:
 * 12px }` draw a `<p class="big fixed">` at 12px. A rule whose selector
 * names `text` gets none, as it isn't one of an HTML text tag's own on the
 * web, nor does a value that reads the size variable, which would be the
 * size from above rather than the one it makes. The build's rule for
 * `<small>`, `<sub>` and `<sup>` has its own copy instead, in
 * styles/html-text-tags.css.
 */
const restoreOwnFontSize = (
  rule: Rule,
  size: Declaration,
  narrowed: WeakSet<Rule>,
): void => {
  if (
    readsVariable(size.value, SIZE_VARIABLE) ||
    readsVariable(size.value, OWN_FONT_SIZE_VARIABLE)
  ) {
    return;
  }
  const selector = ownFontSizeSelector(rule.selector);
  if (!selector) return;
  const copy = size.clone({ prop: OWN_FONT_SIZE_VARIABLE, important: false });
  delete copy.raws.important;
  const own = rule.clone({ selector, nodes: [] });
  own.append(copy);
  narrowed.add(own);
  rule.after(own);
};

/**
 * A PostCSS plugin that copies each inheritable text declaration to a CSS
 * variable of its own, for the elements with INHERITANCE_CLASS:
 * `.title { color: red }` is followed by
 * `.title._nginherit { --angular-lynx-color: red }`.
 *
 * Lynx inherits no text style: a `<text>` doesn't take its parent's `color`
 * or `font-size`. It does pass CSS variables down, and keeps them up to date
 * when a class changes. So the elements that stand for HTML's text, the HTML
 * text tags (`<p>`, `<span>`…) and the anonymous `<text>` the runtime draws
 * loose text in, read the variables for the properties their own rules don't
 * set (see the runtime's lynx-element/text-flow.ts), and take the nearest
 * ancestor's value, as on the web. Elements written as Lynx elements don't
 * read them, so they look as they always have.
 *
 * Only an element with one of those inside it needs the copies, and the
 * runtime gives each such element INHERITANCE_CLASS, so the copies go in a
 * rule of their own narrowed to it. In the rule itself, they cost every
 * element it styled: an element that sets custom properties of its own has
 * its whole set (the theme's colors included) copied, parsed and resolved
 * when the tree is flushed, where one that sets none shares its parent's.
 * For a screen of 5,000 `<text class="text">` that was 61 ms on an iPhone 14
 * Pro, though no `<text>` there has anything inside to read them.
 *
 * The copies' rule follows the rule it copies, and every selector gains the
 * same class, so the copies win over each other as the declarations do.
 *
 * It runs at `OnceExit`, after Tailwind 4's lowering, which converts the
 * values Lynx can't read (`oklch()` colors, nesting), so the variables get
 * values Lynx can read. A rule that sets the variable itself keeps its own,
 * and the copies' rule sets it too: only there does it win over an earlier
 * rule's copy, which the class makes more specific than the rule itself, as
 * it did by coming later. It stays in the rule for a declaration there that
 * reads it, on an element without the class.
 */
export const textInheritanceForLynx: PluginCreator<void> = () => ({
  postcssPlugin: 'angular-lynx-text-inheritance',
  OnceExit(root) {
    // The walk reaches the copies' rules too, which are left as they are.
    const narrowed = new WeakSet<Rule>();
    root.walkRules((rule) => {
      if (narrowed.has(rule) || inNonSelectorAtRule(rule)) return;
      const own = new Set<string>();
      rule.each((node) => {
        if (node.type === 'decl' && node.prop.startsWith('--')) {
          own.add(node.prop);
        }
      });
      const copies: Declaration[] = [];
      // The variables the rule sets itself.
      const explicit: Declaration[] = [];
      // The inheritable text properties it sets, each with the declaration
      // that wins in the rule, the last `!important` one or else the last,
      // so an override is as important as the value it has to win over in
      // the web preview.
      const winners = new Map<string, Declaration>();
      rule.each((node) => {
        if (node.type !== 'decl') return;
        const name = node.prop.toLowerCase();
        if (
          INHERITED.has(name) &&
          (!winners.get(name)?.important || node.important)
        ) {
          winners.set(name, node);
        }
        if (VARIABLES.has(node.prop)) {
          explicit.push(node);
          return;
        }
        const property = node.prop.toLowerCase();
        if (!INHERITED.has(property)) return;
        const variable = inheritanceVariable(property);
        if (own.has(variable)) return;
        // A value that reads the variable itself, such as `<small>`'s
        // `font-size: calc(var(--angular-lynx-font-size, 14px) / 1.2)`,
        // would make a copy that refers to itself, which is invalid, and the
        // text inside would lose the value from above too. Without the copy,
        // it keeps that one.
        if (readsVariable(node.value, variable)) return;
        own.add(variable);
        // A custom property keeps its value as written, so a copy of `2em`
        // made each HTML text tag that reads it twice the size of its parent,
        // which is already twice the size around it (issue #701). `1em` is the
        // size of the reading tag's parent, the size it would inherit. A
        // copy can't hold the size `2em` makes instead: it would read the
        // variable from above, which here is its own, a cycle. The runtime
        // copies inline styles the same way (its relativeSizeCopy).
        const copy = node.clone({
          prop: variable,
          important: false,
          ...(property === 'font-size' && isRelativeFontSize(node.value)
            ? { value: '1em' }
            : {}),
        });
        delete copy.raws.important;
        copies.push(copy);
      });
      // The overrides go after the copies' rule, so they're added first.
      const size = winners.get('font-size');
      if (size) restoreOwnFontSize(rule, size, narrowed);
      if (winners.size) restoreOwnTextStyles(rule, winners, narrowed);
      const family = winners.get('font-family');
      if (family) restoreFontFamily(rule, family, narrowed);
      if (copies.length === 0 && explicit.length === 0) return;
      const selector = scopedSelector(rule.selector);
      if (!selector) return;
      const copiesRule = rule.clone({ selector, nodes: [] });
      copiesRule.append(copies);
      copiesRule.append(explicit.map((declaration) => declaration.clone()));
      narrowed.add(copiesRule);
      rule.after(copiesRule);
    });
  },
});
textInheritanceForLynx.postcss = true;

/**
 * Adds `textInheritanceForLynx` to every environment's PostCSS plugins. Call
 * it after applyTailwind, so it runs after Tailwind 4's lowering at OnceExit.
 */
export const applyTextInheritance = (api: RsbuildPluginAPI): void => {
  api.modifyRsbuildConfig((config, { mergeRsbuildConfig }) =>
    mergeRsbuildConfig(config, {
      tools: {
        postcss: (_options, { addPlugins }) => {
          addPlugins(textInheritanceForLynx());
        },
      },
    }),
  );
};
