import { createHash } from 'node:crypto';
import path from 'node:path';

import type { PublishablePackage } from './packages.ts';

/**
 * The logic behind `publish-tarballs.ts`, kept apart from the script so the
 * tests can run it against a made-up registry instead of npm.
 */

/** One package of the release and the tarball the release gate tested for it. */
export type PlannedTarball = {
  readonly pkg: PublishablePackage;
  /** The tarball's absolute path. */
  readonly tarball: string;
  /** The version the tarball holds, from its file name. */
  readonly version: string;
};

/**
 * Finds each package's tarball in `files` (the names in `tarballDir`), in
 * the order of `packages`. Throws before anything is published if a package
 * has none, or more than one.
 *
 * npm pack names a tarball after the package: @scope/name@1.2.3 becomes
 * scope-name-1.2.3.tgz, so the version is the rest of the name.
 */
export const planTarballs = (
  packages: readonly PublishablePackage[],
  tarballDir: string,
  files: readonly string[],
): PlannedTarball[] =>
  packages.map((pkg) => {
    const prefix = `${pkg.name.replace(/^@/, '').replace('/', '-')}-`;
    // A version starts with a digit, which keeps "angular-lynx-" from also
    // matching "angular-lynx-testing-library-".
    const matches = files.filter(
      (file) =>
        file.endsWith('.tgz') &&
        file.startsWith(prefix) &&
        /^\d/.test(file.slice(prefix.length)),
    );
    if (matches.length !== 1) {
      throw new Error(
        `Expected one tarball for ${pkg.name} in ${tarballDir}, found ${matches.length}: ${matches.join(', ')}`,
      );
    }
    const file = matches[0]!;
    return {
      pkg,
      tarball: path.resolve(tarballDir, file),
      version: file.slice(prefix.length, -'.tgz'.length),
    };
  });

/**
 * The integrity npm records for a tarball (`dist.integrity`): the sha512 of
 * its bytes, written `sha512-<base64>`. `npm publish <tarball>` uploads
 * the file as it is, so the published version's integrity equals this
 * exactly when it was published from the same file.
 */
export const tarballIntegrity = (bytes: Uint8Array) =>
  `sha512-${createHash('sha512').update(bytes).digest('base64')}`;

/**
 * The options among `npmArgs` (the ones the script passes to `npm publish`)
 * that choose which registry npm talks to: `--registry`, a scope's
 * `--@scope:registry`, and `--userconfig`, whose .npmrc can set either.
 * Both forms are kept, `--registry=<url>` and `--registry <url>`.
 *
 * The lookup has to ask the registry the publish writes to. Asking another
 * would skip the packages it has, and the release would finish without them
 * ever reaching the one it names.
 */
export const registryArgs = (npmArgs: readonly string[]): string[] => {
  const picked: string[] = [];
  for (let index = 0; index < npmArgs.length; index++) {
    const arg = npmArgs[index]!;
    const name = /^--([^=]+)/.exec(arg)?.[1];
    if (
      name === undefined ||
      !(
        name === 'registry' ||
        name.endsWith(':registry') ||
        name === 'userconfig'
      )
    ) {
      continue;
    }
    picked.push(arg);
    // The value is the next argument unless it was written with `=`.
    const next = npmArgs[index + 1];
    if (!arg.includes('=') && next !== undefined && !next.startsWith('-')) {
      picked.push(next);
      index++;
    }
  }
  return picked;
};

/** What `npm view <name>@<version> dist.integrity --json` gave back. */
export type NpmViewResult = {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

/**
 * Reads the integrity of a published version out of `npm view`'s answer, or
 * `undefined` when the registry doesn't have that version.
 *
 * Any other failure (a network error, an npm outage) throws, rather than
 * being taken to mean "not published": the rerun should stop and be tried
 * again, not guess.
 */
export const parsePublishedIntegrity = (
  spec: string,
  result: NpmViewResult,
): string | undefined => {
  if (result.status === 0) {
    const output = result.stdout.trim();
    // npm 11 answers a version it doesn't have with E404 (below), but an
    // older npm printed nothing and exited 0. Treating that as "not
    // published" is safe: npm publish still refuses a version that exists,
    // so the worst case is the failure a rerun met before this check.
    return output ? (JSON.parse(output) as string) : undefined;
  }
  // With --json, npm prints its error as JSON on stdout. E404 covers both a
  // version and a package the registry doesn't have.
  let code: unknown;
  try {
    code = (JSON.parse(result.stdout) as { error?: { code?: unknown } }).error
      ?.code;
  } catch {
    code = undefined;
  }
  if (code === 'E404') {
    return undefined;
  }
  throw new Error(
    `Couldn't ask npm whether ${spec} is published (npm view exited ${result.status}):\n${result.stderr.trim() || result.stdout.trim()}`,
  );
};

export type PublishDependencies = {
  /** The integrity of `name@version` on the registry, or `undefined` if it isn't there. */
  readonly publishedIntegrity: (
    name: string,
    version: string,
  ) => string | undefined;
  /** The tarball's bytes, to compare with what's on the registry. */
  readonly readTarball: (tarball: string) => Uint8Array;
  /** Publishes the tarball with `npm publish`. */
  readonly publish: (tarball: string) => void;
  readonly log: (message: string) => void;
};

/**
 * Publishes every tarball of `plan` that isn't on the registry yet, in plan
 * order, and skips the ones that are. A rerun of a release that stopped
 * part-way (a network error, an npm outage, a token that expired) then picks
 * up where it stopped, instead of failing on the first package that made it
 * out: npm refuses to publish over a version that exists.
 *
 * A version on the registry is skipped only if it was published from the
 * same tarball. One from a different build (a rerun of the whole workflow,
 * which packs the packages again) fails the release before anything more is
 * published, so a release never mixes builds. Every package is looked up
 * before any is published for the same reason.
 */
export const publishPlanned = (
  plan: readonly PlannedTarball[],
  { publishedIntegrity, readTarball, publish, log }: PublishDependencies,
) => {
  const looked = plan.map((entry) => ({
    ...entry,
    published: publishedIntegrity(entry.pkg.name, entry.version),
  }));

  const mismatched = looked.filter(
    ({ tarball, published }) =>
      published !== undefined &&
      published !== tarballIntegrity(readTarball(tarball)),
  );
  if (mismatched.length > 0) {
    throw new Error(
      `npm already has ${mismatched.map(({ pkg, version }) => `${pkg.name}@${version}`).join(', ')} from a different build than ${mismatched.length === 1 ? 'this tarball' : 'these tarballs'}, so publishing the rest would mix two builds in one release. Rerun only the failed jobs of the run that published ${mismatched.length === 1 ? 'it' : 'them'}, which reuses its tarballs, or finish the release by hand.`,
    );
  }

  for (const { pkg, version, tarball, published } of looked) {
    if (published !== undefined) {
      log(
        `\nSkipping ${pkg.name}@${version}: npm already has it, published from ${path.basename(tarball)}`,
      );
      continue;
    }
    log(`\nPublishing ${pkg.name} from ${path.basename(tarball)}`);
    publish(tarball);
  }
};
