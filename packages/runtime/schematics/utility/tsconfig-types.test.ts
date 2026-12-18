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

  /**
   * What the rule warned, one message a call.
   */
  let warnings: string[];

  const add = async (file: string) => {
    // The rule uses only its context's logger.
    const context = {
      logger: { warn: (message: string) => warnings.push(message) },
    } as unknown as SchematicContext;
    await addTsconfigTypes(file, ENTRY)(tree, context);
  };

  /**
   * Adds a JSON file to the tree.
   */
  const json = (file: string, content: unknown) => {
    tree.create(file, JSON.stringify(content));
  };

  beforeEach(() => {
    tree = new UnitTestTree(new HostTree());
    warnings = [];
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

  // TypeScript accepts either separator in `extends`.
  it('follows a base written with backslashes', async () => {
    json('tsconfig.json', { compilerOptions: { types: ['node'] } });
    json('projects/app/tsconfig.base.json', { extends: '..\\..\\tsconfig' });
    json('projects/app/tsconfig.spec.json', {
      extends: '.\\tsconfig.base.json',
    });

    await add('projects/app/tsconfig.spec.json');

    expect(typesOf('projects/app/tsconfig.spec.json')).toEqual(['node', ENTRY]);
    expect(warnings).toEqual([]);
  });

  describe('a base from a package', () => {
    it('keeps the list of the config its package.json names', async () => {
      json('node_modules/@org/tsconfig/package.json', {
        name: '@org/tsconfig',
        tsconfig: 'base.json',
      });
      json('node_modules/@org/tsconfig/base.json', {
        compilerOptions: { types: ['vitest/globals'] },
      });
      json('tsconfig.spec.json', { extends: '@org/tsconfig' });

      await add('tsconfig.spec.json');

      expect(typesOf('tsconfig.spec.json')).toEqual(['vitest/globals', ENTRY]);
      expect(warnings).toEqual([]);
    });

    it("keeps the list of a package's tsconfig.json", async () => {
      json('node_modules/@org/tsconfig/package.json', {
        name: '@org/tsconfig',
      });
      json('node_modules/@org/tsconfig/tsconfig.json', {
        compilerOptions: { types: ['vitest/globals'] },
      });
      json('tsconfig.spec.json', { extends: '@org/tsconfig' });

      await add('tsconfig.spec.json');

      expect(typesOf('tsconfig.spec.json')).toEqual(['vitest/globals', ENTRY]);
    });

    it.each([
      '@tsconfig/strictest/tsconfig.json',
      '@tsconfig/strictest/tsconfig',
    ])('keeps the list of a file named by its path, %s', async (base) => {
      json('node_modules/@tsconfig/strictest/package.json', {
        name: '@tsconfig/strictest',
      });
      json('node_modules/@tsconfig/strictest/tsconfig.json', {
        compilerOptions: { types: ['node'] },
      });
      json('tsconfig.spec.json', { extends: base });

      await add('tsconfig.spec.json');

      expect(typesOf('tsconfig.spec.json')).toEqual(['node', ENTRY]);
    });

    it('follows the subpath its exports map names', async () => {
      json('node_modules/@org/tsconfig/package.json', {
        name: '@org/tsconfig',
        exports: { './strict': './configs/strict.json', './*': './*' },
      });
      json('node_modules/@org/tsconfig/configs/strict.json', {
        compilerOptions: { types: ['strict'] },
      });
      json('node_modules/@org/tsconfig/loose.json', {
        compilerOptions: { types: ['loose'] },
      });
      json('a.json', { extends: '@org/tsconfig/strict' });
      json('b.json', { extends: '@org/tsconfig/loose.json' });

      await add('a.json');
      await add('b.json');

      expect(typesOf('a.json')).toEqual(['strict', ENTRY]);
      expect(typesOf('b.json')).toEqual(['loose', ENTRY]);
    });

    // TypeScript looks for the package in the node_modules nearest the config
    // that extends it, not the one being changed.
    it('is found from the config that extends it, nearest first', async () => {
      json('node_modules/@org/tsconfig/tsconfig.json', {
        compilerOptions: { types: ['root'] },
      });
      json('projects/node_modules/@org/tsconfig/tsconfig.json', {
        compilerOptions: { types: ['projects'] },
      });
      json('projects/tsconfig.base.json', { extends: '@org/tsconfig' });
      json('projects/app/tsconfig.spec.json', {
        extends: '../tsconfig.base.json',
      });
      json('tsconfig.json', { extends: '@org/tsconfig' });
      json('projects/app/tsconfig.other.json', {
        extends: '../../tsconfig.json',
      });

      await add('projects/app/tsconfig.spec.json');
      await add('projects/app/tsconfig.other.json');

      expect(typesOf('projects/app/tsconfig.spec.json')).toEqual([
        'projects',
        ENTRY,
      ]);
      expect(typesOf('projects/app/tsconfig.other.json')).toEqual([
        'root',
        ENTRY,
      ]);
    });

    it('follows a package config that extends a file of its own', async () => {
      json('node_modules/@org/tsconfig/tsconfig.json', {
        extends: './shared.json',
      });
      json('node_modules/@org/tsconfig/shared.json', {
        compilerOptions: { types: ['shared'] },
      });
      json('tsconfig.spec.json', { extends: '@org/tsconfig' });

      await add('tsconfig.spec.json');

      expect(typesOf('tsconfig.spec.json')).toEqual(['shared', ENTRY]);
    });

    // A base the rule can't read may set a list the written one replaces, so
    // the rule still adds the entry, as it did before it read any base, and
    // says which base to check.
    it("writes the entry and warns when it isn't installed", async () => {
      json('tsconfig.spec.json', { extends: '@tsconfig/strictest' });

      await add('tsconfig.spec.json');

      expect(typesOf('tsconfig.spec.json')).toEqual([ENTRY]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('tsconfig.spec.json');
      expect(warnings[0]).toContain('@tsconfig/strictest');
    });

    // TypeScript resolves an `extends` as a CommonJS lookup: `require`,
    // `types`, `node` and `default` match.
    it('follows an exports map by the conditions TypeScript matches', async () => {
      json('node_modules/@org/tsconfig/package.json', {
        exports: { '.': { require: './tsconfig.json' } },
      });
      json('node_modules/@org/tsconfig/tsconfig.json', {
        compilerOptions: { types: ['vitest/globals'] },
      });
      json('tsconfig.spec.json', { extends: '@org/tsconfig' });

      await add('tsconfig.spec.json');

      expect(typesOf('tsconfig.spec.json')).toEqual(['vitest/globals', ENTRY]);
      expect(warnings).toEqual([]);
    });

    it("passes over a condition TypeScript leaves out, in the map's order", async () => {
      json('node_modules/@org/tsconfig/package.json', {
        exports: {
          './base': { import: './esm.json', default: './base.json' },
        },
      });
      json('node_modules/@org/tsconfig/esm.json', {
        compilerOptions: { types: ['esm'] },
      });
      json('node_modules/@org/tsconfig/base.json', {
        compilerOptions: { types: ['base'] },
      });
      json('tsconfig.spec.json', { extends: '@org/tsconfig/base' });

      await add('tsconfig.spec.json');

      expect(typesOf('tsconfig.spec.json')).toEqual(['base', ENTRY]);
    });

    // Conditions straight under `exports` are the package's `.`; an array
    // gives its first entry that resolves.
    it('follows conditions given for the whole package, and arrays', async () => {
      json('node_modules/@org/tsconfig/package.json', {
        exports: { node: [{ import: './esm.json' }, './tsconfig.json'] },
      });
      json('node_modules/@org/tsconfig/tsconfig.json', {
        compilerOptions: { types: ['node'] },
      });
      json('tsconfig.spec.json', { extends: '@org/tsconfig' });

      await add('tsconfig.spec.json');

      expect(typesOf('tsconfig.spec.json')).toEqual(['node', ENTRY]);
    });

    it('follows a pattern whose target has conditions', async () => {
      json('node_modules/@org/tsconfig/package.json', {
        exports: { './*': { types: './configs/*.json' } },
      });
      json('node_modules/@org/tsconfig/configs/lib.json', {
        compilerOptions: { types: ['lib'] },
      });
      json('tsconfig.spec.json', { extends: '@org/tsconfig/lib' });

      await add('tsconfig.spec.json');

      expect(typesOf('tsconfig.spec.json')).toEqual(['lib', ENTRY]);
    });

    // As Node and TypeScript order patterns: the longest part before the
    // `*` wins, whatever the map's order.
    it('takes the most specific pattern that matches', async () => {
      json('node_modules/@org/tsconfig/package.json', {
        exports: { './*': './*.json', './configs/*': './real/*.json' },
      });
      json('node_modules/@org/tsconfig/configs/base.json', {
        compilerOptions: { types: ['wrong'] },
      });
      json('node_modules/@org/tsconfig/real/base.json', {
        compilerOptions: { types: ['right'] },
      });
      json('tsconfig.spec.json', { extends: '@org/tsconfig/configs/base' });

      await add('tsconfig.spec.json');

      expect(typesOf('tsconfig.spec.json')).toEqual(['right', ENTRY]);
    });

    it('warns about an exports map that gives the config no path', async () => {
      json('node_modules/@org/tsconfig/package.json', {
        exports: { '.': { import: './tsconfig.json' }, './x': null },
      });
      json('node_modules/@org/tsconfig/tsconfig.json', {
        compilerOptions: { types: ['vitest/globals'] },
      });
      json('tsconfig.spec.json', {
        extends: ['@org/tsconfig', '@org/tsconfig/x'],
      });

      await add('tsconfig.spec.json');

      expect(typesOf('tsconfig.spec.json')).toEqual([ENTRY]);
      expect(warnings).toHaveLength(1);
    });

    // Only a base that outranks the list found can replace it.
    it('warns only when the unread base outranks the list found', async () => {
      json('a.json', { compilerOptions: { types: ['a'] } });
      json('first.json', { extends: ['@org/missing', './a.json'] });
      json('last.json', { extends: ['./a.json', '@org/missing'] });

      await add('first.json');
      expect(warnings).toEqual([]);
      await add('last.json');

      expect(typesOf('first.json')).toEqual(['a', ENTRY]);
      expect(typesOf('last.json')).toEqual(['a', ENTRY]);
      expect(warnings).toHaveLength(1);
    });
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
