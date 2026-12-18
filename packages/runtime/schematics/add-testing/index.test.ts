import {
  SchematicTestRunner,
  UnitTestTree,
} from '@angular-devkit/schematics/testing';
import { HostTree } from '@angular-devkit/schematics';
import { createRequire } from 'node:module';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

const runner = new SchematicTestRunner(
  '@blotch/angular-lynx',
  path.join(import.meta.dirname, '../collection.json'),
);

// Angular's own schematics, to make the app `ng new` would. The package's
// exports don't list collection.json, so it's found next to package.json.
const angular = new SchematicTestRunner(
  '@schematics/angular',
  path.join(
    path.dirname(
      createRequire(import.meta.url).resolve(
        '@schematics/angular/package.json',
      ),
    ),
    'collection.json',
  ),
);

describe('the add-testing schematic', () => {
  let tree: UnitTestTree;

  /**
   * The specs' `compilerOptions.types`, which `ng new` writes.
   */
  const specTypes = () =>
    (
      tree.readJson('tsconfig.spec.json') as {
        compilerOptions: { types?: string[] };
      }
    ).compilerOptions.types;

  const addTesting = async () => {
    tree = await runner.runSchematic('add-testing', {}, tree);
  };

  beforeEach(async () => {
    tree = await angular.runSchematic('workspace', {
      name: 'workspace',
      newProjectRoot: 'projects',
      version: '22.2.0',
    });
    tree = await angular.runSchematic(
      'application',
      { name: 'my-app', projectRoot: '', skipInstall: true },
      tree,
    );
  });

  // The unit-test builder loads the setup itself, so without this no file
  // names the library: jest-dom's matchers are untyped in specs, and a tool
  // looking for the dependency's use finds none.
  it("names the testing library's setup in the specs' types", async () => {
    expect(specTypes()).toEqual(['vitest/globals']);

    await addTesting();

    expect(specTypes()).toEqual([
      'vitest/globals',
      '@blotch/angular-lynx-testing-library/setup',
    ]);
  });

  it('names it once when run again', async () => {
    await addTesting();
    await addTesting();

    expect(specTypes()).toEqual([
      'vitest/globals',
      '@blotch/angular-lynx-testing-library/setup',
    ]);
  });

  // A local list replaces the one tsconfig.spec.json inherits, so writing the
  // setup alone would drop the base's entries from the specs.
  it('keeps the types the specs inherit from tsconfig.json', async () => {
    tree.overwrite(
      'tsconfig.spec.json',
      JSON.stringify({ extends: './tsconfig.json', include: ['src/**/*.ts'] }),
    );
    tree.overwrite(
      'tsconfig.json',
      JSON.stringify({ compilerOptions: { types: ['vitest/globals'] } }),
    );

    await addTesting();

    expect(specTypes()).toEqual([
      'vitest/globals',
      '@blotch/angular-lynx-testing-library/setup',
    ]);
  });
});

describe('the add-testing schematic with a test file suffix', () => {
  let tree: UnitTestTree;

  /**
   * An app with tsconfigs that list no test files, and these
   * `schematics` defaults in its project.
   */
  const app = (schematics?: Record<string, unknown>) => {
    tree.create('package.json', JSON.stringify({ devDependencies: {} }));
    tree.create(
      'angular.json',
      JSON.stringify({
        version: 1,
        projects: {
          app: {
            root: '',
            sourceRoot: 'src',
            projectType: 'application',
            ...(schematics ? { schematics } : {}),
            architect: {
              build: {
                builder: '@blotch/angular-lynx-build:application',
                options: {
                  browser: 'src/main.ts',
                  tsConfig: 'tsconfig.app.json',
                },
              },
            },
          },
        },
      }),
    );
    tree.create(
      'tsconfig.app.json',
      JSON.stringify({ include: ['src/**/*.ts'], exclude: [] }),
    );
    tree.create(
      'tsconfig.spec.json',
      JSON.stringify({ include: ['src/**/*.d.ts'] }),
    );
  };

  const addTesting = async (options: Record<string, unknown> = {}) => {
    tree = await runner.runSchematic('add-testing', options, tree);
  };

  const tsconfig = (file: string) =>
    tree.readJson(file) as { include?: string[]; exclude?: string[] };

  const projectSchematics = () =>
    (
      tree.readJson('angular.json') as {
        projects: { app: { schematics?: Record<string, unknown> } };
      }
    ).projects.app.schematics;

  beforeEach(() => {
    tree = new UnitTestTree(new HostTree());
  });

  it('keeps `*.test.ts` out of the app build and in the test tsconfig by default', async () => {
    app();

    await addTesting();

    expect(tsconfig('tsconfig.app.json').exclude).toEqual(['src/**/*.test.ts']);
    expect(tsconfig('tsconfig.spec.json').include).toEqual([
      'src/**/*.d.ts',
      'src/**/*.test.ts',
    ]);
    // The default needs no record.
    expect(projectSchematics()).toBeUndefined();
  });

  it('keeps `*.spec.ts` out of the app build and in the test tsconfig with `testFileSuffix: spec`', async () => {
    app();

    await addTesting({ testFileSuffix: 'spec' });

    expect(tsconfig('tsconfig.app.json').exclude).toEqual(['src/**/*.spec.ts']);
    expect(tsconfig('tsconfig.spec.json').include).toEqual([
      'src/**/*.d.ts',
      'src/**/*.spec.ts',
    ]);
  });

  it('records the suffix as the component schematic default, so `ng g c` names tests the same way', async () => {
    app({ '@schematics/angular:component': { style: 'scss' } });

    await addTesting({ testFileSuffix: 'spec' });

    expect(projectSchematics()).toEqual({
      '@schematics/angular:component': { style: 'scss' },
      '@blotch/angular-lynx:component': { testFileSuffix: 'spec' },
    });
  });

  it("follows the component schematic's default when not given the suffix", async () => {
    app({ '@blotch/angular-lynx:component': { testFileSuffix: 'spec' } });

    await addTesting();

    expect(tsconfig('tsconfig.app.json').exclude).toEqual(['src/**/*.spec.ts']);
    expect(tsconfig('tsconfig.spec.json').include).toEqual([
      'src/**/*.d.ts',
      'src/**/*.spec.ts',
    ]);
  });

  it('adds no glob a tsconfig already has', async () => {
    app();
    tree.overwrite(
      'tsconfig.app.json',
      JSON.stringify({ exclude: ['src/**/*.spec.ts'] }),
    );
    tree.overwrite(
      'tsconfig.spec.json',
      JSON.stringify({ include: ['src/**/*.spec.ts'] }),
    );

    await addTesting({ testFileSuffix: 'spec' });

    expect(tsconfig('tsconfig.app.json').exclude).toEqual(['src/**/*.spec.ts']);
    expect(tsconfig('tsconfig.spec.json').include).toEqual([
      'src/**/*.spec.ts',
    ]);
  });
});
