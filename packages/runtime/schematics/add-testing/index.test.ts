import {
  SchematicTestRunner,
  UnitTestTree,
} from '@angular-devkit/schematics/testing';
import { HostTree } from '@angular-devkit/schematics';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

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

  // Angular CLI reads a default from `"<collection>:<schematic>"` and from
  // `"<collection>": { "<schematic>": … }`, the second over the first, at
  // the workspace and then the project, each over the one before.
  it.each([
    [
      'the nested form',
      undefined,
      { '@blotch/angular-lynx': { component: { testFileSuffix: 'spec' } } },
    ],
    [
      'the nested form over the flat one',
      undefined,
      {
        '@blotch/angular-lynx:component': { testFileSuffix: 'test' },
        '@blotch/angular-lynx': { component: { testFileSuffix: 'spec' } },
      },
    ],
    [
      "the workspace's nested form",
      { '@blotch/angular-lynx': { component: { testFileSuffix: 'spec' } } },
      undefined,
    ],
    [
      "the project's flat form over the workspace's nested one",
      { '@blotch/angular-lynx': { component: { testFileSuffix: 'test' } } },
      { '@blotch/angular-lynx:component': { testFileSuffix: 'spec' } },
    ],
  ])(
    "follows the component schematic's default in %s",
    async (_, workspaceSchematics, projectSchematics) => {
      app(projectSchematics);
      if (workspaceSchematics) {
        const angularJson = tree.readJson('angular.json') as object;
        tree.overwrite(
          'angular.json',
          JSON.stringify({ ...angularJson, schematics: workspaceSchematics }),
        );
      }

      await addTesting();

      expect(tsconfig('tsconfig.app.json').exclude).toEqual([
        'src/**/*.spec.ts',
      ]);
    },
  );

  // The nested form wins, so recording only the flat one would leave
  // `ng g c` on the old suffix.
  it('records the suffix in the nested form too when the project sets it there', async () => {
    app({
      '@blotch/angular-lynx': {
        component: { testFileSuffix: 'test', style: 'css' },
        directive: { flat: true },
      },
    });

    await addTesting({ testFileSuffix: 'spec' });

    expect(projectSchematics()).toEqual({
      '@blotch/angular-lynx': {
        component: { testFileSuffix: 'spec', style: 'css' },
        directive: { flat: true },
      },
      '@blotch/angular-lynx:component': { testFileSuffix: 'spec' },
    });
  });

  // `ng new --skip-tests` writes no tsconfig.spec.json, and the rules that
  // would list the tests and the setup's types there leave it missing.
  it('says what to add by hand when the app has no tsconfig.spec.json', async () => {
    app();
    tree.delete('tsconfig.spec.json');
    const warnings: string[] = [];
    runner.logger.subscribe((entry) => {
      if (entry.level === 'warn') {
        warnings.push(entry.message);
      }
    });

    await addTesting({ testFileSuffix: 'spec' });

    expect(tree.exists('tsconfig.spec.json')).toBe(false);
    expect(warnings).toEqual([
      "tsconfig.spec.json doesn't exist, so no tsconfig lists the tests for " +
        'editors. `ng test` still runs them. In the tsconfig your editor ' +
        'checks tests with, add "src/**/*.spec.ts" to `include` and ' +
        '"@blotch/angular-lynx-testing-library/setup" to ' +
        '`compilerOptions.types`.',
    ]);
  });

  // The builder runs `*.spec.ts` and `*.test.ts` by default, but a Lynx test
  // target's own `include` replaces that, and add-testing keeps the target.
  it("names a test target's include that leaves out the suffix's tests", async () => {
    app();
    const angularJson = tree.readJson('angular.json') as {
      projects: { app: { architect: Record<string, unknown> } };
    };
    angularJson.projects.app.architect['test'] = {
      builder: '@blotch/angular-lynx-build:unit-test',
      options: { include: ['src/**/*.test.ts'] },
      configurations: {
        ci: { include: ['src/app'] },
        old: { include: ['**/*.spec.ts', 'e2e/*.test.ts'] },
        none: {},
      },
    };
    tree.overwrite('angular.json', JSON.stringify(angularJson));
    const warnings: string[] = [];
    runner.logger.subscribe((entry) => {
      if (entry.level === 'warn') {
        warnings.push(entry.message);
      }
    });

    await addTesting({ testFileSuffix: 'spec' });

    // A folder, or a glob naming no suffix, finds tests of either.
    expect(warnings).toEqual([
      'The test target\'s include (src/**/*.test.ts) names no "*.spec.ts" ' +
        "files, so `ng test` won't run the tests `ng generate component` " +
        'now writes. Add "**/*.spec.ts" to it.',
    ]);
  });

  describe('an existing test target', () => {
    const setTestTarget = (test: Record<string, unknown>) => {
      const angularJson = tree.readJson('angular.json') as {
        projects: { app: { architect: Record<string, unknown> } };
      };
      angularJson.projects.app.architect['test'] = test;
      tree.overwrite('angular.json', JSON.stringify(angularJson));
    };

    const testTarget = () =>
      (
        tree.readJson('angular.json') as {
          projects: { app: { architect: { test: Record<string, unknown> } } };
        }
      ).projects.app.architect.test;

    const warnings: string[] = [];
    let logging: { unsubscribe: () => void } | undefined;

    beforeEach(() => {
      warnings.length = 0;
      app();
      logging = runner.logger.subscribe((entry) => {
        if (entry.level === 'warn') {
          warnings.push(entry.message);
        }
      });
    });

    afterEach(() => logging?.unsubscribe());

    // An app from an older `ng new` tests with Karma. What the Lynx builder
    // takes under the same meaning carries over, its coverage under the
    // names Angular's own Karma-to-Vitest migration gives it.
    it("keeps a Karma target's options the Lynx builder takes, and names the rest", async () => {
      tree.create('tsconfig.test.json', JSON.stringify({ include: [] }));
      setTestTarget({
        builder: '@angular/build:karma',
        options: {
          main: 'src/test.ts',
          polyfills: ['zone.js', 'zone.js/testing'],
          tsConfig: 'tsconfig.test.json',
          karmaConfig: 'karma.conf.js',
          inlineStyleLanguage: 'scss',
          assets: ['src/favicon.ico'],
          styles: ['src/styles.scss'],
          scripts: [],
          include: ['src/**/*.test.ts'],
          exclude: ['src/legacy/**'],
          codeCoverage: true,
          codeCoverageExclude: ['src/generated/**'],
        },
        configurations: {
          ci: {
            watch: false,
            progress: false,
            browsers: 'ChromeHeadless',
            reporters: ['progress', 'kjhtml'],
          },
          debug: { sourceMap: true },
        },
        defaultConfiguration: 'ci',
      });

      await addTesting();

      expect(testTarget()).toEqual({
        builder: '@blotch/angular-lynx-build:unit-test',
        options: {
          tsConfig: 'tsconfig.test.json',
          include: ['src/**/*.test.ts'],
          exclude: ['src/legacy/**'],
          coverage: true,
          coverageExclude: ['src/generated/**'],
        },
        configurations: {
          ci: { watch: false, progress: false },
          // Kept empty, so `ng test -c debug` still finds it.
          debug: {},
        },
        defaultConfiguration: 'ci',
      });
      expect(warnings).toEqual([
        "The test target's main, polyfills, karmaConfig, " +
          'inlineStyleLanguage, assets, styles, scripts, browsers, ' +
          'reporters, sourceMap (options of @angular/build:karma) ' +
          "don't apply to the AngularLynx unit-test builder, so they were " +
          "left out. The tests build with the build target's polyfills, " +
          "styles and assets, and run in Node with Vitest. Set what's " +
          "still needed with the builder's own options (`ng test --help`).",
      ]);
    });

    // The specs compile with the target's tsconfig, so that's where the
    // setup's types and the test files go.
    it("lists the tests and the setup's types in the target's own tsconfig", async () => {
      tree.create('tsconfig.test.json', JSON.stringify({ include: [] }));
      setTestTarget({
        builder: '@angular/build:karma',
        options: { tsConfig: 'tsconfig.test.json' },
      });

      await addTesting();

      expect(
        tree.readJson('tsconfig.test.json') as {
          include?: string[];
          compilerOptions?: { types?: string[] };
        },
      ).toEqual({
        include: ['src/**/*.test.ts'],
        compilerOptions: {
          types: ['@blotch/angular-lynx-testing-library/setup'],
        },
      });
    });

    // The Lynx builder is Angular's unit-test builder, so every option
    // carries over, as `ng add` keeps them.
    it("keeps an Angular unit-test target's options and configurations", async () => {
      tree.create('tsconfig.test.json', JSON.stringify({ include: [] }));
      const options = {
        tsConfig: 'tsconfig.test.json',
        runnerConfig: true,
        providersFile: 'src/test-providers.ts',
        coverage: true,
        coverageReporters: ['lcov'],
      };
      const configurations = { ci: { watch: false, reporters: ['dots'] } };
      setTestTarget({
        builder: '@angular/build:unit-test',
        options,
        configurations,
        defaultConfiguration: 'ci',
      });

      await addTesting();

      expect(testTarget()).toEqual({
        builder: '@blotch/angular-lynx-build:unit-test',
        options,
        configurations,
        defaultConfiguration: 'ci',
      });
      expect(warnings).toEqual([]);
    });

    it('leaves a Lynx test target as it is', async () => {
      const target = {
        builder: '@blotch/angular-lynx-build:unit-test',
        options: { tsConfig: 'tsconfig.spec.json', coverage: true },
        configurations: { ci: { watch: false } },
      };
      setTestTarget(target);

      await addTesting();

      expect(testTarget()).toEqual(target);
      expect(warnings).toEqual([]);
    });

    // The include carried over from Karma now decides which tests run.
    it("names a carried-over include that leaves out the suffix's tests", async () => {
      setTestTarget({
        builder: '@angular/build:karma',
        options: { include: ['src/**/*.spec.ts'] },
      });

      await addTesting();

      expect(warnings).toEqual([
        'The test target\'s include (src/**/*.spec.ts) names no "*.test.ts" ' +
          "files, so `ng test` won't run the tests `ng generate component` " +
          'now writes. Add "**/*.test.ts" to it.',
      ]);
    });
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
