import {
  type Rule,
  type SchematicContext,
  type Tree,
  chain,
  noop,
  SchematicsException,
} from '@angular-devkit/schematics';
import type { JsonObject, workspaces } from '@angular-devkit/core';
import {
  addDependency,
  DependencyType,
  ExistingBehavior,
  InstallBehavior,
} from '@schematics/angular/utility/dependency';
import { JSONFile } from '@schematics/angular/utility/json-file';
import {
  getWorkspace,
  updateWorkspace,
} from '@schematics/angular/utility/workspace';

import type { Schema } from './schema';
import { VERSIONS, ownVersionRange } from '../ng-add/versions';
import {
  COLLECTION,
  COMPONENT_SCHEMATIC,
  DEFAULT_TEST_FILE_SUFFIX,
  type TestFileSuffix,
  listTestFiles,
  specTsconfigPath,
  testFileGlob,
} from '../utility/test-files';
import { addTsconfigTypes } from '../utility/tsconfig-types';

export default (options: Schema): Rule =>
  async (tree: Tree) => {
    const workspace = await getWorkspace(tree);
    const projectName =
      options.project ??
      (workspace.extensions['defaultProject'] as string | undefined) ??
      [...workspace.projects.keys()][0];

    if (!projectName) {
      throw new SchematicsException(
        'No project found. Run this schematic inside an Angular workspace.',
      );
    }

    const project = workspace.projects.get(projectName);
    if (!project) {
      throw new SchematicsException(
        `Project "${projectName}" not found in angular.json.`,
      );
    }

    // Given, the suffix is recorded as the component schematic's default;
    // not given, the one recorded there already (by an earlier run, or by
    // hand) decides which test files the tsconfigs list.
    const suffix =
      options.testFileSuffix ??
      recordedTestFileSuffix(
        workspace.extensions['schematics'],
        project.extensions['schematics'],
      ) ??
      DEFAULT_TEST_FILE_SUFFIX;

    const specTsconfig = specTsconfigPath(project);
    return chain([
      warnWithoutSpecTsconfig(specTsconfig, suffix),
      warnIfTestTargetLeavesOut(project, suffix),
      useLynxTestBuilder(projectName),
      listTestFiles(project, suffix),
      options.testFileSuffix
        ? recordTestFileSuffix(projectName, options.testFileSuffix)
        : noop(),
      updatePackageScripts(),
      addTestingDependencies(),
      // The unit-test builder loads the setup itself, so no file of the app
      // names the library. Listed in the specs' `types`, the setup's types
      // load, which type jest-dom's matchers (`toBeInTheDocument()`) in
      // specs, and the dependency is visible to tools that look for its use.
      addTsconfigTypes(specTsconfig, TESTING_LIBRARY_SETUP),
    ]);
  };

const TESTING_LIBRARY_SETUP = '@blotch/angular-lynx-testing-library/setup';

const LYNX_UNIT_TEST_BUILDER = '@blotch/angular-lynx-build:unit-test';

/**
 * Names what an app without tsconfig.spec.json (one made with
 * `ng new --skip-tests`) must add by hand: the rules that list the test files
 * and the setup's types there leave a missing file alone.
 */
const warnWithoutSpecTsconfig =
  (tsconfigPath: string, suffix: TestFileSuffix): Rule =>
  (tree: Tree, context: SchematicContext) => {
    if (tree.exists(tsconfigPath)) {
      return;
    }
    context.logger.warn(
      `${tsconfigPath} doesn't exist, so no tsconfig lists the tests for ` +
        'editors. `ng test` still runs them. In the tsconfig your editor ' +
        `checks tests with, add "${testFileGlob(suffix)}" to \`include\` and ` +
        `"${TESTING_LIBRARY_SETUP}" to \`compilerOptions.types\`.`,
    );
  };

/**
 * Names a Lynx test target's `include` that finds no test with this suffix.
 * The builder's default finds `*.spec.ts` and `*.test.ts`, but a target's own
 * list replaces it, and add-testing keeps a Lynx target as it is. An entry
 * finds the tests when it names the suffix, or names neither suffix (a folder,
 * or a glob of every TypeScript file), which the builder reads as every test
 * file it matches.
 */
const warnIfTestTargetLeavesOut =
  (project: workspaces.ProjectDefinition, suffix: TestFileSuffix): Rule =>
  (_tree: Tree, context: SchematicContext) => {
    const test = project.targets.get('test');
    if (test?.builder !== LYNX_UNIT_TEST_BUILDER) {
      return;
    }
    const finds = (entry: unknown) =>
      typeof entry === 'string' &&
      (entry.includes(`.${suffix}.`) || !/\.(test|spec)\./.test(entry));
    for (const options of [
      test.options,
      ...Object.values(test.configurations ?? {}),
    ]) {
      const include = options?.['include'];
      if (!Array.isArray(include) || include.some(finds)) {
        continue;
      }
      context.logger.warn(
        `The test target's include (${include.join(', ')}) names no ` +
          `"*.${suffix}.ts" files, so \`ng test\` won't run the tests ` +
          `\`ng generate component\` now writes. Add "**/*.${suffix}.ts" to it.`,
      );
    }
  };

/**
 * The `testFileSuffix` default angular.json's `schematics` sets for the
 * component schematic, as Angular CLI's `getSchematicDefaults` merges them:
 * the workspace's, then the project's over them, and in each the flat
 * `"@blotch/angular-lynx:component"`, then the nested
 * `"@blotch/angular-lynx": { "component": … }` over it.
 */
const recordedTestFileSuffix = (
  ...levels: unknown[]
): TestFileSuffix | undefined =>
  levels
    .flatMap(componentDefaults)
    .map((defaults) => defaults['testFileSuffix'])
    .filter(
      (suffix): suffix is TestFileSuffix =>
        suffix === 'test' || suffix === 'spec',
    )
    .at(-1);

/**
 * The component schematic's defaults in one `schematics` object, the flat
 * form first and the nested one after, in the order Angular CLI applies them.
 */
const componentDefaults = (schematics: unknown): JsonObject[] => {
  if (!isJsonObject(schematics)) {
    return [];
  }
  const collection = schematics[COLLECTION];
  return [
    schematics[COMPONENT_SCHEMATIC],
    isJsonObject(collection) ? collection['component'] : undefined,
  ].filter(isJsonObject);
};

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Records the suffix as the project's default for the component schematic,
 * where Angular CLI reads it for `ng generate component`. One setting then
 * decides both how components' tests are named and which files the tsconfigs
 * list, so the two can't disagree. A suffix the project's nested form sets
 * would win over the flat one, so it's changed there too.
 */
const recordTestFileSuffix = (
  projectName: string,
  suffix: TestFileSuffix,
): Rule =>
  updateWorkspace((workspace) => {
    const project = workspace.projects.get(projectName)!;
    const schematics = isJsonObject(project.extensions['schematics'])
      ? project.extensions['schematics']
      : {};
    const defaults = schematics[COMPONENT_SCHEMATIC];
    const collection = isJsonObject(schematics[COLLECTION])
      ? schematics[COLLECTION]
      : {};
    const nested = collection['component'];
    project.extensions['schematics'] = {
      ...schematics,
      [COMPONENT_SCHEMATIC]: {
        ...(isJsonObject(defaults) ? defaults : {}),
        testFileSuffix: suffix,
      },
      ...(isJsonObject(nested) && 'testFileSuffix' in nested
        ? {
            [COLLECTION]: {
              ...collection,
              component: { ...nested, testFileSuffix: suffix },
            },
          }
        : {}),
    };
  });

/**
 * Tests run with `ng test`, through the AngularLynx unit-test builder (which
 * `ng add` already sets up; this covers projects set up before it). It sets
 * up the testing library's Lynx environment itself when the package is
 * installed, so the project needs no Vitest config or setup file of its own.
 */
const useLynxTestBuilder = (projectName: string): Rule =>
  updateWorkspace((workspace) => {
    const project = workspace.projects.get(projectName)!;
    const test = project.targets.get('test');
    if (test?.builder === LYNX_UNIT_TEST_BUILDER) {
      return;
    }
    if (test) {
      project.targets.delete('test');
    }
    project.targets.add({
      name: 'test',
      builder: LYNX_UNIT_TEST_BUILDER,
    });
  });

const updatePackageScripts = (): Rule => {
  return (tree: Tree) => {
    // `ng test` watches by default when run in a terminal, so the separate
    // watch script this schematic used to add is gone with Vitest's.
    const pkg = new JSONFile(tree, '/package.json');
    pkg.modify(['scripts', 'test'], 'ng test');
    if (pkg.get(['scripts', 'test:watch']) === 'vitest') {
      pkg.remove(['scripts', 'test:watch']);
    }
  };
};

const addTestingDependencies = (): Rule => {
  return chain([
    // At this package's own release, like the builders `ng add` installs.
    addDependency('@blotch/angular-lynx-testing-library', ownVersionRange(), {
      type: DependencyType.Dev,
      install: InstallBehavior.Auto,
    }),
    // `ng new` already adds vitest and jsdom: keep the project's versions
    // rather than replacing them (the default), which silently downgraded
    // every new project. The testing library works with Vitest 4 and 5 and
    // jsdom 25 to 30. The E2E tests run `npm test` in a fresh `ng new`
    // project to keep it that way.
    addDependency('vitest', VERSIONS.vitest, {
      type: DependencyType.Dev,
      install: InstallBehavior.Auto,
      existing: ExistingBehavior.Skip,
    }),
    addDependency('jsdom', VERSIONS.jsdom, {
      type: DependencyType.Dev,
      install: InstallBehavior.Auto,
      existing: ExistingBehavior.Skip,
    }),
  ]);
};
