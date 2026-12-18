// cspell:words appgrid ɵɵdefineComponent ɵɵelement ɵɵelementStart ɵɵelementEnd ɵɵdomElement ɵɵconditionalCreate Таблица
import * as compiler from '@angular/compiler';
import { describe, expect, it } from 'vitest';
import {
  componentSelectorsOf,
  couldSelectTag,
  matchesSelector,
  tagsWithoutComponent,
} from './component-hosts';

describe('componentSelectorsOf', () => {
  it("reads each component's selectors from its definition", () => {
    expect(
      componentSelectorsOf(
        `static ɵcmp = i0.ɵɵdefineComponent({ type: A, selectors: [["table", "appTable", ""], ["grid", 8, "wide"]], decls: 1 });
        static ɵcmp = i0.ɵɵdefineComponent({ type: B, selectors: [["card"]], decls: 1 });`,
      ),
    ).toEqual([['table', 'appTable', ''], ['grid', 8, 'wide'], ['card']]);
  });

  it("reads the selectors of a component whose name isn't ASCII", () => {
    // Angular 22 keeps a class's name as it is: `type: Таблица`.
    expect(
      componentSelectorsOf(
        'static ɵcmp = i0.ɵɵdefineComponent({ type: Таблица, selectors: [["table", "appTable", ""]], decls: 1 });',
      ),
    ).toEqual([['table', 'appTable', '']]);
  });

  it("leaves out a component's selectors it can't read", () => {
    // A definition written by hand, as the runtime's own tests write some.
    expect(
      componentSelectorsOf(
        'static ɵcmp = i0.ɵɵdefineComponent({ type: A, selectors: [[TAG]], decls: 1 });',
      ),
    ).toEqual([]);
  });

  it("leaves out a directive's", () => {
    expect(
      componentSelectorsOf(
        'static ɵdir = i0.ɵɵdefineDirective({ type: Modal, selectors: [["dialog", "modal", ""]] });',
      ),
    ).toEqual([]);
  });
});

describe('matchesSelector', () => {
  it('matches a bare tag by case', () => {
    expect(matchesSelector(['card'], 'card', [])).toBe(true);
    expect(matchesSelector(['appGrid'], 'appGrid', [])).toBe(true);
    expect(matchesSelector(['appGrid'], 'appgrid', [])).toBe(false);
  });

  it('matches an attribute, static or bound, with its value when the selector has one', () => {
    const selector = ['table', 'appTable', ''];
    expect(matchesSelector(selector, 'table', ['appTable', ''])).toBe(true);
    expect(
      matchesSelector(selector, 'table', ['title', 't', 3, 'appTable']),
    ).toBe(true);
    expect(matchesSelector(selector, 'table', [])).toBe(false);
    expect(matchesSelector(selector, 'grid', ['appTable', ''])).toBe(false);
    // `[kind=grid]`: Angular compares the value in lower case, and a bound
    // attribute has none.
    expect(
      matchesSelector(['table', 'kind', 'grid'], 'table', ['kind', 'Grid']),
    ).toBe(true);
    expect(
      matchesSelector(['table', 'kind', 'grid'], 'table', ['kind', 'list']),
    ).toBe(false);
    expect(
      matchesSelector(['table', 'kind', 'grid'], 'table', [3, 'kind']),
    ).toBe(false);
  });

  it("doesn't take a class's or a style's name for an attribute", () => {
    expect(matchesSelector(['table', 'wide', ''], 'table', [1, 'wide'])).toBe(
      false,
    );
    expect(
      matchesSelector(['table', 'color', ''], 'table', [2, 'color', 'red']),
    ).toBe(false);
  });

  it('matches classes in any case', () => {
    expect(matchesSelector(['grid', 8, 'wide'], 'grid', [1, 'Wide'])).toBe(
      true,
    );
    expect(matchesSelector(['grid', 8, 'wide'], 'grid', [1, 'narrow'])).toBe(
      false,
    );
    expect(
      matchesSelector(['grid', 8, 'wide'], 'grid', ['class', 'wide']),
    ).toBe(false);
  });

  it('matches a :not()', () => {
    const selector = ['grid', 3, 'wide', ''];
    expect(matchesSelector(selector, 'grid', [])).toBe(true);
    expect(matchesSelector(selector, 'grid', ['wide', ''])).toBe(false);
    // `:not(.wide)`
    expect(matchesSelector(['grid', 9, 'wide'], 'grid', [1, 'wide'])).toBe(
      false,
    );
    expect(matchesSelector(['grid', 9, 'wide'], 'grid', [1, 'narrow'])).toBe(
      true,
    );
  });

  it('matches a selector without a tag by its attributes, and an empty one never', () => {
    expect(
      matchesSelector(['', 'appTable', ''], 'table', ['appTable', '']),
    ).toBe(true);
    expect(matchesSelector([''], 'table', [])).toBe(false);
  });

  it('skips a namespaced attribute, and stops at the inline template attributes', () => {
    expect(
      matchesSelector(['svg', 'appIcon', ''], 'svg', [
        0,
        'http://www.w3.org/1999/xlink',
        'href',
        '#a',
        'appIcon',
        '',
      ]),
    ).toBe(true);
    expect(matchesSelector(['table', 'ngIf', ''], 'table', [4, 'ngIf'])).toBe(
      false,
    );
  });
});

describe('matchesSelector with selectors Angular compiled', () => {
  /**
   * A selector as Angular's compiler writes it in a definition.
   */
  const compiled = (selector: string) =>
    compiler.core.parseSelectorToR3Selector(selector)[0]!;

  it('matches a :not() of several parts only when every part does', () => {
    // `grid:not([wide].big)`: ["grid", 3, "wide", "", 8, "big"].
    const selector = compiled('grid:not([wide].big)');
    expect(matchesSelector(selector, 'grid', [])).toBe(true);
    expect(matchesSelector(selector, 'grid', ['wide', ''])).toBe(true);
    expect(matchesSelector(selector, 'grid', [1, 'big'])).toBe(true);
    expect(matchesSelector(selector, 'grid', ['wide', '', 1, 'big'])).toBe(
      false,
    );
  });

  it('matches several :not()s only when none of them matches', () => {
    // `grid:not(.a):not(.b)`: ["grid", 9, "a", 9, "b"].
    const selector = compiled('grid:not(.a):not(.b)');
    expect(matchesSelector(selector, 'grid', [1, 'c'])).toBe(true);
    expect(matchesSelector(selector, 'grid', [1, 'a'])).toBe(false);
    expect(matchesSelector(selector, 'grid', [1, 'b'])).toBe(false);
  });
});

describe('couldSelectTag', () => {
  it('is whether the selector names the tag, or no tag', () => {
    expect(couldSelectTag(['table', 'appTable', ''], 'table')).toBe(true);
    expect(couldSelectTag(['', 'appTable', ''], 'table')).toBe(true);
    expect(couldSelectTag(['grid'], 'table')).toBe(false);
    expect(couldSelectTag([''], 'table')).toBe(false);
  });
});

describe('tagsWithoutComponent', () => {
  it("leaves out the elements of a template it can't follow", () => {
    // A definition written by hand, whose template is declared elsewhere.
    expect(
      tagsWithoutComponent(
        `import * as i0 from "@angular/core";
const render = (rf, ctx) => { if (rf & 1) { i0.ɵɵelement(0, "table"); } };
export class App {
  static ɵcmp = i0.ɵɵdefineComponent({ type: App, selectors: [["app-root"]], decls: 1, vars: 0, template: render });
}`,
        'app.js',
        [['table', 'appTable', '']],
      ),
    ).toEqual(new Set());
  });

  const TABLE = [['table', 'appTable', '']];

  /**
   * A module whose component has these consts and creation instructions.
   */
  const moduleWith = (consts: string, elements: string, extra = '') =>
    `import * as i0 from "@angular/core";
${extra}
export class App {
  static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({ type: App, selectors: [["app-root"]], decls: 6, vars: 0, consts: ${consts}, template: function App_Template(rf, ctx) { if (rf & 1) {
      ${elements}
  } }, encapsulation: 2 });
}`;

  it('gives the tags of the elements no selector matches', () => {
    expect(
      tagsWithoutComponent(
        moduleWith(
          '[["appTable", ""]]',
          'i0.ɵɵelementStart(0, "table", 0)(1, "grid"); i0.ɵɵelementEnd()(); i0.ɵɵelement(2, "table");',
        ),
        'app.js',
        TABLE,
      ),
    ).toEqual(new Set(['grid', 'table']));
    expect(
      tagsWithoutComponent(
        moduleWith('[["appTable", ""]]', 'i0.ɵɵdomElement(0, "table", 0);'),
        'app.js',
        TABLE,
      ),
    ).toEqual(new Set());
  });

  it("reads the elements of a template's embedded views", () => {
    expect(
      tagsWithoutComponent(
        moduleWith(
          '[["r", ""], ["appTable", ""]]',
          'i0.ɵɵconditionalCreate(0, App_Conditional_0_Template, 2, 0, "table", 1);',
          `function App_Conditional_0_Template(rf, ctx) { if (rf & 1) {
    i0.ɵɵelement(0, "table", 1, 0)(1, "table", null, 0);
} }`,
        ),
        'app.js',
        TABLE,
      ),
    ).toEqual(new Set(['table']));
  });

  it("reads consts an i18n template's function returns", () => {
    expect(
      tagsWithoutComponent(
        moduleWith(
          '() => { let i18n_0; i18n_0 = $localize`Hi`; return [i18n_0, ["appTable", ""]]; }',
          'i0.ɵɵelement(0, "table", 1)(1, "grid", 1);',
        ),
        'app.js',
        TABLE,
      ),
    ).toEqual(new Set(['grid']));
  });

  it("leaves out an element whose attributes it can't read", () => {
    for (const [consts, elements] of [
      ['makeConsts()', 'i0.ɵɵelement(0, "table", 0);'],
      ['() => { return makeConsts(); }', 'i0.ɵɵelement(0, "table", 0);'],
      ['[attrs]', 'i0.ɵɵelement(0, "table", 0);'],
      ['[["appTable", value]]', 'i0.ɵɵelement(0, "table", 0);'],
      ['[]', 'i0.ɵɵelement(0, "table", 3);'],
      ['[["appTable", ""]]', 'i0.ɵɵelement(0, "table", index);'],
    ]) {
      expect(
        tagsWithoutComponent(moduleWith(consts!, elements!), 'app.js', TABLE),
      ).toEqual(new Set());
    }
  });
});
