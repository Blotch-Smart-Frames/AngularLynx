import {
  type BuilderContext,
  type BuilderOutput,
  createBuilder,
  type Target,
  targetFromTargetString,
} from '@angular-devkit/architect';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { asAngularBuildTargets, importAngularBuild } from '../angular-build';
import {
  hasProjectConfig,
  importRspeedy,
  loadConfigAs,
  modeFromOptimization,
  type RspeedyConfig,
  type RspeedyModule,
} from '../rspeedy';
import type { UnitTestBuilderOptions } from './schema';

/**
 * The rsbuild plugin's tools for `ng test`'s background realm.
 */
const importUnitTestTools = () =>
  import('@blotch/rsbuild-plugin-angular-lynx/unit-test');

type UnitTestTools = Awaited<ReturnType<typeof importUnitTestTools>>;

/** What the realm's build adds to Angular's test build: see unit-test.ts in the rsbuild plugin. */
export type BackgroundRealmBuild = ReturnType<
  UnitTestTools['createBackgroundRealmBuild']
>;

/** The part of @angular/build this builder uses (its public API). */
export type AngularBuildModule = {
  readonly executeUnitTestBuilder: (
    options: UnitTestBuilderOptions,
    context: BuilderContext,
    extensions?: { codePlugins?: BackgroundRealmBuild['plugin'][] },
  ) => AsyncIterable<BuilderOutput>;
};

/**
 * The part of rspeedy `ng test` uses, to find the app's entry in
 * lynx.config.ts: `loadConfig`, and `mergeRspeedyConfig` (Rsbuild's
 * `mergeRsbuildConfig`, which merges an environment's config into the
 * top-level one), both `@public` in its API report.
 */
export type RspeedyConfigModule = Pick<RspeedyModule, 'loadConfig'> & {
  readonly mergeRspeedyConfig: (...configs: RspeedyConfig[]) => RspeedyConfig;
};

export type UnitTestBuilderDeps = {
  readonly importAngularBuild: (
    projectRoot: string,
  ) => Promise<AngularBuildModule>;
  readonly hasTestingLibrary: (projectRoot: string) => boolean;
  readonly createBackgroundRealmBuild: (options: {
    projectRoot: string;
    sourceRoot: string;
    outputPath: string;
    fileReplacements: { replace: string; with: string }[];
    polyfills: string[];
    appEntries: string[];
  }) => Promise<BackgroundRealmBuild>;
  /** Loaded only when the project has an rspeedy config. */
  readonly importRspeedy: () => Promise<RspeedyConfigModule>;
  /** The V8 version Node runs on (`process.versions.v8`). */
  readonly v8Version: string;
};

/**
 * Whether the project has @blotch/angular-lynx-testing-library. Its package.json
 * isn't in its `exports` in every version, and Node then refuses to resolve
 * it, but only when the package is there.
 */
export const hasTestingLibrary = (projectRoot: string): boolean => {
  try {
    createRequire(path.join(projectRoot, 'package.json')).resolve(
      '@blotch/angular-lynx-testing-library/package.json',
    );
    return true;
  } catch (error) {
    return (
      (error as { code?: string }).code === 'ERR_PACKAGE_PATH_NOT_EXPORTED'
    );
  }
};

/**
 * The realm's build, with the esbuild Angular's build runs: @angular/build's
 * own, which the project installs.
 */
export const createBackgroundRealmBuild: UnitTestBuilderDeps['createBackgroundRealmBuild'] =
  async (options) => {
    const angularBuild = createRequire(
      path.join(options.projectRoot, 'package.json'),
    ).resolve('@angular/build/package.json');
    const esbuild = createRequire(angularBuild)('esbuild');
    return (await importUnitTestTools()).createBackgroundRealmBuild({
      esbuild,
      ...options,
    });
  };

const defaultDeps: UnitTestBuilderDeps = {
  importAngularBuild: (projectRoot) =>
    importAngularBuild<AngularBuildModule>(projectRoot),
  hasTestingLibrary,
  createBackgroundRealmBuild,
  importRspeedy: () =>
    importRspeedy() as unknown as Promise<RspeedyConfigModule>,
  v8Version: process.versions.v8,
};

/**
 * The environment variable that names the background realm's manifest to the
 * testing library (BACKGROUND_REALM_VARIABLE in the rsbuild plugin's
 * unit-test.ts and the testing library's background-realm.ts).
 */
const BACKGROUND_REALM_VARIABLE = 'ANGULAR_LYNX_BACKGROUND_REALM';

/**
 * Whether Node's compile cache (`NODE_COMPILE_CACHE`, `module.enableCompileCache()`)
 * breaks the tests on this V8. V8 13.6, Node 24's (24.24.0 has it still),
 * reads a class's private names from freed memory when it compiles one of its
 * methods lazily from code the cache restored. So on a warm cache, specs that
 * build the runtime's elements, whose class has many private members, failed
 * at random: `TypeError: Receiver must be class #<a different member each
 * run>`, or the Vitest worker crashed with SIGSEGV. The first run, which only
 * writes the cache, passed. V8 14 (Node 26) doesn't.
 */
const compileCacheBreaksTests = (v8Version: string): boolean =>
  Number.parseInt(v8Version, 10) < 14;

/**
 * The options as Angular CLI hands them to Angular's own builders. For a
 * builder outside `@angular/build`, it sets every array option the user left
 * out to `[]` (and nested ones too, e.g. `coverageWatermarks.lines`), which
 * Angular's unit-test builder reads as set: `reporters: []` runs Vitest with
 * no reporter, so `ng test` printed nothing. An empty list never means more
 * than an absent one here, so empty lists are dropped.
 */
const withoutEmptyLists = <T>(value: T): T => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => !(Array.isArray(item) && item.length === 0))
      .map(([key, item]) => [key, withoutEmptyLists(item)]),
  ) as T;
};

/**
 * The polyfills the test target names for itself (the `polyfills` option,
 * new in Angular 22.3), which the tests load in place of the build target's.
 * `undefined` when it names none, and the build target's apply.
 *
 * An empty list in `options` doesn't say which: Angular CLI fills one in
 * when the option is left out (see `withoutEmptyLists`). angular.json does.
 * An empty list written there means the tests load none of the app's
 * polyfills, which is what Angular asks a zoneless project to write, to keep
 * Zone.js out of its tests.
 */
const testTargetPolyfills = async (
  options: UnitTestBuilderOptions,
  context: BuilderContext,
  target: Target,
): Promise<readonly string[] | undefined> => {
  if (options.polyfills?.length) {
    return options.polyfills;
  }
  const configured = (await context.getTargetOptions(target))['polyfills'];
  return Array.isArray(configured) ? [] : undefined;
};

/**
 * `ng test`: Angular's unit-test builder (`@angular/build:unit-test`), so the
 * options, test discovery (`*.spec.ts` and `*.test.ts`), TestBed, watch mode
 * and coverage are the ones Angular developers know, and the tests compile
 * ahead of time like the app. Two modules load first: one defines the
 * compile-time flags the AngularLynx runtime reads, and, when the project has
 * @blotch/angular-lynx-testing-library, its setup prepares the Lynx
 * environment its `render()` needs.
 *
 * With the testing library, the build also compiles the modules the app's
 * background thread loads into a script of their own, which the library runs
 * with only that thread's globals, and the specs' bundles give their
 * background functions the IDs that script registers them under. So a call
 * to one runs where it would on a device, and a module that thread can't load
 * fails the call, as it would there (issue #1276).
 *
 * Tests render through Angular's DOM renderer under TestBed and through the
 * Lynx renderer under the testing library's `render()`. Either way the test
 * compile checks templates strictly, as the Angular Language Service does:
 * a component that uses Lynx elements imports LYNX_ELEMENTS (as generated
 * ones do). The app build is laxer, which Angular's test build has no hook
 * for: it accepts Lynx's elements and the attributes LYNX_ELEMENTS declares
 * in a component that doesn't import it, and reports Angular's other
 * unknown-element and unknown-property errors at the `elementChecks` build
 * option's level.
 */
export const runUnitTest = async function* (
  options: UnitTestBuilderOptions,
  context: BuilderContext,
  deps: UnitTestBuilderDeps = defaultDeps,
): AsyncIterable<BuilderOutput> {
  const target = context.target;
  if (!target?.project) {
    yield { success: false, error: 'The builder needs a project target.' };
    return;
  }
  const metadata = await context.getProjectMetadata(target.project);
  const projectRoot = path.join(
    context.workspaceRoot,
    (metadata['root'] as string | undefined) ?? '',
  );
  let angularBuild: AngularBuildModule;
  try {
    angularBuild = await deps.importAngularBuild(projectRoot);
  } catch (error) {
    yield {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
    return;
  }
  // The Lynx setup goes in as polyfills rather than `setupFiles` because
  // Angular compiles setup files with the tests, and TypeScript rejects one
  // outside the tsconfig's folder when the tsconfig sets an `outDir`, as
  // `ng new`'s tsconfig.spec.json does: a package in the workspace's
  // node_modules is outside a project in `projects/`. Polyfills are bundled
  // as modules, and run first.
  const testingLibrary = deps.hasTestingLibrary(projectRoot);
  const lynxPolyfills = [
    '@blotch/angular-lynx-build/unit-test/lynx-globals',
    ...(testingLibrary ? ['@blotch/angular-lynx-testing-library/setup'] : []),
  ];
  const realm = testingLibrary
    ? await backgroundRealm(
        deps,
        context,
        target.project,
        metadata,
        projectRoot,
        options.buildTarget,
      )
    : undefined;
  if (realm) {
    // Vitest's workers inherit it, and the library's setup reads it.
    process.env[BACKGROUND_REALM_VARIABLE] = realm.manifest;
  }
  if (compileCacheBreaksTests(deps.v8Version)) {
    // Vitest's workers start without the cache. This process has read it
    // already, and runs none of the specs.
    process.env['NODE_DISABLE_COMPILE_CACHE'] = '1';
  }
  // Angular takes the test target's own polyfills in place of the build
  // target's, which would leave the Lynx setup out with them: every test
  // would then fail on a missing `__DEV__`. So the setup follows whichever
  // list Angular reads.
  const ownPolyfills = await testTargetPolyfills(options, context, target);
  yield* angularBuild.executeUnitTestBuilder(
    {
      ...withoutEmptyLists(options),
      ...(ownPolyfills && { polyfills: [...ownPolyfills, ...lynxPolyfills] }),
    },
    asAngularBuildTargets(context, lynxPolyfills, ownPolyfills),
    realm && { codePlugins: [realm.plugin] },
  );
};

/**
 * The background realm's build for the project, or undefined when it can't be
 * made: then background functions run alongside the specs, as they did
 * before it.
 */
const backgroundRealm = async (
  deps: UnitTestBuilderDeps,
  context: BuilderContext,
  project: string,
  metadata: Record<string, unknown>,
  projectRoot: string,
  buildTarget: string | undefined,
): Promise<BackgroundRealmBuild | undefined> => {
  try {
    // The build target's options, as Angular's unit-test builder picks it
    // (its development configuration by default) and builds the specs with.
    const buildOptions = await context.getTargetOptions(
      targetFromTargetString(buildTarget ?? '::development', project, 'build'),
    );
    const replacements = Array.isArray(buildOptions['fileReplacements'])
      ? (buildOptions['fileReplacements'] as {
          replace: string;
          with: string;
        }[])
      : [];
    return await deps.createBackgroundRealmBuild({
      projectRoot,
      sourceRoot: path.join(
        context.workspaceRoot,
        (metadata['sourceRoot'] as string | undefined) ??
          path.join((metadata['root'] as string | undefined) ?? '', 'src'),
      ),
      outputPath: path.join(
        projectRoot,
        'node_modules',
        '.cache',
        'angular-lynx',
        'background-realm',
        project,
      ),
      // Paths in angular.json are relative to the workspace.
      fileReplacements: replacements.map((each) => ({
        replace: path.join(context.workspaceRoot, each.replace),
        with: path.join(context.workspaceRoot, each.with),
      })),
      polyfills: backgroundPolyfills(
        buildOptions['polyfills'],
        metadata,
        context.workspaceRoot,
      ),
      // The app's build marks its entry in the background entry, so the
      // realm does too: see createBackgroundRealmBuild (issue #1521).
      appEntries: await appEntries(deps, context, projectRoot, buildOptions),
    });
  } catch (error) {
    context.logger.warn(
      "ng test couldn't set up the background thread's realm, so background " +
        'functions run alongside the specs: ' +
        (error instanceof Error ? error.message : String(error)),
    );
    return undefined;
  }
};

/**
 * The app's entry files by absolute path, as the app's build has them in its
 * native bundle (the `lynx` environment): the entry lynx.config.ts sets
 * (`source.entry`, which the environment's own `source.entry` merges into),
 * or angular.json's `browser`, which the application builder makes the entry
 * when lynx.config.ts sets none (`createRspeedy` in rspeedy.ts). Reading only
 * `browser` marked the wrong file for a project whose lynx.config.ts names
 * another (issue #1582): a background call in the specs then waited for good
 * on an entry that awaits its bootstrap, while the app worked.
 *
 * A config that doesn't load leaves `browser`, with a warning, rather than
 * losing the realm: the specs still run, and the build reports the config's
 * error itself.
 */
const appEntries = async (
  deps: UnitTestBuilderDeps,
  context: BuilderContext,
  projectRoot: string,
  buildOptions: Record<string, unknown>,
): Promise<string[]> => {
  const browser =
    typeof buildOptions['browser'] === 'string'
      ? path.join(context.workspaceRoot, buildOptions['browser'])
      : undefined;
  const fallback = browser === undefined ? [] : [browser];
  // Relative to the project root, as the application builder reads it.
  const config =
    typeof buildOptions['config'] === 'string'
      ? buildOptions['config']
      : undefined;
  if (!hasProjectConfig(projectRoot, config)) {
    return fallback;
  }
  let rspeedy: RspeedyConfigModule;
  let content: RspeedyConfig;
  // A config can pick its entry by NODE_ENV: at its top level, or as the
  // `env` rspeedy passes a function config, `production` when it's unset.
  // The app's build sets it to the build target's mode before loading the
  // config (createRspeedy), so the config loads here under that mode too.
  // Only while it loads: Vitest sets NODE_ENV to `test` when it's unset,
  // which the specs would otherwise lose. An empty one counts as unset, as
  // there.
  const nodeEnv = process.env['NODE_ENV'];
  if (!nodeEnv) {
    process.env['NODE_ENV'] = modeFromOptimization(
      buildOptions['optimization'],
    );
  }
  try {
    rspeedy = await deps.importRspeedy();
    // As the app's build loads it (`ng test` builds the app, as
    // `ng build` does), not with Angular CLI's `test` command.
    ({ content } = await loadConfigAs(
      rspeedy,
      { cwd: projectRoot, configPath: config },
      'build',
    ));
  } catch (error) {
    context.logger.warn(
      "ng test couldn't load the project's rspeedy config, so the background " +
        "thread's realm takes angular.json's browser as the app's entry: " +
        (error instanceof Error ? error.message : String(error)),
    );
    return fallback;
  } finally {
    if (nodeEnv === undefined) {
      delete process.env['NODE_ENV'];
    } else {
      process.env['NODE_ENV'] = nodeEnv;
    }
  }
  const entry = (content['source'] as { entry?: unknown } | undefined)?.entry;
  const lynx = (
    content['environments'] as
      | Record<string, { source?: { entry?: unknown } } | undefined>
      | undefined
  )?.['lynx'];
  // Merged as Rsbuild merges an environment's config into the top-level
  // one, after rspeedy turns its own entry shapes into Rsbuild's: by entry
  // name, so an environment adds entries, or replaces one of the same name.
  // With neither an entry nor `browser`, rspeedy builds its default entry.
  const merged = rspeedy.mergeRspeedyConfig(
    {
      source: {
        entry: asRsbuildEntry(entry ?? browser ?? RSPEEDY_DEFAULT_ENTRY),
      },
    },
    { source: { entry: lynx?.source?.entry } },
  );
  return entryFiles(
    (merged['source'] as { entry?: unknown } | undefined)?.entry,
    projectRoot,
  );
};

/** Rspeedy's entry when its config sets none (`DEFAULT_ENTRY` in @lynx-js/rspeedy). */
const RSPEEDY_DEFAULT_ENTRY = './src/index.js';

/**
 * Rspeedy's `source.entry` in Rsbuild's shape, as rspeedy hands it to Rsbuild
 * (`toRsbuildEntry` in @lynx-js/rspeedy), which decides how an environment's
 * entry merges into it: a path or a list of them is the entry named `main`,
 * kept as it is, so an environment's `main` adds its paths to a list and
 * replaces a path. A named entry's paths become its `import`, and a named
 * entry without one imports rspeedy's default entry.
 */
const asRsbuildEntry = (entry: unknown): unknown => {
  if (typeof entry === 'string' || Array.isArray(entry)) {
    return { main: entry };
  }
  // Never null: an entry the config leaves out is browser's.
  return Object.fromEntries(
    Object.entries(entry as object).map(([name, value]) => [
      name,
      typeof value === 'string' || Array.isArray(value)
        ? { import: value }
        : (value as { import?: unknown }).import === undefined
          ? { ...(value as object), import: RSPEEDY_DEFAULT_ENTRY }
          : value,
    ]),
  );
};

/**
 * The files an Rsbuild entry (or rspeedy's, which is a path or a list of
 * them) names, by absolute path. As the plugin marks them (applyEntry in its
 * entry.ts): only paths, relative to the project root, as packages such as
 * polyfills aren't the app's.
 */
const entryFiles = (entry: unknown, projectRoot: string): string[] => {
  const values =
    typeof entry === 'object' && entry !== null && !Array.isArray(entry)
      ? Object.values(entry)
      : [entry];
  return values
    .flatMap((value) =>
      typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as { import?: unknown }).import
        : value,
    )
    .filter(
      (file): file is string =>
        typeof file === 'string' &&
        (file.startsWith('.') || path.isAbsolute(file)),
    )
    .map((file) => path.resolve(projectRoot, file));
};

/**
 * The app's polyfills the background script loads, in its order: the app's
 * build puts `@angular/localize/init` first when the project sets a source
 * locale and its polyfills don't load it themselves, then the build target's
 * polyfills (the plugin's `angular-config.ts`). A file is by absolute path,
 * as angular.json's are relative to the workspace; a package keeps its name.
 */
const backgroundPolyfills = (
  configured: unknown,
  metadata: Record<string, unknown>,
  workspaceRoot: string,
): string[] => {
  const polyfills = [configured]
    .flat()
    .filter((each): each is string => typeof each === 'string');
  const sourceLocale = (
    metadata['i18n'] as { sourceLocale?: unknown } | undefined
  )?.sourceLocale;
  return [
    ...(sourceLocale !== undefined &&
    !polyfills.some((each) => each.startsWith('@angular/localize'))
      ? ['@angular/localize/init']
      : []),
    ...polyfills,
  ].map((each) => {
    const file = path.join(workspaceRoot, each);
    return fs.existsSync(file) ? file : each;
  });
};

export default createBuilder<UnitTestBuilderOptions>((options, context) =>
  runUnitTest(options, context),
);
