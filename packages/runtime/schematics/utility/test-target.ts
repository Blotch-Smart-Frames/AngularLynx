import type { JsonValue, workspaces } from '@angular-devkit/core';
import {
  type Rule,
  type SchematicContext,
  type Tree,
  chain,
  noop,
} from '@angular-devkit/schematics';
import {
  addDependency,
  DependencyType,
  ExistingBehavior,
  InstallBehavior,
} from '@schematics/angular/utility/dependency';
import { JSONFile } from '@schematics/angular/utility/json-file';
import { updateWorkspace } from '@schematics/angular/utility/workspace';
import { isDeepStrictEqual } from 'node:util';

import { VERSIONS } from '../ng-add/versions';
import { specTsconfigPath } from './test-files';

/**
 * AngularLynx's unit-test builder, which `ng test` runs.
 */
export const LYNX_UNIT_TEST_BUILDER = '@blotch/angular-lynx-build:unit-test';

/**
 * The builders whose options are the Lynx builder's: it's Angular's
 * unit-test builder set up for Lynx, and its schema.json copies Angular's (a
 * test in @blotch/angular-lynx-build keeps the two in step).
 */
const UNIT_TEST_BUILDERS = new Set([
  '@angular/build:unit-test',
  LYNX_UNIT_TEST_BUILDER,
]);

/**
 * The unit-test builder's options that name Karma's settings when its
 * `runner` is `karma`: the runner, its config file, its launchers and its
 * reporters. Under Vitest they'd name things Vitest doesn't have.
 */
const KARMA_RUNNER_OPTIONS = [
  'runner',
  'runnerConfig',
  'browsers',
  'reporters',
];

type Options = Record<string, JsonValue | undefined>;

type TestTarget = {
  builder: string;
  options?: Options;
  configurations?: Record<string, Options>;
  defaultConfiguration?: string;
};

const isString = (value: unknown) => typeof value === 'string';
const isBoolean = (value: unknown) => typeof value === 'boolean';
const isStringList = (value: unknown) =>
  Array.isArray(value) && value.every(isString);

/**
 * Options another test builder (Karma, from older `ng new` versions, and its
 * web-test-runner and Jest siblings) shares with the Lynx builder, under the
 * Lynx builder's name for them, with the type that builder accepts. They mean
 * the same there: the tsconfig the specs compile with, the specs to run
 * (globs from the source root, a folder meaning the tests in it), watch mode,
 * the build's progress, and coverage, which Angular's own Karma-to-Vitest
 * migration renames the same way.
 *
 * The rest don't carry over, but for `BUILD_OPTIONS`. Karma's `main` (a
 * test.ts that calls `initTestEnvironment()`, which the builder does itself,
 * and a second call throws), `karmaConfig`, `browsers` (Karma launchers;
 * Lynx's tests run in Node) and `reporters` (Karma's names, which Vitest
 * doesn't know) are Karma's own, and `polyfills` are Zone.js and the patch
 * for Jasmine's `zone.js/testing`: left out, the tests load the build
 * target's, which the app runs with. `aot` and `sourceMap` don't apply: the
 * tests always compile ahead of time, and Vitest always maps them.
 */
const CARRIED_OPTIONS: Record<
  string,
  { readonly as: string; readonly valid: (value: unknown) => boolean }
> = {
  tsConfig: { as: 'tsConfig', valid: isString },
  include: { as: 'include', valid: isStringList },
  exclude: { as: 'exclude', valid: isStringList },
  watch: { as: 'watch', valid: isBoolean },
  progress: { as: 'progress', valid: isBoolean },
  codeCoverage: { as: 'coverage', valid: isBoolean },
  codeCoverageExclude: { as: 'coverageExclude', valid: isStringList },
};

/**
 * Karma's build options that the Lynx build takes too (see
 * @blotch/angular-lynx-build's builders/application/schema.json), and that
 * the unit-test builder passes from the build target to the tests' build.
 * They move to a configuration of the build target, as Angular's
 * Karma-to-Vitest migration moves them, so a `fileReplacements` that swaps in
 * a test environment still does. Karma's others (`define`, `loader`,
 * `stylePreprocessorOptions`, ...) are options the Lynx build doesn't have.
 */
const BUILD_OPTIONS = new Set([
  'styles',
  'assets',
  'scripts',
  'inlineStyleLanguage',
  'fileReplacements',
]);

/**
 * What happens to a test target with a Karma runner (`runner: "karma"` on
 * the unit-test builder): `keep` it, as `ng add` does, since TestBed specs
 * run under Karma on Lynx too, or move it to `vitest`, as add-testing does,
 * since the testing library runs only under Vitest.
 */
export type KarmaRunner = 'keep' | 'vitest';

/**
 * A test target pointed at the Lynx unit-test builder, what of the one it
 * replaces it left out or set aside for the build target, and what its tests
 * now need.
 */
export type LynxTestTarget = {
  readonly target: TestTarget;
  /** Whether the target is new, or changed. */
  readonly changed: boolean;
  /** The names of the options left out, each once, in the order found. */
  readonly dropped: readonly string[];
  /**
   * Build options to move to the build target: the target's own (under
   * `''`) and each configuration's, by its name.
   */
  readonly buildOptions: ReadonlyMap<string, Options>;
  /** Whether the specs ran with Karma's Jasmine, and now run with Vitest. */
  readonly fromKarma: boolean;
  /**
   * Whether the tests ran with something other than Vitest, so Vitest's
   * packages may be missing.
   */
  readonly toVitest: boolean;
  /** Whether coverage is on in the options or any configuration. */
  readonly coverage: boolean;
};

/**
 * The test target `test` becomes on the Lynx unit-test builder. Angular's
 * unit-test builder's options, and the Lynx builder's own, carry over as they
 * are, but for Karma's runner options when `karmaRunner` is `vitest`. Another
 * builder's carry over where the Lynx builder has them (`CARRIED_OPTIONS`),
 * its build options are set aside for the build target (`BUILD_OPTIONS`),
 * and the rest are dropped, as they'd fail the builder's option validation or
 * mean something else there. Every configuration stays, if empty, so
 * `ng test -c <name>` still finds it.
 */
export const lynxTestTarget = (
  test: workspaces.TargetDefinition | undefined,
  karmaRunner: KarmaRunner,
): LynxTestTarget => {
  if (!test) {
    return {
      target: { builder: LYNX_UNIT_TEST_BUILDER },
      changed: true,
      dropped: [],
      buildOptions: new Map(),
      fromKarma: false,
      toVitest: false,
      coverage: false,
    };
  }
  const unitTest = UNIT_TEST_BUILDERS.has(test.builder);
  const dropped = new Set<string>();
  const buildOptions = new Map<string, Options>();
  let movedRunner = false;

  /**
   * A configuration's runner is its own, or else the target's options'.
   */
  const runsKarma = (options: Options) =>
    (options['runner'] ?? test.options?.['runner']) === 'karma';

  const fromUnitTest = (options: Options): Options => {
    if (karmaRunner === 'keep' || !runsKarma(options)) {
      return options;
    }
    movedRunner = true;
    const kept = { ...options };
    for (const option of KARMA_RUNNER_OPTIONS.filter((each) => each in kept)) {
      delete kept[option];
      dropped.add(option);
    }
    return kept;
  };

  const fromOtherBuilder = (level: string, options: Options): Options => {
    const carried: Options = {};
    const moved: Options = {};
    for (const [option, value] of Object.entries(options)) {
      const carriedAs = CARRIED_OPTIONS[option];
      if (value === undefined) {
        continue;
      }
      if (carriedAs?.valid(value)) {
        carried[carriedAs.as] = value;
      } else if (BUILD_OPTIONS.has(option)) {
        // An empty list means no more than an absent one.
        if (!Array.isArray(value) || value.length > 0) {
          moved[option] = value;
        }
      } else {
        dropped.add(option);
      }
    }
    if (Object.keys(moved).length > 0) {
      buildOptions.set(level, moved);
    }
    return carried;
  };

  const carry = (level: string, options: Options | undefined) =>
    options &&
    (unitTest ? fromUnitTest(options) : fromOtherBuilder(level, options));

  const options = carry('', test.options);
  const configurations =
    test.configurations &&
    Object.fromEntries(
      Object.entries(test.configurations).map(([name, configuration]) => [
        name,
        carry(name, configuration) ?? {},
      ]),
    );
  return {
    target: {
      builder: LYNX_UNIT_TEST_BUILDER,
      ...(options && Object.keys(options).length > 0 && { options }),
      ...(configurations && { configurations }),
      ...(test.defaultConfiguration && {
        defaultConfiguration: test.defaultConfiguration,
      }),
    },
    changed: test.builder !== LYNX_UNIT_TEST_BUILDER || movedRunner,
    dropped: [...dropped],
    buildOptions,
    fromKarma: /:(karma|web-test-runner)$/.test(test.builder) || movedRunner,
    toVitest: !unitTest || movedRunner,
    coverage: [options, ...Object.values(configurations ?? {})].some(
      (level) => level?.['coverage'] === true,
    ),
  };
};

/**
 * Puts the build options set aside from the test target into build
 * configurations, `testing` for the target's own and `testing-<name>` for a
 * configuration's, leaving out values the build target's options already
 * have, as Angular's Karma-to-Vitest migration does. The test target's
 * `buildTarget` then names them after the configuration the unit-test builder
 * builds with by default, `development`, when the build target has one.
 * Returns the configurations it added and the options it moved.
 */
const moveBuildOptions = (
  projectName: string,
  build: workspaces.TargetDefinition | undefined,
  test: TestTarget,
  buildOptions: ReadonlyMap<string, Options>,
): { configurations: string[]; options: string[] } => {
  const added = new Map<string, string>();
  const moved = new Set<string>();
  if (build) {
    const configurations = (build.configurations ??= {});
    for (const [level, options] of buildOptions) {
      const differing = Object.fromEntries(
        Object.entries(options).filter(
          ([option, value]) =>
            !isDeepStrictEqual(value, build.options?.[option]),
        ),
      );
      if (Object.keys(differing).length === 0) {
        continue;
      }
      const wanted = level ? `testing-${level}` : 'testing';
      let name = wanted;
      for (let counter = 1; name in configurations; counter += 1) {
        name = `${wanted}-${counter}`;
      }
      configurations[name] = differing;
      added.set(level, name);
      for (const option of Object.keys(differing)) {
        moved.add(option);
      }
    }
  }
  const development =
    build?.configurations && 'development' in build.configurations
      ? ['development']
      : [];
  const buildTarget = (...names: (string | undefined)[]) =>
    `${projectName}:build:${[...development, ...names].filter(Boolean).join(',')}`;
  const own = added.get('');
  if (own) {
    test.options = { ...test.options, buildTarget: buildTarget(own) };
  }
  for (const [level, name] of added) {
    const configuration = level ? test.configurations?.[level] : undefined;
    if (configuration) {
      configuration['buildTarget'] = buildTarget(own, name);
    }
  }
  return { configurations: [...added.values()], options: [...moved] };
};

/**
 * Swaps `jasmine` for `vitest/globals` in a tsconfig's `types`, as Angular's
 * Karma-to-Vitest migration does: the specs now run with Vitest's globals.
 */
const useVitestTypes =
  (tsconfigPath: string): Rule =>
  (tree: Tree) => {
    if (!tree.exists(tsconfigPath)) {
      return;
    }
    const tsconfig = new JSONFile(tree, tsconfigPath);
    const types = tsconfig.get(['compilerOptions', 'types']);
    if (!Array.isArray(types) || !types.includes('jasmine')) {
      return;
    }
    tsconfig.modify(
      ['compilerOptions', 'types'],
      [
        ...new Set(
          types.map((type) => (type === 'jasmine' ? 'vitest/globals' : type)),
        ),
      ],
    );
  };

/**
 * What Vitest's runner checks for before it runs a test
 * (`validateDependencies` in Angular's unit-test builder): `vitest`, a DOM
 * (`jsdom`, or the `happy-dom` the app has), and, with coverage on, a coverage
 * provider. A project that tested with something else may have none. Each is
 * added only when missing, as Angular's Karma-to-Vitest migration adds them.
 */
const addVitestDependencies =
  (coverage: boolean): Rule =>
  (tree: Tree) => {
    const pkg = tree.exists('/package.json')
      ? new JSONFile(tree, '/package.json')
      : undefined;
    const has = (name: string) =>
      ['dependencies', 'devDependencies'].some(
        (field) => pkg?.get([field, name]) !== undefined,
      );
    const add = (name: string, version: string) =>
      addDependency(name, version, {
        type: DependencyType.Dev,
        install: InstallBehavior.Auto,
        existing: ExistingBehavior.Skip,
      });
    const needsProvider =
      coverage &&
      !has('@vitest/coverage-v8') &&
      !has('@vitest/coverage-istanbul');
    return chain([
      add('vitest', VERSIONS.vitest),
      has('happy-dom') ? noop() : add('jsdom', VERSIONS.jsdom),
      needsProvider
        ? add('@vitest/coverage-v8', VERSIONS.vitestCoverageV8)
        : noop(),
    ]);
  };

/**
 * Points the project's `test` target at the Lynx unit-test builder, keeping
 * what of its options and configurations that builder takes, moving its
 * build options to the build target (see `lynxTestTarget`), and, when its
 * tests ran with something other than Vitest, adding Vitest's packages and
 * types. It names the options it left out and moved, and says when the
 * specs' runner changed, so a setting the app relied on isn't lost
 * unnoticed.
 */
export const useLynxTestBuilder = (
  projectName: string,
  karmaRunner: KarmaRunner,
): Rule =>
  updateWorkspace((workspace) => {
    const project = workspace.projects.get(projectName)!;
    const test = project.targets.get('test');
    const result = lynxTestTarget(test, karmaRunner);
    if (!result.changed) {
      return;
    }
    // Read before the target changes; the `tsConfig` it names carries over.
    const specTsconfig = specTsconfigPath(project);
    // A copy to change: the workspace's values are proxies that record each
    // change, which structuredClone can't copy.
    const target = JSON.parse(JSON.stringify(result.target)) as TestTarget;
    const moved = moveBuildOptions(
      projectName,
      project.targets.get('build'),
      target,
      result.buildOptions,
    );
    if (test) {
      project.targets.delete('test');
    }
    project.targets.add({ name: 'test', ...target });
    return chain([
      result.fromKarma ? useVitestTypes(specTsconfig) : noop(),
      result.toVitest ? addVitestDependencies(result.coverage) : noop(),
      (_tree: Tree, context: SchematicContext) => {
        if (result.dropped.length > 0) {
          context.logger.warn(
            `The test target's ${result.dropped.join(', ')} (options of ` +
              `${test?.builder}) don't apply to the AngularLynx unit-test ` +
              'builder, so they were left out.' +
              (result.dropped.includes('polyfills')
                ? " The tests load the build target's polyfills."
                : ''),
          );
        }
        if (moved.configurations.length > 0) {
          context.logger.warn(
            `The test target's ${moved.options.join(', ')} are build ` +
              "options, so they moved to the build target's " +
              `${moved.configurations.join(', ')} configurations, which the ` +
              "test target's `buildTarget` names.",
          );
        }
        if (result.fromKarma) {
          context.logger.warn(
            'The specs now run with Vitest. ' +
              '`ng g @schematics/angular:refactor-jasmine-vitest` converts ' +
              "Jasmine's APIs.",
          );
        }
      },
    ]);
  });
