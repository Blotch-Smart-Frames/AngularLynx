// cspell:words ɵɵdefineComponent ɵɵelementStart ɵɵelement ɵɵelementEnd ɵɵdomElementStart ɵɵdomElementEnd ɵɵtext ɵɵadvance ɵɵlistener ɵɵclassProp ɵɵtextInterpolate ɵɵattribute ɵɵproperty
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LONE_TEXT_ATTRIBUTE,
  LONE_TEXT_SPACES_ATTRIBUTE,
  LONE_TEXT_SPACE_AFTER_ATTRIBUTE,
  LONE_TEXT_SPACE_BEFORE_ATTRIBUTE,
  foldLoneTexts,
} from './lone-texts.js';
import type { Dependency } from './static-blocks.js';

const FILE = '/proj/src/app/card.ts';

/**
 * A module as Angular's compiler writes one component (the shape of its
 * full-compilation output: `ngc` on Angular 22).
 */
const component = ({
  creation,
  update = [],
  consts = '[[1, "label"]]',
  dependencies,
}: {
  creation: string[];
  update?: string[];
  consts?: string;
  dependencies?: string;
}): string =>
  [
    "import * as i0 from '@angular/core';",
    "import * as i1 from '@blotch/angular-lynx';",
    'export class Card {',
    `    static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({ type: Card, selectors: [["app-card"]], decls: 9, vars: 2, consts: ${consts}, template: function Card_Template(rf, ctx) { if (rf & 1) {`,
    ...creation.map((line) => `            ${line}`),
    '        } if (rf & 2) {',
    ...update.map((line) => `            ${line}`),
    `        } }${dependencies ? `, dependencies: ${dependencies}` : ''}, encapsulation: 2 });`,
    '}',
  ].join('\n');

const fold = (
  code: string,
  dependencies: Record<string, Dependency> = {},
): string =>
  foldLoneTexts(
    code,
    FILE,
    (specifier, name) => dependencies[`${specifier}#${name}`] ?? null,
  );

/**
 * The statements of a block of the template: 1 creation, 2 update.
 */
const statementsOf = (code: string, flag: 1 | 2): string[] =>
  new RegExp(`if \\(rf & ${flag}\\) \\{\\n([\\s\\S]*?)\\n\\s*\\}`)
    .exec(code)![1]!
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

const attribute = (value: string, name = LONE_TEXT_ATTRIBUTE) =>
  `i0.ɵɵattribute("${name}", ${value});`;

const LONE = component({
  creation: [
    'i0.ɵɵelementStart(0, "view");',
    'i0.ɵɵelementStart(1, "text", 0);',
    'i0.ɵɵtext(2);',
    'i0.ɵɵelementEnd()();',
  ],
  update: ['i0.ɵɵadvance(2);', 'i0.ɵɵtextInterpolate(ctx.name());'],
});

describe('foldLoneTexts', () => {
  it('binds a <text>’s lone interpolation to the <text>, with no text node', () => {
    const folded = fold(LONE);
    expect(statementsOf(folded, 1)).toEqual([
      'i0.ɵɵelementStart(0, "view");',
      'i0.ɵɵelementStart(1, "text", 0);',
      'i0.ɵɵelementEnd()();',
    ]);
    // The advance selects the <text>, not its text.
    expect(statementsOf(folded, 2)).toEqual([
      'i0.ɵɵadvance();',
      attribute('ctx.name()'),
    ]);
  });

  it('drops an advance that only moved from the <text> to its text', () => {
    // A `@for` row: `<text>{{ i }}</text>`.
    const folded = fold(
      component({
        creation: [
          'i0.ɵɵelementStart(0, "text", 0);',
          'i0.ɵɵtext(1);',
          'i0.ɵɵelementEnd();',
        ],
        update: [
          'const i_r1 = ctx.$implicit;',
          'i0.ɵɵadvance();',
          'i0.ɵɵtextInterpolate(i_r1);',
        ],
      }),
    );
    expect(statementsOf(folded, 1)).toEqual([
      'i0.ɵɵelementStart(0, "text", 0);',
      'i0.ɵɵelementEnd();',
    ]);
    expect(statementsOf(folded, 2)).toEqual([
      'const i_r1 = ctx.$implicit;',
      attribute('i_r1'),
    ]);
  });

  it('binds after the <text>’s own bindings, and moves the next advance one further', () => {
    const folded = fold(
      component({
        creation: [
          'i0.ɵɵelementStart(0, "text", 0);',
          'i0.ɵɵtext(1);',
          'i0.ɵɵelementEnd();',
          'i0.ɵɵelement(2, "view");',
        ],
        update: [
          'i0.ɵɵclassProp("on", ctx.on());',
          'i0.ɵɵadvance();',
          'i0.ɵɵtextInterpolate(ctx.a());',
          'i0.ɵɵadvance();',
          'i0.ɵɵclassProp("on", ctx.on());',
        ],
      }),
    );
    expect(statementsOf(folded, 2)).toEqual([
      'i0.ɵɵclassProp("on", ctx.on());',
      attribute('ctx.a()'),
      'i0.ɵɵadvance(2);',
      'i0.ɵɵclassProp("on", ctx.on());',
    ]);
  });

  it('folds texts side by side, each advance moved by both', () => {
    const folded = fold(
      component({
        creation: [
          'i0.ɵɵelementStart(0, "text");',
          'i0.ɵɵtext(1);',
          'i0.ɵɵelementEnd();',
          'i0.ɵɵelementStart(2, "text");',
          'i0.ɵɵtext(3);',
          'i0.ɵɵelementEnd();',
        ],
        update: [
          'i0.ɵɵadvance();',
          'i0.ɵɵtextInterpolate(ctx.a());',
          'i0.ɵɵadvance(2);',
          'i0.ɵɵtextInterpolate(ctx.b());',
        ],
      }),
    );
    expect(statementsOf(folded, 1)).toEqual([
      'i0.ɵɵelementStart(0, "text");',
      'i0.ɵɵelementEnd();',
      'i0.ɵɵelementStart(2, "text");',
      'i0.ɵɵelementEnd();',
    ]);
    expect(statementsOf(folded, 2)).toEqual([
      attribute('ctx.a()'),
      'i0.ɵɵadvance(2);',
      attribute('ctx.b()'),
    ]);
  });

  it('takes the text out of a chained creation call', () => {
    const folded = fold(
      component({
        creation: [
          'i0.ɵɵelementStart(0, "view")(1, "text");',
          'i0.ɵɵtext(2);',
          'i0.ɵɵelementEnd()();',
        ],
        update: ['i0.ɵɵadvance(2);', 'i0.ɵɵtextInterpolate(ctx.a());'],
      }),
    );
    expect(statementsOf(folded, 1)).not.toContain('i0.ɵɵtext(2);');
    expect(statementsOf(folded, 2)).toEqual([
      'i0.ɵɵadvance();',
      attribute('ctx.a()'),
    ]);
  });

  // Whitespace is a space once the runtime collapses it, which a lone text
  // loses but a <text> in another text keeps beside the runs around it.
  it('names the sides of the value that had whitespace', () => {
    const interpolated = (call: string) =>
      statementsOf(
        fold(
          component({
            creation: [
              'i0.ɵɵelementStart(0, "text");',
              'i0.ɵɵtext(1);',
              'i0.ɵɵelementEnd();',
            ],
            update: ['i0.ɵɵadvance();', call],
          }),
        ),
        2,
      );
    expect(
      interpolated('i0.ɵɵtextInterpolate1(" ", ctx.a(), "\\n ");'),
    ).toEqual([attribute('ctx.a()', LONE_TEXT_SPACES_ATTRIBUTE)]);
    expect(interpolated('i0.ɵɵtextInterpolate1(" ", ctx.a(), "");')).toEqual([
      attribute('ctx.a()', LONE_TEXT_SPACE_BEFORE_ATTRIBUTE),
    ]);
    expect(interpolated('i0.ɵɵtextInterpolate1("", ctx.a(), " ");')).toEqual([
      attribute('ctx.a()', LONE_TEXT_SPACE_AFTER_ATTRIBUTE),
    ]);
    expect(interpolated('i0.ɵɵtextInterpolate1("", ctx.a(), "");')).toEqual([
      attribute('ctx.a()'),
    ]);
  });

  it('keeps the listeners of the <text>', () => {
    const folded = fold(
      component({
        creation: [
          'i0.ɵɵelementStart(0, "text");',
          'i0.ɵɵlistener("tap", function Card_Template_tap() { return ctx.go(); });',
          'i0.ɵɵtext(1);',
          'i0.ɵɵelementEnd();',
        ],
        update: ['i0.ɵɵadvance();', 'i0.ɵɵtextInterpolate(ctx.a());'],
      }),
    );
    expect(statementsOf(folded, 1)).toEqual([
      'i0.ɵɵelementStart(0, "text");',
      'i0.ɵɵlistener("tap", function Card_Template_tap() { return ctx.go(); });',
      'i0.ɵɵelementEnd();',
    ]);
  });

  it('folds the texts of a DOM-only template', () => {
    const folded = fold(
      component({
        creation: [
          'i0.ɵɵdomElementStart(0, "text");',
          'i0.ɵɵtext(1);',
          'i0.ɵɵdomElementEnd();',
        ],
        update: ['i0.ɵɵadvance();', 'i0.ɵɵtextInterpolate(ctx.a());'],
      }),
    );
    expect(statementsOf(folded, 2)).toEqual([attribute('ctx.a()')]);
  });

  describe('leaves the text node', () => {
    const unchanged = (code: string, dependencies = {}) =>
      expect(fold(code, dependencies)).toBe(code);

    it('of text around the value that would show', () => {
      unchanged(
        component({
          creation: [
            'i0.ɵɵelementStart(0, "text");',
            'i0.ɵɵtext(1);',
            'i0.ɵɵelementEnd();',
          ],
          update: [
            'i0.ɵɵadvance();',
            'i0.ɵɵtextInterpolate1("Total: ", ctx.a(), "");',
          ],
        }),
      );
    });

    it('of two interpolations', () => {
      unchanged(
        component({
          creation: [
            'i0.ɵɵelementStart(0, "text");',
            'i0.ɵɵtext(1);',
            'i0.ɵɵelementEnd();',
          ],
          update: [
            'i0.ɵɵadvance();',
            'i0.ɵɵtextInterpolate2("", ctx.a(), " ", ctx.b(), "");',
          ],
        }),
      );
    });

    it('of a static text', () => {
      unchanged(
        component({
          creation: [
            'i0.ɵɵelementStart(0, "text");',
            'i0.ɵɵtext(1, "Hi");',
            'i0.ɵɵelementEnd();',
          ],
        }),
      );
    });

    it('beside another child', () => {
      unchanged(
        component({
          creation: [
            'i0.ɵɵelementStart(0, "text");',
            'i0.ɵɵtext(1);',
            'i0.ɵɵelement(2, "text");',
            'i0.ɵɵelementEnd();',
          ],
          update: ['i0.ɵɵadvance();', 'i0.ɵɵtextInterpolate(ctx.a());'],
        }),
      );
    });

    it('in an element other than a Lynx <text>', () => {
      for (const tag of ['view', 'span']) {
        unchanged(
          component({
            creation: [
              `i0.ɵɵelementStart(0, "${tag}");`,
              'i0.ɵɵtext(1);',
              'i0.ɵɵelementEnd();',
            ],
            update: ['i0.ɵɵadvance();', 'i0.ɵɵtextInterpolate(ctx.a());'],
          }),
        );
      }
    });

    it('in a <text> a directive or component could match', () => {
      const code = component({
        creation: [
          'i0.ɵɵelementStart(0, "text", 0);',
          'i0.ɵɵtext(1);',
          'i0.ɵɵelementEnd();',
        ],
        update: ['i0.ɵɵadvance();', 'i0.ɵɵtextInterpolate(ctx.a());'],
        consts: '[["appBadge", ""]]',
        dependencies: '[i1.Badge]',
      });
      unchanged(code, {
        '@blotch/angular-lynx#Badge': [['', 'appBadge', '']],
      });
      unchanged(code, { '@blotch/angular-lynx#Badge': [['text']] });
      // One that can't match it doesn't keep it.
      expect(
        fold(code, { '@blotch/angular-lynx#Badge': [['', 'appOther', '']] }),
      ).not.toBe(code);
    });

    it('when a dependency isn’t known', () => {
      unchanged(
        component({
          creation: [
            'i0.ɵɵelementStart(0, "text");',
            'i0.ɵɵtext(1);',
            'i0.ɵɵelementEnd();',
          ],
          update: ['i0.ɵɵadvance();', 'i0.ɵɵtextInterpolate(ctx.a());'],
          dependencies: '[i1.Unknown]',
        }),
      );
    });

    it('when an advance can’t be followed', () => {
      unchanged(
        component({
          creation: [
            'i0.ɵɵelementStart(0, "text");',
            'i0.ɵɵtext(1);',
            'i0.ɵɵelementEnd();',
          ],
          update: ['i0.ɵɵadvance(n);', 'i0.ɵɵtextInterpolate(ctx.a());'],
        }),
      );
    });
  });

  it('folds the texts of an embedded view’s template function', () => {
    const row = [
      'function Card_For_1_Template(rf, ctx) { if (rf & 1) {',
      '    i0.ɵɵelementStart(0, "text");',
      '    i0.ɵɵtext(1);',
      '    i0.ɵɵelementEnd();',
      '} if (rf & 2) {',
      '    i0.ɵɵadvance();',
      '    i0.ɵɵtextInterpolate(ctx.$implicit);',
      '} }',
    ].join('\n');
    const code = component({
      creation: [
        'i0.ɵɵrepeaterCreate(0, Card_For_1_Template, 2, 1, null, null, i0.ɵɵrepeaterTrackByIdentity);',
      ],
      update: ['i0.ɵɵrepeater(ctx.items());'],
    }).replace('export class Card', `${row}\nexport class Card`);
    const folded = fold(code);
    expect(folded).toContain(attribute('ctx.$implicit'));
    expect(folded).not.toContain('i0.ɵɵtext(1);');
  });

  it('folds a <text> with no consts in a component with none', () => {
    const code = component({
      creation: [
        'i0.ɵɵelementStart(0, "text");',
        'i0.ɵɵtext(1);',
        'i0.ɵɵelementEnd();',
      ],
      update: ['i0.ɵɵadvance();', 'i0.ɵɵtextInterpolate(ctx.a());'],
    }).replace('consts: [[1, "label"]], ', '');
    expect(fold(code)).toContain(attribute('ctx.a()'));
  });

  it('folds a <text> whose classes no directive matches', () => {
    const code = component({
      creation: [
        'i0.ɵɵelementStart(0, "text", 0);',
        'i0.ɵɵtext(1);',
        'i0.ɵɵelementEnd();',
      ],
      update: ['i0.ɵɵadvance();', 'i0.ɵɵtextInterpolate(ctx.a());'],
      dependencies: '[i1.Badge]',
    });
    expect(
      fold(code, { '@blotch/angular-lynx#Badge': [['', 'appBadge', '']] }),
    ).toContain(attribute('ctx.a()'));
    // Nor one with no attributes at all.
    expect(
      fold(code.replace('"text", 0)', '"text")'), {
        '@blotch/angular-lynx#Badge': [['', 'appBadge', '']],
      }),
    ).toContain(attribute('ctx.a()'));
  });

  it('folds an interpolation with only a prefix', () => {
    const folded = fold(
      component({
        creation: [
          'i0.ɵɵelementStart(0, "text");',
          'i0.ɵɵtext(1);',
          'i0.ɵɵelementEnd();',
        ],
        update: ['i0.ɵɵadvance();', 'i0.ɵɵtextInterpolate1(" ", ctx.a());'],
      }),
    );
    expect(statementsOf(folded, 2)).toEqual([
      attribute('ctx.a()', LONE_TEXT_SPACE_BEFORE_ATTRIBUTE),
    ]);
  });

  describe('leaves the template', () => {
    const unchanged = (code: string, dependencies = {}) =>
      expect(fold(code, dependencies)).toBe(code);
    const lone = (
      update = ['i0.ɵɵadvance();', 'i0.ɵɵtextInterpolate(ctx.a());'],
      creation = [
        'i0.ɵɵelementStart(0, "text", 0);',
        'i0.ɵɵtext(1);',
        'i0.ɵɵelementEnd();',
      ],
    ) => component({ creation, update });

    it('of a component whose consts are a function (i18n)', () => {
      unchanged(
        lone().replace(
          'consts: [[1, "label"]]',
          'consts: () => [[1, "label"]]',
        ),
      );
    });

    it('of a component whose template isn’t a function expression', () => {
      unchanged(
        lone().replace(
          'template: function Card_Template(rf, ctx) {',
          'template: Card_Template, other: function (rf, ctx) {',
        ),
      );
    });

    it('with a function of no update block', () => {
      unchanged(lone().replace('} if (rf & 2) {', '} if (rf & 4) {'));
    });

    it('with an advance inside another statement', () => {
      unchanged(
        lone([
          'i0.ɵɵconditional((i0.ɵɵadvance(), ctx.a()));',
          'i0.ɵɵtextInterpolate(ctx.a());',
        ]),
      );
    });

    it('with no binding of the text', () => {
      unchanged(
        lone([
          'i0.ɵɵclassProp("on", ctx.on());',
          'i0.ɵɵtextInterpolate(ctx.a());',
        ]),
      );
    });

    it('with a chain of bindings on the text’s slot', () => {
      unchanged(
        lone(['i0.ɵɵadvance();', 'i0.ɵɵtextInterpolate(ctx.a())(ctx.b());']),
      );
    });

    it('with a statement between the advance and the interpolation', () => {
      unchanged(
        lone(['i0.ɵɵadvance();', 'let tmp;', 'i0.ɵɵtextInterpolate(ctx.a());']),
      );
    });

    it('with a statement of another kind in the element', () => {
      unchanged(
        lone(undefined, [
          'i0.ɵɵelementStart(0, "text");',
          'let tmp;',
          'i0.ɵɵtext(1);',
          'i0.ɵɵelementEnd();',
        ]),
      );
    });

    it('with consts the pass can’t read', () => {
      for (const constArg of ['c', '5']) {
        unchanged(
          lone(undefined, [
            `i0.ɵɵelementStart(0, "text", ${constArg});`,
            'i0.ɵɵtext(1);',
            'i0.ɵɵelementEnd();',
          ]),
        );
      }
      for (const consts of ['[entry]', '[[1, other]]']) {
        unchanged(
          component({
            creation: [
              'i0.ɵɵelementStart(0, "text", 0);',
              'i0.ɵɵtext(1);',
              'i0.ɵɵelementEnd();',
            ],
            update: ['i0.ɵɵadvance();', 'i0.ɵɵtextInterpolate(ctx.a());'],
            consts,
            dependencies: '[i1.Badge]',
          }),
          { '@blotch/angular-lynx#Badge': [['', 'appBadge', '']] },
        );
      }
    });
  });

  it('has the runtime’s attribute names', () => {
    const source = fs.readFileSync(
      path.join(
        import.meta.dirname,
        '../../runtime/src/lib/renderer/lone-text.ts',
      ),
      'utf-8',
    );
    for (const [name, value] of Object.entries({
      LONE_TEXT_ATTRIBUTE,
      LONE_TEXT_SPACE_BEFORE_ATTRIBUTE,
      LONE_TEXT_SPACE_AFTER_ATTRIBUTE,
      LONE_TEXT_SPACES_ATTRIBUTE,
    })) {
      expect(source).toContain(`export const ${name} = '${value}';`);
    }
  });
});
