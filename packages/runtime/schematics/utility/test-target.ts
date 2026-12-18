import type { JsonValue, workspaces } from '@angular-devkit/core';
import type { Rule, SchematicContext } from '@angular-devkit/schematics';
import { updateWorkspace } from '@schematics/angular/utility/workspace';

/**
 * AngularLynx's unit-test builder, which `ng test` runs.
 */
export const LYNX_UNIT_TEST_BUILDER = '@blotch/angular-lynx-build:unit-test';

/**
 * The builders whose options are the Lynx builder's: it's Angular's
 * unit-test builder set up for Lynx, and its schema.json copies Angular's (a
 * test in @blotch/angular-lynx-build keeps the two in step).
 */
const SAME_OPTIONS_BUILDERS = new Set([
  '@angular/build:unit-test',
  LYNX_UNIT_TEST_BUILDER,
]);

type Options = Record<string, JsonValue | undefined>;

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
 * The rest don't carry over. Karma's `main` (a test.ts that calls
 * `initTestEnvironment()`, which the builder does itself, and a second call
 * throws), `karmaConfig`, `browsers` (Karma launchers; Lynx's tests run in
 * Node) and `reporters` (Karma's names, which Vitest doesn't know) are
 * Karma's own, and `polyfills` are Zone.js and the patch for Jasmine's
 * `zone.js/testing`: left out, the tests load the build target's, which the
 * app runs with. Its build options (`assets`, `styles`, `fileReplacements`,
 * ...) aren't the unit-test builder's: it builds the specs with the build
 * target's.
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
 * A test target pointed at the Lynx unit-test builder, and the options of the
 * one it replaces that the Lynx builder can't take, which it leaves out.
 */
export type LynxTestTarget = {
  readonly builder: string;
  readonly options?: Options;
  readonly configurations?: Record<string, Options>;
  readonly defaultConfiguration?: string;
  /** The names of the options left out, each once, in the order found. */
  readonly dropped: readonly string[];
};

/**
 * The test target `test` becomes on the Lynx unit-test builder. Angular's
 * unit-test builder's options, and the Lynx builder's own, carry over as they
 * are. Another builder's carry over where the Lynx builder has them
 * (`CARRIED_OPTIONS`), and the rest are dropped, as they'd fail the builder's
 * option validation or mean something else there. Every configuration stays,
 * if empty, so `ng test -c <name>` still finds it.
 */
export const lynxTestTarget = (
  test: workspaces.TargetDefinition | undefined,
): LynxTestTarget => {
  if (!test) {
    return { builder: LYNX_UNIT_TEST_BUILDER, dropped: [] };
  }
  const same = SAME_OPTIONS_BUILDERS.has(test.builder);
  const dropped = new Set<string>();
  const carry = (options: Options | undefined): Options | undefined => {
    if (same || !options) {
      return options;
    }
    const carried: Options = {};
    for (const [name, value] of Object.entries(options)) {
      const option = CARRIED_OPTIONS[name];
      if (value === undefined) {
        continue;
      }
      if (option?.valid(value)) {
        carried[option.as] = value;
      } else {
        dropped.add(name);
      }
    }
    return carried;
  };
  const options = carry(test.options);
  const configurations =
    test.configurations &&
    Object.fromEntries(
      Object.entries(test.configurations).map(([name, configuration]) => [
        name,
        carry(configuration) ?? {},
      ]),
    );
  return {
    builder: LYNX_UNIT_TEST_BUILDER,
    ...(options && Object.keys(options).length > 0 && { options }),
    ...(configurations && { configurations }),
    ...(test.defaultConfiguration && {
      defaultConfiguration: test.defaultConfiguration,
    }),
    dropped: [...dropped],
  };
};

/**
 * Points the project's `test` target at the Lynx unit-test builder, keeping
 * what of its options and configurations that builder takes (see
 * `lynxTestTarget`), and names the options it left out, so a setting the app
 * relied on (a coverage reporter, a Karma launcher) isn't lost unnoticed.
 */
export const useLynxTestBuilder = (projectName: string): Rule =>
  updateWorkspace((workspace) => {
    const project = workspace.projects.get(projectName)!;
    const test = project.targets.get('test');
    if (test?.builder === LYNX_UNIT_TEST_BUILDER) {
      return;
    }
    const { dropped, ...target } = lynxTestTarget(test);
    if (test) {
      project.targets.delete('test');
    }
    project.targets.add({ name: 'test', ...target });
    return (_tree, context: SchematicContext) => {
      if (test && dropped.length > 0) {
        context.logger.warn(
          `The test target's ${dropped.join(', ')} (options of ` +
            `${test.builder}) don't apply to the AngularLynx unit-test ` +
            'builder, so they were left out. The tests build with the build ' +
            "target's polyfills, styles and assets, and run in Node with " +
            "Vitest. Set what's still needed with the builder's own options " +
            '(`ng test --help`).',
        );
      }
    };
  });
