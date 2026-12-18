import {
  SchematicTestRunner,
  UnitTestTree,
} from '@angular-devkit/schematics/testing';
import { HostTree } from '@angular-devkit/schematics';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

const runner = new SchematicTestRunner(
  '@blotch/angular-lynx',
  path.join(import.meta.dirname, '../collection.json'),
);

describe('the add-testing schematic', () => {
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
