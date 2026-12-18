import type { workspaces } from '@angular-devkit/core';
import { type Rule, type Tree, chain } from '@angular-devkit/schematics';
import { JSONFile } from '@schematics/angular/utility/json-file';

/**
 * What a test file's name ends in before `.ts`. AngularLynx names tests
 * `*.test.ts`; a repo that runs another runner over `*.test.*` (`bun test` at
 * a monorepo's root, say) and leaves `*.spec.*` to Angular's sets `spec`.
 * `ng test` runs both either way.
 */
export type TestFileSuffix = 'test' | 'spec';

export const DEFAULT_TEST_FILE_SUFFIX: TestFileSuffix = 'test';

/**
 * Where the component schematic's defaults live in angular.json, under a
 * project's or the workspace's `schematics`. Angular CLI merges them into the
 * options of `ng generate component` (and of `ng g c`, which resolves to it
 * once `ng add` lists AngularLynx first in `cli.schematicCollections`).
 */
export const COMPONENT_SCHEMATIC = '@blotch/angular-lynx:component';

/**
 * The glob for a project's test files with this suffix, as tsconfigs list it.
 */
export const testFileGlob = (suffix: TestFileSuffix): string =>
  `src/**/*.${suffix}.ts`;

/**
 * Lists a project's test files with this suffix in its tsconfigs: out of the
 * app's build, and in tsconfig.spec.json.
 */
export const listTestFiles = (
  project: workspaces.ProjectDefinition,
  suffix: TestFileSuffix,
): Rule => {
  const root = project.root ? `${project.root}/` : '';
  // The tsconfig the app is built with. `ng new` points the build target's
  // `tsConfig` at tsconfig.app.json.
  const buildTsConfig = project.targets.get('build')?.options?.['tsConfig'];
  return chain([
    excludeTestFilesFromAppBuild(
      typeof buildTsConfig === 'string'
        ? buildTsConfig
        : `${root}tsconfig.app.json`,
      suffix,
    ),
    includeTestFilesInSpecTsconfig(`${root}tsconfig.spec.json`, suffix),
  ]);
};

/**
 * Keeps the test files out of the app's build. `ng new` excludes
 * `*.spec.ts`, and `ng add` `*.test.ts`. Left in, the Rsbuild plugin compiles
 * every test file into the app, and a test importing the testing library (a
 * devDependency the app bundle can't resolve) produces build errors.
 */
const excludeTestFilesFromAppBuild =
  (tsconfigPath: string, suffix: TestFileSuffix): Rule =>
  (tree: Tree) => {
    if (!tree.exists(tsconfigPath)) {
      return;
    }
    const tsconfig = new JSONFile(tree, tsconfigPath);
    const exclude = tsconfig.get(['exclude']);
    const patterns = Array.isArray(exclude) ? (exclude as string[]) : [];
    const glob = testFileGlob(suffix);
    if (!patterns.includes(glob)) {
      tsconfig.modify(['exclude'], [...patterns, glob]);
    }
  };

/**
 * Lists the test files in tsconfig.spec.json, so editors type-check them with
 * the test types (vitest/globals) instead of treating them as files of no
 * project. `ng test` finds `*.spec.ts` and `*.test.ts` whatever it says.
 */
const includeTestFilesInSpecTsconfig =
  (tsconfigPath: string, suffix: TestFileSuffix): Rule =>
  (tree: Tree) => {
    if (!tree.exists(tsconfigPath)) {
      return;
    }
    const tsconfig = new JSONFile(tree, tsconfigPath);
    const include = tsconfig.get(['include']);
    const glob = testFileGlob(suffix);
    if (Array.isArray(include) && !include.includes(glob)) {
      tsconfig.modify(['include'], [...(include as string[]), glob]);
    }
  };
