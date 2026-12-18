import {
  SchematicTestRunner,
  type UnitTestTree,
} from '@angular-devkit/schematics/testing';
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
