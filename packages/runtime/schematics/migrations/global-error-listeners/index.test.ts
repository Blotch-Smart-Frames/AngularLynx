import { HostTree } from '@angular-devkit/schematics';
import {
  SchematicTestRunner,
  UnitTestTree,
} from '@angular-devkit/schematics/testing';
import path from 'node:path';
import { lastValueFrom } from 'rxjs';
import { beforeEach, describe, expect, it } from 'vitest';

import migration from './index';

const runner = new SchematicTestRunner(
  'migrations',
  path.join(import.meta.dirname, '../../migrations.json'),
);

/** The config `ng add` wrote before it kept the provider. */
const NG_ADD_CONFIG = `import { type ApplicationConfig } from '@angular/core';
import { provideRenderer, provideRouter } from '@blotch/angular-lynx';

import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [provideRenderer(), provideRouter(routes)],
};
`;

describe('the global-error-listeners migration', () => {
  let tree: UnitTestTree;

  beforeEach(() => {
    tree = new UnitTestTree(new HostTree());
    tree.create(
      'angular.json',
      JSON.stringify({
        version: 1,
        projects: {
          app: { root: '', projectType: 'application' },
          other: {
            root: 'projects/other',
            sourceRoot: 'projects/other/src',
            projectType: 'application',
          },
          lib: { root: 'projects/lib', projectType: 'library' },
        },
      }),
    );
  });

  /**
   * Runs the migration on the tree.
   */
  const migrate = () => lastValueFrom(runner.callRule(migration(), tree));

  it("adds it first to the config ng add wrote, as ng new's has it", async () => {
    tree.create('src/app/app.config.ts', NG_ADD_CONFIG);

    await migrate();

    expect(tree.readText('src/app/app.config.ts')).toBe(
      `import { type ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRenderer, provideRouter } from '@blotch/angular-lynx';

import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [provideBrowserGlobalErrorListeners(), provideRenderer(), provideRouter(routes)],
};
`,
    );
  });

  it('keeps one provider and one import a line where the config has them so', async () => {
    tree.create(
      'projects/other/src/app/app.config.ts',
      `import {
  type ApplicationConfig,
  provideExperimentalCheckNoChangesForDebug,
} from '@angular/core';
import { provideRenderer } from '@blotch/angular-lynx';

export const appConfig: ApplicationConfig = {
  providers: [
    provideRenderer(),
    provideExperimentalCheckNoChangesForDebug({}),
  ],
};
`,
    );

    await migrate();

    expect(tree.readText('projects/other/src/app/app.config.ts')).toBe(
      `import {
  type ApplicationConfig,
  provideExperimentalCheckNoChangesForDebug,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRenderer } from '@blotch/angular-lynx';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRenderer(),
    provideExperimentalCheckNoChangesForDebug({}),
  ],
};
`,
    );
  });

  it('imports it on its own where @angular/core is imported only for types', async () => {
    tree.create(
      'src/app/app.config.ts',
      NG_ADD_CONFIG.replace('import { type', 'import type {').replace(
        'type ApplicationConfig',
        'ApplicationConfig',
      ),
    );

    await migrate();

    const config = tree.readText('src/app/app.config.ts');
    expect(config).toMatch(
      /^import \{ provideBrowserGlobalErrorListeners \} from '@angular\/core';\nimport type \{ ApplicationConfig \} from '@angular\/core';/,
    );
    expect(config).toContain(
      'providers: [provideBrowserGlobalErrorListeners(), provideRenderer()',
    );
  });

  it('keeps the quotes the import has', async () => {
    tree.create(
      'src/app/app.config.ts',
      NG_ADD_CONFIG.replace("'@angular/core'", '"@angular/core"'),
    );

    await migrate();

    expect(tree.readText('src/app/app.config.ts')).toContain(
      'import { type ApplicationConfig, provideBrowserGlobalErrorListeners } from "@angular/core";',
    );
  });

  it('leaves a config that has it already', async () => {
    const config = NG_ADD_CONFIG.replace(
      'providers: [',
      'providers: [provideBrowserGlobalErrorListeners(), ',
    );
    tree.create('src/app/app.config.ts', config);

    await migrate();

    expect(tree.readText('src/app/app.config.ts')).toBe(config);
  });

  it("leaves a config that isn't an AngularLynx app's", async () => {
    const config = NG_ADD_CONFIG.replace(/provideRenderer\(\), /, '');
    tree.create('src/app/app.config.ts', config);

    await migrate();

    expect(tree.readText('src/app/app.config.ts')).toBe(config);
  });

  it('leaves a config without a providers array', async () => {
    const config = `import { provideRenderer } from '@blotch/angular-lynx';

export const appConfig = { providers: base(provideRenderer()) };
`;
    tree.create('src/app/app.config.ts', config);

    await migrate();

    expect(tree.readText('src/app/app.config.ts')).toBe(config);
  });

  it("skips a project without an app config, and a library's", async () => {
    tree.create('projects/lib/src/app/app.config.ts', NG_ADD_CONFIG);

    await migrate();

    expect(tree.readText('projects/lib/src/app/app.config.ts')).toBe(
      NG_ADD_CONFIG,
    );
    expect(tree.exists('src/app/app.config.ts')).toBe(false);
  });
});
