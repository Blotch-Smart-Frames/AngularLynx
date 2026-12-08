import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  keyForFile,
  transformCrossThread,
  transformCrossThreadBundle,
} from './cross-thread-transform.js';

/**
 * A bundle as Angular's unit-test build writes it: esbuild's `// path`
 * comment before each file's code, a file's imports hoisted to the top in a
 * section of their own, and a file loaded with `import()` wrapped in
 * `__esm()`.
 */
describe('transformCrossThreadBundle', () => {
  let root: string;
  const options = () => ({ root, workingDirectory: root });
  const idOf = (file: string, index: number) =>
    `"${keyForFile(path.join(root, file), root)}:${index}"`;

  beforeAll(() => {
    // The real path, as the files' keys are made from it.
    root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-bundle-')),
    );
    for (const file of ['src/a.ts', 'src/b.ts', 'src/lazy.ts']) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), '');
    }
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('numbers each file’s module-level calls on their own, as transformCrossThread does', () => {
    const a = `import { backgroundFn, createMainThreadRef } from '@blotch/angular-lynx';
export const ref = createMainThreadRef(0);
export const one = backgroundFn(() => 1);
`;
    const bundle = `// src/a.ts
import { backgroundFn, createMainThreadRef } from "@blotch/angular-lynx";

// src/b.ts
import { backgroundFn as backgroundFn2, MainThreadRef } from "@blotch/angular-lynx";
var other = backgroundFn2(() => 2);
var ref2 = new MainThreadRef();

// src/a.ts
var ref = createMainThreadRef(0);
var one = backgroundFn(() => 1);
`;
    const result = transformCrossThreadBundle(bundle, 'spec.js', options());
    expect(result).toContain(`createMainThreadRef(0, ${idOf('src/a.ts', 0)})`);
    expect(result).toContain(`backgroundFn(() => 1, ${idOf('src/a.ts', 1)})`);
    expect(result).toContain(`backgroundFn2(() => 2, ${idOf('src/b.ts', 0)})`);
    expect(result).toContain(
      `new MainThreadRef(undefined, ${idOf('src/b.ts', 1)})`,
    );
    // The IDs the file's own transform gives, which the other realm uses.
    const own = transformCrossThread(a, path.join(root, 'src/a.ts'), {
      root,
    });
    expect(own).toContain(`createMainThreadRef(0, ${idOf('src/a.ts', 0)})`);
    expect(own).toContain(`backgroundFn(() => 1, ${idOf('src/a.ts', 1)})`);
  });

  it('tags the module-level calls of a file loaded with import()', () => {
    const bundle = `import { backgroundFn } from "@blotch/angular-lynx";

// src/lazy.ts
var lazy_exports = {};
var fn, init_lazy = __esm({
  "src/lazy.ts"() {
    fn = backgroundFn(() => 1);
    function later() {
      return backgroundFn(() => 2);
    }
  }
});
`;
    const result = transformCrossThreadBundle(bundle, 'spec.js', options());
    expect(result).toContain(
      `backgroundFn(() => 1, ${idOf('src/lazy.ts', 0)})`,
    );
    expect(result).toContain('return backgroundFn(() => 2);');
  });

  it('leaves calls outside a file’s module-level code alone', () => {
    const bundle = `import { backgroundFn } from "@blotch/angular-lynx";
var before = backgroundFn(() => 0);

// angular:test-bed-init
var generated = backgroundFn(() => 1);

// src/b.ts
function inside() {
  return backgroundFn(() => 2);
}
class Inside {
  static fn = backgroundFn(() => 3);
}
var object = { "src/a.ts"() { backgroundFn(() => 4); } };
var call = wrap({ "src/a.ts"() { backgroundFn(() => 5); } });
var member = helpers.__esm({ "src/a.ts"() { backgroundFn(() => 6); } });
var named = __esm({ init() { backgroundFn(() => 7); } });
`;
    expect(transformCrossThreadBundle(bundle, 'spec.js', options())).toBe(
      bundle,
    );
  });

  it('leaves a call with an ID of its own as it is, and still counts it, as transformCrossThread does', () => {
    const bundle = `// src/a.ts
import { backgroundFn, MainThreadRef } from "@blotch/angular-lynx";
var own = backgroundFn(() => 1, "own:0");
var bare = new MainThreadRef;
var next = backgroundFn(() => 2);
`;
    const result = transformCrossThreadBundle(bundle, 'spec.js', options());
    expect(result).toContain('backgroundFn(() => 1, "own:0")');
    expect(result).toContain('new MainThreadRef;');
    expect(result).toContain(`backgroundFn(() => 2, ${idOf('src/a.ts', 2)})`);
  });

  it('keeps a file’s section going past a license comment', () => {
    const bundle = `import { backgroundFn } from "@blotch/angular-lynx";

// src/a.ts
// @license Some Library
var fn = backgroundFn(() => 1);
`;
    expect(transformCrossThreadBundle(bundle, 'spec.js', options())).toContain(
      `backgroundFn(() => 1, ${idOf('src/a.ts', 0)})`,
    );
  });

  it('keys a file that isn’t there by its path', () => {
    const bundle = `import { backgroundFn } from "@blotch/angular-lynx";

// src/gone.ts
var fn = backgroundFn(() => 1);
`;
    expect(transformCrossThreadBundle(bundle, 'spec.js', options())).toContain(
      `backgroundFn(() => 1, ${idOf('src/gone.ts', 0)})`,
    );
  });

  it('returns a bundle that doesn’t call the runtime’s tagged functions untouched', () => {
    const plain = '// src/a.ts\nvar a = 1;\n';
    expect(transformCrossThreadBundle(plain, 'spec.js', options())).toBe(plain);
    const other = `import { signal } from "@blotch/angular-lynx";\nvar a = signal(0);\n`;
    expect(transformCrossThreadBundle(other, 'spec.js', options())).toBe(other);
  });
});
