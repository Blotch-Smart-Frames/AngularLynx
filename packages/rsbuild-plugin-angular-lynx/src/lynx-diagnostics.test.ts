// cspell:words ɵɵelement ɵɵrepeater ɵɵelementStart ɵɵtext ɵɵdomElement ɵɵdomElementStart ɵɵdomElementEnd
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createLynxDiagnosticsReporter,
  type LynxDiagnostic,
  readLynxDrawnTags,
  reportLynxDiagnostics,
  resolveHtmlElementChecks,
  scanCompiledOutputForHtmlElements as scanWith,
  scanCompiledOutputForStructuralIssues,
  scanSourcesForUnsupportedPatterns,
} from './lynx-diagnostics';

/**
 * The tags the runtime draws, each with its element: the runtime's own
 * drawn-tags.json, which the build reads from the runtime the app has.
 */
const DRAWN_TAGS: ReadonlyMap<string, string> = new Map(
  Object.entries(
    JSON.parse(
      fs.readFileSync(
        path.join(import.meta.dirname, '../../runtime/drawn-tags.json'),
        'utf-8',
      ),
    ) as Record<string, string>,
  ),
);

const scanCompiledOutputForHtmlElements = (
  fileCache: Map<string, string | Uint8Array>,
) => scanWith(fileCache, DRAWN_TAGS);

describe('scanCompiledOutputForHtmlElements', () => {
  it('detects HTML elements in compiled Angular output', () => {
    const fileCache = new Map<string, string>();
    fileCache.set(
      '/src/app/app.ts',
      `
      function AppComponent_Template(rf, ctx) {
        if (rf & 1) {
          i0.ɵɵelementStart(0, "table");
          i0.ɵɵtext(1, "Hello");
          i0.ɵɵelementEnd();
          i0.ɵɵelement(2, "pre");
        }
      }
    `,
    );

    const result = scanCompiledOutputForHtmlElements(fileCache);

    expect(result).toHaveLength(2);
    expect(result[0]!.message).toContain('<table>');
    expect(result[0]!.message).toContain('Use <view> instead');
    expect(result[0]!.category).toBe('html-element');
    expect(result[1]!.message).toContain('<pre>');
    expect(result[1]!.message).toContain('Use <text> instead');
  });

  it('detects a tag with characters besides letters, digits and hyphens', () => {
    // Under NO_ERRORS_SCHEMA, Angular 22 compiles <dialog_box>, <my.tag> and
    // <a$b> as they are, and the runtime draws each as a plain view.
    const fileCache = new Map<string, string>([
      [
        '/src/app/app.ts',
        `i0.ɵɵdomElement(0, "dialog_box")(1, "my.tag")(2, "a$b");
        i0.ɵɵrepeaterCreate(3, App_For_4_Template, 1, 0, "list_row", null, i0.ɵɵrepeaterTrackByIdentity);`,
      ],
    ]);

    expect(
      scanCompiledOutputForHtmlElements(fileCache).map((d) => d.message),
    ).toEqual([
      expect.stringContaining('<dialog_box> is not a Lynx element'),
      expect.stringContaining('<my.tag> is not a Lynx element'),
      expect.stringContaining('<a$b> is not a Lynx element'),
      expect.stringContaining('<list_row> is not a Lynx element'),
    ]);
  });

  it('detects HTML elements in the DOM-only instructions of a component without imports', () => {
    const fileCache = new Map<string, string>();
    fileCache.set(
      '/src/app/plain.ts',
      `
      function Plain_Template(rf, ctx) {
        if (rf & 1) {
          i0.ɵɵdomElementStart(0, "table")(1, "view");
          i0.ɵɵdomElement(2, "td");
          i0.ɵɵdomElementEnd();
        }
      }
    `,
    );

    const result = scanCompiledOutputForHtmlElements(fileCache);

    expect(result.map((d) => d.message)).toEqual([
      expect.stringContaining('<table> is not a Lynx element'),
      expect.stringContaining('<td> is not a Lynx element. Use <view>'),
    ]);
  });

  it('does not warn for valid Lynx elements', () => {
    const fileCache = new Map<string, string>();
    fileCache.set(
      '/src/app/app.ts',
      `
      i0.ɵɵelementStart(0, "view");
      i0.ɵɵelement(1, "text");
      i0.ɵɵelement(2, "image");
      i0.ɵɵelement(3, "input");
      i0.ɵɵelement(4, "textarea");
      i0.ɵɵelement(5, "svg");
    `,
    );

    const result = scanCompiledOutputForHtmlElements(fileCache);
    expect(result).toHaveLength(0);
  });

  it('does not warn for the tags the runtime draws as Lynx elements', () => {
    // Lynx's own and the HTML tags it maps (div, span, img…): a tag there
    // renders, as itself or a view, text or image, so a warning would be
    // wrong.
    const tags = [...DRAWN_TAGS.keys()];
    expect(tags).toEqual(
      expect.arrayContaining(['div', 'span', 'p', 'button', 'img', 'view']),
    );
    const fileCache = new Map<string, string>([
      [
        '/src/app/app.ts',
        tags.map((tag, i) => `i0.ɵɵelement(${i}, "${tag}");`).join('\n'),
      ],
    ]);

    expect(scanCompiledOutputForHtmlElements(fileCache)).toEqual([]);
  });

  // Issue L1 of the Cairn Stack: only the tags with a suggestion were
  // reported, so a <dialog> or a <meter>, which the runtime draws as a plain
  // view as it does a <table>, built without a word.
  it('reports every other tag without a hyphen, which the runtime draws as a plain <view>', () => {
    const fileCache = new Map<string, string>([
      [
        path.join(process.cwd(), 'src/app/app.ts'),
        `
        i0.ɵɵelementStart(0, "dialog");
        i0.ɵɵtext(1, "dialog");
        i0.ɵɵelementEnd();
        i0.ɵɵelement(2, "meter", 0);
        i0.ɵɵelementStart(3, "p");
        i0.ɵɵtext(4, "para");
        i0.ɵɵelementEnd();
        `,
      ],
    ]);

    expect(
      scanCompiledOutputForHtmlElements(fileCache).map((d) => d.message),
    ).toEqual([
      `${path.join('src', 'app', 'app.ts')}: <dialog> is not a Lynx element: the runtime draws it as a plain <view>.`,
      `${path.join('src', 'app', 'app.ts')}: <meter> is not a Lynx element: the runtime draws it as a plain <view>.`,
    ]);
  });

  it('reports a tag named as an Object property, with no suggestion', () => {
    const fileCache = new Map<string, string>([
      ['/src/app/app.ts', 'i0.ɵɵelement(0, "constructor");'],
    ]);

    expect(
      scanCompiledOutputForHtmlElements(fileCache).map((d) => d.message),
    ).toEqual([
      expect.stringContaining(
        '<constructor> is not a Lynx element: the runtime draws it as a plain <view>.',
      ),
    ]);
  });

  it("reports an SVG element's children, which the runtime draws as plain views", () => {
    // Angular compiles them as elements after ɵɵnamespaceSVG(); the
    // renderer creates them as any other tag.
    const fileCache = new Map<string, string>([
      [
        '/src/app/app.ts',
        `
        i0.ɵɵnamespaceSVG();
        i0.ɵɵelementStart(0, "svg");
        i0.ɵɵelement(1, "path", 0);
        i0.ɵɵelementEnd();
        `,
      ],
    ]);

    expect(
      scanCompiledOutputForHtmlElements(fileCache).map((d) => d.message),
    ).toEqual([expect.stringContaining('<path> is not a Lynx element')]);
  });

  it("reports an SVG element's camel-case children, whose names Angular keeps", () => {
    // SVG names are case-sensitive, and the runtime looks a tag up as
    // Angular passes it, so these fall back to plain views as <path> does.
    const fileCache = new Map<string, string>([
      [
        '/src/app/app.ts',
        `
        i0.ɵɵnamespaceSVG();
        i0.ɵɵelementStart(0, "svg");
        i0.ɵɵelementStart(1, "linearGradient")(2, "clipPath");
        i0.ɵɵelement(3, "foreignObject");
        i0.ɵɵelementEnd()();
        i0.ɵɵelementEnd();
        `,
      ],
    ]);

    expect(
      scanCompiledOutputForHtmlElements(fileCache).map((d) => d.message),
    ).toEqual([
      expect.stringContaining('<linearGradient> is not a Lynx element'),
      expect.stringContaining('<clipPath> is not a Lynx element'),
      expect.stringContaining('<foreignObject> is not a Lynx element'),
    ]);
  });

  it('reports an HTML tag written in capitals, which the runtime only draws lowercase', () => {
    // Angular accepts <DIV> and passes it to the renderer as written, and
    // the runtime matches tags by case.
    const fileCache = new Map<string, string>([
      ['/src/app/app.ts', 'i0.ɵɵelement(0, "DIV"); i0.ɵɵelement(1, "TABLE");'],
    ]);

    expect(
      scanCompiledOutputForHtmlElements(fileCache).map((d) => d.message),
    ).toEqual([
      expect.stringContaining(
        '<DIV> is drawn as a plain <view>: the runtime matches tags by case, so write <div>.',
      ),
      expect.stringContaining(
        '<TABLE> is not a Lynx element. Use <view> instead.',
      ),
    ]);
  });

  it("doesn't report a component's tag, whose host is meant to be a view", () => {
    // A component whose selector has no hyphen, in another file: Angular
    // writes its selectors into its definition.
    const fileCache = new Map<string, string>([
      [
        '/src/app/card.ts',
        `static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({ type: Card, selectors: [["card"], ["", "card", ""]], decls: 2, vars: 0, template: function Card_Template(rf, ctx) {} });`,
      ],
      [
        '/src/app/app.ts',
        `static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({ type: App, selectors: [["app-root"], ["", "foo", ""]], decls: 2, vars: 0, template: function App_Template(rf, ctx) { if (rf & 1) {
            i0.ɵɵelement(0, "card");
            i0.ɵɵelement(1, "dialog");
        } } });
        static ɵdir = /*@__PURE__*/ i0.ɵɵdefineDirective({ type: Modal, selectors: [["dialog", "modal", ""]] });`,
      ],
    ]);

    // A directive on a tag leaves the tag as it is.
    expect(
      scanCompiledOutputForHtmlElements(fileCache).map((d) => d.message),
    ).toEqual([expect.stringContaining('<dialog> is not a Lynx element')]);
  });

  /**
   * A file defining a component with these compiled selectors.
   */
  const componentWith = (selectors: string): string =>
    `static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({ type: Cmp, selectors: ${selectors}, decls: 1, vars: 0, template: function Cmp_Template(rf, ctx) {} });`;

  /**
   * A file defining a component whose template makes these elements (its
   * creation instructions, as Angular compiles them), with these consts.
   */
  const appWith = (elements: string, consts: string): string =>
    `static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({ type: App, selectors: [["app-root"]], decls: 9, vars: 0, consts: ${consts}, template: function App_Template(rf, ctx) { if (rf & 1) {
            ${elements}
        } }, dependencies: [Cmp] });`;

  /**
   * The tags reported for a template's elements, beside a component.
   */
  const reportedBeside = (
    selectors: string,
    elements: string,
    consts = '[]',
  ): string[] =>
    scanCompiledOutputForHtmlElements(
      new Map([
        ['/src/app/cmp.ts', componentWith(selectors)],
        ['/src/app/app.ts', appWith(elements, consts)],
      ]),
    ).map((d) => /<(\w+)>/.exec(d.message)![1]!);

  it('reports a bare tag a component selects only with other constraints', () => {
    // `table[appTable]` matches <table appTable>, not a bare <table>, which
    // still falls back to a plain view.
    expect(
      reportedBeside(
        '[["table", "appTable", ""]]',
        'i0.ɵɵelement(0, "table");',
      ),
    ).toEqual(['table']);
    // A class (`grid.wide`) constrains it too.
    expect(
      reportedBeside('[["grid", 8, "wide"]]', 'i0.ɵɵelement(0, "grid");'),
    ).toEqual(['grid']);
  });

  it("doesn't report an element a component's selector matches by its attributes", () => {
    // <table appTable>, which Angular makes the component's host.
    expect(
      reportedBeside(
        '[["table", "appTable", ""]]',
        'i0.ɵɵelement(0, "table", 0);',
        '[["appTable", ""]]',
      ),
    ).toEqual([]);
    // <table [appTable]="x">: a binding's name matches an attribute too.
    expect(
      reportedBeside(
        '[["table", "appTable", ""]]',
        'i0.ɵɵelement(0, "table", 0);',
        '[["title", "t", 3, "appTable"]]',
      ),
    ).toEqual([]);
    // A selector without a tag (`[appTable]`) matches it as well.
    expect(
      reportedBeside(
        '[["", "appTable", ""]]',
        'i0.ɵɵelement(0, "table", 0);',
        '[["appTable", ""]]',
      ),
    ).toEqual([]);
  });

  it("doesn't report an element a component's selector matches by its classes", () => {
    // <grid class="wide">, selected by `grid.wide`.
    expect(
      reportedBeside(
        '[["grid", 8, "wide"]]',
        'i0.ɵɵelement(0, "grid", 0);',
        '[[1, "wide"]]',
      ),
    ).toEqual([]);
  });

  it("matches a component's :not() as Angular does", () => {
    // `grid:not([wide])` selects a <grid> without the attribute, not one with.
    expect(
      reportedBeside('[["grid", 3, "wide", ""]]', 'i0.ɵɵelement(0, "grid");'),
    ).toEqual([]);
    expect(
      reportedBeside(
        '[["grid", 3, "wide", ""]]',
        'i0.ɵɵelement(0, "grid", 0);',
        '[["wide", ""]]',
      ),
    ).toEqual(['grid']);
  });

  it("reports a tag once some element of it isn't a component's host", () => {
    // <table appTable> and a bare <table>, in one template.
    expect(
      reportedBeside(
        '[["table", "appTable", ""]]',
        'i0.ɵɵelement(0, "table", 0)(1, "table");',
        '[["appTable", ""]]',
      ),
    ).toEqual(['table']);
  });

  it("doesn't report an element whose attributes can't be read, when a component selects its tag", () => {
    // Consts the scan can't read: it errs towards a missed warning, never a
    // build `'error'` fails for a valid template.
    expect(
      reportedBeside(
        '[["table", "appTable", ""]]',
        'i0.ɵɵelement(0, "table", 0);',
        'makeConsts()',
      ),
    ).toEqual([]);
    // An element outside any component definition the scan reads.
    expect(
      scanCompiledOutputForHtmlElements(
        new Map([
          ['/src/app/cmp.ts', componentWith('[["table", "appTable", ""]]')],
          ['/src/app/app.ts', 'i0.ɵɵelement(0, "table", 0);'],
        ]),
      ),
    ).toEqual([]);
  });

  it("doesn't report a tag a component selects bare", () => {
    expect(reportedBeside('[["card"]]', 'i0.ɵɵelement(0, "card");')).toEqual(
      [],
    );
    // Angular keeps a selector's case, as it does a template's tag.
    expect(
      reportedBeside('[["appGrid"]]', 'i0.ɵɵelement(0, "appGrid");'),
    ).toEqual([]);
  });

  it("doesn't report a tag one of a component's selectors selects bare", () => {
    // `table[appTable], grid`: only grid is a bare tag.
    expect(
      reportedBeside(
        '[["table", "appTable", ""], ["grid"]]',
        'i0.ɵɵelement(0, "table")(1, "grid");',
      ),
    ).toEqual(['table']);
  });

  it('reports from the tags the runtime draws, not from the suggestions', () => {
    // A runtime that drew <table> itself would need no warning for it.
    const fileCache = new Map<string, string>([
      ['/src/app/app.ts', 'i0.ɵɵelement(0, "table"); i0.ɵɵelement(1, "tr");'],
    ]);

    expect(
      scanWith(fileCache, new Map([...DRAWN_TAGS, ['table', 'view']])).map(
        (d) => d.message,
      ),
    ).toEqual([expect.stringContaining('<tr> is not a Lynx element')]);
  });

  it('does not warn for hyphenated elements (Lynx or Angular components)', () => {
    const fileCache = new Map<string, string>();
    fileCache.set(
      '/src/app/app.ts',
      `
      i0.ɵɵelementStart(0, "scroll-view");
      i0.ɵɵelement(1, "list-item");
      i0.ɵɵelement(2, "app-header");
      i0.ɵɵelement(3, "router-outlet");
    `,
    );

    const result = scanCompiledOutputForHtmlElements(fileCache);
    expect(result).toHaveLength(0);
  });

  it('deduplicates warnings per file', () => {
    const fileCache = new Map<string, string>();
    fileCache.set(
      '/src/app/app.ts',
      `
      i0.ɵɵelementStart(0, "table");
      i0.ɵɵelementEnd();
      i0.ɵɵelementStart(1, "table");
      i0.ɵɵelementEnd();
      i0.ɵɵelementStart(2, "table");
      i0.ɵɵelementEnd();
    `,
    );

    const result = scanCompiledOutputForHtmlElements(fileCache);
    expect(result).toHaveLength(1);
  });

  it('skips node_modules files', () => {
    const fileCache = new Map<string, string>();
    fileCache.set(
      '/node_modules/@angular/material/button.js',
      `i0.ɵɵelementStart(0, "table");`,
    );

    const result = scanCompiledOutputForHtmlElements(fileCache);
    expect(result).toHaveLength(0);
  });

  it('reports elements with no Lynx equivalent differently', () => {
    const fileCache = new Map<string, string>();
    fileCache.set('/src/app/app.ts', `i0.ɵɵelement(0, "iframe");`);

    const result = scanCompiledOutputForHtmlElements(fileCache);

    expect(result).toHaveLength(1);
    expect(result[0]!.message).toContain('<iframe>');
    expect(result[0]!.message).toContain('no Lynx equivalent');
  });

  it('handles Uint8Array contents', () => {
    const fileCache = new Map<string, string | Uint8Array>();
    const code = `i0.ɵɵelementStart(0, "table");`;
    fileCache.set('/src/app/app.ts', Buffer.from(code));

    const result = scanCompiledOutputForHtmlElements(fileCache);
    expect(result).toHaveLength(1);
    expect(result[0]!.message).toContain('<table>');
  });

  it('detects elements emitted via ɵɵrepeaterCreate (@for single root)', () => {
    const fileCache = new Map<string, string>();
    fileCache.set(
      '/src/app/app.ts',
      // The @for insertion-point optimization emits the root tag through
      // ɵɵrepeaterCreate rather than ɵɵelementStart.
      `i0.ɵɵrepeaterCreate(0, AppComponent_For_1_Template, 2, 1, "table", null);`,
    );

    const result = scanCompiledOutputForHtmlElements(fileCache);

    expect(result).toHaveLength(1);
    expect(result[0]!.message).toContain('<table>');
  });

  it('detects text-replacement elements', () => {
    const fileCache = new Map<string, string>();
    fileCache.set(
      '/src/app/app.ts',
      `
      i0.ɵɵelementStart(0, "pre");
      i0.ɵɵelementStart(1, "legend");
      i0.ɵɵelement(2, "caption");
    `,
    );

    const result = scanCompiledOutputForHtmlElements(fileCache);

    expect(result).toHaveLength(3);
    for (const d of result) {
      expect(d.message).toContain('Use <text> instead');
    }
  });
});

describe('scanCompiledOutputForStructuralIssues', () => {
  it('detects list-item without list parent', () => {
    const fileCache = new Map<string, string>();
    fileCache.set(
      '/src/app/app.ts',
      `
      i0.ɵɵelementStart(0, "view");
      i0.ɵɵelementStart(1, "list-item");
      i0.ɵɵelementEnd();
      i0.ɵɵelementEnd();
    `,
    );

    const result = scanCompiledOutputForStructuralIssues(fileCache);

    expect(result).toHaveLength(1);
    expect(result[0]!.message).toContain('<list-item>');
    expect(result[0]!.message).toContain('without a <list> parent');
    expect(result[0]!.category).toBe('structural');
  });

  it('leaves alone a component whose host is a list, among its selectors', () => {
    const fileCache = new Map<string, string>();
    fileCache.set(
      '/src/app/bar-scroll.ts',
      `
      static ɵcmp = i0.ɵɵdefineComponent({ type: BarScroll, selectors: [["scroll-view", "ui-bar-scroll", ""], ["list", "ui-bar-scroll", ""]], decls: 2 });
      i0.ɵɵelementStart(0, "list-item");
      i0.ɵɵelementEnd();
    `,
    );
    fileCache.set(
      '/src/app/feed.ts',
      `
      static ɵcmp = i0.ɵɵdefineComponent({ type: Feed, selectors: [["list", "app-feed", ""]], decls: 2 });
      i0.ɵɵelementStart(0, "list-item");
      i0.ɵɵelementEnd();
    `,
    );
    // A list elsewhere in the selector, or another element's, doesn't count.
    fileCache.set(
      '/src/app/row.ts',
      `
      static ɵcmp = i0.ɵɵdefineComponent({ type: Row, selectors: [["app-row"], ["view", "list", ""]], decls: 2 });
      i0.ɵɵelementStart(0, "list-item");
      i0.ɵɵelementEnd();
    `,
    );

    const result = scanCompiledOutputForStructuralIssues(fileCache);

    expect(result.map((d) => d.file)).toEqual(['/src/app/row.ts']);
  });

  it('detects list-item without list from Uint8Array contents', () => {
    const fileCache = new Map<string, string | Uint8Array>();
    const code = `
      i0.ɵɵelementStart(0, "view");
      i0.ɵɵelementStart(1, "list-item");
      i0.ɵɵelementEnd();
      i0.ɵɵelementEnd();
    `;
    fileCache.set('/src/app/app.ts', Buffer.from(code));

    const result = scanCompiledOutputForStructuralIssues(fileCache);

    expect(result).toHaveLength(1);
    expect(result[0]!.message).toContain('<list-item>');
  });

  it('does not warn when list-item is inside list', () => {
    const fileCache = new Map<string, string>();
    fileCache.set(
      '/src/app/app.ts',
      `
      i0.ɵɵelementStart(0, "list");
      i0.ɵɵelementStart(1, "list-item");
      i0.ɵɵelementEnd();
      i0.ɵɵelementEnd();
    `,
    );

    const result = scanCompiledOutputForStructuralIssues(fileCache);
    expect(result).toHaveLength(0);
  });

  it('skips node_modules files', () => {
    const fileCache = new Map<string, string>();
    fileCache.set(
      '/node_modules/some-lib/index.js',
      `i0.ɵɵelementStart(0, "list-item");`,
    );

    const result = scanCompiledOutputForStructuralIssues(fileCache);
    expect(result).toHaveLength(0);
  });
});

describe('scanSourcesForUnsupportedPatterns', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('detects ViewEncapsulation.ShadowDom', () => {
    vi.spyOn(fs, 'readFileSync').mockReturnValue(`
      import { Component, ViewEncapsulation } from '@angular/core';
      @Component({
        encapsulation: ViewEncapsulation.ShadowDom,
        template: '<view></view>',
      })
      export class Example {}
    `);

    const result = scanSourcesForUnsupportedPatterns(['/src/app/my.ts']);

    expect(result).toHaveLength(1);
    expect(result[0]!.message).toContain('ViewEncapsulation.ShadowDom');
    expect(result[0]!.message).toContain('not supported in Lynx');
    expect(result[0]!.category).toBe('structural');
  });

  it('does not warn for ViewEncapsulation.Emulated', () => {
    vi.spyOn(fs, 'readFileSync').mockReturnValue(`
      import { Component, ViewEncapsulation } from '@angular/core';
      @Component({
        encapsulation: ViewEncapsulation.Emulated,
        template: '<view></view>',
      })
      export class Example {}
    `);

    const result = scanSourcesForUnsupportedPatterns(['/src/app/my.ts']);
    expect(result).toHaveLength(0);
  });

  it('skips node_modules files', () => {
    const readSpy = vi.spyOn(fs, 'readFileSync');

    const result = scanSourcesForUnsupportedPatterns([
      '/node_modules/@angular/material/dialog.ts',
    ]);

    expect(result).toHaveLength(0);
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('handles unreadable files gracefully', () => {
    vi.spyOn(fs, 'readFileSync').mockImplementation(() => {
      throw new Error('ENOENT');
    });

    const result = scanSourcesForUnsupportedPatterns(['/src/app/missing.ts']);
    expect(result).toHaveLength(0);
  });
});

describe('reportLynxDiagnostics', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does nothing when there are no diagnostics', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    reportLynxDiagnostics([]);

    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('groups HTML element warnings under a header', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    reportLynxDiagnostics([
      {
        file: '/src/app.ts',
        message:
          'src/app.ts: <table> is not a Lynx element. Use <view> instead.',
        category: 'html-element',
      },
      {
        file: '/src/app.ts',
        message:
          'src/app.ts: <iframe> has no Lynx equivalent and will not render correctly.',
        category: 'html-element',
      },
    ]);

    expect(warnSpy).toHaveBeenCalledWith(
      '[Lynx] HTML elements detected in templates:',
    );
  });

  it('groups structural warnings under a header', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    reportLynxDiagnostics([
      {
        file: '/src/modal.ts',
        message:
          'src/modal.ts: ViewEncapsulation.ShadowDom is not supported in Lynx (falls back to None). Use Emulated instead.',
        category: 'structural',
      },
    ]);

    expect(warnSpy).toHaveBeenCalledWith('[Lynx] Structural issues:');
  });

  it('groups capped texts without an ellipsis under a header that says why', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    reportLynxDiagnostics([
      {
        file: '/src/row.ts',
        message:
          'src/row.ts:8:7: <text> sets text-maxline without text-overflow: ellipsis. Add the text-ellipsis class.',
        category: 'text',
      },
    ]);

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\[Lynx\] Capped text without an ellipsis .*Android draws the lines past it/,
      ),
    );
    expect(warnSpy).toHaveBeenCalledWith(
      '  src/row.ts:8:7: <text> sets text-maxline without text-overflow: ellipsis. Add the text-ellipsis class.',
    );
  });

  it("groups each <list recycle> @for the build couldn't rewrite under a header", () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    reportLynxDiagnostics([
      {
        file: '/src/contacts.ts',
        message:
          "src/contacts.html:9:3: This @for in a <list recycle> builds every item's view, as @for does elsewhere: its body has 2 roots, and needs to be one <list-item>.",
        category: 'list',
      },
    ]);

    expect(warnSpy).toHaveBeenCalledWith(
      '[Lynx] <list recycle> items that are built up front, as @for builds them, rather than recycled:',
    );
    expect(warnSpy).toHaveBeenCalledWith(
      "  src/contacts.html:9:3: This @for in a <list recycle> builds every item's view, as @for does elsewhere: its body has 2 roots, and needs to be one <list-item>.",
    );
  });
});

describe('createLynxDiagnosticsReporter', () => {
  const diagnostic = (file: string): LynxDiagnostic => ({
    file,
    message: `${file}: <table> is not a Lynx element. Use <view> instead.`,
    category: 'html-element',
  });
  const modules = (...files: (string | undefined)[]) =>
    files.map((file) => ({ nameForCondition: () => file }));

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports only the diagnostics of files in the bundle', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reporter = createLynxDiagnosticsReporter();

    // A shared library's web component, reached only through a type import,
    // is compiled by Angular but never bundled by rspack.
    reporter.collect([
      diagnostic('/repo/src/app/rendered.ts'),
      diagnostic('/repo/libs/common/page-frame.ts'),
    ]);
    reporter.report(
      modules('/repo/src/app/rendered.ts', '/repo/src/main.ts', undefined),
    );

    expect(warnSpy.mock.calls).toEqual([
      ['[Lynx] HTML elements detected in templates:'],
      [
        '  /repo/src/app/rendered.ts: <table> is not a Lynx element. Use <view> instead.',
      ],
    ]);
  });

  it('matches files whatever form their paths take', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reporter = createLynxDiagnosticsReporter();

    reporter.collect([diagnostic('/repo/src/./app.ts')]);
    reporter.report(modules('/repo/src/lib/../app.ts'));

    expect(warnSpy).toHaveBeenCalledWith(
      '[Lynx] HTML elements detected in templates:',
    );
  });

  it('drops a diagnostic a stylesheet in the bundle excuses', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const readSpy = vi.spyOn(fs, 'readFileSync').mockImplementation((file) => {
      if (file === path.normalize('/repo/src/styles.css')) {
        return '.summary { text-overflow: ellipsis; }';
      }
      throw new Error('ENOENT');
    });
    const reporter = createLynxDiagnosticsReporter();
    const capped = (name: string): LynxDiagnostic => ({
      file: '/repo/src/app.ts',
      message: `<text class="${name}"> sets text-maxline without text-overflow: ellipsis.`,
      category: 'text',
      excusedByStylesheet: (css) => css.includes(`.${name} `),
    });

    reporter.collect([capped('summary'), capped('title')]);
    reporter.report(
      modules(
        '/repo/src/app.ts',
        '/repo/src/styles.css',
        // In the bundle, but gone from the disk.
        '/repo/src/deleted.scss',
      ),
    );

    expect(warnSpy.mock.calls.flat()).toEqual([
      expect.stringContaining('Capped text without an ellipsis'),
      '  <text class="title"> sets text-maxline without text-overflow: ellipsis.',
    ]);
    // Each stylesheet once, and no other file.
    expect(readSpy.mock.calls.map(([file]) => file)).toEqual([
      path.normalize('/repo/src/styles.css'),
      path.normalize('/repo/src/deleted.scss'),
    ]);
  });

  it('reads no stylesheet when no diagnostic asks', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const readSpy = vi.spyOn(fs, 'readFileSync');
    const reporter = createLynxDiagnosticsReporter();

    reporter.collect([diagnostic('/repo/src/app.ts')]);
    reporter.report(modules('/repo/src/app.ts', '/repo/src/styles.css'));

    expect(readSpy).not.toHaveBeenCalled();
  });

  it('reports each compile once, and nothing before the first compile', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reporter = createLynxDiagnosticsReporter();

    reporter.report(modules('/repo/src/app.ts'));
    expect(warnSpy).not.toHaveBeenCalled();

    reporter.collect([diagnostic('/repo/src/app.ts')]);
    reporter.report(modules('/repo/src/app.ts'));
    // A rebuild without an Angular compile, e.g. a global CSS edit.
    reporter.report(modules('/repo/src/app.ts'));

    expect(warnSpy).toHaveBeenCalledTimes(2);
  });

  describe('with htmlElementChecks', () => {
    const structural: LynxDiagnostic = {
      file: '/repo/src/app.ts',
      message: '/repo/src/app.ts: ViewEncapsulation.ShadowDom is not supported',
      category: 'structural',
    };

    it("'warning' prints the tags, and fails nothing", () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const reporter = createLynxDiagnosticsReporter('warning');

      reporter.collect([diagnostic('/repo/src/app.ts')]);

      expect(reporter.report(modules('/repo/src/app.ts'))).toEqual([]);
      expect(warnSpy).toHaveBeenCalledWith(
        '[Lynx] HTML elements detected in templates:',
      );
    });

    it("'error' returns the tags as the errors that fail the build, and prints the rest", () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const reporter = createLynxDiagnosticsReporter('error');

      reporter.collect([
        diagnostic('/repo/src/app.ts'),
        diagnostic('/repo/libs/unbundled.ts'),
        structural,
      ]);
      const errors = reporter.report(modules('/repo/src/app.ts'));

      expect(errors).toEqual([
        expect.objectContaining({
          name: 'LynxHtmlElementError',
          message:
            '/repo/src/app.ts: <table> is not a Lynx element. Use <view> instead.',
          hideStack: true,
        }),
      ]);
      expect(errors[0]).toBeInstanceOf(Error);
      expect(warnSpy.mock.calls.flat()).toEqual([
        '[Lynx] Structural issues:',
        '  /repo/src/app.ts: ViewEncapsulation.ShadowDom is not supported',
      ]);
    });

    it("'error' fails every build until the next compile, as Angular's errors do", () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const reporter = createLynxDiagnosticsReporter('error');

      reporter.collect([diagnostic('/repo/src/app.ts')]);
      reporter.report(modules('/repo/src/app.ts'));
      // A rebuild without an Angular compile, e.g. a global CSS edit.
      expect(reporter.report(modules('/repo/src/app.ts'))).toHaveLength(1);

      reporter.collect([]);
      expect(reporter.report(modules('/repo/src/app.ts'))).toEqual([]);
    });

    it("'off' reports no tag", () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const reporter = createLynxDiagnosticsReporter('off');

      reporter.collect([diagnostic('/repo/src/app.ts'), structural]);

      expect(reporter.report(modules('/repo/src/app.ts'))).toEqual([]);
      expect(warnSpy.mock.calls.flat()).toEqual([
        '[Lynx] Structural issues:',
        '  /repo/src/app.ts: ViewEncapsulation.ShadowDom is not supported',
      ]);
    });
  });
});

describe('resolveHtmlElementChecks', () => {
  it("is 'warning' without an option", () => {
    expect(resolveHtmlElementChecks(undefined, undefined)).toBe('warning');
    expect(resolveHtmlElementChecks(undefined, {})).toBe('warning');
  });

  it("takes angular.json's build option, which the plugin's own option replaces", () => {
    expect(
      resolveHtmlElementChecks(undefined, { htmlElementChecks: 'error' }),
    ).toBe('error');
    expect(
      resolveHtmlElementChecks('off', { htmlElementChecks: 'error' }),
    ).toBe('off');
  });

  it('throws for a level that is none of the three', () => {
    expect(() =>
      resolveHtmlElementChecks(undefined, { htmlElementChecks: 'loud' }),
    ).toThrow(
      `pluginAngularLynx(): htmlElementChecks must be 'warning', 'error' or 'off', not "loud".`,
    );
  });
});

describe('readLynxDrawnTags', () => {
  const roots: string[] = [];
  const makeRoot = (files: Record<string, string>): string => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynx-drawn-tags-'));
    roots.push(root);
    fs.writeFileSync(path.join(root, 'package.json'), '{}');
    for (const [file, contents] of Object.entries(files)) {
      const full = path.join(root, 'node_modules/@blotch/angular-lynx', file);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, contents);
    }
    return root;
  };
  const manifest = JSON.stringify({
    name: '@blotch/angular-lynx',
    exports: {
      './package.json': './package.json',
      './drawn-tags.json': './drawn-tags.json',
    },
  });

  afterEach(() => {
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reads the drawn tags of the runtime the app resolves, each with its element', () => {
    const root = makeRoot({
      'package.json': manifest,
      'drawn-tags.json': JSON.stringify({ div: 'view', view: 'view' }),
    });

    expect(readLynxDrawnTags(root)).toEqual(
      new Map([
        ['div', 'view'],
        ['view', 'view'],
      ]),
    );
  });

  it("is undefined when the runtime or its drawn-tags.json can't be read", () => {
    // No runtime installed.
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'lynx-drawn-tags-'));
    roots.push(empty);
    expect(readLynxDrawnTags(empty)).toBeUndefined();
    // A runtime from before the file.
    expect(
      readLynxDrawnTags(
        makeRoot({
          'package.json': JSON.stringify({
            name: '@blotch/angular-lynx',
            exports: { './package.json': './package.json' },
          }),
        }),
      ),
    ).toBeUndefined();
    // A file that isn't an object of tags.
    for (const contents of ['[]', 'null', '{"div": 1}', '{']) {
      expect(
        readLynxDrawnTags(
          makeRoot({ 'package.json': manifest, 'drawn-tags.json': contents }),
        ),
        contents,
      ).toBeUndefined();
    }
  });
});
