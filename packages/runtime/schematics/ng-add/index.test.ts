import {
  SchematicTestRunner,
  type UnitTestTree,
} from '@angular-devkit/schematics/testing';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

describe('the ng-add schematic', () => {
  let tree: UnitTestTree;
  let cwd: string;

  /**
   * An app as `ng new` makes it, with this `packageManager` field and any
   * other `ng new` options.
   */
  const ngNew = async (
    packageManager: string,
    options: Record<string, unknown> = {},
  ) => {
    tree = await angular.runSchematic('workspace', {
      name: 'workspace',
      newProjectRoot: 'projects',
      version: '22.2.0',
    });
    tree = await angular.runSchematic(
      'application',
      { name: 'my-app', projectRoot: '', skipInstall: true, ...options },
      tree,
    );
    const pkg = tree.readJson('package.json') as Record<string, unknown>;
    tree.overwrite('package.json', JSON.stringify({ ...pkg, packageManager }));
  };

  /**
   * A tsconfig's `compilerOptions.types`, which `ng new` writes.
   */
  const types = (tsconfig: string) =>
    (
      tree.readJson(tsconfig) as {
        compilerOptions: { types?: string[] };
      }
    ).compilerOptions.types;

  const ngAdd = async () => {
    tree = await runner.runSchematic('ng-add', { tailwind: false }, tree);
  };

  beforeEach(() => {
    // A folder with no pnpm workspace above it, for `ng add` to run in.
    cwd = mkdtempSync(path.join(tmpdir(), 'ng-add-'));
    vi.spyOn(process, 'cwd').mockReturnValue(cwd);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(cwd, { recursive: true, force: true });
  });

  it("denies Angular's build scripts in a pnpm app", async () => {
    await ngNew('pnpm@12.15.0');

    await ngAdd();

    expect(tree.readText('pnpm-workspace.yaml')).toContain(
      "allowBuilds:\n  '@parcel/watcher': false\n  esbuild: false\n",
    );
  });

  it('writes no pnpm files into an npm app', async () => {
    await ngNew('npm@11.6.0');

    await ngAdd();

    expect(tree.exists('pnpm-workspace.yaml')).toBe(false);
  });

  it('adds the builders at a caret range of the version it shipped in, as Angular saves its packages', async () => {
    await ngNew('npm@11.6.0');

    await ngAdd();

    const { version } = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    const pkg = tree.readJson('package.json') as {
      devDependencies: Record<string, string>;
    };
    expect(pkg.devDependencies['@blotch/angular-lynx-build']).toBe(
      `^${version}`,
    );
  });

  describe('the runtime', () => {
    const { version } = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { version: string };

    /**
     * Gives the app @blotch/angular-lynx at `spec`, as `ng add` saved it.
     */
    const installed = (
      spec: string,
      section: 'dependencies' | 'devDependencies' = 'dependencies',
    ) => {
      const pkg = tree.readJson('package.json') as Record<
        string,
        Record<string, string>
      >;
      pkg[section]![`@blotch/angular-lynx`] = spec;
      tree.overwrite('package.json', JSON.stringify(pkg));
    };

    const runtimeSpec = (
      section: 'dependencies' | 'devDependencies' = 'dependencies',
    ) =>
      (tree.readJson('package.json') as Record<string, Record<string, string>>)[
        section
      ]?.['@blotch/angular-lynx'];

    // Angular's `ng add` leaves the range the package manager saved, and so
    // does ours: the builders' exact peer on the runtime is what keeps the
    // two on one release, not a pin in the app.
    it.each([
      `^${version}`,
      `~${version}`,
      'latest',
      'file:../blotch-angular-lynx.tgz',
      '^22.0.0',
    ])('is left at %s, as the package manager saved it', async (spec) => {
      await ngNew('npm@11.6.0');
      installed(spec);

      await ngAdd();

      expect(runtimeSpec()).toBe(spec);
    });

    // An app that had it installed already, where `ng add` leaves it.
    it('is left where the app has it in devDependencies', async () => {
      await ngNew('npm@11.6.0');
      installed(`^${version}`, 'devDependencies');

      await ngAdd();

      expect(runtimeSpec('devDependencies')).toBe(`^${version}`);
      expect(runtimeSpec()).toBeUndefined();
    });
  });

  it("replaces ng new's spec with one for the Lynx template", async () => {
    await ngNew('npm@11.6.0');
    expect(tree.readText('src/app/app.spec.ts')).toContain(
      "querySelector('h1')",
    );

    await ngAdd();

    // A fresh app keeps a test, or `ng test` fails with "No tests found".
    const spec = tree.readText('src/app/app.spec.ts');
    expect(spec).toContain("import { App } from './app';");
    expect(spec).toContain(
      "expect(compiled.querySelector('text')?.textContent).toContain('my-app');",
    );
    expect(spec).not.toContain('h1');
  });

  it('narrows the root element in the spec it writes instead of asserting its type, which a strict lint rejects', async () => {
    await ngNew('npm@11.6.0');

    await ngAdd();

    const spec = tree.readText('src/app/app.spec.ts');
    expect(spec).toContain(
      "    const compiled: unknown = fixture.nativeElement;\n    if (!(compiled instanceof HTMLElement)) {\n      throw new Error('The root element is not an HTMLElement');\n    }\n",
    );
    expect(spec).not.toMatch(/\bas HTMLElement\b/);
    // Karma's Jasmine, which an existing test target may keep, has no assert.
    expect(spec).not.toMatch(/\bassert\(/);
  });

  it("writes a main.ts that bootstraps with AngularLynx's bootstrapApplication and logs a rejection, as ng new's does", async () => {
    await ngNew('npm@11.6.0');

    await ngAdd();

    // A floating promise fails a strict lint (no-floating-promises). On Lynx,
    // console.error reports the error as one the app threw.
    expect(tree.readText('src/main.ts')).toBe(
      `import { bootstrapApplication } from '@blotch/angular-lynx';
import { App } from './app/app';
import { appConfig } from './app/app.config';

bootstrapApplication(App, appConfig).catch((err) => console.error(err));
`,
    );
  });

  it("writes an app config with the Lynx renderer and the router, and no change detection provider, as ng new's", async () => {
    await ngNew('npm@11.6.0');
    expect(tree.readText('src/app/app.config.ts')).not.toContain(
      'ChangeDetection',
    );

    await ngAdd();

    // Zoneless is Angular's default without Zone.js, on Lynx as on the web,
    // so the app needs no provider for it.
    const config = tree.readText('src/app/app.config.ts');
    expect(config).toContain(
      '  providers: [\n    provideBrowserGlobalErrorListeners(),\n    provideRenderer(),\n    provideRouter(routes),\n  ],',
    );
    expect(config).not.toContain('ChangeDetection');
  });

  it("keeps ng new's provideBrowserGlobalErrorListeners(), which hands uncaught errors to ErrorHandler on Lynx too", async () => {
    await ngNew('npm@11.6.0');
    expect(tree.readText('src/app/app.config.ts')).toContain(
      'provideBrowserGlobalErrorListeners()',
    );

    await ngAdd();

    expect(tree.readText('src/app/app.config.ts')).toContain(
      "import {\n  type ApplicationConfig,\n  provideBrowserGlobalErrorListeners,\n} from '@angular/core';",
    );
  });

  it("gives the root component the selector index.html names, with the project's prefix", async () => {
    await ngNew('npm@11.6.0', { prefix: 'cs' });
    expect(tree.readText('src/index.html')).toContain('<cs-root></cs-root>');

    await ngAdd();

    expect(tree.readText('src/app/app.ts')).toContain("selector: 'cs-root',");
  });

  it('gives the root component app-root in a project whose angular.json names no prefix', async () => {
    await ngNew('npm@11.6.0');
    const workspace = tree.readJson('angular.json') as {
      projects: Record<string, Record<string, unknown>>;
    };
    delete workspace.projects['my-app']!['prefix'];
    tree.overwrite('angular.json', JSON.stringify(workspace));

    await ngAdd();

    expect(tree.readText('src/app/app.ts')).toContain("selector: 'app-root',");
  });

  it("keeps ng new's protected readonly title in the Lynx root component", async () => {
    await ngNew('npm@11.6.0');
    const title = "protected readonly title = signal('my-app');";
    expect(tree.readText('src/app/app.ts')).toContain(title);

    await ngAdd();

    // The template reads the title, nothing else does, and nothing should
    // reassign it: Angular 22's root component says so.
    expect(tree.readText('src/app/app.ts')).toContain(title);
  });

  it("names the build package's client types in the app's and the specs' tsconfigs, not in a .d.ts of the app's source", async () => {
    await ngNew('npm@11.6.0');

    await ngAdd();

    // A file in src/ naming the build package is app source importing a dev
    // dependency, which a strict lint or dependency check flags.
    expect(tree.exists('src/rspeedy-env.d.ts')).toBe(false);
    expect(types('tsconfig.app.json')).toEqual([
      '@blotch/angular-lynx-build/client',
    ]);
    expect(types('tsconfig.spec.json')).toEqual([
      'vitest/globals',
      '@blotch/angular-lynx-build/client',
    ]);
  });

  it('lists the client types once when run again', async () => {
    await ngNew('npm@11.6.0');

    await ngAdd();
    await ngAdd();

    expect(types('tsconfig.app.json')).toEqual([
      '@blotch/angular-lynx-build/client',
    ]);
  });

  describe('the test target', () => {
    const angularJson = () =>
      tree.readJson('angular.json') as {
        projects: {
          'my-app': { architect: Record<string, Record<string, unknown>> };
        };
      };

    const setTestTarget = (test: Record<string, unknown>) => {
      const json = angularJson();
      json.projects['my-app'].architect['test'] = test;
      tree.overwrite('angular.json', JSON.stringify(json));
    };

    it("keeps ng new's unit-test target's options on the Lynx builder", async () => {
      await ngNew('npm@11.6.0');
      const { builder, ...ngNewTarget } =
        angularJson().projects['my-app'].architect['test']!;
      expect(builder).toBe('@angular/build:unit-test');

      await ngAdd();

      expect(angularJson().projects['my-app'].architect['test']).toEqual({
        builder: '@blotch/angular-lynx-build:unit-test',
        ...ngNewTarget,
      });
    });

    // `ng new --test-runner karma` writes the unit-test builder with Karma's
    // runner. TestBed specs run under it on Lynx, so `ng add` keeps it (the
    // spec it writes avoids Vitest's \`assert\` for that); add-testing, whose
    // library runs only under Vitest, moves it.
    it("keeps the Karma runner of ng new's unit-test target", async () => {
      await ngNew('npm@11.6.0');
      const karma = {
        builder: '@angular/build:unit-test',
        options: { runner: 'karma', browsers: ['ChromeHeadless'] },
      };
      setTestTarget(karma);

      await ngAdd();

      expect(angularJson().projects['my-app'].architect['test']).toEqual({
        ...karma,
        builder: '@blotch/angular-lynx-build:unit-test',
      });
    });

    // An app from an older `ng new` tests with Karma, maybe with its own
    // tsconfig: the specs keep compiling with it.
    it('keeps the options a Karma target shares with the Lynx builder, and gives its tsconfig the client types', async () => {
      await ngNew('npm@11.6.0');
      tree.create(
        'tsconfig.test.json',
        JSON.stringify({ compilerOptions: { types: ['jasmine'] } }),
      );
      // A Karma app has neither.
      const pkg = tree.readJson('package.json') as {
        devDependencies: Record<string, string>;
      };
      delete pkg.devDependencies['vitest'];
      delete pkg.devDependencies['jsdom'];
      tree.overwrite('package.json', JSON.stringify(pkg));
      setTestTarget({
        builder: '@angular-devkit/build-angular:karma',
        options: {
          polyfills: ['zone.js', 'zone.js/testing'],
          tsConfig: 'tsconfig.test.json',
          karmaConfig: 'karma.conf.js',
        },
        configurations: { ci: { watch: false, browsers: 'ChromeHeadless' } },
      });
      const warnings: string[] = [];
      const logging = runner.logger.subscribe((entry) => {
        if (entry.level === 'warn') {
          warnings.push(entry.message);
        }
      });

      await ngAdd();
      logging.unsubscribe();

      expect(angularJson().projects['my-app'].architect['test']).toEqual({
        builder: '@blotch/angular-lynx-build:unit-test',
        options: { tsConfig: 'tsconfig.test.json' },
        configurations: { ci: { watch: false } },
      });
      // The specs now run with Vitest, as Angular's Karma-to-Vitest
      // migration leaves them, and Vitest's runner needs its packages.
      expect(types('tsconfig.test.json')).toEqual([
        'vitest/globals',
        '@blotch/angular-lynx-build/client',
      ]);
      expect(
        (tree.readJson('package.json') as { devDependencies: object })
          .devDependencies,
      ).toMatchObject({
        vitest: expect.any(String),
        jsdom: expect.any(String),
      });
      expect(warnings).toContainEqual(
        expect.stringMatching(
          /^The test target's polyfills, karmaConfig, browsers \(options of @angular-devkit\/build-angular:karma\) don't apply/,
        ),
      );
    });
  });

  it('writes no spec for an app made without tests', async () => {
    await ngNew('npm@11.6.0', { skipTests: true });

    await ngAdd();

    expect(tree.exists('src/app/app.spec.ts')).toBe(false);
  });
});
