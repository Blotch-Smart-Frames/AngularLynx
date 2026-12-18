import {
  HostTree,
  type Rule,
  type SchematicContext,
} from '@angular-devkit/schematics';
import type { workspaces } from '@angular-devkit/core';
import { UnitTestTree } from '@angular-devkit/schematics/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { listTestFiles } from './test-files';

describe('listTestFiles', () => {
  let tree: UnitTestTree;

  /**
   * What the rule warned, one message a call.
   */
  let warnings: string[];

  /**
   * A project at `root` whose build target has these options and
   * configurations.
   */
  const project = (
    root: string,
    build?: {
      options?: Record<string, unknown>;
      configurations?: Record<string, Record<string, unknown> | undefined>;
    },
  ) =>
    // The rule reads only the project's root and its build target.
    ({
      root,
      targets: new Map(build ? [['build', build]] : []),
    }) as unknown as workspaces.ProjectDefinition;

  const run = async (rule: Rule) => {
    // The rules use only their context's logger.
    const context = {
      logger: { warn: (message: string) => warnings.push(message) },
    } as unknown as SchematicContext;
    await rule(tree, context);
  };

  /**
   * Adds a JSON file to the tree.
   */
  const json = (file: string, content: unknown) => {
    tree.create(file, JSON.stringify(content));
  };

  const tsconfig = (file: string) =>
    tree.readJson(file) as { include?: string[]; exclude?: string[] };

  beforeEach(() => {
    tree = new UnitTestTree(new HostTree());
    warnings = [];
  });

  describe('the app build', () => {
    beforeEach(() => {
      json('tsconfig.spec.json', { include: ['src/**/*.d.ts'] });
    });

    // A local `exclude` replaces the one a tsconfig inherits, so writing the
    // glob alone would put the inherited exclusions back in the app build.
    it('keeps the exclusions tsconfig.app.json inherits', async () => {
      json('tsconfig.json', { exclude: ['src/**/*.spec.ts'] });
      json('tsconfig.app.json', {
        extends: './tsconfig.json',
        include: ['src/**/*.ts'],
      });

      await run(listTestFiles(project(''), 'test'));

      expect(tsconfig('tsconfig.app.json').exclude).toEqual([
        'src/**/*.spec.ts',
        'src/**/*.test.ts',
      ]);
      // The base is left alone.
      expect(tsconfig('tsconfig.json').exclude).toEqual(['src/**/*.spec.ts']);
      expect(warnings).toEqual([]);
    });

    // TypeScript resolves a base's `exclude` from the base's directory, so
    // the copy is rewritten to mean the same files from the extending one's.
    it("rewrites an inherited exclusion from its base's directory", async () => {
      json('tsconfig.json', {
        exclude: ['src/**/*.spec.ts', '/abs/out', '${configDir}/dist'],
      });
      json('projects/app/tsconfig.app.json', {
        extends: '../../tsconfig.json',
      });

      await run(
        listTestFiles(
          project('projects/app', {
            options: { tsConfig: 'projects/app/tsconfig.app.json' },
          }),
          'spec',
        ),
      );

      expect(tsconfig('projects/app/tsconfig.app.json').exclude).toEqual([
        '../../src/**/*.spec.ts',
        // An absolute path, and one TypeScript resolves from the extending
        // config itself, mean the same from anywhere.
        '/abs/out',
        '${configDir}/dist',
        'src/**/*.spec.ts',
      ]);
    });

    it('writes nothing when it inherits the glob already', async () => {
      json('tsconfig.json', { exclude: ['src/**/*.test.ts'] });
      json('tsconfig.app.json', { extends: './tsconfig.json' });

      await run(listTestFiles(project(''), 'test'));

      expect(tsconfig('tsconfig.app.json').exclude).toBeUndefined();
    });

    it('writes the glob alone when nothing sets an exclusion', async () => {
      json('tsconfig.app.json', { include: ['src/**/*.ts'] });

      await run(listTestFiles(project(''), 'test'));

      expect(tsconfig('tsconfig.app.json').exclude).toEqual([
        'src/**/*.test.ts',
      ]);
    });

    it("warns when a base it can't read may set the exclusions", async () => {
      json('tsconfig.app.json', { extends: '@org/missing/tsconfig.json' });

      await run(listTestFiles(project(''), 'test'));

      expect(tsconfig('tsconfig.app.json').exclude).toEqual([
        'src/**/*.test.ts',
      ]);
      expect(warnings).toEqual([
        "tsconfig.app.json extends @org/missing/tsconfig.json, which couldn't " +
          'be read, so its exclude now lists "src/**/*.test.ts". If one of ' +
          'those bases sets exclude, add its entries to that list.',
      ]);
    });

    // A configuration that builds with its own tsconfig would otherwise
    // compile the tests into the app.
    it("excludes the tests from each build configuration's tsconfig", async () => {
      json('tsconfig.app.json', { exclude: [] });
      json('tsconfig.prod.json', { exclude: ['src/**/*.stories.ts'] });

      await run(
        listTestFiles(
          project('', {
            options: { tsConfig: 'tsconfig.app.json' },
            configurations: {
              production: { tsConfig: 'tsconfig.prod.json' },
              staging: { tsConfig: 'tsconfig.app.json' },
              development: {},
              empty: undefined,
            },
          }),
          'spec',
        ),
      );

      expect(tsconfig('tsconfig.app.json').exclude).toEqual([
        'src/**/*.spec.ts',
      ]);
      expect(tsconfig('tsconfig.prod.json').exclude).toEqual([
        'src/**/*.stories.ts',
        'src/**/*.spec.ts',
      ]);
      expect(warnings).toEqual([]);
    });

    // TypeScript resolves `exclude` from the tsconfig's own folder.
    it("writes the glob relative to a build tsconfig's own folder", async () => {
      json('tsconfig.app.json', { exclude: [] });
      json('config/tsconfig.prod.json', {
        include: ['../src/**/*.ts'],
        exclude: [],
      });

      await run(
        listTestFiles(
          project('', {
            configurations: {
              production: { tsConfig: 'config/tsconfig.prod.json' },
            },
          }),
          'spec',
        ),
      );

      expect(tsconfig('config/tsconfig.prod.json').exclude).toEqual([
        '../src/**/*.spec.ts',
      ]);
      expect(tsconfig('tsconfig.app.json').exclude).toEqual([
        'src/**/*.spec.ts',
      ]);
    });

    it('names an app tsconfig that is missing', async () => {
      json('tsconfig.app.json', { exclude: [] });

      await run(
        listTestFiles(
          project('', {
            configurations: { production: { tsConfig: 'tsconfig.prod.json' } },
          }),
          'spec',
        ),
      );

      expect(warnings).toEqual([
        "tsconfig.prod.json doesn't exist, so it can't exclude " +
          '"src/**/*.spec.ts" from the app build. Add the glob to the ' +
          '`exclude` of the tsconfig that build uses.',
      ]);
    });
  });

  describe('the spec tsconfig', () => {
    beforeEach(() => {
      json('tsconfig.app.json', { exclude: [] });
    });

    // A local `include` replaces the inherited one, as `exclude` does.
    it('keeps the files it inherits and adds the glob', async () => {
      json('tsconfig.json', { include: ['src/**/*.d.ts'] });
      json('tsconfig.spec.json', { extends: './tsconfig.json' });

      await run(listTestFiles(project(''), 'spec'));

      expect(tsconfig('tsconfig.spec.json').include).toEqual([
        'src/**/*.d.ts',
        'src/**/*.spec.ts',
      ]);
    });

    // TypeScript's default `include`, `**/*`, lists the tests already.
    it('writes nothing when nothing sets an include', async () => {
      json('tsconfig.spec.json', { compilerOptions: {} });

      await run(listTestFiles(project(''), 'spec'));

      expect(tsconfig('tsconfig.spec.json').include).toBeUndefined();
      expect(warnings).toEqual([]);
    });

    // A spec tsconfig that extends the app's, with no `exclude` of its own,
    // inherits the app build's exclusions, which would leave its tests out.
    it("keeps the tests in a spec tsconfig that extends the app's", async () => {
      tree.overwrite(
        'tsconfig.app.json',
        JSON.stringify({
          exclude: ['src/**/*.stories.ts', 'src/**/*.spec.ts'],
        }),
      );
      json('tsconfig.spec.json', {
        extends: './tsconfig.app.json',
        include: ['src/**/*.spec.ts', 'src/**/*.test.ts'],
      });

      await run(listTestFiles(project(''), 'test'));

      expect(tsconfig('tsconfig.app.json').exclude).toEqual([
        'src/**/*.stories.ts',
        'src/**/*.spec.ts',
        'src/**/*.test.ts',
      ]);
      expect(tsconfig('tsconfig.spec.json').exclude).toEqual([
        'src/**/*.stories.ts',
      ]);
      expect(warnings).toEqual([]);
    });

    it('leaves alone a spec tsconfig whose exclusions keep the tests', async () => {
      json('tsconfig.json', { exclude: ['src/**/*.stories.ts'] });
      json('tsconfig.spec.json', { extends: './tsconfig.json' });

      await run(listTestFiles(project(''), 'test'));

      expect(tsconfig('tsconfig.spec.json').exclude).toBeUndefined();
    });

    it("leaves alone a spec tsconfig's own exclusions", async () => {
      json('tsconfig.spec.json', {
        extends: './tsconfig.app.json',
        exclude: ['src/**/*.test.ts'],
      });

      await run(listTestFiles(project(''), 'test'));

      expect(tsconfig('tsconfig.spec.json').exclude).toEqual([
        'src/**/*.test.ts',
      ]);
    });

    // An app made with `ng new --skip-tests` has none, and gets none.
    it('leaves a missing spec tsconfig missing', async () => {
      await run(listTestFiles(project(''), 'spec'));

      expect(tree.exists('tsconfig.spec.json')).toBe(false);
      expect(warnings).toEqual([]);
    });
  });
});
