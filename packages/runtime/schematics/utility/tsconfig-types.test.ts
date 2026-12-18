import { HostTree, type SchematicContext } from '@angular-devkit/schematics';
import { UnitTestTree } from '@angular-devkit/schematics/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { addTsconfigTypes } from './tsconfig-types';

const ENTRY = '@blotch/angular-lynx-testing-library/setup';

describe('addTsconfigTypes', () => {
  let tree: UnitTestTree;

  /**
   * The `compilerOptions.types` a tsconfig of the tree sets itself.
   */
  const typesOf = (file: string) =>
    (tree.readJson(file) as { compilerOptions?: { types?: string[] } })
      .compilerOptions?.types;

  const add = async (file: string) => {
    // The rule doesn't use its context.
    await addTsconfigTypes(file, ENTRY)(tree, {} as SchematicContext);
  };

  beforeEach(() => {
    tree = new UnitTestTree(new HostTree());
  });

  it('appends the entry to a local list, once', async () => {
    tree.create(
      'tsconfig.spec.json',
      JSON.stringify({ compilerOptions: { types: ['vitest/globals'] } }),
    );

    await add('tsconfig.spec.json');
    await add('tsconfig.spec.json');

    expect(typesOf('tsconfig.spec.json')).toEqual(['vitest/globals', ENTRY]);
  });

  it('writes the entry alone when nothing sets a list', async () => {
    tree.create('tsconfig.spec.json', JSON.stringify({ compilerOptions: {} }));

    await add('tsconfig.spec.json');

    expect(typesOf('tsconfig.spec.json')).toEqual([ENTRY]);
  });

  // A local list replaces an inherited one, so without the base's entries the
  // specs would lose them.
  it('keeps the list a config inherits through extends', async () => {
    tree.create(
      'tsconfig.json',
      `/* A comment, as ng new writes. */
      { "compilerOptions": { "types": ["node", "vitest/globals"] } }`,
    );
    tree.create(
      'projects/app/tsconfig.base.json',
      JSON.stringify({ extends: '../../tsconfig' }),
    );
    tree.create(
      'projects/app/tsconfig.spec.json',
      JSON.stringify({ extends: './tsconfig.base.json' }),
    );

    await add('projects/app/tsconfig.spec.json');

    expect(typesOf('projects/app/tsconfig.spec.json')).toEqual([
      'node',
      'vitest/globals',
      ENTRY,
    ]);
    // The bases are left alone.
    expect(typesOf('tsconfig.json')).toEqual(['node', 'vitest/globals']);
  });

  it('takes the list of the last config of an extends array that sets one', async () => {
    tree.create(
      'a.json',
      JSON.stringify({ compilerOptions: { types: ['from-a'] } }),
    );
    tree.create(
      'b.json',
      JSON.stringify({ compilerOptions: { types: ['from-b'] } }),
    );
    tree.create('c.json', JSON.stringify({ compilerOptions: {} }));
    tree.create(
      'tsconfig.spec.json',
      JSON.stringify({ extends: ['./a.json', './b.json', './c.json'] }),
    );

    await add('tsconfig.spec.json');

    expect(typesOf('tsconfig.spec.json')).toEqual(['from-b', ENTRY]);
  });

  it('keeps an empty inherited list empty but for the entry', async () => {
    tree.create(
      'a.json',
      JSON.stringify({ compilerOptions: { types: ['a'] } }),
    );
    tree.create('b.json', JSON.stringify({ compilerOptions: { types: [] } }));
    tree.create(
      'tsconfig.spec.json',
      JSON.stringify({ extends: ['./a.json', './b.json'] }),
    );

    await add('tsconfig.spec.json');

    expect(typesOf('tsconfig.spec.json')).toEqual([ENTRY]);
  });

  // TypeScript resolves `types`, inherited ones too, from the directory of
  // the tsconfig being compiled, so a base's `./typings` already means the
  // spec config's `./typings`, and rewriting it would point elsewhere.
  it('copies a relative inherited entry as it is', async () => {
    tree.create(
      'tsconfig.json',
      JSON.stringify({ compilerOptions: { types: ['./typings'] } }),
    );
    tree.create(
      'projects/app/tsconfig.spec.json',
      JSON.stringify({ extends: '../../tsconfig.json' }),
    );

    await add('projects/app/tsconfig.spec.json');

    expect(typesOf('projects/app/tsconfig.spec.json')).toEqual([
      './typings',
      ENTRY,
    ]);
  });

  it("skips a base from a package, which isn't in the tree", async () => {
    tree.create(
      'tsconfig.spec.json',
      JSON.stringify({ extends: '@tsconfig/strictest/tsconfig.json' }),
    );

    await add('tsconfig.spec.json');

    expect(typesOf('tsconfig.spec.json')).toEqual([ENTRY]);
  });

  it('skips a missing base and stops at a cycle', async () => {
    tree.create('a.json', JSON.stringify({ extends: './b.json' }));
    tree.create('b.json', JSON.stringify({ extends: './a.json' }));
    tree.create(
      'tsconfig.spec.json',
      JSON.stringify({
        extends: ['./a.json', './missing.json', '../out.json'],
      }),
    );

    await add('tsconfig.spec.json');

    expect(typesOf('tsconfig.spec.json')).toEqual([ENTRY]);
  });

  it('leaves a missing tsconfig alone', async () => {
    await add('tsconfig.spec.json');

    expect(tree.exists('tsconfig.spec.json')).toBe(false);
  });
});
