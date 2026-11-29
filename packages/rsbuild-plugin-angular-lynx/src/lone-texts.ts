// cspell:words ɵɵdefineComponent ɵɵelementStart ɵɵelementEnd ɵɵdomElementStart ɵɵdomElementEnd ɵɵtext ɵɵadvance ɵɵtextInterpolate ɵɵattribute ɵɵlistener ɵɵdomListener
import * as ts from 'typescript';
import { applyEdits, type Edit } from './source-map-edits.js';
import {
  type Call,
  ELEMENT_END,
  ELEMENT_START,
  type ResolveDependency,
  type Selector,
  block,
  callsOf,
  couldMatch,
  dependencySelectors,
  importsOf,
  numberOf,
  property,
  stringOf,
  templateFunctions,
} from './static-blocks.js';

/**
 * The attribute a `<text>` whose only child is an interpolation is bound to
 * in place of Angular's text node: the runtime draws its value as the
 * `<text>`'s own `text` attribute (see the runtime's renderer/lone-text.ts,
 * which has its own copy that a test keeps the same).
 */
export const LONE_TEXT_ATTRIBUTE = 'ng-lynx-text';

/**
 * The same attribute for a value with whitespace before it, after it, or
 * both, which the runtime puts back as a space (see the runtime's copy):
 * a lone text loses it, but a `<text>` that goes in another text keeps it
 * between its run and the runs beside it.
 */
export const LONE_TEXT_SPACE_BEFORE_ATTRIBUTE = 'ng-lynx-text-space-before';
export const LONE_TEXT_SPACE_AFTER_ATTRIBUTE = 'ng-lynx-text-space-after';
export const LONE_TEXT_SPACES_ATTRIBUTE = 'ng-lynx-text-spaces';

/**
 * Instructions an element's creation can hold between its start and its
 * children that add no node: its own listeners.
 */
const LISTENERS = new Set(['ɵɵlistener', 'ɵɵdomListener']);

/** Whitespace the runtime collapses to one space. */
const WHITESPACE = /^[ \t\n\r\f\v]*$/;

/** One statement of a block, with its instruction calls if it's made of them. */
type Statement = {
  node: ts.Statement;
  calls: Call[] | null;
};

/**
 * Binds the text of each `<text>{{ value }}</text>` in a module's component
 * templates to the `<text>`, in place of the text node Angular makes for it.
 *
 * `<text>{{ value }}</text>` is the commonest element there is. Angular makes
 * its text a text node: a node in the view's data (`ɵɵtext`), a native text
 * the renderer appends to the `<text>`, and an update of it
 * (`ɵɵtextInterpolate`). The runtime draws a text alone in its `<text>` as
 * the `<text>`'s `text` attribute already, with no native raw-text, but the
 * text node and its LynxElement were still about 4 µs of PrimJS a text on the
 * iOS Simulator (#1013). React Lynx's compiler makes a JSX text's lone
 * expression the `text` attribute of its `<text>`.
 *
 * So the text node goes, and its update becomes an attribute binding of
 * {@link LONE_TEXT_ATTRIBUTE} on the `<text>`, one binding in place of one,
 * which the runtime draws as the `text` attribute, and as a run of the
 * `<text>` whenever a run alone couldn't be drawn that way (see the runtime's
 * LynxElement.setLoneText). Its slot in the view stays, empty, as a static
 * block's do: renumbering the nodes after it would mean rewriting every
 * index in the template. The `ɵɵadvance()` before the binding selects the
 * `<text>` instead of the text, and the one after it moves one further.
 *
 * Only a Lynx `<text>` (not an HTML text tag) holding one interpolation and
 * nothing else, with no directive or component that could match it (a
 * component would project the text), and an interpolation whose text around
 * the value is whitespace at most: that's one space or none on each side
 * once the runtime collapses it, which the attribute's name says, and any
 * other text would take a binding more. i18n has instructions of its own,
 * so an i18n text is never one.
 *
 * @param code - The module's code as Angular compiled it.
 * @param filename - The module's path, for the parser.
 * @param resolveDependency - What a directive, component or pipe another
 *   module exports is (see static-blocks.ts). A component whose
 *   dependencies aren't all known keeps its text nodes.
 * @returns The transformed code, or `code` itself when nothing changes.
 */
export const foldLoneTexts = (
  code: string,
  filename: string,
  resolveDependency: ResolveDependency,
): string => {
  if (!code.includes('ɵɵtextInterpolate')) return code;
  const sourceFile = ts.createSourceFile(
    filename,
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
  const imports = importsOf(sourceFile);
  const edits: Edit[] = [];

  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'ɵɵdefineComponent' &&
      node.arguments[0] &&
      ts.isObjectLiteralExpression(node.arguments[0])
    ) {
      const definition = node.arguments[0];
      const consts = property(definition, 'consts');
      const template = property(definition, 'template');
      if (!template || !ts.isFunctionExpression(template)) return;
      // A function for consts (i18n): its entries can't be read here.
      if (consts && !ts.isArrayLiteralExpression(consts)) return;
      const selectors = dependencySelectors(
        property(definition, 'dependencies'),
        sourceFile,
        imports,
        resolveDependency,
      );
      if (!selectors) return;
      const constEntries = consts ? consts.elements : [];
      for (const fn of templateFunctions(template, functions, sourceFile)) {
        edits.push(...foldTemplate(fn, sourceFile, constEntries, selectors));
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  if (edits.length === 0) return code;
  return applyEdits(code, edits);
};

/**
 * Whether a directive or component of the template could match a `<text>`
 * with this consts entry. Every string in the entry counts as a class and as
 * an attribute, which can only make it match more often than Angular would:
 * a `<text>` it matches keeps its text node.
 */
const couldHaveDirective = (
  selectors: readonly Selector[],
  entry: ts.Expression | undefined,
): boolean => {
  if (selectors.length === 0) return false;
  const names: string[] = [];
  if (entry) {
    if (!ts.isArrayLiteralExpression(entry)) return true;
    for (const element of entry.elements) {
      const text = stringOf(element);
      if (text !== null) names.push(text);
      else if (numberOf(element) === null) return true;
    }
  }
  const attributes = new Set(names);
  return selectors.some((selector) =>
    couldMatch(selector, 'text', names, attributes),
  );
};

/**
 * The lone texts of one template function, by the slot of their `<text>`
 * (which the text node's follows), each with the creation statement that
 * makes its text node.
 */
const loneTexts = (
  creation: ts.Block,
  constEntries: readonly ts.Expression[],
  selectors: readonly Selector[],
): Map<number, ts.Statement> => {
  const calls: Array<{ call: Call; statement: ts.Statement; alone: boolean }> =
    [];
  for (const statement of creation.statements) {
    // A statement of another kind (`let`, a `@defer`'s dependency function)
    // is in no element: it stops a match in progress.
    const found = callsOf(statement) ?? [{ namespace: '', name: '', args: [] }];
    for (const call of found) {
      calls.push({ call, statement, alone: found.length === 1 });
    }
  }
  const found = new Map<number, ts.Statement>();
  for (let i = 0; i < calls.length; i++) {
    const start = calls[i]!.call;
    if (!ELEMENT_START.has(start.name)) continue;
    const index = numberOf(start.args[0]);
    if (index === null || stringOf(start.args[1]) !== 'text') continue;
    // A local reference (the fourth argument) reads the `<text>`, which
    // stays, so it doesn't matter.
    const constArg = start.args[2];
    const constIndex = constArg === undefined ? null : numberOf(constArg);
    if (constArg !== undefined && constIndex === null) continue;
    const entry = constIndex === null ? undefined : constEntries[constIndex];
    if (constIndex !== null && entry === undefined) continue;
    if (couldHaveDirective(selectors, entry)) continue;
    let at = i + 1;
    while (at < calls.length && LISTENERS.has(calls[at]!.call.name)) at++;
    const text = calls[at];
    const end = calls[at + 1];
    // Its own statement, as Angular chains only the same instruction, and
    // a text's neighbors are the element's start and end.
    if (
      text?.call.name === 'ɵɵtext' &&
      text.alone &&
      text.call.args.length === 1 &&
      numberOf(text.call.args[0]) === index + 1 &&
      end &&
      ELEMENT_END.has(end.call.name)
    ) {
      found.set(index, text.statement);
    }
  }
  return found;
};

/**
 * Whether an interpolation's call writes its value alone, give or take
 * whitespace around it: the value, and the attribute that says which sides
 * had whitespace.
 */
const loneValue = (
  call: Call,
): { value: ts.Expression; attribute: string } | null => {
  if (call.name === 'ɵɵtextInterpolate' && call.args.length === 1) {
    return { value: call.args[0]!, attribute: LONE_TEXT_ATTRIBUTE };
  }
  if (
    call.name === 'ɵɵtextInterpolate1' &&
    (call.args.length === 2 || call.args.length === 3)
  ) {
    const prefix = stringOf(call.args[0]);
    const suffix = call.args.length === 3 ? stringOf(call.args[2]) : '';
    if (
      prefix !== null &&
      suffix !== null &&
      WHITESPACE.test(prefix) &&
      WHITESPACE.test(suffix)
    ) {
      const attribute =
        prefix && suffix
          ? LONE_TEXT_SPACES_ATTRIBUTE
          : prefix
            ? LONE_TEXT_SPACE_BEFORE_ATTRIBUTE
            : suffix
              ? LONE_TEXT_SPACE_AFTER_ATTRIBUTE
              : LONE_TEXT_ATTRIBUTE;
      return { value: call.args[1]!, attribute };
    }
  }
  return null;
};

/**
 * An `ɵɵadvance(n)` call's n, or null when it isn't a number.
 */
const advanceOf = (call: Call): number | null =>
  call.args.length === 0 ? 1 : numberOf(call.args[0]);

/**
 * The edits that bind one template function's lone texts to their
 * `<text>`s: its text instructions out of the creation block, and in the
 * update block, each interpolation an attribute binding and the advances
 * around it one shorter and one longer.
 */
const foldTemplate = (
  fn: ts.FunctionExpression | ts.FunctionDeclaration,
  sourceFile: ts.SourceFile,
  constEntries: readonly ts.Expression[],
  selectors: readonly Selector[],
): Edit[] => {
  const creation = block(fn, 1);
  const update = block(fn, 2);
  if (!creation || !update) return [];
  const candidates = loneTexts(creation, constEntries, selectors);
  if (candidates.size === 0) return [];

  // The update block's statements, and the slot selected at each: an
  // advance moves it, and every other instruction writes the selected one.
  const statements: Statement[] = update.statements.map((node) => ({
    node,
    calls: callsOf(node),
  }));
  const selectedAt: number[] = [];
  let selected = 0;
  for (const statement of statements) {
    const calls = statement.calls;
    if (calls && calls[0]!.name === 'ɵɵadvance') {
      for (const call of calls) {
        const delta = advanceOf(call);
        if (delta === null || call.name !== 'ɵɵadvance') return [];
        selected += delta;
      }
    } else if (containsAdvance(statement.node)) {
      // An advance inside another statement: the slots can't be followed.
      return [];
    }
    selectedAt.push(selected);
  }

  // How much each advance statement's first and last call change by, and
  // which interpolations become attribute bindings.
  const firstDelta = new Map<number, number>();
  const lastDelta = new Map<number, number>();
  const bound = new Map<number, { value: ts.Expression; attribute: string }>();
  const folded = new Set<number>();
  for (const index of candidates.keys()) {
    // The one statement that writes the text's slot, right after the
    // advance that selects it.
    const writers = statements.flatMap((statement, i) =>
      statement.calls &&
      statement.calls[0]!.name !== 'ɵɵadvance' &&
      selectedAt[i] === index + 1
        ? [i]
        : [],
    );
    if (writers.length !== 1) continue;
    const at = writers[0]!;
    const calls = statements[at]!.calls!;
    const lone = calls.length === 1 ? loneValue(calls[0]!) : null;
    const before = statements[at - 1];
    if (!lone || before?.calls?.[0]?.name !== 'ɵɵadvance') continue;
    folded.add(index);
    bound.set(at, lone);
    lastDelta.set(at - 1, (lastDelta.get(at - 1) ?? 0) - 1);
    // The next advance, if anything after it is bound, starts from the
    // `<text>` now rather than its text.
    const next = statements.findIndex(
      (statement, i) => i > at && statement.calls?.[0]?.name === 'ɵɵadvance',
    );
    if (next !== -1) firstDelta.set(next, (firstDelta.get(next) ?? 0) + 1);
  }
  if (folded.size === 0) return [];

  const edits: Edit[] = [];
  const replace = (node: ts.Node, text: string): void => {
    edits.push({
      start: node.getStart(sourceFile),
      end: node.getEnd(),
      text,
    });
  };
  // The creation block: each folded text's instruction goes.
  for (const index of folded) replace(candidates.get(index)!, '');

  // The update block.
  statements.forEach((statement, i) => {
    const lone = bound.get(i);
    if (lone) {
      const { namespace } = statement.calls![0]!;
      replace(
        statement.node,
        `${namespace}.ɵɵattribute(${JSON.stringify(lone.attribute)}, ${lone.value.getText(sourceFile)});`,
      );
      return;
    }
    const first = firstDelta.get(i) ?? 0;
    const last = lastDelta.get(i) ?? 0;
    if (first === 0 && last === 0) return;
    const calls = statement.calls!;
    const deltas = calls.map((call) => advanceOf(call)!);
    deltas[0]! += first;
    deltas[deltas.length - 1]! += last;
    const { namespace } = calls[0]!;
    // An advance of 0 is none.
    replace(
      statement.node,
      deltas
        .filter((delta) => delta > 0)
        .map(
          (delta) =>
            `${namespace}.ɵɵadvance(${delta === 1 ? '' : String(delta)});`,
        )
        .join(' '),
    );
  });
  return edits;
};

const containsAdvance = (node: ts.Node): boolean => {
  let found = false;
  const find = (child: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(child) &&
      child.name.text === 'ɵɵadvance'
    ) {
      found = true;
    }
    if (!found) ts.forEachChild(child, find);
  };
  find(node);
  return found;
};
