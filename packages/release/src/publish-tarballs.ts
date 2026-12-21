import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

import { PUBLISHABLE_PACKAGES, REPO_ROOT } from './packages.ts';
import {
  parsePublished,
  planTarballs,
  publishPlanned,
  registryArgs,
} from './publish-plan.ts';

/**
 * Publishes the tarballs the E2E release gate tested, so what users install
 * is byte-for-byte what passed:
 *
 *   node packages/release/src/publish-tarballs.ts <dir> [--dry-run]
 *
 * Packages are published in PUBLISHABLE_PACKAGES order. Extra arguments
 * (such as --provenance) are passed through to `npm publish`, and the ones
 * that choose a registry (--registry) to the lookup as well.
 *
 * A package whose version npm already has, from the same tarball, is
 * skipped, so running it again finishes a release that stopped part-way
 * (see publishPlanned in publish-plan.ts).
 */
// Parsed by hand rather than with parseArgs, which would swallow the npm
// options this script passes through.
const [tarballDir, ...npmArgs] = process.argv.slice(2);
if (!tarballDir) {
  console.error(
    'Usage: node packages/release/src/publish-tarballs.ts <dir> [npm publish options, e.g. --dry-run]',
  );
  process.exit(1);
}

// Resolve every tarball before publishing any, so a missing one fails the
// release before anything is public.
const plan = planTarballs(
  PUBLISHABLE_PACKAGES,
  tarballDir,
  readdirSync(tarballDir),
);

const npmOptions = {
  cwd: REPO_ROOT,
  shell: process.platform === 'win32',
};

publishPlanned(plan, {
  published: (name, version) => {
    const spec = `${name}@${version}`;
    // The same registry npm publish writes to: the one setup-node points npm
    // at, unless the options passed through choose another.
    const result = spawnSync(
      'npm',
      ['view', spec, 'dist', '--json', ...registryArgs(npmArgs)],
      { ...npmOptions, encoding: 'utf8' },
    );
    if (result.error) {
      throw result.error;
    }
    return parsePublished(spec, result);
  },
  readTarball: (tarball) => readFileSync(tarball),
  publish: (tarball) => {
    execFileSync(
      'npm',
      ['publish', tarball, '--access', 'public', ...npmArgs],
      {
        ...npmOptions,
        stdio: 'inherit',
      },
    );
  },
  log: (message) => console.log(message),
  // publish.yml passes --provenance, so a skipped version must have it too.
  requireProvenance: npmArgs.some(
    (arg) => arg === '--provenance' || arg === '--provenance=true',
  ),
});
