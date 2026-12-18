import fs from 'node:fs';
import { access, constants } from 'node:fs/promises';
import path from 'node:path';
import type { workspaces } from '@angular-devkit/core';
import type { TargetDefinition } from '@angular-devkit/core/src/workspace/definitions';
import { type IntlApi, parseIntlOption } from '../../intl/apis.js';
import {
  type NormalizedCachedOptions,
  normalizeCacheOptions,
} from './normalize-cache.js';

/**
 * Normalizes angular.json's `sourceMap` field which accepts two shapes:
 *
 *   - Boolean (`true` / `false`) — applies the same setting to scripts, styles,
 *     hidden, and vendor sourcemaps.
 *   - Object (`{ scripts, styles, hidden, vendor }`) — fine-grained control
 *     used by production builds that want script maps but not vendor or
 *     stylesheet maps for bundle-size reasons.
 *
 * Downstream consumers (the JavaScriptTransformer, the rspack devtool option,
 * and the diagnostic reporters) all expect the object shape, so we expand the
 * boolean into the equivalent uniform-object form here.
 */
export const normalizeSourceMaps = (sourceMap: any): any => {
  const scripts = typeof sourceMap === 'object' ? sourceMap.scripts : sourceMap;
  const styles = typeof sourceMap === 'object' ? sourceMap.styles : sourceMap;
  const hidden = (typeof sourceMap === 'object' && sourceMap.hidden) || false;
  const vendor = (typeof sourceMap === 'object' && sourceMap.vendor) || false;

  return {
    vendor,
    hidden,
    scripts,
    styles,
  };
};

/**
 * Normalizes angular.json's `optimization` field which accepts three shapes:
 *
 *   - `undefined` / `true` — enable everything (the default for production).
 *   - `false` — disable everything (typical for dev builds).
 *   - Object — granular control over scripts/styles/fonts subsections, where
 *     each subsection can itself be a boolean or a config object.
 *
 * The double-nested shape is messy: `{ styles: true }` means "minify styles
 * with the default config" while `{ styles: { minify: false, inlineCritical: true } }`
 * means "use these exact style settings". This function flattens both forms
 * into a single canonical `{ scripts, styles, fonts }` object that all
 * downstream code can rely on without re-doing the shape check.
 *
 * Note: `inlineCritical` is included in the default style config even though
 * Lynx doesn't have a concept of "above-the-fold critical CSS" — leaving it
 * mirrored from Angular's default keeps the option surface compatible with
 * Angular's own builder so users can copy/paste angular.json snippets.
 */
export const normalizeOptimization = (
  optimization: boolean | Record<string, any> | undefined = true,
): any => {
  if (typeof optimization === 'object') {
    const styleOptimization = !!optimization.styles;

    return {
      scripts: !!optimization.scripts,
      styles:
        typeof optimization.styles === 'object'
          ? optimization.styles
          : {
              minify: styleOptimization,
              removeSpecialComments: styleOptimization,
              inlineCritical: styleOptimization,
            },
      fonts:
        typeof optimization.fonts === 'object'
          ? optimization.fonts
          : {
              inline: !!optimization.fonts,
            },
    };
  }

  return {
    scripts: optimization,
    styles: {
      minify: optimization,
      inlineCritical: optimization,
      removeSpecialComments: optimization,
    },
    fonts: {
      inline: optimization,
    },
  };
};

export type NormalizedI18nOptions = {
  sourceLocale: string;
  hasDefinedSourceLocale: boolean;
  /** The keys of `i18n.locales`: the locales the app is translated into. */
  locales: string[];
};

/**
 * The values of angular.json's `outputHashing` build option: which emitted
 * file names get a content hash.
 *
 * Copied from the `OutputHashing` enum that Angular's builder schemas
 * generate, as a string union because angular.json holds plain strings.
 * Keep it in step with them when Angular adds a value.
 *
 * It used to be imported from `@angular-devkit/build-angular`, which made
 * that package a peer dependency of this plugin. That package is Angular's
 * legacy webpack-based builder: apps from a current `ng new` don't have it,
 * and npm installs missing peer dependencies, so every AngularLynx app got it
 * and its webpack toolchain (about 300 packages) for this one type.
 *
 * @see `OutputHashing` in `@angular/build/src/builders/application/schema.d.ts`
 * @see `OutputHashing` in `@angular-devkit/build-angular/src/builders/browser/schema.d.ts`
 */
export type OutputHashing = 'all' | 'bundles' | 'media' | 'none';

/**
 * One entry of angular.json's `budgets` build option: a size limit on part
 * of the build output, which `ng build` reports as a warning or an error
 * when the output crosses it. See budgets.ts for what each `type` measures
 * in a Lynx build.
 *
 * Copied from the `Budget` type (and its `Type` enum, as a string union) that
 * Angular's application builder schema generates, for the same reason as
 * {@link OutputHashing}: importing it would make an Angular builder package a
 * dependency of this plugin for one type. Keep it in step with Angular's
 * schema when Angular adds a field or a budget type.
 *
 * @see `Budget` in `@angular/build/src/builders/application/schema.d.ts`
 */
export type Budget = {
  readonly type:
    | 'all'
    | 'allScript'
    | 'any'
    | 'anyComponentStyle'
    | 'anyScript'
    | 'bundle'
    | 'initial';
  /** The bundle a `bundle` budget measures: an entry name. */
  readonly name?: string;
  /** The size that the relative thresholds below are relative to. */
  readonly baseline?: string;
  readonly maximumWarning?: string;
  readonly maximumError?: string;
  readonly minimumWarning?: string;
  readonly minimumError?: string;
  /** A threshold in both directions from `baseline`. */
  readonly warning?: string;
  /** A threshold in both directions from `baseline`. */
  readonly error?: string;
};

export type NormalizedOptions = {
  tsconfig: string;
  aot: boolean;
  optimizationOptions: {
    scripts: boolean;
    styles: any;
    fonts: any;
  };
  sourcemapOptions: {
    vendor: any;
    hidden: any;
    scripts: any;
    styles: any;
  };
  fileReplacements: Record<string, string> | undefined;
  polyfills?: string[];
  index: string | undefined;
  browser: string;
  advancedOptimizations: boolean;
  outputPath: string | undefined;
  workspaceRoot: string;
  outputNames: {
    bundles: string;
    media: string;
  };
  cacheOptions: NormalizedCachedOptions;
  inlineStyleLanguage: string | undefined;
  outputHashing: OutputHashing;
  styles: string[];
  i18n: NormalizedI18nOptions;
  i18nMissingTranslation: 'error' | 'warning' | 'ignore';
  budgets: readonly Budget[];
  /** The `Intl` APIs the build adds to the Lynx bundle (intl/apply-intl.ts). */
  intl: IntlApi[];
};
type Replacement = {
  with: string;
  replace: string;
};

export const readTarget = (
  project: workspaces.ProjectDefinition,
  target = 'build',
): TargetDefinition | undefined => {
  return project.targets.get(target);
};
/**
 * Resolves angular.json's `index` option to an absolute path the way
 * `@angular/build`'s application builder does. Projects from recent `ng new`
 * omit it and rely on the builder's default of `<sourceRoot>/index.html`, so
 * assuming a string here crashed on every freshly generated app. It may also be
 * an `{ input, output }` object, or a boolean to build without an index page.
 */
export const resolveIndexPath = (
  index: unknown,
  project: workspaces.ProjectDefinition,
  workspaceRoot: string,
): string | undefined => {
  if (typeof index === 'boolean') {
    return undefined;
  }
  if (typeof index === 'string') {
    return path.join(workspaceRoot, index);
  }
  if (index && typeof index === 'object') {
    return path.join(workspaceRoot, (index as { input: string }).input);
  }
  // Same as @angular/build's getProjectRootPaths(): `sourceRoot` is relative
  // to the workspace and defaults to `<root>/src`.
  const sourceRoot = project.sourceRoot ?? path.join(project.root ?? '', 'src');
  return path.join(workspaceRoot, sourceRoot, 'index.html');
};

/**
 * Resolves angular.json's `outputPath`, which may be a string or a
 * `{ base, browser, ... }` object. Recent `ng new` omits it; returning
 * `undefined` then keeps rspeedy's own `dist` directory (see
 * `applyAngularConfig`) rather than crashing on `path.join(root, undefined)`.
 * Resolved, not joined, as `@angular/build` does: an absolute path such as
 * `--output-path /tmp/out` stays where it points instead of landing under the
 * workspace.
 */
export const resolveOutputPath = (
  outputPath: unknown,
  workspaceRoot: string,
): string | undefined => {
  if (typeof outputPath === 'string') {
    return checkedOutputPath(
      path.resolve(workspaceRoot, outputPath),
      workspaceRoot,
    );
  }
  if (outputPath && typeof outputPath === 'object') {
    return checkedOutputPath(
      path.resolve(workspaceRoot, (outputPath as { base: string }).base),
      workspaceRoot,
    );
  }
  return undefined;
};

/**
 * Every build empties its output folder, so one that is the workspace or holds
 * it, such as `.`, `..` or the home folder, would delete the project. Angular
 * refuses the workspace itself; this also refuses the folders around it.
 * Compared both as written and as real paths: a symlink to a folder that holds
 * the workspace is refused, and so is a folder that holds a workspace reached
 * through a symlink.
 */
const checkedOutputPath = (output: string, workspaceRoot: string): string => {
  const workspace = path.resolve(workspaceRoot);
  if (
    holds(output, workspace) ||
    holds(realPath(output), realPath(workspace))
  ) {
    throw new Error(
      `outputPath "${output}" is the workspace or a folder that holds it. The build empties its output folder, so point outputPath at a folder of its own, e.g. "dist/app".`,
    );
  }
  return output;
};

/**
 * Whether `inner` is `outer` or inside it.
 */
const holds = (outer: string, inner: string): boolean => {
  const fromOuter = path.relative(outer, inner);
  return (
    fromOuter !== '..' &&
    !fromOuter.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(fromOuter)
  );
};

/**
 * The path with its symlinks resolved. An output folder the build hasn't made
 * yet is resolved through the nearest folder above it that exists.
 */
const realPath = (target: string): string => {
  if (fs.existsSync(target)) return fs.realpathSync.native(target);
  const parent = path.dirname(target);
  return parent === target
    ? target
    : path.join(realPath(parent), path.basename(target));
};

/**
 * Reads the build target's options from angular.json, merged the way Angular
 * CLI merges them: the selected configuration's keys (by default the
 * target's `defaultConfiguration`) over the base options, leaving the keys it
 * doesn't mention at their base values.
 *
 * Only for plain rspeedy runs. Under `ng build` / `ng serve`, Angular CLI has
 * already merged them, `-c` and command-line overrides included, and the
 * builders pass them in (see angular-cli-context.ts).
 */
export const readBuildTargetOptions = (
  project: workspaces.ProjectDefinition,
  configurationName?: string,
): Record<string, unknown> => {
  const target = readTarget(project);
  if (!target) {
    throw new Error("couldn't find target");
  }
  const resolvedConfigurationName =
    configurationName ?? target.defaultConfiguration;
  const buildOptions = target.options;
  if (!buildOptions) {
    throw new Error(
      `No build options found for the "${configurationName ?? 'build'}" target in angular.json. ` +
        'Make sure the target has an "options" section with at least "browser" and "tsConfig" defined.',
    );
  }
  return {
    ...buildOptions,
    ...(resolvedConfigurationName
      ? target.configurations?.[resolvedConfigurationName]
      : undefined),
  };
};

export const readBuildOptions = async (
  project: workspaces.ProjectDefinition,
  basePath: string,
  configurationName?: string,
): Promise<NormalizedOptions> =>
  normalizeBuildOptions(
    readBuildTargetOptions(project, configurationName),
    project,
    basePath,
  );

/**
 * Turns a build target's options into the shape the compile pipeline uses:
 * absolute paths, and the expanded forms of Angular's shorthand options.
 */
export const normalizeBuildOptions = async (
  buildOptions: Readonly<Record<string, unknown>>,
  project: workspaces.ProjectDefinition,
  basePath: string,
): Promise<NormalizedOptions> => {
  const workspaceRoot = basePath;
  // angular.json `aot` option — defaults to true (AOT). When false, Angular
  // skips template compilation and emits JIT-compatible metadata instead.
  const aot = (buildOptions.aot as boolean | undefined) ?? true;
  const tsconfig = path.join(workspaceRoot, buildOptions.tsConfig as string);
  const optimizationOptions = normalizeOptimization(
    buildOptions.optimization as Record<string, any>,
  );
  const sourcemapOptions = normalizeSourceMaps(buildOptions.sourceMap ?? false);
  const browser = path.join(workspaceRoot, buildOptions.browser as string);
  const index = resolveIndexPath(buildOptions.index, project, workspaceRoot);
  // Angular's `polyfills` option accepts either a string or string[] in angular.json.
  // Normalize to array so downstream code can always use spread/push.
  let polyfills = buildOptions.polyfills as string | string[] | undefined;
  polyfills =
    polyfills === undefined || Array.isArray(polyfills)
      ? polyfills
      : [polyfills];
  let fileReplacements: Record<string, string> | undefined;
  const buildOptionsFileReplacements =
    buildOptions.fileReplacements as Replacement[];
  if (buildOptionsFileReplacements) {
    for (const replacement of buildOptionsFileReplacements) {
      const fileReplaceWith = path.join(workspaceRoot, replacement.with);

      try {
        await access(fileReplaceWith, constants.F_OK);
      } catch {
        throw new Error(
          `The ${fileReplaceWith} path in file replacements does not exist.`,
        );
      }

      fileReplacements ??= {};
      fileReplacements[path.join(workspaceRoot, replacement.replace)] =
        fileReplaceWith;
    }
  }
  const outputHashing = buildOptions.outputHashing as OutputHashing;
  const media = 'media';
  // outputHashing controls cache-busting hashes in emitted asset filenames.
  // Angular's option vocabulary:
  //   'none'    — no hashes (deterministic filenames, good for dev)
  //   'all'     — hashes on both bundles and media (the production default)
  //   'bundles' — hashes only on JS/CSS bundles, raw filenames for assets
  //   'media'   — hashes only on assets, raw filenames for bundles
  // Lynx delivers .lynx bundles via a URL/path that the host app embeds, so
  // bundle hashes matter for cache invalidation but media hashes mostly affect
  // images and fonts loaded at runtime.
  const outputNames = {
    bundles:
      outputHashing === 'all' || outputHashing === 'bundles'
        ? '[name]-[hash]'
        : '[name]',
    media:
      media +
      (outputHashing === 'all' || outputHashing === 'media'
        ? '/[name]-[hash]'
        : '/[name]'),
  };
  // advancedOptimizations gates Angular's pure-annotation-aware tree-shaking
  // in @angular/build's JavaScriptTransformer. It's only safe with AOT because
  // JIT keeps decorator metadata as runtime-reachable expressions; aggressive
  // pure-call removal would strip them and break component instantiation.
  // It's also gated on `optimizationOptions.scripts` — there's no point
  // running advanced JS transforms when the user explicitly disabled script
  // optimization (typically because they're debugging).
  const advancedOptimizations = !!aot && optimizationOptions.scripts;
  const cacheOptions = normalizeCacheOptions(
    buildOptions.projectMetadata,
    workspaceRoot,
  );
  const inlineStyleLanguage = buildOptions.inlineStyleLanguage as
    | string
    | undefined;
  const styles = ((buildOptions.styles as string[]) ?? []).map((stylePath) =>
    path.join(workspaceRoot, stylePath),
  );

  const outputPath = resolveOutputPath(buildOptions.outputPath, workspaceRoot);
  const i18n = normalizeI18nOptions(project.extensions['i18n']);
  const i18nMissingTranslation =
    (buildOptions.i18nMissingTranslation as
      | 'error'
      | 'warning'
      | 'ignore'
      | undefined) ?? 'warning';

  const normalizedOptions: NormalizedOptions = {
    aot,
    optimizationOptions,
    advancedOptimizations,
    index,
    browser,
    fileReplacements,
    sourcemapOptions,
    tsconfig,
    polyfills: polyfills ?? [],
    outputPath,
    workspaceRoot,
    outputNames,
    cacheOptions,
    inlineStyleLanguage,
    outputHashing,
    styles,
    i18n,
    i18nMissingTranslation,
    budgets: (buildOptions.budgets as Budget[] | undefined) ?? [],
    intl: parseIntlOption(buildOptions.intl, 'angular.json'),
  };
  return normalizedOptions;
};

/**
 * Normalizes the `i18n` section from angular.json's project definition.
 * Angular supports `sourceLocale` as either a string ('en-US') or an object
 * ({ code: 'en-US' }). We extract the locale code either way.
 */
export const normalizeI18nOptions = (raw: unknown): NormalizedI18nOptions => {
  if (!raw || typeof raw !== 'object') {
    return {
      sourceLocale: 'en-US',
      hasDefinedSourceLocale: false,
      locales: [],
    };
  }
  const i18nConfig = raw as Record<string, unknown>;
  let sourceLocale = 'en-US';
  let hasDefinedSourceLocale = false;

  if (typeof i18nConfig.sourceLocale === 'string') {
    sourceLocale = i18nConfig.sourceLocale;
    hasDefinedSourceLocale = true;
  } else if (
    i18nConfig.sourceLocale &&
    typeof i18nConfig.sourceLocale === 'object' &&
    typeof (i18nConfig.sourceLocale as Record<string, unknown>).code ===
      'string'
  ) {
    sourceLocale = (i18nConfig.sourceLocale as Record<string, unknown>)
      .code as string;
    hasDefinedSourceLocale = true;
  }

  // Each value is a translation file (or files) for the extractor; only the
  // locales matter here.
  const locales =
    i18nConfig.locales && typeof i18nConfig.locales === 'object'
      ? Object.keys(i18nConfig.locales)
      : [];

  return { sourceLocale, hasDefinedSourceLocale, locales };
};
