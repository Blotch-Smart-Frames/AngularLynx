// cspell:words Tmpl
import * as compiler from '@angular/compiler';
import { describe, expect, it } from 'vitest';
import { mayRecycle, rewriteRecyclingLists } from './list-recycle-template.js';
import { applyEdits } from './source-map-edits.js';

const rewrite = (template: string) => {
  const result = rewriteRecyclingLists(compiler, template, 'app.html');
  return { ...result, template: applyEdits(template, result.edits) };
};

/** The `let`s that give the body `@for`'s implicit variables. */
const CONTEXT =
  'let $index = index; let $count = count; let $first = first; let $last = last; let $even = even; let $odd = odd';

/**
 * The `*lynxListFor` a rewrite gave its first `<list-item>`, decoded.
 */
const listForOf = (template: string): string | undefined =>
  /\*lynxListFor="([^"]*)"/
    .exec(rewrite(template).template)?.[1]
    ?.replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

/**
 * The message of the one refusal a rewrite gave.
 */
const refusalOf = (template: string): string => {
  const { refusals } = rewrite(template);
  expect(refusals).toHaveLength(1);
  return refusals[0]!.message;
};

const inList = (body: string): string => `<list recycle>${body}</list>`;

describe('mayRecycle', () => {
  it('needs a <list> and the word recycle', () => {
    expect(mayRecycle('<list recycle></list>')).toBe(true);
    expect(mayRecycle('<list\n  recycle>')).toBe(true);
    expect(mayRecycle('<list/>recycle')).toBe(true);
    expect(mayRecycle('<list>')).toBe(false);
    expect(mayRecycle('<view recycle>')).toBe(false);
    expect(mayRecycle('<list-item recyclable>')).toBe(false);
  });
});

describe('rewriteRecyclingLists', () => {
  it('rewrites an @for in a <list recycle> into *lynxListFor on its <list-item>, keeping every line', () => {
    const template = [
      '<list recycle class="h-full">',
      '  @for (c of contacts(); track c.id) {',
      '    <list-item class="row" (tap)="open(c)">',
      '      <text>{{ c.name }} {{ $index }}</text>',
      '    </list-item>',
      '  }',
      '</list>',
    ].join('\n');
    const result = rewrite(template);
    expect(result.template.split('\n')).toEqual([
      '<list  class="h-full">',
      `  <list-item *lynxListFor="let c of contacts(); trackBy: ($index, c) => c.id; ${CONTEXT}"`,
      ' class="row" (tap)="open(c)">',
      '      <text>{{ c.name }} {{ $index }}</text>',
      '    </list-item>',
      '',
      '</list>',
    ]);
    expect(result.usesListFor).toBe(true);
    expect(result.usesItemsPipe).toBe(false);
    expect(result.refusals).toEqual([]);
  });

  it('leaves a template without a <list recycle> alone', () => {
    const template =
      '<list>@for (c of cs; track c.id) {<list-item></list-item>}</list>';
    expect(rewrite(template)).toEqual({
      edits: [],
      usesListFor: false,
      usesItemsPipe: false,
      refusals: [],
      template,
    });
    // The word alone, which mayRecycle lets through.
    expect(rewrite('<list><text>recycle</text></list>').edits).toEqual([]);
  });

  it("leaves a template that doesn't parse to Angular, which reports it", () => {
    const template = inList('@for (c of cs) {<list-item></list-item>}');
    expect(rewrite(template).template).toBe(template);
  });

  it('takes recycle="false" out, and recycles nothing', () => {
    const result = rewrite(
      '<list recycle="false">@for (c of cs; track c.id) {<list-item></list-item>}</list>',
    );
    expect(result.template).toBe(
      '<list >@for (c of cs; track c.id) {<list-item></list-item>}</list>',
    );
    expect(result.usesListFor).toBe(false);
    expect(result.refusals).toEqual([]);
  });

  it('refuses a bound [recycle], which it would have to read at runtime', () => {
    const template =
      '<list [recycle]="on">@for (c of cs; track c.id) {<list-item></list-item>}</list>';
    const result = rewrite(template);
    expect(result.template).toBe(template);
    expect(result.refusals).toEqual([
      {
        offset: template.indexOf('[recycle]'),
        message: expect.stringContaining('[recycle] is bound'),
      },
    ]);
  });

  it('says so when the <list recycle> has no @for of its own', () => {
    const template =
      '<list recycle><app-rows /></list><list>@for (c of cs; track c) {<list-item></list-item>}</list>';
    const result = rewrite(template);
    expect(result.template).toBe(
      '<list ><app-rows /></list><list>@for (c of cs; track c) {<list-item></list-item>}</list>',
    );
    expect(result.refusals).toEqual([
      {
        offset: template.indexOf('recycle'),
        message: expect.stringContaining('has no @for directly inside it'),
      },
    ]);
  });

  it("rewrites each @for in an @if's branches and a @switch's cases", () => {
    const result = rewrite(
      inList(
        '@if (a) {@for (c of cs; track c.id) {<list-item></list-item>}} @else {@switch (k) { @case (1) {@for (d of ds; track d.id) {<list-item></list-item>}} }}<view></view>',
      ),
    );
    expect(result.template).toBe(
      `<list >@if (a) {<list-item *lynxListFor="let c of cs; trackBy: ($index, c) => c.id; ${CONTEXT}"></list-item>} @else {@switch (k) { @case (1) {<list-item *lynxListFor="let d of ds; trackBy: ($index, d) => d.id; ${CONTEXT}"></list-item>} }}<view></view></list>`,
    );
  });

  it('keys items by identity without a trackBy, as LynxListFor does', () => {
    expect(
      listForOf(inList('@for (c of cs; track c) {<list-item></list-item>}')),
    ).toBe(`let c of cs; ${CONTEXT}`);
    // `this.c` is the component's, not the item.
    expect(
      listForOf(
        inList('@for (c of cs; track this.c) {<list-item></list-item>}'),
      ),
    ).toBe(`let c of cs; trackBy: ($index, c) => this.c; ${CONTEXT}`);
    expect(
      listForOf(
        inList('@for (c of cs; track $index) {<list-item></list-item>}'),
      ),
    ).toBe(`let c of cs; trackBy: ($index, c) => $index; ${CONTEXT}`);
  });

  it("declares @for's aliases from LynxListFor's context", () => {
    expect(
      listForOf(
        inList(
          '@for (c of cs; track c.id; let i = $index, l = $last) {<list-item>{{ i }} {{ l }}</list-item>}',
        ),
      ),
    ).toBe(
      `let c of cs; trackBy: ($index, c) => c.id; ${CONTEXT}; let i = index; let l = last`,
    );
  });

  it("refuses a track that reads an alias, which LynxListFor's trackBy doesn't have", () => {
    expect(
      refusalOf(
        inList(
          '@for (c of cs; track i; let i = $index) {<list-item></list-item>}',
        ),
      ),
    ).toBe(
      "This @for in a <list recycle> builds every item's view, as @for does elsewhere: its track reads i, which only $index and c can be in a track expression.",
    );
  });

  it('escapes what the attribute value would end on', () => {
    expect(
      listForOf(
        inList(
          '@for (c of cs; track c.id + "x" && c.b) {<list-item></list-item>}',
        ),
      ),
    ).toBe(
      `let c of cs; trackBy: ($index, c) => c.id + "x" && c.b; ${CONTEXT}`,
    );
    expect(
      rewrite(
        inList(
          '@for (c of cs; track c.id + "x" && c.b) {<list-item></list-item>}',
        ),
      ).template,
    ).toContain('c.id + &quot;x&quot; &amp;&amp; c.b');
  });

  it("puts the <list-item>'s layout attributes in itemAttributes, and takes out item-key", () => {
    const template = inList(
      `@for (c of cs; track c.id) {<list-item class="row" [class.on]="on" [foo]="bar" item-key="k" [item-key]="c.id" estimated-main-axis-size-px=" 57 " full-span sticky-top="true" sticky-bottom="false" reuse-identifier="a'b\\c" [attr.recyclable]="c?.r" [estimated-main-axis-size-px]="c.h * $index"></list-item>}`,
    );
    expect(listForOf(template)).toBe(
      `let c of cs; trackBy: ($index, c) => c.id; itemAttributes: (c, $index) => ({ 'estimated-main-axis-size-px': 57, 'full-span': true, 'sticky-top': true, 'sticky-bottom': false, 'reuse-identifier': 'a\\'b\\\\c', 'recyclable': c?.r, 'estimated-main-axis-size-px': c.h * $index }); ${CONTEXT}`,
    );
    expect(rewrite(template).template).toMatch(
      /^<list ><list-item \*lynxListFor="[^"]*" class="row" \[class\.on\]="on" \[foo\]="bar"\s+><\/list-item><\/list>$/,
    );
  });

  it('refuses a static layout value of the wrong type', () => {
    expect(
      refusalOf(
        inList(
          '@for (c of cs; track c.id) {<list-item estimated-main-axis-size-px="tall"></list-item>}',
        ),
      ),
    ).toContain(
      'its <list-item>\'s estimated-main-axis-size-px="tall" isn\'t a number.',
    );
    expect(
      refusalOf(
        inList(
          '@for (c of cs; track c.id) {<list-item full-span="yes"></list-item>}',
        ),
      ),
    ).toContain('its <list-item>\'s full-span="yes" isn\'t a boolean.');
  });

  it('refuses an interpolated layout attribute', () => {
    expect(
      refusalOf(
        inList(
          '@for (c of cs; track c.id) {<list-item reuse-identifier="{{ c.kind }}"></list-item>}',
        ),
      ),
    ).toContain(
      'its <list-item>\'s reuse-identifier is interpolated. Bind it instead: [reuse-identifier]="…".',
    );
  });

  it('refuses a layout binding that reads more than the item and $index, which the list reads once', () => {
    const binding = (expression: string) =>
      refusalOf(
        inList(
          `@for (c of cs; track c.id) {<list-item [estimated-main-axis-size-px]="${expression}"></list-item>}`,
        ),
      );
    expect(binding('rowHeight()')).toContain(
      "its <list-item>'s [estimated-main-axis-size-px] reads rowHeight, not only c and $index.",
    );
    expect(binding('this.rowHeight')).toContain('reads more than names');
    expect(binding('c.h | px')).toContain('reads more than names');
    expect(binding('pick(() => c.h)')).toContain('reads more than names');
  });

  it('rewrites an @empty into an @if beside the items, on an @let that reads the collection once', () => {
    const template = [
      '<list recycle>',
      '  @for (',
      '    c of',
      '      cs(); track c.id',
      '  ) {',
      '    <list-item>x</list-item>',
      '  } @empty {',
      '    <list-item>none</list-item>',
      '  }',
      '</list><text>lynxRecycledItems0</text>',
    ].join('\n');
    const result = rewrite(template);
    expect(result.template.split('\n')).toEqual([
      '<list >',
      `  @let lynxRecycledItems1 = (cs()) | lynxListItems;<list-item *lynxListFor="let c of lynxRecycledItems1; trackBy: ($index, c) => c.id; ${CONTEXT}"`,
      '',
      '',
      '',
      '>x</list-item>',
      '@if (!lynxRecycledItems1.length) {',
      '    <list-item>none</list-item>',
      '  }',
      '</list><text>lynxRecycledItems0</text>',
    ]);
    expect(result.usesItemsPipe).toBe(true);
  });

  it('gives the pipe the whole collection, every branch of a ?: included', () => {
    const { template } = rewrite(
      inList(
        '@for (c of flag ? set : rows; track c.id) {<list-item></list-item>} @empty {<list-item></list-item>}',
      ),
    );
    const items = (
      compiler.parseTemplate(template, 'app.html')
        .nodes[0] as compiler.TmplAstElement
    ).children.find((node) => node instanceof compiler.TmplAstLetDeclaration)!;
    const value = (items.value as compiler.ASTWithSource).ast;
    expect(value).toBeInstanceOf(compiler.BindingPipe);
    const piped = (value as compiler.BindingPipe)
      .exp as compiler.ParenthesizedExpression;
    expect(piped.expression).toBeInstanceOf(compiler.Conditional);
  });

  it("refuses an @for whose body isn't one <list-item>", () => {
    const loop = (body: string) =>
      refusalOf(inList(`@for (c of cs; track c.id) {${body}}`));
    expect(loop(' ')).toContain(
      'its body has nothing, and needs to be one <list-item>.',
    );
    expect(loop('<list-item></list-item><list-item></list-item>')).toContain(
      'its body has 2 roots, and needs to be one <list-item>.',
    );
    expect(loop('<view></view>')).toContain(
      'its body needs to be one <list-item>.',
    );
    expect(loop('{{ c }}')).toContain('its body needs to be one <list-item>.');
    expect(loop('<list-item *ngIf="c"></list-item>')).toContain(
      'its <list-item> has a structural directive.',
    );
  });

  it('refuses an @for in an i18n block, whose message would change', () => {
    const template =
      '<list recycle i18n>@for (c of cs; track c.id) {<list-item><text>{{ c }}</text></list-item>}</list>';
    const result = rewrite(template);
    expect(result.template).toBe(template.replace(' recycle', ' '));
    expect(result.refusals).toEqual([
      {
        offset: template.indexOf('@for'),
        message: expect.stringContaining("it's inside an i18n block"),
      },
    ]);
  });
});
