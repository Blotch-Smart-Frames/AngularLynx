import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as esbuild from 'esbuild';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  keyForFile,
  transformCrossThread,
  transformCrossThreadBundle,
} from './cross-thread-transform.js';
import {
  decodeMappings,
  encodeMappings,
  type Segment,
  type SourceMapPayload,
} from './source-map-edits.js';

/**
 * Bundles as Angular's unit-test build writes them: esbuild bundles of a spec
 * and the app's files it imports, with the runtime left out and a source map.
 */
describe('transformCrossThreadBundle', () => {
  let root: string;
  const file = (name: string) => path.join(root, name);
  const idOf = (name: string, index: number) =>
    JSON.stringify(`${keyForFile(file(name), root)}:${index}`);

  beforeEach(() => {
    // The real path, as the files' keys are made from it.
    root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-bundle-')),
    );
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  /**
   * Writes the files, bundles `entry` with its map, and tags the bundle.
   */
  const bundle = async (
    files: Record<string, string>,
    entry = 'src/spec.ts',
  ) => {
    for (const [name, contents] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(file(name)), { recursive: true });
      fs.writeFileSync(file(name), contents);
    }
    const result = await esbuild.build({
      entryPoints: [file(entry)],
      bundle: true,
      write: false,
      format: 'esm',
      sourcemap: 'linked',
      outdir: file('dist'),
      absWorkingDir: root,
      external: ['@blotch/angular-lynx'],
      logLevel: 'silent',
    });
    const output = (extension: string) =>
      result.outputFiles.find((each) => each.path.endsWith(extension))!;
    const js = output('.js');
    const map = JSON.parse(output('.js.map').text) as SourceMapPayload;
    return {
      code: js.text,
      map,
      tagged: transformCrossThreadBundle(js.text, js.path, { root, map }),
    };
  };

  it('numbers each file’s module-level calls on their own, as transformCrossThread does', async () => {
    const a = `import { backgroundFn, createMainThreadRef } from '@blotch/angular-lynx';
export const ref = createMainThreadRef(0);
export const one = backgroundFn(() => 1);
`;
    const { tagged } = await bundle({
      'src/a.ts': a,
      'src/b.ts': `import * as lynx from '@blotch/angular-lynx';
import { backgroundFn, MainThreadRef } from '@blotch/angular-lynx';
export const other = backgroundFn(() => 2);
export const ref = new MainThreadRef();
export const namespaced = lynx.backgroundFn(() => 3);
`,
      'src/spec.ts': `import * as a from './a';
import * as b from './b';
console.log(a, b);
`,
    });

    expect(tagged).toContain(`createMainThreadRef(0, ${idOf('src/a.ts', 0)})`);
    expect(tagged).toContain(`backgroundFn(() => 1, ${idOf('src/a.ts', 1)})`);
    // esbuild renames b's import, which shares a's name.
    expect(tagged).toMatch(
      new RegExp(
        `backgroundFn\\d\\(\\(\\) => 2, ${idOf('src/b.ts', 0).replaceAll('"', '\\"')}\\)`,
      ),
    );
    expect(tagged).toContain(
      `new MainThreadRef(undefined, ${idOf('src/b.ts', 1)})`,
    );
    expect(tagged).toContain(`backgroundFn(() => 3, ${idOf('src/b.ts', 2)})`);
    // The same IDs the other realm's copy of a.ts registers under.
    const transformed = transformCrossThread(a, file('src/a.ts'), { root });
    expect(transformed).toContain(idOf('src/a.ts', 0));
    expect(transformed).toContain(idOf('src/a.ts', 1));
  });

  it('counts a call esbuild drops, as the file does', async () => {
    const { code, tagged } = await bundle({
      'src/a.ts': `import { backgroundFn } from '@blotch/angular-lynx';
const unused = false && backgroundFn(() => 0);
export const a = backgroundFn(() => 1);
export const b = backgroundFn(() => 2);
`,
      'src/spec.ts': `import { a, b } from './a';
console.log(a, b);
`,
    });

    expect(code).not.toContain('() => 0');
    expect(tagged).toContain(`backgroundFn(() => 1, ${idOf('src/a.ts', 1)})`);
    expect(tagged).toContain(`backgroundFn(() => 2, ${idOf('src/a.ts', 2)})`);
  });

  it('tags the module-level calls of a file loaded with import()', async () => {
    const { code, tagged } = await bundle({
      'src/lazy.ts': `import { backgroundFn } from '@blotch/angular-lynx';
export const lazy = backgroundFn(() => 4);
`,
      'src/spec.ts': `export const load = () => import('./lazy');
`,
    });

    expect(code).toContain('__esm');
    expect(tagged).toContain(
      `backgroundFn(() => 4, ${idOf('src/lazy.ts', 0)})`,
    );
  });

  it('tags the calls of a file whose path has a space in it', async () => {
    const { tagged } = await bundle({
      'src/with space/a.ts': `import { backgroundFn } from '@blotch/angular-lynx';
export const a = backgroundFn(() => 1);
`,
      'src/spec.ts': `import { a } from './with space/a';
console.log(a);
`,
    });

    expect(tagged).toContain(
      `backgroundFn(() => 1, ${idOf('src/with space/a.ts', 0)})`,
    );
  });

  it('leaves the calls that aren’t in a file’s module-level code alone', async () => {
    const { code, tagged } = await bundle({
      'src/a.ts': `import { backgroundFn } from '@blotch/angular-lynx';
export function make() {
  return backgroundFn(() => 5);
}
`,
      'src/spec.ts': `import { backgroundFn } from '@blotch/angular-lynx';
import { make } from './a';
export function makeHere() {
  return backgroundFn(() => 6);
}
export const fn = backgroundFn(() => 7);
console.log(make);
`,
    });

    // esbuild renames one file's import, which shares the other's name.
    expect(tagged).toMatch(/backgroundFn\d?\(\(\) => 5\)/);
    expect(tagged).toMatch(/backgroundFn\d?\(\(\) => 6\)/);
    expect(tagged).toContain(`(() => 7, ${idOf('src/spec.ts', 0)})`);
    expect(tagged).not.toBe(code);
  });

  it('leaves a call with an ID of its own as it is, and still counts it, as transformCrossThread does', async () => {
    const { tagged } = await bundle({
      'src/spec.ts': `import { backgroundFn } from '@blotch/angular-lynx';
export const own = backgroundFn(() => 1, 'own:0');
export const next = backgroundFn(() => 2);
`,
    });

    expect(tagged).toContain('backgroundFn(() => 1, "own:0")');
    expect(tagged).toContain(
      `backgroundFn(() => 2, ${idOf('src/spec.ts', 1)})`,
    );
  });

  it('leaves the calls of a file that isn’t there any more alone', async () => {
    const { code, map } = await bundle({
      'src/spec.ts': `import { backgroundFn } from '@blotch/angular-lynx';
export const fn = backgroundFn(() => 1);
`,
    });
    fs.rmSync(file('src/spec.ts'));

    expect(
      transformCrossThreadBundle(code, file('dist/spec.js'), { root, map }),
    ).toBe(code);
  });

  it('leaves the calls a map doesn’t place at a file’s module-level call alone', async () => {
    const { code, map } = await bundle({
      'src/spec.ts': `import { backgroundFn } from '@blotch/angular-lynx';
export const fn = backgroundFn(() => 1);
`,
    });
    const bundlePath = file('dist/spec.js');
    const tag = (changed: Partial<SourceMapPayload>) =>
      transformCrossThreadBundle(code, bundlePath, {
        root,
        map: { ...map, ...changed },
      });
    // The call's line in the bundle, and its callee's column.
    const lines = code.split('\n');
    const line = lines.findIndex((each) => each.includes('backgroundFn(() =>'));
    const column = lines[line]!.indexOf('backgroundFn(');
    /**
     * The map with the segment at the callee changed.
     */
    const withSegment = (segment: Segment | undefined) => {
      const decoded = decodeMappings(map.mappings);
      decoded[line] = decoded[line]!.filter((each) => each[0] !== column);
      if (segment) decoded[line]!.push(segment);
      decoded[line]!.sort((x, y) => x[0] - y[0]);
      return { mappings: encodeMappings(decoded) };
    };
    expect(tag({})).not.toBe(code);

    // A module that isn't a file, such as Angular's generated ones.
    expect(tag({ sources: ['angular:test-bed-init'] })).toBe(code);
    expect(tag({ sources: [] })).toBe(code);
    // No segment at the callee, or one with no source.
    expect(tag(withSegment(undefined))).toBe(code);
    expect(tag(withSegment([column]))).toBe(code);
    // A line the file doesn't have.
    expect(tag(withSegment([column, 0, 99, 0]))).toBe(code);
    // Mappings that can't be read.
    expect(tag({ mappings: '!' })).toBe(code);
    // No map at all.
    expect(
      transformCrossThreadBundle(code, bundlePath, { root, map: undefined }),
    ).toBe(code);
  });

  it('returns a bundle that doesn’t call the runtime’s tagged functions untouched', () => {
    const map = { version: 3, mappings: '', sources: [] };
    const plain = 'var a = 1;\n';
    expect(
      transformCrossThreadBundle(plain, file('spec.js'), { root, map }),
    ).toBe(plain);
  });
});
