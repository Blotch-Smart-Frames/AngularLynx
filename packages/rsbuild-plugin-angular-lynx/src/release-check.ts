/**
 * Stops a build whose AngularLynx packages come from different releases
 * (issue #1529), as `@angular/build` stops one whose `@angular/core` it
 * doesn't support (its `assertCompatibleAngularVersion`).
 *
 * The builders, this plugin and the testing library peer on
 * `@blotch/angular-lynx` at exactly their own version, as Angular's packages
 * peer on `@angular/core`. npm refuses an install that breaks that, but Yarn,
 * and pnpm without `strict-peer-dependencies`, only warn and install anyway.
 * The build then writes imports of the runtime's own exports
 * (cross-thread-transform.ts, worklet-transform.ts,
 * list-recycle-component.ts…) against a runtime from another release, and the
 * app fails as the bundle loads, with an error that doesn't name the cause.
 * Checking here fails the build instead, with a message that says what to
 * install.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The runtime, which every build checks. */
export const RUNTIME_PACKAGE = '@blotch/angular-lynx';

/**
 * This package's package.json: one folder up from this module, which is in
 * `src` when tests run it and in `dist` (which the library build keeps flat,
 * as css.ts and entry.ts rely on too) when an app does.
 */
const OWN_PACKAGE_JSON = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../package.json',
);

/**
 * The `version` field of the package.json at `file`, if it has one.
 */
const versionIn = (file: string): string | undefined => {
  const { version } = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    version?: unknown;
  };
  return typeof version === 'string' ? version : undefined;
};

/**
 * The release this plugin, and so the builders that depend on it at exactly
 * its version, belongs to.
 */
export const ownRelease = (): string =>
  (JSON.parse(fs.readFileSync(OWN_PACKAGE_JSON, 'utf8')) as { version: string })
    .version;

/**
 * The version of `name` the app at `root` resolves, or undefined when it has
 * none.
 *
 * Node resolves `<name>/package.json` only when the package's `exports` lists
 * it, which the testing library's leaves out. For such a package, this looks
 * in the folders Node would search for it instead.
 */
export const installedVersion = (
  root: string,
  name: string,
): string | undefined => {
  const require = createRequire(path.join(root, 'package.json'));
  let file: string | undefined;
  try {
    file = require.resolve(`${name}/package.json`);
  } catch {
    // Null only for Node's built-in modules, which no package name is.
    file = require.resolve
      .paths(name)!
      .map((folder) => path.join(folder, name, 'package.json'))
      .find((candidate) => fs.existsSync(candidate));
  }
  return file === undefined ? undefined : versionIn(file);
};

/**
 * Throws when the app at `root` has one of `packages` from a release other
 * than this plugin's.
 *
 * A package the app doesn't have passes: a missing runtime fails the build
 * anyway, at the first import of it, with an error that names it.
 *
 * @param root - The app's directory, which its packages resolve from.
 * @param packages - The packages that must be this release: the runtime, and
 *   for `ng test` the testing library.
 */
export const assertSameRelease = (
  root: string,
  packages: readonly string[] = [RUNTIME_PACKAGE],
): void => {
  const release = ownRelease();
  const mismatched = packages.flatMap((name) => {
    const version = installedVersion(root, name);
    return version === undefined || version === release
      ? []
      : [`  ${name} ${version}`];
  });
  if (mismatched.length === 0) {
    return;
  }
  throw new Error(
    [
      `AngularLynx's build tools are release ${release}, but the app has:`,
      ...mismatched,
      `The runtime, the build tools and the testing library must come from the same release, as @angular/core and @angular/build must. Your package manager installed them anyway, as Yarn and pnpm do when they only warn about a peer dependency.`,
      `Run \`ng update ${RUNTIME_PACKAGE}\`, which updates them together, or install each at ${release}.`,
    ].join('\n'),
  );
};
