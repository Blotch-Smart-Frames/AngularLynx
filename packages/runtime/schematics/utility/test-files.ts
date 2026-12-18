import type { workspaces } from '@angular-devkit/core';
import {
  type Rule,
  type SchematicContext,
  type Tree,
  chain,
} from '@angular-devkit/schematics';
import { JSONFile } from '@schematics/angular/utility/json-file';
import { posix } from 'node:path';

import { effectiveList, warnUnreadBases } from './tsconfig-types';

/**
 * What a test file's name ends in before `.ts`. AngularLynx names tests
 * `*.test.ts`; a repo that runs another runner over `*.test.*` (`bun test` at
 * a monorepo's root, say) and leaves `*.spec.*` to Angular's sets `spec`.
 * `ng test` runs both either way.
 */
export type TestFileSuffix = 'test' | 'spec';

export const DEFAULT_TEST_FILE_SUFFIX: TestFileSuffix = 'test';

/**
 * AngularLynx's schematics collection, and its component schematic's key in
 * angular.json's `schematics`, under a project's or the workspace's. Angular
 * CLI merges the defaults there into the options of `ng generate component`
 * (and of `ng g c`, which resolves to it once `ng add` lists AngularLynx first
 * in `cli.schematicCollections`). It also reads them nested, as
 * `"@blotch/angular-lynx": { "component": … }`.
 */
export const COLLECTION = '@blotch/angular-lynx';
export const COMPONENT_SCHEMATIC = `${COLLECTION}:component`;

/**
 * The glob for a project's test files with this suffix, as tsconfigs list it.
 */
export const testFileGlob = (suffix: TestFileSuffix): string =>
  `src/**/*.${suffix}.ts`;

/**
 * Lists a project's test files with this suffix in its tsconfigs: out of the
 * app's build, and in tsconfig.spec.json. An app tsconfig that should list
 * them but doesn't exist is named in a warning, so the operator can finish
 * the job.
 */
export const listTestFiles = (
  project: workspaces.ProjectDefinition,
  suffix: TestFileSuffix,
): Rule => {
  const root = projectFolder(project);
  const build = project.targets.get('build');
  // The tsconfigs the app is built with: `ng new` points the build target's
  // `tsConfig` at tsconfig.app.json, and a configuration can name another.
  const buildTsConfig = build?.options?.['tsConfig'];
  const appTsconfigs = new Set([
    typeof buildTsConfig === 'string'
      ? buildTsConfig
      : `${root}tsconfig.app.json`,
    ...Object.values(build?.configurations ?? {})
      .map((configuration) => configuration?.['tsConfig'])
      .filter((path): path is string => typeof path === 'string'),
  ]);
  return chain([
    ...[...appTsconfigs].map((path) =>
      excludeTestFilesFromAppBuild(path, root, suffix),
    ),
    includeTestFilesInSpecTsconfig(specTsconfigPath(project), root, suffix),
  ]);
};

/**
 * A project's folder as a prefix of the paths in it: empty at the root.
 */
const projectFolder = (project: workspaces.ProjectDefinition) =>
  project.root ? `${project.root}/` : '';

/**
 * The tsconfig a project's specs compile with: the test target's `tsConfig`,
 * which carries over to the Lynx builder from any test builder (see
 * `lynxTestTarget`), or else tsconfig.spec.json, which `ng new` writes and
 * the unit-test builder reads when its target names none.
 */
export const specTsconfigPath = (project: workspaces.ProjectDefinition) => {
  const tsConfig = project.targets.get('test')?.options?.['tsConfig'];
  return typeof tsConfig === 'string'
    ? tsConfig
    : `${projectFolder(project)}tsconfig.spec.json`;
};

/**
 * The glob for a project's test files with this suffix as the tsconfig at
 * `tsconfigPath` lists it: from that tsconfig's folder, where TypeScript
 * resolves it (starting `../src/` for a project's
 * `config/tsconfig.prod.json`).
 */
const testFileGlobFor = (
  tsconfigPath: string,
  root: string,
  suffix: TestFileSuffix,
) =>
  posix.relative(
    posix.dirname(tsconfigPath),
    posix.join(root, testFileGlob(suffix)),
  );

/**
 * Keeps the test files out of the app's build. `ng new` excludes
 * `*.spec.ts`, and `ng add` `*.test.ts`. Left in, the Rsbuild plugin compiles
 * every test file into the app, and a test importing the testing library (a
 * devDependency the app bundle can't resolve) produces build errors.
 */
const excludeTestFilesFromAppBuild =
  (tsconfigPath: string, root: string, suffix: TestFileSuffix): Rule =>
  (tree: Tree, context: SchematicContext) => {
    const glob = testFileGlobFor(tsconfigPath, root, suffix);
    if (!tree.exists(tsconfigPath)) {
      context.logger.warn(
        `${tsconfigPath} doesn't exist, so it can't exclude "${glob}" from ` +
          'the app build. Add the glob to the `exclude` of the tsconfig that ' +
          'build uses.',
      );
      return;
    }
    // With no list anywhere, TypeScript's default leaves the tests in.
    addGlob(tree, context, tsconfigPath, 'exclude', glob, []);
  };

/**
 * Lists the test files in tsconfig.spec.json, so editors type-check them with
 * the test types (vitest/globals) instead of treating them as files of no
 * project. `ng test` finds `*.spec.ts` and `*.test.ts` whatever it says. An
 * app made with `ng new --skip-tests` has no tsconfig.spec.json, and gets
 * none; add-testing says so (see its `warnWithoutSpecTsconfig`).
 */
const includeTestFilesInSpecTsconfig =
  (tsconfigPath: string, root: string, suffix: TestFileSuffix): Rule =>
  (tree: Tree, context: SchematicContext) => {
    if (!tree.exists(tsconfigPath)) {
      return;
    }
    // Nothing included is TypeScript's default, `**/*`, which has the tests.
    addGlob(
      tree,
      context,
      tsconfigPath,
      'include',
      testFileGlobFor(tsconfigPath, root, suffix),
      undefined,
    );
    keepTestsInSpecTsconfig(tree, tsconfigPath, root);
  };

/**
 * Gives a spec tsconfig that inherits its `exclude` (one extending the app's
 * tsconfig, say) a list of its own without the test globs, which the app's
 * list has to keep the tests out of the build: inherited, they'd keep them out
 * of the specs' project too. A spec tsconfig's own list is left as it is.
 */
const keepTestsInSpecTsconfig = (
  tree: Tree,
  tsconfigPath: string,
  root: string,
) => {
  const { found } = effectiveList(tree, tsconfigPath, ['exclude']);
  if (!found || found.from === tsconfigPath) return;
  const testGlobs = (['test', 'spec'] as const).map((suffix) =>
    testFileGlobFor(tsconfigPath, root, suffix),
  );
  const inherited = relativeTo(tsconfigPath, found.from, found.entries);
  const kept = inherited.filter((entry) => !testGlobs.includes(entry));
  if (kept.length === inherited.length) return;
  new JSONFile(tree, tsconfigPath).modify(['exclude'], kept);
};

/**
 * Adds `glob` to a tsconfig's `include` or `exclude` list, unless the list it
 * has (its own, or the one it inherits) has it already. A local list replaces
 * an inherited one, so the written list starts with the inherited entries,
 * rewritten to mean the same files from this tsconfig's directory. When no
 * config sets a list, `unset` is what to add the glob to, or `undefined` to
 * leave the tsconfig as it is.
 */
const addGlob = (
  tree: Tree,
  context: SchematicContext,
  tsconfigPath: string,
  key: 'include' | 'exclude',
  glob: string,
  unset: string[] | undefined,
) => {
  const effective = effectiveList(tree, tsconfigPath, [key]);
  const { found } = effective;
  const list = found
    ? relativeTo(tsconfigPath, found.from, found.entries)
    : unset;
  if (!list || list.includes(glob)) return;
  new JSONFile(tree, tsconfigPath).modify([key], [...list, glob]);
  warnUnreadBases(context, tsconfigPath, [key], effective, glob);
};

/**
 * `include` or `exclude` entries a base at `from` lists, rewritten to mean the
 * same files in the tsconfig at `to`: TypeScript resolves them from the
 * directory of the config that lists them. An absolute path, and one starting
 * with `${configDir}` (the directory of the config being compiled), are the
 * same from anywhere.
 */
const relativeTo = (to: string, from: string, entries: string[]) => {
  const fromDirectory = posix.dirname(from);
  const toDirectory = posix.dirname(to);
  if (fromDirectory === toDirectory) return entries;
  return entries.map((entry) =>
    posix.isAbsolute(entry) || entry.startsWith('${configDir}')
      ? entry
      : posix.relative(toDirectory, posix.join(fromDirectory, entry)),
  );
};
