// cspell:words ɵɵdefineComponent ɵɵelementStart ɵɵelementEnd ɵɵdomElementStart ɵɵdomElementEnd ɵɵtext ɵɵadvance ɵɵtextInterpolate ɵɵtextInterpolateV ɵɵattribute ɵɵinterpolateN ɵɵlistener ɵɵdomListener ɵɵpipe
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
 * Instructions an element's creation can hold between its start and its
 * children that add no node: its own listeners. (The pipes after a text add
 * none either: see loneTexts.)
 */
const LISTENERS = new Set(['ɵɵlistener', 'ɵɵdomListener']);

/**
 * The instructions that update a text node's value from an interpolation:
 * `ɵɵtextInterpolate(v)`, `ɵɵtextInterpolate1(prefix, v, suffix)` up to
 * `ɵɵtextInterpolate8`, and `ɵɵtextInterpolateV([…])` for more values.
 */
const TEXT_INTERPOLATION = /^ɵɵtextInterpolate(?:[1-8]|V)?$/;

/** One statement of a block, with its instruction calls if it's made of them. */
type Statement = {
  node: ts.Statement;
  calls: Call[] | null;
};

/**
 * Gives the text of each `<text>` holding only an interpolation, such as
 * `<text>{{ value }}</text>` or `<text>Total: {{ n }}</text>`, to the
 * `<text>` itself, in place of the text node Angular makes for it.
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
 * So the text node goes (`ɵɵtext`), and the interpolation stays exactly as
 * Angular compiled it, with the `ɵɵadvance()` before it selecting the
 * `<text>` instead of the text, and the one after it moving one further. An
 * interpolation writes whatever node is selected, with the renderer's
 * setValue (Angular's textBindingInternal), so the renderer is handed the
 * `<text>` and the whole string, text around the values and its whitespace
 * included, and draws it as the `<text>`'s own text (the runtime's
 * renderer.setValue and LynxElement.setLoneText). The interpolation keeps its
 * binding slots, one a value, and compares each value as it did: `vars` and
 * every slot offset after it (pipes, pure functions) stay right, which an
 * `ɵɵattribute` of an `ɵɵinterpolateN()` wouldn't, as it takes a slot more.
 * The text node's slot in the view stays, empty, as a static block's do:
 * renumbering the nodes after it would mean rewriting every index in the
 * template.
 *
 * Only a Lynx `<text>` (not an HTML text tag) holding one text and nothing
 * else (but the pipes its interpolation uses), with no directive or component that could match it (a component
 * would project the text). i18n has instructions of its own, so an i18n text
 * is never one.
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
    // The pipes the text's interpolation uses are made after it, in the
    // element (`<text>{{ price | currency }}</text>`).
    let after = at + 1;
    while (after < calls.length && calls[after]!.call.name === 'ɵɵpipe') {
      after++;
    }
    const end = calls[after];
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
 * An `ɵɵadvance(n)` call's n, or null when it isn't a number.
 */
const advanceOf = (call: Call): number | null =>
  call.args.length === 0 ? 1 : numberOf(call.args[0]);

/**
 * The edits that give one template function's lone texts to their
 * `<text>`s: its text instructions out of the creation block, and in the
 * update block, the advances around each interpolation one shorter and one
 * longer.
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

  // How much each advance statement's first and last call change by.
  const firstDelta = new Map<number, number>();
  const lastDelta = new Map<number, number>();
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
    // Angular chains only the same instruction, and each text needs its
    // own advance, so a text's interpolation is a statement alone.
    const interpolates =
      calls.length === 1 && TEXT_INTERPOLATION.test(calls[0]!.name);
    const before = statements[at - 1];
    if (!interpolates || before?.calls?.[0]?.name !== 'ɵɵadvance') continue;
    folded.add(index);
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

  // The update block: only the advances around each interpolation change.
  statements.forEach((statement, i) => {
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
