// cspell:words tmpl
import type * as AngularCompiler from '@angular/compiler';

type Compiler = typeof AngularCompiler;
type TemplateNode = AngularCompiler.TmplAstNode;
type TemplateElement = AngularCompiler.TmplAstElement;
type ForLoopBlock = AngularCompiler.TmplAstForLoopBlock;

/** A change to a template: the text between `start` and `end` becomes `text`. */
export type TemplateEdit = { start: number; end: number; text: string };

/** Why a `<list recycle>`'s `@for` stays as Angular compiles it. */
export type RecycleRefusal = { offset: number; message: string };

export type RecycleRewrite = {
  /** The template's changes, in order and apart. None when it has no `<list recycle>`. */
  edits: TemplateEdit[];
  /** Whether an edit uses LynxListFor, which the component then imports. */
  usesListFor: boolean;
  /** Whether an edit uses the `lynxListItems` pipe, for an `@empty`. */
  usesItemsPipe: boolean;
  refusals: RecycleRefusal[];
};

/**
 * The `<list-item>` attributes native reads before the item has a view, which
 * LynxListFor takes from `itemAttributes` (its LynxListItemAttributes), and
 * the type each has there.
 */
const LAYOUT_ATTRIBUTES: Readonly<
  Record<string, 'number' | 'boolean' | 'string'>
> = {
  'estimated-main-axis-size-px': 'number',
  'full-span': 'boolean',
  'sticky-top': 'boolean',
  'sticky-bottom': 'boolean',
  recyclable: 'boolean',
  'reuse-identifier': 'string',
};

/**
 * `@for`'s implicit variables, and the LynxListForContext fields that hold
 * the same.
 */
const CONTEXT_FIELDS: Readonly<Record<string, string>> = {
  $index: 'index',
  $count: 'count',
  $first: 'first',
  $last: 'last',
  $even: 'even',
  $odd: 'odd',
};

/**
 * Whether a template might hold a `<list recycle>`, checked on the text alone,
 * so a build parses only the templates that might.
 */
export const mayRecycle = (template: string): boolean =>
  template.includes('recycle') && /<list[\s>/]/.test(template);

/**
 * The text that keeps a replaced range's lines: its line breaks alone.
 */
const lineBreaks = (text: string): string => text.replace(/[^\n]/g, '');

/**
 * Text that goes in a double-quoted attribute. Angular decodes the entities
 * before it parses the value.
 */
const attributeValue = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/**
 * A string literal for a template expression.
 */
const stringLiteral = (text: string): string =>
  `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/**
 * An expression on one line, for text that replaces another line's.
 */
const oneLine = (text: string): string => text.trim().replace(/\s*\n\s*/g, ' ');

/**
 * Rewrites each `@for` in a `<list recycle>` into a `*lynxListFor` on its
 * `<list-item>`, so the list builds an item's view only when native asks for
 * it, and gives the views native lets go of to the items it asks for next.
 *
 * `@for (c of contacts(); track c.id) { <list-item …>…</list-item> }`
 * becomes `<list-item *lynxListFor="let c of contacts(); trackBy: ($index, c)
 * => c.id; …" …>…</list-item>`: `track` gives the key (`trackBy`), the
 * `<list-item>`'s layout attributes go to `itemAttributes` (native reads them
 * before the item has a view), and the `let`s give the body `$index` and the
 * rest under `@for`'s names. An `@empty` becomes an `@if` beside it, on the
 * items an `@let` holds, so the collection is read once.
 *
 * Every edit keeps the line breaks of the text it replaces, so what follows
 * stays on its line, and Angular's diagnostics for the copy point at the
 * original's lines.
 *
 * An `@for` it can't rewrite (its body isn't one `<list-item>`, it's inside an
 * i18n block, a layout attribute reads more than the item) stays as it is,
 * with a refusal that says why. `recycle` itself is always taken out: the
 * native `<list>` has no such attribute.
 */
export const rewriteRecyclingLists = (
  compiler: Compiler,
  template: string,
  file: string,
): RecycleRewrite => {
  const rewrite: RecycleRewrite = {
    edits: [],
    usesListFor: false,
    usesItemsPipe: false,
    refusals: [],
  };
  if (!mayRecycle(template)) return rewrite;
  const { nodes, errors } = compiler.parseTemplate(template, file, {
    preserveWhitespaces: true,
  });
  // Angular reports a template that doesn't parse, from the original.
  if (errors?.length) return rewrite;

  const lists: TemplateElement[] = [];
  class ListFinder extends compiler.TmplAstRecursiveVisitor {
    override visitElement(element: TemplateElement): void {
      if (element.name === 'list') lists.push(element);
      super.visitElement(element);
    }
  }
  compiler.tmplAstVisitAll(new ListFinder(), nodes);

  // Names for the `@let`s that hold an `@empty`'s items, unused in the template.
  let nextItemsName = 0;
  const itemsName = (): string => {
    let name: string;
    do name = `lynxRecycledItems${nextItemsName++}`;
    while (template.includes(name));
    return name;
  };

  for (const list of lists) {
    const bound = list.inputs.find(({ name }) => name === 'recycle');
    if (bound) {
      rewrite.refusals.push({
        offset: bound.sourceSpan.start.offset,
        message:
          "[recycle] is bound, so the build can't tell whether to recycle the list's @for. Write it as an attribute: <list recycle>.",
      });
      continue;
    }
    const attribute = list.attributes.find(({ name }) => name === 'recycle');
    if (!attribute) continue;
    const span = attribute.sourceSpan;
    rewrite.edits.push({
      start: span.start.offset,
      end: span.end.offset,
      text: lineBreaks(template.slice(span.start.offset, span.end.offset)),
    });
    // As Angular's booleanAttribute reads it.
    if (attribute.value === 'false') continue;

    const loops = forLoopsIn(compiler, list.children);
    if (loops.length === 0) {
      rewrite.refusals.push({
        offset: span.start.offset,
        message:
          '<list recycle> has no @for directly inside it, so nothing is recycled. Put the @for in the <list> itself, or use *lynxListFor where a component projects the items into its list.',
      });
    }
    for (const loop of loops) {
      const result = rewriteForLoop(compiler, template, loop, itemsName);
      if ('refusal' in result) {
        rewrite.refusals.push({
          offset: loop.startSourceSpan.start.offset,
          message: `This @for in a <list recycle> builds every item's view, as @for does elsewhere: ${result.refusal}`,
        });
        continue;
      }
      rewrite.edits.push(...result.edits);
      rewrite.usesListFor = true;
      rewrite.usesItemsPipe ||= result.usesItemsPipe;
    }
  }
  rewrite.edits.sort((a, b) => a.start - b.start);
  return rewrite;
};

/**
 * The `@for`s whose items sit directly in the list: its own children, and
 * those of an `@if` or `@switch` among them, which add no element between
 * the items and the list.
 */
const forLoopsIn = (
  compiler: Compiler,
  children: readonly TemplateNode[],
): ForLoopBlock[] =>
  children.flatMap((child): ForLoopBlock[] => {
    if (child instanceof compiler.TmplAstForLoopBlock) return [child];
    if (child instanceof compiler.TmplAstIfBlock) {
      return child.branches.flatMap((branch) =>
        forLoopsIn(compiler, branch.children),
      );
    }
    if (child instanceof compiler.TmplAstSwitchBlock) {
      return child.groups.flatMap((group) =>
        forLoopsIn(compiler, group.children),
      );
    }
    return [];
  });

/**
 * The names an expression reads from its scope (`c` and `rowHeight` in
 * `c.h + rowHeight()`), or null if it reads more than names can say: `this`,
 * a pipe or an arrow function.
 */
const scopeReads = (
  compiler: Compiler,
  expression: AngularCompiler.AST,
): Set<string> | null => {
  const names = new Set<string>();
  let opaque = false;
  class Reads extends compiler.RecursiveAstVisitor {
    override visitPropertyRead(
      ast: AngularCompiler.PropertyRead,
      context: unknown,
    ): void {
      this.#read(ast.receiver, ast.name);
      super.visitPropertyRead(ast, context);
    }
    override visitSafePropertyRead(
      ast: AngularCompiler.SafePropertyRead,
      context: unknown,
    ): void {
      this.#read(ast.receiver, ast.name);
      super.visitSafePropertyRead(ast, context);
    }
    override visitThisReceiver(): void {
      opaque = true;
    }
    override visitPipe(): void {
      opaque = true;
    }
    override visitArrowFunction(): void {
      opaque = true;
    }
    #read(receiver: AngularCompiler.AST, name: string): void {
      if (
        receiver instanceof compiler.ImplicitReceiver &&
        !(receiver instanceof compiler.ThisReceiver)
      ) {
        names.add(name);
      }
    }
  }
  expression.visit(new Reads());
  return opaque ? null : names;
};

/**
 * A bound expression's text, on one line. A template's bindings are parsed
 * from their text, so each has it.
 */
const sourceOf = (ast: AngularCompiler.ASTWithSource): string =>
  oneLine(ast.source!);

type LoopRewrite =
  | { edits: TemplateEdit[]; usesItemsPipe: boolean }
  | { refusal: string };

const rewriteForLoop = (
  compiler: Compiler,
  template: string,
  loop: ForLoopBlock,
  itemsName: () => string,
): LoopRewrite => {
  if (loop.i18n) {
    return {
      refusal:
        "it's inside an i18n block, whose message the rewrite would change.",
    };
  }
  const roots = loop.children.filter(
    (child) =>
      !(child instanceof compiler.TmplAstText && child.value.trim() === ''),
  );
  const item = roots[0];
  if (roots.length !== 1) {
    return {
      refusal: `its body has ${roots.length === 0 ? 'nothing' : `${roots.length} roots`}, and needs to be one <list-item>.`,
    };
  }
  if (item instanceof compiler.TmplAstTemplate) {
    return {
      refusal:
        'its <list-item> has a structural directive. Move the directive inside the <list-item>.',
    };
  }
  if (!(item instanceof compiler.TmplAstElement) || item.name !== 'list-item') {
    return { refusal: 'its body needs to be one <list-item>.' };
  }

  const itemName = loop.item.name;
  const aliases = loop.contextVariables.filter(
    ({ name, value }) => name !== value,
  );

  // `track c` keys an item by identity, which LynxListFor does without a
  // trackBy (keyOf in list-for.ts).
  // An @for without a track is a parse error, which returned above.
  const trackBy = loop.trackBy!;
  const track = trackBy.ast;
  const trackSource = sourceOf(trackBy);
  const trackReads = scopeReads(compiler, track) ?? new Set<string>();
  const aliasInTrack = aliases.find(({ name }) => trackReads.has(name));
  if (aliasInTrack) {
    return {
      refusal: `its track reads ${aliasInTrack.name}, which only $index and ${itemName} can be in a track expression.`,
    };
  }
  const tracksIdentity =
    track instanceof compiler.PropertyRead &&
    track.receiver instanceof compiler.ImplicitReceiver &&
    !(track.receiver instanceof compiler.ThisReceiver) &&
    track.name === itemName;

  // The layout attributes, as `itemAttributes` entries, and the item's
  // attributes that go: those and its `item-key`, which `track` gives.
  const entries: string[] = [];
  const removed: AngularCompiler.ParseSourceSpan[] = [];
  for (const attribute of item.attributes) {
    const type = LAYOUT_ATTRIBUTES[attribute.name];
    if (attribute.name === 'item-key') {
      removed.push(attribute.sourceSpan);
      continue;
    }
    if (!type) continue;
    const value = staticValue(type, attribute.value);
    if (value === undefined) {
      return {
        refusal: `its <list-item>'s ${attribute.name}="${attribute.value}" isn't a ${type}.`,
      };
    }
    entries.push(`${stringLiteral(attribute.name)}: ${value}`);
    removed.push(attribute.sourceSpan);
  }
  for (const input of item.inputs) {
    if (
      input.type !== compiler.BindingType.Property &&
      input.type !== compiler.BindingType.Attribute
    ) {
      continue;
    }
    if (input.name === 'item-key') {
      removed.push(input.sourceSpan);
      continue;
    }
    if (!LAYOUT_ATTRIBUTES[input.name]) continue;
    const value = input.value as AngularCompiler.ASTWithSource;
    if (value.ast instanceof compiler.Interpolation) {
      return {
        refusal: `its <list-item>'s ${input.name} is interpolated. Bind it instead: [${input.name}]="…".`,
      };
    }
    const reads = scopeReads(compiler, value);
    const other = reads
      ? [...reads].find((name) => name !== itemName && name !== '$index')
      : 'more than names';
    if (other !== undefined) {
      return {
        refusal: `its <list-item>'s [${input.name}] reads ${other}, not only ${itemName} and $index. The list reads an item's layout once, for the item, so it wouldn't see that change.`,
      };
    }
    entries.push(`${stringLiteral(input.name)}: ${sourceOf(value)}`);
    removed.push(input.sourceSpan);
  }

  const collection = sourceOf(loop.expression);
  const empty = loop.empty;
  const items = empty ? itemsName() : undefined;
  const listFor = [
    `let ${itemName} of ${items ?? collection}`,
    ...(tracksIdentity
      ? []
      : [`trackBy: ($index, ${itemName}) => ${trackSource}`]),
    ...(entries.length
      ? [`itemAttributes: (${itemName}, $index) => ({ ${entries.join(', ')} })`]
      : []),
    // The body reads `@for`'s names, and only what a template declares
    // resolves in it.
    ...Object.entries(CONTEXT_FIELDS).map(
      ([name, field]) => `let ${name} = ${field}`,
    ),
    ...aliases.map(
      ({ name, value }) => `let ${name} = ${CONTEXT_FIELDS[value]}`,
    ),
  ].join('; ');

  const edits: TemplateEdit[] = [];
  const replace = (start: number, end: number, text: string, before = false) =>
    edits.push({
      start,
      end,
      text: before
        ? lineBreaks(template.slice(start, end)) + text
        : text + lineBreaks(template.slice(start, end)),
    });

  // `@for (…) {` up to `<list-item`'s name: what follows the name, its
  // attributes, stays on its line.
  const forStart = loop.sourceSpan.start.offset;
  const nameEnd = item.startSourceSpan.start.offset + '<list-item'.length;
  replace(
    forStart,
    nameEnd,
    // In parentheses: a pipe takes only the last branch of a `?:`.
    `${items ? `@let ${items} = (${collection}) | lynxListItems;` : ''}<list-item *lynxListFor="${attributeValue(listFor)}"`,
  );
  for (const span of removed) {
    replace(span.start.offset, span.end.offset, '');
  }
  const itemEnd = item.sourceSpan.end.offset;
  if (empty) {
    // `} @empty {` becomes `@if (…) {`, whose `}` is `@empty`'s.
    replace(
      itemEnd,
      empty.startSourceSpan.end.offset,
      `@if (!${items}.length) {`,
      true,
    );
  } else {
    replace(itemEnd, loop.mainBlockSpan.end.offset, '');
  }
  return { edits, usesItemsPipe: !!empty };
};

/**
 * A static layout attribute's value as `itemAttributes` gives it, or
 * undefined if it isn't one of the type's.
 */
const staticValue = (
  type: 'number' | 'boolean' | 'string',
  value: string,
): string | undefined => {
  switch (type) {
    case 'number':
      return /^-?\d+(?:\.\d+)?$/.test(value.trim())
        ? String(Number(value))
        : undefined;
    case 'boolean':
      // As booleanAttribute reads them: present is true, "false" is false.
      return value === 'false'
        ? 'false'
        : value === '' || value === 'true'
          ? 'true'
          : undefined;
    case 'string':
      return stringLiteral(value);
  }
};
