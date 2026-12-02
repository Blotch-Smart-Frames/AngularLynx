// cspell:words ɵLynxListItemsPipe
import * as compiler from '@angular/compiler';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  type CopyOptions,
  copyRecyclingComponents,
  mayRecycleIn,
} from './list-recycle-component.js';

const FILE = '/app/src/app/contacts.ts';

const LIST =
  '<list recycle>@for (c of cs; track c.id) {<list-item></list-item>}</list>';
const REWRITTEN =
  '<list ><list-item *lynxListFor="let c of cs; trackBy: ($index, c) => c.id; let $index = index; let $count = count; let $first = first; let $last = last; let $even = even; let $odd = odd"></list-item></list>';
const LIST_FOR_IMPORT =
  "import { LynxListFor as ɵLynxRecycleListFor } from '@blotch/angular-lynx';\n";

const copyOf = (
  source: string,
  {
    files = {},
    file = FILE,
  }: { files?: Record<string, string>; file?: string } = {},
) =>
  copyRecyclingComponents(compiler, {
    file,
    source,
    copyFile: file.replace('/app/', '/app/.cache/'),
    templateCopyOf: (template) => template.replace('/app/', '/app/.cache/'),
    readFile: (name) => files[name],
  } satisfies CopyOptions);

/**
 * The cooked text of each of the copy's template literals.
 */
const templatesIn = (source: string): string[] => {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'template' &&
      (ts.isStringLiteral(node.initializer) ||
        ts.isNoSubstitutionTemplateLiteral(node.initializer))
    ) {
      found.push(node.initializer.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('copy.ts', source, ts.ScriptTarget.Latest, true));
  return found;
};

describe('mayRecycleIn', () => {
  it("checks the file's text, and its templateUrls'", () => {
    const files = { '/app/src/app/list.html': LIST };
    const read = (name: string) => files[name as keyof typeof files];
    expect(mayRecycleIn(FILE, `template: '${LIST}'`, read)).toBe(true);
    expect(mayRecycleIn(FILE, `templateUrl: './list.html'`, read)).toBe(true);
    expect(mayRecycleIn(FILE, `'templateUrl': './list.html'`, read)).toBe(true);
    expect(mayRecycleIn(FILE, `templateUrl: "./missing.html"`, read)).toBe(
      false,
    );
    expect(mayRecycleIn(FILE, `template: '<view></view>'`, read)).toBe(false);
  });
});

describe('copyRecyclingComponents', () => {
  it('rewrites an inline template, imports LynxListFor, and makes relative imports absolute', () => {
    const source = `import { Component } from '@angular/core';
import { Row } from './row';
@Component({
  selector: 'app-contacts',
  template: \`${LIST}\`,
  imports: [Row],
})
export class Contacts {}`;
    const { copy, warnings } = copyOf(source);
    expect(warnings).toEqual([]);
    expect(copy!.source).toBe(`import { Component } from '@angular/core';
import { Row } from '/app/src/app/row';
@Component({
  selector: 'app-contacts',
  template: \`${REWRITTEN}\`,
  imports: [Row, ɵLynxRecycleListFor],
})
export class Contacts {}
${LIST_FOR_IMPORT}`);
    expect(copy!.specifiers).toEqual(new Map([['/app/src/app/row', './row']]));
    expect(copy!.templates).toEqual([]);
  });

  it('escapes the rewrite for the literal it goes in', () => {
    // A backslash, in a template literal: `'it\\'s'` in the copy's source.
    const quoted = LIST.replace(
      '<list-item>',
      `<list-item reuse-identifier="it's">`,
    );
    const inTemplateLiteral = copyOf(
      `@Component({ template: \`${quoted}\`, imports: [] })\nclass A {}\n`,
    ).copy!;
    expect(templatesIn(inTemplateLiteral.source)).toEqual([
      expect.stringContaining(
        `itemAttributes: (c, $index) => ({ 'reuse-identifier': 'it\\'s' })`,
      ),
    ]);
    expect(inTemplateLiteral.source).toContain(
      'imports: [ɵLynxRecycleListFor]',
    );

    // The attribute's quotes, in a double-quoted string.
    const inString = copyOf(
      `@Component({ template: "${LIST.replace('<list-item>', "<list-item class='row'>")}" })\nclass A {}\n`,
    ).copy!;
    expect(templatesIn(inString.source)).toEqual([
      REWRITTEN.replace('></list-item>', " class='row'></list-item>"),
    ]);
  });

  it("warns of an inline template with escape sequences, whose offsets the build can't map", () => {
    const { copy, warnings } = copyOf(
      `@Component({ template: '${LIST.replace('<list-item>', `<list-item class="it\\'s">`)}' })\nclass A {}\n`,
    );
    expect(copy).toBeNull();
    expect(warnings).toEqual([
      {
        file: FILE,
        line: 1,
        column: 25,
        message: expect.stringContaining('as it has escape sequences'),
      },
    ]);
  });

  it("copies a templateUrl's template rewritten, and points the copy's resource URLs at their files", () => {
    const { copy, warnings } = copyOf(
      `import { Component } from '@angular/core';
@Component({
  'templateUrl': './contacts.html',
  styleUrl: './contacts.css',
  imports: SHARED,
})
export class Contacts {}

@Component({
  templateUrl: './other.html',
  styleUrls: ['./a.css', "../b.css"],
  template,
  [key]: 1,
})
export class Other {}
`,
      {
        files: {
          '/app/src/app/contacts.html': `<view>\n${LIST.replace('@for', '@for (x of [1]; track x) {}\n@for')}</view>`,
          '/app/src/app/other.html': '<list><text>recycle</text></list>',
        },
      },
    );
    expect(warnings).toEqual([
      {
        file: '/app/src/app/contacts.html',
        line: 2,
        column: 15,
        message: expect.stringContaining('its body has nothing'),
      },
    ]);
    expect(copy!.templates).toEqual([
      {
        original: '/app/src/app/contacts.html',
        copy: '/app/.cache/src/app/contacts.html',
        text: expect.stringContaining('*lynxListFor="let c of cs;'),
      },
    ]);
    expect(copy!.source).toContain(`'templateUrl': './contacts.html',`);
    expect(copy!.source).toContain(
      `styleUrl: '../../../src/app/contacts.css',`,
    );
    expect(copy!.source).toContain(
      `imports: [...SHARED, ɵLynxRecycleListFor],`,
    );
    expect(copy!.source).toContain(
      `templateUrl: '../../../src/app/other.html',`,
    );
    expect(copy!.source).toContain(
      `styleUrls: ['../../../src/app/a.css', "../../../src/b.css"],`,
    );
  });

  it("adds LynxListFor before an imports array's trailing comma", () => {
    const { copy } = copyOf(
      `@Component({ template: '${LIST}', imports: [Row,\n  ] })\nclass A {}`,
    );
    expect(copy!.source).toContain(
      'imports: [Row, ɵLynxRecycleListFor,\n  ] })',
    );
  });

  it("points a component's URLs at its files when it isn't standalone, beside one that is", () => {
    const { copy, warnings } = copyOf(
      `@Component({ template: \`${LIST}\` })
class A {}

@Component({
  standalone: false,
  templateUrl: './b.html',
  styleUrl: './b.css',
})
class B {}
`,
      { files: { '/app/src/app/b.html': LIST } },
    );
    expect(warnings).toEqual([
      expect.objectContaining({
        line: 4,
        message: expect.stringContaining("This component isn't standalone"),
      }),
    ]);
    expect(copy!.templates).toEqual([]);
    expect(copy!.source).toContain(
      `templateUrl: '../../../src/app/b.html',\n  styleUrl: '../../../src/app/b.css',`,
    );
  });

  it('leaves a file as it is when a component names a URL with something other than a string, and says why', () => {
    const { copy, warnings } = copyOf(
      `@Component({ template: \`${LIST}\`, styleUrls: STYLES })
class A {}

@Component({ templateUrl: URL, styleUrls: ['./b.css', ...MORE] })
class B {}
`,
    );
    expect(copy).toBeNull();
    expect(warnings).toEqual(
      [
        { line: 1, column: 112 },
        { line: 4, column: 27 },
        { line: 4, column: 55 },
      ].map(({ line, column }) => ({
        file: FILE,
        line,
        column,
        message: expect.stringContaining("as it isn't a string"),
      })),
    );
  });

  it('imports the lynxListItems pipe for an @empty, into a component without imports', () => {
    const { copy } = copyOf(
      `@Component({ template: \`${LIST.replace('}</list>', '} @empty {<list-item></list-item>}</list>')}\` })\nclass A {}`,
    );
    expect(copy!.source).toMatch(
      /^@Component\(\{ imports: \[ɵLynxRecycleListFor, ɵLynxRecycleListItems\], template:/,
    );
    expect(copy!.source).toContain(
      "\nimport { LynxListFor as ɵLynxRecycleListFor, ɵLynxListItemsPipe as ɵLynxRecycleListItems } from '@blotch/angular-lynx';\n",
    );
  });

  it("leaves a component that isn't standalone as it is, and says why", () => {
    const source = `@Component({\n  standalone: false,\n  template: '${LIST}',\n})\nclass A {}\n`;
    const { copy, warnings } = copyOf(source);
    expect(copy).toBeNull();
    expect(warnings).toEqual([
      {
        file: FILE,
        line: 1,
        column: 12,
        message: expect.stringContaining("This component isn't standalone"),
      },
    ]);
  });

  it("copies a component that isn't standalone when its list isn't recycled, without an import", () => {
    const { copy, warnings } = copyOf(
      `@Component({ standalone: false, template: '<list recycle="false"></list>' })\nclass A {}`,
    );
    expect(warnings).toEqual([]);
    expect(copy!.source).toBe(
      `@Component({ standalone: false, template: '<list ></list>' })\nclass A {}`,
    );
  });

  it('makes no copy when no template has a <list recycle>', () => {
    for (const source of [
      `@Component({ template: '<view></view>' })\nclass A {}`,
      `@Component({ template: \`<list recycle>\${x}</list>\` })\nclass A {}`,
      `@Component({ templateUrl: './missing.html' })\nclass A {}`,
      `@Component({ templateUrl: URL })\nclass A {}`,
      `@Component(METADATA)\nclass A {}`,
      `@Component()\nclass A {}`,
      `@Injectable({ template: '${LIST}' })\nclass A {}`,
      `@Component\nclass A {}`,
      `@factory()({ template: '${LIST}' })\nclass A {}`,
    ]) {
      expect(copyOf(source)).toEqual({ copy: null, warnings: [] });
    }
  });

  it('finds the decorator under a namespace, and makes every relative specifier absolute', () => {
    const { copy } = copyOf(
      `/// <reference path="./globals.d.ts" />
/// <reference path="types.d.ts" />
import * as core from '@angular/core';
import x = require('../x');
import y = core.y;
export * from './all';
export { a } from '.';
export { b };
type T = import('./t').T;
type U = import(u);
const lazy = () => import('./lazy');
const dynamic = (name: string) => import(name);
@core.Component({ template: '${LIST}', imports: [] })
export class A {}
`,
    );
    expect(copy!.source)
      .toBe(`/// <reference path="/app/src/app/globals.d.ts" />
/// <reference path="types.d.ts" />
import * as core from '@angular/core';
import x = require('/app/src/x');
import y = core.y;
export * from '/app/src/app/all';
export { a } from '/app/src/app';
export { b };
type T = import('/app/src/app/t').T;
type U = import(u);
const lazy = () => import('/app/src/app/lazy');
const dynamic = (name: string) => import(name);
@core.Component({ template: '${REWRITTEN}', imports: [ɵLynxRecycleListFor] })
export class A {}
${LIST_FOR_IMPORT}`);
    expect([...copy!.specifiers.values()]).toEqual([
      '../x',
      './all',
      '.',
      './t',
      './lazy',
    ]);
  });
});
