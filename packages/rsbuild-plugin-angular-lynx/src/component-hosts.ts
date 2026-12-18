// cspell:words ɵɵdefineComponent ɵɵelement ɵɵelementStart ɵɵdomElement ɵɵdomElementStart Таблица
import * as ts from 'typescript';
import {
  block,
  callsOf,
  ELEMENT,
  ELEMENT_START,
  literalSelectors,
  numberOf,
  property,
  type Selector,
  stringOf,
  templateFunctions,
} from './static-blocks.js';

/**
 * Which elements of a template are a component's host, as Angular decides it
 * at run time: an element is a component's host when one of the component's
 * selectors matches the element's tag, its attributes (bound ones too) and
 * its classes. lynx-diagnostics.ts doesn't report a host's tag, which the
 * component means to be drawn as a view.
 */

/**
 * An element's attributes as Angular's compiler writes them in the
 * component's consts (its `TAttributes`): name and value pairs, then
 * {@link AttributeMarker}s, each followed by what it marks. A `ProjectAs`
 * selector, an array, is kept as null: matching only skips it.
 */
export type Attributes = ReadonlyArray<string | number | null>;

/** `@angular/core`'s `AttributeMarker`. */
const AttributeMarker = {
  NamespaceURI: 0,
  Classes: 1,
  Styles: 2,
  Bindings: 3,
  Template: 4,
  I18n: 6,
} as const;

/** `@angular/core`'s `SelectorFlags`, the numbers in a compiled selector. */
const SelectorFlags = {
  NOT: 1,
  ATTRIBUTE: 2,
  ELEMENT: 4,
  CLASS: 8,
} as const;

/**
 * A component definition's selectors, as the compiler writes them:
 * `ɵɵdefineComponent({ type: Card, selectors: [["card"], ["", "card", ""]]`.
 * Matched as text, so a file is parsed only when one of its elements needs
 * matching (see tagsWithoutComponent). The class's name is any JavaScript
 * identifier, which Angular keeps as it is (`type: Таблица`).
 */
const COMPONENT_SELECTORS =
  /ɵɵdefineComponent\(\{\s*type:\s*[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*,\s*selectors:\s*(\[(?:\s*\[[^\]]*\]\s*,?)*\])/gu;

/**
 * The selectors of the components a compiled module defines (`["table",
 * "appTable", ""]` for `table[appTable]`). A directive's aren't among them: a
 * directive on an element leaves it the element it is.
 *
 * @param code - The module as Angular compiled it.
 * @returns Every selector of every component, one list.
 */
export const componentSelectorsOf = (code: string): Selector[] =>
  [...code.matchAll(COMPONENT_SELECTORS)].flatMap(([, list]) => {
    const statement = ts.createSourceFile(
      'selectors.js',
      list!,
      ts.ScriptTarget.Latest,
    ).statements[0];
    return (
      (statement &&
        ts.isExpressionStatement(statement) &&
        literalSelectors(statement.expression)) ||
      []
    );
  });

/**
 * Whether a selector could match an element with this tag, whatever its
 * attributes: it names the tag, or no tag (`[appTable]`). Cheap, so the scan
 * matches elements properly only for the tags it might.
 *
 * @param selector - A compiled selector.
 * @param tag - The element's tag, as the template wrote it.
 * @returns Whether some element with the tag could match.
 */
export const couldSelectTag = (selector: Selector, tag: string): boolean =>
  selector[0] === tag || (selector[0] === '' && selector.length > 1);

const isPositive = (mode: number): boolean => (mode & SelectorFlags.NOT) === 0;

/**
 * The index after the attributes with values: Angular gives a bound or i18n
 * attribute, or an inline template's, no value to compare.
 */
const nameOnlyStart = (attributes: Attributes): number => {
  const at = attributes.findIndex(
    (item) =>
      item === AttributeMarker.Bindings ||
      item === AttributeMarker.Template ||
      item === AttributeMarker.I18n,
  );
  return at === -1 ? attributes.length : at;
};

/**
 * Where an attribute's name is among an element's attributes, or -1: a
 * static attribute's or a bound one's, never a class's or a style's. Angular's
 * findAttrIndexInNode, for an element (not an inline template), outside
 * content projection.
 */
const attributeIndex = (attributes: Attributes, name: string): number => {
  let names = false;
  let i = 0;
  while (i < attributes.length) {
    const item = attributes[i];
    if (item === name) return i;
    if (item === AttributeMarker.Bindings || item === AttributeMarker.I18n) {
      // Names alone from here.
      names = true;
    } else if (
      item === AttributeMarker.Classes ||
      item === AttributeMarker.Styles
    ) {
      // Skip the class names, or the style names and values.
      i++;
      while (typeof attributes[i] === 'string') i++;
      continue;
    } else if (item === AttributeMarker.Template) {
      // An element's own template attributes are its inline template's.
      break;
    } else if (item === AttributeMarker.NamespaceURI) {
      // The marker, the namespace, the name and the value.
      i += 4;
      continue;
    }
    i += names ? 1 : 2;
  }
  return -1;
};

/**
 * Whether an element has a class, in any case: the selector's is lower case.
 * Angular's isCssClassMatching, for an element outside content projection.
 */
const hasClass = (attributes: Attributes, name: string): boolean => {
  const at = attributes.indexOf(AttributeMarker.Classes);
  if (at === -1) return false;
  for (let i = at + 1; typeof attributes[i] === 'string'; i++) {
    if ((attributes[i] as string).toLowerCase() === name) return true;
  }
  return false;
};

/**
 * Whether a compiled selector matches an element, as Angular's
 * isNodeMatchingSelector (`render3/node_selector_matcher.ts`) decides it for
 * an element node outside content projection: its tag by case, its
 * attributes (a value in lower case), its classes in any case, and each
 * `:not()`.
 *
 * @param selector - A compiled selector (`["table", "appTable", ""]`).
 * @param tag - The element's tag, as the template wrote it.
 * @param attributes - The element's consts entry, empty for none.
 * @returns Whether Angular would match the element to the selector.
 */
export const matchesSelector = (
  selector: Selector,
  tag: string,
  attributes: Attributes,
): boolean => {
  let mode: number = SelectorFlags.ELEMENT;
  const nameOnly = nameOnlyStart(attributes);
  // Set when a :not()'s part fails, which makes the whole :not() pass: the
  // rest of its parts are skipped.
  let skip = false;
  for (let i = 0; i < selector.length; i++) {
    const current = selector[i]!;
    if (typeof current === 'number') {
      // A positive part after a :not() is only ever its own start.
      if (!skip && !isPositive(mode) && !isPositive(current)) return false;
      if (skip && isPositive(current)) continue;
      skip = false;
      mode = current | (mode & SelectorFlags.NOT);
      continue;
    }
    if (skip) continue;
    let matched: boolean;
    if (mode & SelectorFlags.ELEMENT) {
      mode = SelectorFlags.ATTRIBUTE | (mode & SelectorFlags.NOT);
      // An empty tag matches any, but a selector of nothing else, none.
      matched = current === '' ? selector.length > 1 : current === tag;
    } else if (mode & SelectorFlags.CLASS) {
      matched = hasClass(attributes, current);
    } else {
      const value = selector[++i];
      const at = attributeIndex(attributes, current);
      matched =
        at !== -1 &&
        (value === '' ||
          (at < nameOnly &&
            String(attributes[at + 1]).toLowerCase() === value));
    }
    if (!matched) {
      if (isPositive(mode)) return false;
      skip = true;
    }
  }
  return isPositive(mode) || skip;
};

/**
 * A consts entry's items, or null when one isn't a literal.
 */
const attributesOf = (entry: ts.Expression | undefined): Attributes | null => {
  if (!entry || !ts.isArrayLiteralExpression(entry)) return null;
  const attributes: Array<string | number | null> = [];
  for (const item of entry.elements) {
    const value = stringOf(item) ?? numberOf(item);
    if (value !== null) attributes.push(value);
    // A ProjectAs selector.
    else if (ts.isArrayLiteralExpression(item)) attributes.push(null);
    else return null;
  }
  return attributes;
};

/**
 * A component's consts entries: its `consts` array, or the array its
 * function returns (an i18n template's, which declares its messages first).
 * Null when they can't be read.
 */
const constEntriesOf = (
  consts: ts.Expression | undefined,
): readonly ts.Expression[] | null => {
  if (!consts) return [];
  if (ts.isArrayLiteralExpression(consts)) return consts.elements;
  if (
    (ts.isArrowFunction(consts) || ts.isFunctionExpression(consts)) &&
    ts.isBlock(consts.body)
  ) {
    const statements = consts.body.statements;
    const returned = statements[statements.length - 1];
    if (
      returned &&
      ts.isReturnStatement(returned) &&
      returned.expression &&
      ts.isArrayLiteralExpression(returned.expression)
    ) {
      return returned.expression.elements;
    }
  }
  return null;
};

/**
 * An element's attributes, from its instruction's consts index (empty
 * without one, or with `null` before a local reference's), or null when they
 * can't be read.
 */
const elementAttributes = (
  index: ts.Expression | undefined,
  entries: readonly ts.Expression[] | null,
): Attributes | null => {
  if (!index || index.kind === ts.SyntaxKind.NullKeyword) return [];
  const at = numberOf(index);
  return at === null || !entries ? null : attributesOf(entries[at]);
};

/**
 * The tags of the elements in a module's component templates that no
 * component's selector matches, from each element's tag and its attributes
 * and classes in the component's consts.
 *
 * It errs towards matching: an element whose attributes it can't read (its
 * consts aren't literal) is left out when some selector could select its
 * tag, and so is an element it doesn't find in a component's template, as
 * the caller checks only the tags it found. So the worst a valid template
 * gets is a missed warning, never an error that fails its build.
 *
 * @param code - The module as Angular compiled it.
 * @param fileName - The module's path, for the parser.
 * @param selectors - Every component's selectors (componentSelectorsOf).
 * @returns The tags of the elements no component's selector matches.
 */
export const tagsWithoutComponent = (
  code: string,
  fileName: string,
  selectors: readonly Selector[],
): Set<string> => {
  const sourceFile = ts.createSourceFile(
    fileName,
    code,
    ts.ScriptTarget.Latest,
    true,
  );
  const functions = new Map<string, ts.FunctionDeclaration>();
  for (const statement of sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      functions.set(statement.name.text, statement);
    }
  }
  const tags = new Set<string>();

  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'ɵɵdefineComponent' &&
      node.arguments[0] &&
      ts.isObjectLiteralExpression(node.arguments[0])
    ) {
      const definition = node.arguments[0];
      const template = property(definition, 'template');
      if (!template || !ts.isFunctionExpression(template)) return;
      const entries = constEntriesOf(property(definition, 'consts'));
      // The component's template and its embedded views share its consts.
      for (const fn of templateFunctions(template, functions, sourceFile)) {
        for (const statement of block(fn, 1)?.statements ?? []) {
          for (const { name, args } of callsOf(statement) ?? []) {
            if (!ELEMENT_START.has(name) && !ELEMENT.has(name)) continue;
            const tag = stringOf(args[1]);
            const attributes = elementAttributes(args[2], entries);
            if (
              tag !== null &&
              attributes !== null &&
              !selectors.some((selector) =>
                matchesSelector(selector, tag, attributes),
              )
            ) {
              tags.add(tag);
            }
          }
        }
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return tags;
};
