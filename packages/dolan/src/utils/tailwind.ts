import * as p from '@clack/prompts';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import pc from 'picocolors';
import { minVersion, subset, validRange } from 'semver';
import { detectPackageManager } from './packages.js';

/** The config files Tailwind 3 reads. Tailwind 4 needs none. */
export const TAILWIND_CONFIG_FILES = [
  'tailwind.config.ts',
  'tailwind.config.js',
  'tailwind.config.mjs',
  'tailwind.config.cjs',
];

/** The Tailwind config in the project's folder, if it has one. */
export const tailwindConfigFile = (cwd: string): string | undefined =>
  TAILWIND_CONFIG_FILES.find((file) => existsSync(join(cwd, file)));

/**
 * The version of `tailwindcss` that `require` finds, if any. Both majors'
 * package.json resolve: Tailwind 3 has no `exports` map, and Tailwind 4's
 * lists `./package.json`.
 */
const tailwindVersion = (require: NodeJS.Require): string | undefined => {
  try {
    return (require('tailwindcss/package.json') as { version: string }).version;
  } catch {
    return undefined;
  }
};

/**
 * The version of Tailwind CSS installed for the project, resolved from its
 * folder as the build resolves it. Reading the project's package.json missed
 * two setups that build fine: a workspace whose root installs `tailwindcss`
 * for every package, and a Tailwind 4 app that lists only
 * `@tailwindcss/postcss`, which depends on `tailwindcss` itself.
 *
 * npm hoists that dependency next to the plugin, where the app finds it.
 * pnpm's strict layout keeps it out of the app's reach, so this looks from
 * the plugin's own folder too. The build still finds it under pnpm: pnpm's
 * bin scripts, `ng` among them, put the packages pnpm hoists on `NODE_PATH`,
 * and Tailwind resolves the stylesheet's `@import 'tailwindcss'` against it.
 * Undefined when neither finds it.
 */
export const installedTailwindVersion = (cwd: string): string | undefined => {
  const require = createRequire(join(cwd, 'package.json'));
  const version = tailwindVersion(require);
  if (version !== undefined) return version;
  try {
    // The plugin's `exports` map doesn't list its package.json, so this
    // starts from its entry point.
    return tailwindVersion(
      createRequire(require.resolve('@tailwindcss/postcss')),
    );
  } catch {
    return undefined;
  }
};

/** A version's major, `4` for `4.3.3`. */
export const majorVersion = (version: string): number =>
  Number.parseInt(version, 10);

/**
 * The `tailwindcss` range the project's package.json lists, and the major it
 * asks for. Undefined when it lists none, or a range that doesn't name one
 * major (`*`, `latest`, `>=3 <5`, `workspace:*`), or no package.json it can
 * read: there's nothing to hold the installed version to.
 */
export const declaredTailwind = (
  cwd: string,
): { range: string; major: number } | undefined => {
  let manifest: Record<string, Record<string, string> | undefined>;
  try {
    manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf-8'));
  } catch {
    // No package.json, or one that isn't JSON, which `doctor` reports.
    return undefined;
  }
  const range =
    manifest['dependencies']?.['tailwindcss'] ??
    manifest['devDependencies']?.['tailwindcss'];
  const major = range === undefined ? undefined : singleMajor(range);
  return range === undefined || major === undefined
    ? undefined
    : { range, major };
};

/**
 * The one major every version in `range` has, if it has one: 4 for `^4.3.3`,
 * `>=4 <5`, `4.0.0 - 4.9.0` or `^4.0.0-beta.1`. Undefined for a range that
 * spans majors (`*`, `>=3`, `3.x || 4.x`) or isn't one (`latest`,
 * `workspace:*`).
 */
const singleMajor = (range: string): number | undefined => {
  if (validRange(range) === null) return undefined;
  // A valid range has a lowest version unless it matches none (`<0.0.0-0`),
  // and that one then holds no major either.
  const major = minVersion(range)?.major;
  if (major === undefined) return undefined;
  // Prereleases of the next major sort below it, so `-0` bounds both ends.
  return subset(range, `>=${major}.0.0-0 <${major + 1}.0.0-0`, {
    includePrerelease: true,
  })
    ? major
    : undefined;
};

/**
 * Why the project's Tailwind can't be trusted to pick its theme files, or
 * undefined when it can: package.json asks for one major and another
 * resolves, or none does. That's an install that's stale or incomplete, as
 * in a worktree that links only a workspace root's node_modules, whose
 * hoisted Tailwind is another major than the app's own. Picking the theme
 * files by it would swap a Tailwind 4 app's `tailwind.css` for the Tailwind 3
 * plugin, or the other way round.
 */
export const tailwindInstallMismatch = (cwd: string): string | undefined => {
  const declared = declaredTailwind(cwd);
  if (declared === undefined) return undefined;
  const version = installedTailwindVersion(cwd);
  if (version !== undefined && majorVersion(version) === declared.major) {
    return undefined;
  }
  const resolved =
    version === undefined
      ? `no ${pc.cyan('tailwindcss')} is installed`
      : `${pc.cyan(`tailwindcss ${version}`)} is the one installed for it`;
  return `${pc.cyan('package.json')} asks for ${pc.cyan(`tailwindcss ${declared.range}`)}, but ${resolved}, so dolan can't tell which theme files the app takes. Run ${pc.bold(`${detectPackageManager(cwd)} install`)}, then run dolan again.`;
};

/**
 * Stops a command that picks theme files by the installed Tailwind (see
 * themeFilesFor) before it changes anything, when that Tailwind isn't the
 * one package.json asks for (see tailwindInstallMismatch).
 */
export const exitOnTailwindMismatch = (cwd: string): void => {
  const mismatch = tailwindInstallMismatch(cwd);
  if (mismatch === undefined) return;
  p.log.error(mismatch);
  process.exit(1);
};

/**
 * Whether the project is set up for Tailwind 4, where the stylesheet imports
 * the theme's `tailwind.css` rather than `tailwind.config.ts` listing its
 * plugin: it has no Tailwind config, and Tailwind 4 installed, as
 * `ng add @blotch/angular-lynx` and `ng new --style=tailwind` set it up. A
 * config means a Tailwind 3 setup, even with Tailwind 4 installed, as
 * `doctor` warns.
 */
export const usesTailwind4 = (cwd: string): boolean => {
  if (tailwindConfigFile(cwd)) return false;
  const version = installedTailwindVersion(cwd);
  return version !== undefined && majorVersion(version) >= 4;
};

/**
 * The theme files a project takes: the colors, and what maps them to
 * Tailwind's utilities, `tailwind.css` for Tailwind 4 (imported in the
 * stylesheet) or `tailwind-plugin.ts` for Tailwind 3 (a config plugin).
 *
 * With `tests`, the plugin comes with its test, for the same reason as a
 * component's (see getComponentFiles): it covers the plugin in the app's
 * coverage report. `tailwind.css` has no code to cover. The theme folder's
 * other tests stay behind: they check the theme in packages/ui with Node,
 * against the components and Tailwind's own builds, which an app's `ng test`
 * can't do.
 */
export const themeFilesFor = (
  cwd: string,
  { tests = false }: { tests?: boolean } = {},
): string[] =>
  usesTailwind4(cwd)
    ? ['default.css', 'dark.css', 'tailwind.css']
    : [
        'default.css',
        'dark.css',
        'tailwind-plugin.ts',
        ...(tests ? ['tailwind-plugin.test.ts'] : []),
      ];
