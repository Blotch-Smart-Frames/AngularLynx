import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  copyPathIn,
  createRecyclingListCopies,
} from './list-recycle-copies.js';

const LIST =
  '<list recycle>@for (c of cs; track c.id) {<list-item></list-item>}</list>';
const component = (template: string, extra = '') =>
  `import { Row } from './row';\n${extra}@Component({ template: \`${template}\`, imports: [Row] })\nexport class A {}\n`;

describe('createRecyclingListCopies', () => {
  let root: string;
  let app: string;
  let cache: string;
  const at = (name: string) => path.join(app, name);
  const write = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
  };
  const create = () =>
    createRecyclingListCopies({
      basePath: app,
      cacheDir: cache,
      loadCompiler: () => import('@angular/compiler'),
    });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'list-recycle-copies-'));
    app = path.join(root, 'app');
    cache = path.join(app, '.cache');
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('copies a component with a <list recycle>, and keeps the copy up to date', async () => {
    write('src/a.ts', component(LIST));
    write('src/plain.ts', component('<view></view>'));
    const copies = create();
    const copyFile = path.join(cache, 'src/a.ts');

    expect(
      await copies.update([
        at('src/a.ts'),
        at('src/plain.ts'),
        at('src/missing.ts'),
        at('src/types.d.ts'),
        at('node_modules/lib/index.ts'),
        at('src/main.js'),
      ]),
    ).toEqual({ replacementsChanged: true, changed: [copyFile] });
    expect(copies.fileReplacements()).toEqual({ [at('src/a.ts')]: copyFile });
    expect(copies.hasCopy(at('src/a.ts'))).toBe(true);
    expect(copies.hasCopy(at('src/plain.ts'))).toBe(false);
    expect(copies.originalOf(copyFile)).toBe(at('src/a.ts'));
    expect(copies.originalOf(at('src/a.ts'))).toBeUndefined();
    expect(copies.hasSeen(at('src/plain.ts'))).toBe(true);
    expect(copies.hasSeen(at('src/types.d.ts'))).toBe(false);
    expect(copies.hasSeen(at('node_modules/lib/index.ts'))).toBe(false);
    expect(fs.readFileSync(copyFile, 'utf-8')).toContain('*lynxListFor');

    // Unchanged, and the copy itself, which a compile lists too.
    expect(await copies.update([at('src/a.ts'), copyFile])).toEqual({
      replacementsChanged: false,
      changed: [],
    });

    // Changed: the same copy, new text.
    write('src/a.ts', component(LIST, '// edited\n'));
    expect(await copies.update([at('src/a.ts')])).toEqual({
      replacementsChanged: false,
      changed: [copyFile],
    });

    // No list left: the copy goes, from disk too.
    write('src/a.ts', component('<view></view>'));
    expect(await copies.update([at('src/a.ts')])).toEqual({
      replacementsChanged: true,
      changed: [],
    });
    expect(copies.fileReplacements()).toEqual({});
    expect(copies.originalOf(copyFile)).toBeUndefined();
    expect(fs.existsSync(copyFile)).toBe(false);

    // Gone again with nothing to drop.
    expect(await copies.update([at('src/a.ts')])).toEqual({
      replacementsChanged: false,
      changed: [],
    });
  });

  it("copies a templateUrl's template, and drops the copy when the template no longer needs one", async () => {
    write(
      'src/b.ts',
      `@Component({ templateUrl: './b.html', imports: [] })\nexport class B {}\n`,
    );
    write('src/b.html', LIST);
    const copies = create();
    const templateCopy = path.join(cache, 'src/b.html');
    expect(await copies.update([at('src/b.ts')])).toEqual({
      replacementsChanged: true,
      changed: [templateCopy, path.join(cache, 'src/b.ts')],
    });
    expect(copies.originalOf(templateCopy)).toBe(at('src/b.html'));
    expect(await copies.update([at('src/b.ts')])).toEqual({
      replacementsChanged: false,
      changed: [],
    });

    // The template's list no longer recycles, but its `recycle` still goes,
    // so the template keeps its copy.
    write('src/b.html', LIST.replace('recycle', 'recycle="false"'));
    expect((await copies.update([at('src/b.ts')])).changed).toEqual([
      templateCopy,
      path.join(cache, 'src/b.ts'),
    ]);

    // Nothing to rewrite in it: the component reads the original.
    write('src/b.html', '<list><text>recycle</text></list>');
    write(
      'src/b.ts',
      `@Component({ templateUrl: './b.html', imports: [] })\nexport class B {}\n@Component({ template: '${LIST}' })\nexport class C {}\n`,
    );
    await copies.update([at('src/b.ts')]);
    expect(copies.originalOf(templateCopy)).toBeUndefined();
    expect(fs.existsSync(templateCopy)).toBe(false);
    expect(fs.readFileSync(path.join(cache, 'src/b.ts'), 'utf-8')).toContain(
      "templateUrl: '../../src/b.html'",
    );

    // The component gone: its copies go too.
    fs.rmSync(at('src/b.ts'));
    expect(await copies.update([at('src/b.ts')])).toEqual({
      replacementsChanged: true,
      changed: [],
    });
    expect(fs.existsSync(path.join(cache, 'src/b.ts'))).toBe(false);
  });

  it("lets angular.json's fileReplacements win over a copy, and take the copy of their own file", async () => {
    write('src/a.ts', component(LIST));
    write('src/a.prod.ts', component(LIST));
    write('src/env.ts', 'export const prod = false;\n');
    const copies = create();
    await copies.update([at('src/a.ts'), at('src/a.prod.ts')]);
    expect(
      copies.fileReplacements({
        [at('src/a.ts')]: at('src/a.prod.ts'),
        [at('src/env.ts')]: at('src/env.prod.ts'),
      }),
    ).toEqual({
      [at('src/a.ts')]: path.join(cache, 'src/a.prod.ts'),
      [at('src/a.prod.ts')]: path.join(cache, 'src/a.prod.ts'),
      [at('src/env.ts')]: at('src/env.prod.ts'),
    });
  });

  it("compiles with a tsconfig whose rootDir holds the copies, when the app's doesn't", async () => {
    const tsconfig = (rootDir?: string) => {
      write('tsconfig.json', JSON.stringify({ compilerOptions: { rootDir } }));
      return at('tsconfig.json');
    };
    write('src/a.ts', component(LIST));
    const copies = create();
    // No copies: the app's, whatever its rootDir.
    expect(copies.tsconfig(tsconfig('src'))).toBe(at('tsconfig.json'));

    await copies.update([at('src/a.ts')]);
    expect(copies.tsconfig(tsconfig())).toBe(at('tsconfig.json'));
    expect(copies.tsconfig(tsconfig('.'))).toBe(at('tsconfig.json'));

    const extending = copies.tsconfig(tsconfig('src'));
    expect(extending).toBe(path.join(cache, 'tsconfig.json'));
    expect(JSON.parse(fs.readFileSync(extending, 'utf-8'))).toEqual({
      extends: at('tsconfig.json'),
      compilerOptions: { rootDir: app },
    });

    // Another build configuration's tsconfig, whose build may run beside
    // this one's: a file of its own.
    write(
      'src/tsconfig.prod.json',
      JSON.stringify({ compilerOptions: { rootDir: '.' } }),
    );
    const prod = copies.tsconfig(at('src/tsconfig.prod.json'));
    expect(prod).toBe(path.join(cache, 'src/tsconfig.prod.json'));
    expect(JSON.parse(fs.readFileSync(prod, 'utf-8'))).toEqual({
      extends: at('src/tsconfig.prod.json'),
      compilerOptions: { rootDir: app },
    });
    expect(JSON.parse(fs.readFileSync(extending, 'utf-8')).extends).toBe(
      at('tsconfig.json'),
    );
  });

  it('keeps the copy of a template another component still reads', async () => {
    const reading = (name: string, template: string) =>
      `@Component({ templateUrl: './${template}', imports: [] })\nexport class ${name} {}\n`;
    write('src/shared.html', LIST);
    write('src/own.html', LIST);
    write('src/a.ts', reading('A', 'shared.html'));
    write('src/b.ts', reading('B', 'shared.html'));
    const copies = create();
    const sharedCopy = path.join(cache, 'src/shared.html');
    await copies.update([at('src/a.ts'), at('src/b.ts')]);

    // A gone: B still reads the copy.
    fs.rmSync(at('src/a.ts'));
    await copies.update([at('src/a.ts')]);
    expect(fs.existsSync(sharedCopy)).toBe(true);
    expect(copies.originalOf(sharedCopy)).toBe(at('src/shared.html'));

    // B reads another template: nothing reads the copy.
    write('src/b.ts', reading('B', 'own.html'));
    await copies.update([at('src/b.ts')]);
    expect(fs.existsSync(sharedCopy)).toBe(false);
    expect(copies.originalOf(sharedCopy)).toBeUndefined();
  });

  it('starts the compile afresh after an update that failed', async () => {
    write('src/a.ts', component(LIST));
    write(
      'src/b.ts',
      `@Component({ templateUrl: './b.html', imports: [] })\nexport class B {}\n`,
    );
    write('src/b.html', LIST);
    write('src/c.html', LIST);
    const copies = create();
    await copies.update([at('src/a.ts'), at('src/b.ts')]);

    // A's copy changes, then B's new template's copy can't be written, as a
    // folder is in its place: the update throws, and tells of neither.
    write('src/a.ts', component(LIST, '// edited\n'));
    const blocked = path.join(cache, 'src/c.html');
    fs.mkdirSync(blocked, { recursive: true });
    write(
      'src/b.ts',
      fs.readFileSync(at('src/b.ts'), 'utf-8').replace('b.html', 'c.html'),
    );
    await expect(
      copies.update([at('src/a.ts'), at('src/b.ts')]),
    ).rejects.toThrow();

    // A's copy is already as it should be, and B's replacement is as the
    // compile has it: only the failed update says the compile hasn't read
    // A's new text.
    fs.rmdirSync(blocked);
    expect(await copies.update([at('src/a.ts'), at('src/b.ts')])).toEqual({
      replacementsChanged: true,
      changed: [blocked, path.join(cache, 'src/b.ts')],
    });
    expect(fs.existsSync(path.join(cache, 'src/b.html'))).toBe(false);
    // Once: the update after is as usual.
    expect(await copies.update([at('src/a.ts')])).toEqual({
      replacementsChanged: false,
      changed: [],
    });
  });

  it('reads a file again after an update that failed on it', async () => {
    write('src/a.ts', component(LIST));
    fs.mkdirSync(path.join(cache, 'src/a.ts'), { recursive: true });
    const copies = create();
    await expect(copies.update([at('src/a.ts')])).rejects.toThrow();
    // The compile finds the file again, and asks for its copy.
    expect(copies.hasSeen(at('src/a.ts'))).toBe(false);
  });

  it('gives every file a copy of its own, a file outside the workspace included', async () => {
    fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(root, 'lib/c.ts'), component(LIST));
    // Folders whose names the escaping of `..` could otherwise give.
    write('__/lib/c.ts', component(LIST));
    write('%2E%2E/lib/c.ts', component(LIST));
    const copies = create();
    await copies.update([
      path.join(root, 'lib/c.ts'),
      at('__/lib/c.ts'),
      at('%2E%2E/lib/c.ts'),
    ]);
    expect(copies.fileReplacements()).toEqual({
      [path.join(root, 'lib/c.ts')]: path.join(cache, '%2E%2E/lib/c.ts'),
      [at('__/lib/c.ts')]: path.join(cache, '__/lib/c.ts'),
      [at('%2E%2E/lib/c.ts')]: path.join(cache, '%252E%252E/lib/c.ts'),
    });
  });

  it("reports each @for it doesn't rewrite, by file, line and column", async () => {
    write(
      'src/d.ts',
      component(LIST.replace('<list-item></list-item>', '<view></view>')),
    );
    const copies = create();
    await copies.update([at('src/d.ts')]);
    expect(copies.fileReplacements()).toEqual({
      [at('src/d.ts')]: path.join(cache, 'src/d.ts'),
    });
    expect(copies.warnings()).toEqual([
      {
        file: at('src/d.ts'),
        message: `${path.relative(process.cwd(), at('src/d.ts'))}:2:39: This @for in a <list recycle> builds every item's view, as @for does elsewhere: its body needs to be one <list-item>.`,
        category: 'list',
      },
    ]);

    // A component left without a copy keeps its warnings.
    write(
      'src/d.ts',
      `@Component({ standalone: false, template: '${LIST}' })\nexport class D {}\n`,
    );
    await copies.update([at('src/d.ts')]);
    expect(copies.fileReplacements()).toEqual({});
    expect(copies.warnings()).toEqual([
      expect.objectContaining({
        message: expect.stringContaining("This component isn't standalone"),
      }),
    ]);

    write('src/d.ts', component('<view></view>'));
    await copies.update([at('src/d.ts')]);
    expect(copies.warnings()).toEqual([]);

    // One that never had a copy.
    write(
      'src/e.ts',
      `@Component({ standalone: false, template: '${LIST}' })\nexport class E {}\n`,
    );
    expect(await copies.update([at('src/e.ts')])).toEqual({
      replacementsChanged: false,
      changed: [],
    });
    expect(copies.warnings()).toHaveLength(1);
  });

  describe('what Angular emits for a copy, put back on its original', () => {
    let copies: ReturnType<typeof create>;
    let copyFile: string;
    beforeEach(async () => {
      write('src/a.ts', component(LIST));
      copies = create();
      await copies.update([at('src/a.ts')]);
      copyFile = path.join(cache, 'src/a.ts');
    });

    it('gives its imports back as the original wrote them', () => {
      const absolute = at('src/row').split(path.sep).join('/');
      expect(
        copies.restoreEmitted(
          `import { Row } from "${absolute}";\nimport('${absolute}');\nconst s = "${absolute}x";`,
          copyFile,
        ),
      ).toBe(
        `import { Row } from "./row";\nimport('./row');\nconst s = "${absolute}x";`,
      );
      expect(copies.restoreEmitted('code', at('src/a.ts'))).toBe('code');
    });

    it('names the original in its source map, with its text', () => {
      const original = fs.readFileSync(at('src/a.ts'), 'utf-8');
      expect(
        copies.restoreSourceMap(
          {
            version: 3,
            mappings: 'AAAA',
            sources: ['a.ts', '../other.ts'],
            sourcesContent: ['copy', 'other'],
          },
          copyFile,
        ),
      ).toEqual({
        version: 3,
        mappings: 'AAAA',
        sources: [
          'a.ts',
          path
            .relative(at('src'), path.join(cache, 'other.ts'))
            .split(path.sep)
            .join('/'),
        ],
        sourcesContent: [original, 'other'],
      });
      expect(
        copies.restoreSourceMap(
          {
            version: 3,
            mappings: '',
            sourceRoot: '../src/',
            sources: ['a.ts'],
          },
          copyFile,
        ),
      ).toEqual({ version: 3, mappings: '', sources: ['a.ts'] });
      expect(
        copies.restoreSourceMap({ version: 3, mappings: '' }, copyFile),
      ).toEqual({ version: 3, mappings: '' });

      const map = { version: 3, mappings: '', sources: ['a.ts'] };
      expect(copies.restoreSourceMap(map, at('src/a.ts'))).toBe(map);
      expect(copies.restoreSourceMap(undefined, copyFile)).toBeUndefined();

      // The original gone since: the copy's text stays.
      fs.rmSync(at('src/a.ts'));
      expect(
        copies.restoreSourceMap(
          {
            version: 3,
            mappings: '',
            sources: ['a.ts'],
            sourcesContent: ['copy'],
          },
          copyFile,
        )?.sourcesContent,
      ).toEqual(['copy']);
    });

    it("moves its diagnostics to the original's lines, and leaves out the ones the original gives too", () => {
      const original = at('src/a.ts');
      const lines = fs.readFileSync(original, 'utf-8').split('\n');
      const inCopy = (line: number, text: string) => ({
        text,
        location: { file: copyFile, line, column: 1, lineText: 'copy' },
      });
      expect(
        copies.restoreDiagnostics({
          errors: [
            inCopy(2, 'TS1: in both'),
            {
              text: 'TS1: in both',
              location: { file: original, line: 2, lineText: lines[1] },
            },
            {
              ...inCopy(3, 'NG1: with a note'),
              notes: [
                { text: 'here', location: { file: copyFile, line: 1 } },
                { text: 'elsewhere', location: null },
              ],
            },
            {
              text: 'TS2: no line',
              location: { file: copyFile, lineText: 'copy' },
            },
            inCopy(99, 'TS3: past the end'),
            { text: 'TS4: nowhere', location: null },
            { text: 'TS5: no file', location: {} },
            { text: 'TS6: no location' },
          ],
        }),
      ).toEqual({
        errors: [
          {
            text: 'TS1: in both',
            location: { file: original, line: 2, lineText: lines[1] },
          },
          {
            text: 'NG1: with a note',
            location: {
              file: original,
              line: 3,
              column: 1,
              lineText: lines[2],
            },
            notes: [
              {
                text: 'here',
                location: { file: original, line: 1, lineText: lines[0] },
              },
              { text: 'elsewhere', location: null },
            ],
          },
          {
            text: 'TS2: no line',
            location: { file: original, lineText: 'copy' },
          },
          {
            text: 'TS3: past the end',
            location: { file: original, line: 99, column: 1, lineText: 'copy' },
          },
          { text: 'TS4: nowhere', location: null },
          { text: 'TS5: no file', location: {} },
          { text: 'TS6: no location' },
        ],
        warnings: [],
      });

      fs.rmSync(original);
      expect(
        copies.restoreDiagnostics({
          warnings: [inCopy(1, 'TS7: original gone')],
        }),
      ).toEqual({
        errors: [],
        warnings: [
          {
            text: 'TS7: original gone',
            location: { file: original, line: 1, column: 1, lineText: 'copy' },
          },
        ],
      });
    });
  });
});

describe('copyPathIn', () => {
  it('gives a Windows UNC path and another drive copies of their own', () => {
    const { win32 } = path;
    const copyOf = (file: string) =>
      copyPathIn('C:\\cache', 'C:\\repo\\app', file, win32);
    expect(
      [
        '\\\\server\\share\\lib\\c.ts',
        'C:\\repo\\app\\server\\share\\lib\\c.ts',
        'D:\\lib\\c.ts',
        'C:\\repo\\app\\D\\lib\\c.ts',
      ].map(copyOf),
    ).toEqual([
      'C:\\cache\\%5C\\%5C\\server\\share\\lib\\c.ts',
      'C:\\cache\\server\\share\\lib\\c.ts',
      'C:\\cache\\D%3A\\lib\\c.ts',
      'C:\\cache\\D\\lib\\c.ts',
    ]);
  });
});
