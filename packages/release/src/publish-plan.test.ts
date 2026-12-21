import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { PublishablePackage } from './packages.ts';
import {
  parsePublished,
  planTarballs,
  publishPlanned,
  registryArgs,
  tarballIntegrity,
  type PlannedTarball,
  type PublishedVersion,
} from './publish-plan.ts';

const pkg = (name: string): PublishablePackage => ({
  name,
  dir: `packages/${name}`,
  publishDir: `packages/${name}`,
  hasTypes: false,
  requiredFiles: [],
});

const RUNTIME = pkg('@blotch/angular-lynx');
const TESTING = pkg('@blotch/angular-lynx-testing-library');
const BUILD = pkg('@blotch/angular-lynx-build');

const DIR = '/tmp/tarballs';

describe('planTarballs', () => {
  it('finds each package its tarball and version, in package order', () => {
    expect(
      planTarballs([RUNTIME, TESTING], DIR, [
        'blotch-angular-lynx-testing-library-22.3.0.tgz',
        'notes.txt',
        'blotch-angular-lynx-22.3.0.tgz',
      ]),
    ).toEqual([
      {
        pkg: RUNTIME,
        tarball: path.resolve(DIR, 'blotch-angular-lynx-22.3.0.tgz'),
        version: '22.3.0',
      },
      {
        pkg: TESTING,
        tarball: path.resolve(
          DIR,
          'blotch-angular-lynx-testing-library-22.3.0.tgz',
        ),
        version: '22.3.0',
      },
    ]);
  });

  it('reads a prerelease version', () => {
    expect(
      planTarballs([RUNTIME], DIR, ['blotch-angular-lynx-23.0.0-rc.1.tgz'])[0]
        ?.version,
    ).toBe('23.0.0-rc.1');
  });

  it('fails when a package has no tarball', () => {
    expect(() =>
      planTarballs([RUNTIME, BUILD], DIR, ['blotch-angular-lynx-22.3.0.tgz']),
    ).toThrow(
      'Expected one tarball for @blotch/angular-lynx-build in /tmp/tarballs, found 0',
    );
  });

  it('fails when a package has two tarballs', () => {
    expect(() =>
      planTarballs([RUNTIME], DIR, [
        'blotch-angular-lynx-22.3.0.tgz',
        'blotch-angular-lynx-22.3.1.tgz',
      ]),
    ).toThrow(
      'found 2: blotch-angular-lynx-22.3.0.tgz, blotch-angular-lynx-22.3.1.tgz',
    );
  });
});

describe('tarballIntegrity', () => {
  it("gives the sha512 in npm's dist.integrity form", () => {
    // `printf abc | openssl dgst -sha512 -binary | base64`
    expect(tarballIntegrity(new TextEncoder().encode('abc'))).toBe(
      'sha512-3a81oZNherrMQXNJriBBMRLm+k6JqX6iCp7u5ktV05ohkpkqJ0/BqDa6PCOj/uu9RU1EI2Q86A4qmslPpUyknw==',
    );
  });
});

describe('registryArgs', () => {
  it('keeps the options that choose a registry, in both forms', () => {
    expect(
      registryArgs([
        '--provenance',
        '--registry=https://one.example/',
        '--tag',
        'next',
        '--@blotch:registry',
        'https://two.example/',
        '--userconfig',
        '/tmp/npmrc',
        '--dry-run',
      ]),
    ).toEqual([
      '--registry=https://one.example/',
      '--@blotch:registry',
      'https://two.example/',
      '--userconfig',
      '/tmp/npmrc',
    ]);
  });

  it("doesn't take the next option as a registry's value", () => {
    expect(registryArgs(['--registry', '--dry-run'])).toEqual(['--registry']);
    expect(registryArgs(['--registry'])).toEqual(['--registry']);
  });

  it('leaves out the rest', () => {
    expect(registryArgs(['--provenance', 'stray', '--access=public'])).toEqual(
      [],
    );
  });
});

describe('parsePublished', () => {
  const SPEC = '@blotch/angular-lynx@22.3.0';

  it('returns the integrity and provenance npm view printed', () => {
    expect(
      parsePublished(SPEC, {
        status: 0,
        // What npm 11 prints for 22.3.11, which publish.yml published.
        stdout: JSON.stringify({
          integrity: 'sha512-abc==',
          attestations: {
            url: 'https://registry.npmjs.org/-/npm/v1/attestations/@blotch%2fangular-lynx@22.3.0',
            provenance: { predicateType: 'https://slsa.dev/provenance/v1' },
          },
        }),
        stderr: '',
      }),
    ).toEqual({ integrity: 'sha512-abc==', provenance: true });
  });

  it('reads a version published without provenance', () => {
    expect(
      parsePublished(SPEC, {
        status: 0,
        stdout: JSON.stringify({ integrity: 'sha512-abc==' }),
        stderr: '',
      }),
    ).toEqual({ integrity: 'sha512-abc==', provenance: false });
  });

  it('throws when the registry gives no integrity to compare', () => {
    expect(() =>
      parsePublished(SPEC, { status: 0, stdout: '{}', stderr: '' }),
    ).toThrow(
      'npm view gave no dist.integrity for @blotch/angular-lynx@22.3.0',
    );
  });

  it('takes no output as not published', () => {
    expect(
      parsePublished(SPEC, { status: 0, stdout: '\n', stderr: '' }),
    ).toBeUndefined();
  });

  it("takes E404 as not published, which npm gives for a version or a package it doesn't have", () => {
    expect(
      parsePublished(SPEC, {
        status: 1,
        // What npm 11 prints for a version the registry doesn't have.
        stdout: JSON.stringify({
          error: {
            code: 'E404',
            summary: 'No match found for version 22.3.0',
          },
        }),
        stderr: 'npm error code E404',
      }),
    ).toBeUndefined();
  });

  it('throws on any other failure rather than guessing', () => {
    expect(() =>
      parsePublished(SPEC, {
        status: 1,
        stdout: JSON.stringify({ error: { code: 'ECONNRESET' } }),
        stderr: 'npm error code ECONNRESET',
      }),
    ).toThrow(
      "Couldn't ask npm whether @blotch/angular-lynx@22.3.0 is published (npm view exited 1):\nnpm error code ECONNRESET",
    );
  });

  it('throws when the failure has no JSON to read, showing stdout if stderr is empty', () => {
    expect(() =>
      parsePublished(SPEC, {
        status: null,
        stdout: 'Killed',
        stderr: '',
      }),
    ).toThrow('(npm view exited null):\nKilled');
  });
});

describe('publishPlanned', () => {
  const tarballs: Record<string, string> = {
    [path.resolve(DIR, 'runtime.tgz')]: 'runtime bytes',
    [path.resolve(DIR, 'testing.tgz')]: 'testing bytes',
    [path.resolve(DIR, 'build.tgz')]: 'build bytes',
  };
  const plan: PlannedTarball[] = [
    {
      pkg: RUNTIME,
      tarball: path.resolve(DIR, 'runtime.tgz'),
      version: '22.3.0',
    },
    {
      pkg: TESTING,
      tarball: path.resolve(DIR, 'testing.tgz'),
      version: '22.3.0',
    },
    { pkg: BUILD, tarball: path.resolve(DIR, 'build.tgz'), version: '22.3.0' },
  ];
  /**
   * The registry's record of `file`, as publish.yml publishes it.
   */
  const fromTarball = (file: string, provenance = true): PublishedVersion => ({
    integrity: tarballIntegrity(
      new TextEncoder().encode(tarballs[path.resolve(DIR, file)]),
    ),
    provenance,
  });
  const ANOTHER_BUILD: PublishedVersion = {
    integrity: 'sha512-another-build==',
    provenance: true,
  };

  /**
   * Runs publishPlanned against a registry that already has `registry`,
   * publishing with --provenance unless told otherwise.
   */
  const run = (
    registry: Record<string, PublishedVersion>,
    requireProvenance = true,
  ) => {
    const published: string[] = [];
    const logs: string[] = [];
    const lookedUp: string[] = [];
    let error: unknown;
    try {
      publishPlanned(plan, {
        published: (name, version) => {
          lookedUp.push(`${name}@${version}`);
          return registry[`${name}@${version}`];
        },
        readTarball: (tarball) => new TextEncoder().encode(tarballs[tarball]),
        publish: (tarball) => published.push(path.basename(tarball)),
        log: (message) => logs.push(message.trim()),
        requireProvenance,
      });
    } catch (caught) {
      error = caught;
    }
    return { published, logs, lookedUp, error };
  };

  it('publishes every package of a new release, in order', () => {
    const { published, error } = run({});
    expect(error).toBeUndefined();
    expect(published).toEqual(['runtime.tgz', 'testing.tgz', 'build.tgz']);
  });

  it('picks up where a release that stopped part-way left off', () => {
    const { published, logs, error } = run({
      '@blotch/angular-lynx@22.3.0': fromTarball('runtime.tgz'),
      '@blotch/angular-lynx-testing-library@22.3.0': fromTarball('testing.tgz'),
    });
    expect(error).toBeUndefined();
    expect(published).toEqual(['build.tgz']);
    expect(logs).toEqual([
      'Skipping @blotch/angular-lynx@22.3.0: npm already has it, published from runtime.tgz',
      'Skipping @blotch/angular-lynx-testing-library@22.3.0: npm already has it, published from testing.tgz',
      'Publishing @blotch/angular-lynx-build from build.tgz',
    ]);
  });

  it('publishes nothing when the whole release is already out', () => {
    const { published, error } = run({
      '@blotch/angular-lynx@22.3.0': fromTarball('runtime.tgz'),
      '@blotch/angular-lynx-testing-library@22.3.0': fromTarball('testing.tgz'),
      '@blotch/angular-lynx-build@22.3.0': fromTarball('build.tgz'),
    });
    expect(error).toBeUndefined();
    expect(published).toEqual([]);
  });

  it('publishes nothing when a version on npm came from another build', () => {
    const { published, lookedUp, error } = run({
      '@blotch/angular-lynx@22.3.0': fromTarball('runtime.tgz'),
      '@blotch/angular-lynx-testing-library@22.3.0': ANOTHER_BUILD,
    });
    // Every package is looked up before any is published, so the mismatch
    // stops the release before build.tgz goes out next to it.
    expect(lookedUp).toHaveLength(3);
    expect(published).toEqual([]);
    expect((error as Error).message).toBe(
      'npm already has @blotch/angular-lynx-testing-library@22.3.0 from a different build than this tarball, so publishing the rest would mix two builds in one release. Rerun only the failed jobs of the run that published it, which reuses its tarballs, or finish the release by hand.',
    );
  });

  it('names every package that came from another build', () => {
    const { error } = run({
      '@blotch/angular-lynx@22.3.0': ANOTHER_BUILD,
      '@blotch/angular-lynx-testing-library@22.3.0': ANOTHER_BUILD,
    });
    expect((error as Error).message).toMatch(
      /^npm already has @blotch\/angular-lynx@22\.3\.0, @blotch\/angular-lynx-testing-library@22\.3\.0 from a different build than these tarballs, .* the run that published them,/,
    );
  });

  it('finishes the release, then fails, when a skipped version has no provenance', () => {
    const { published, error } = run({
      '@blotch/angular-lynx@22.3.0': fromTarball('runtime.tgz', false),
    });
    // Same build, so the rest still goes out: a release left half out
    // breaks every new app.
    expect(published).toEqual(['testing.tgz', 'build.tgz']);
    expect((error as Error).message).toBe(
      "npm has @blotch/angular-lynx@22.3.0 from the tested tarball, but without provenance, so it was published by hand rather than by this workflow. The rest of the release is out. npm can't add provenance to a version it has: publish a new release if the release needs it.",
    );
  });

  it('names every skipped version without provenance', () => {
    const { error } = run({
      '@blotch/angular-lynx@22.3.0': fromTarball('runtime.tgz', false),
      '@blotch/angular-lynx-testing-library@22.3.0': fromTarball(
        'testing.tgz',
        false,
      ),
    });
    expect((error as Error).message).toMatch(
      /^npm has @blotch\/angular-lynx@22\.3\.0, @blotch\/angular-lynx-testing-library@22\.3\.0 from the tested tarballs, but without provenance, so they were published/,
    );
  });

  it("doesn't ask for provenance when the release publishes without it", () => {
    const { published, error } = run(
      { '@blotch/angular-lynx@22.3.0': fromTarball('runtime.tgz', false) },
      false,
    );
    expect(error).toBeUndefined();
    expect(published).toEqual(['testing.tgz', 'build.tgz']);
  });

  it('stops without publishing when the registry lookup fails', () => {
    const published: string[] = [];
    expect(() =>
      publishPlanned(plan, {
        published: () => {
          throw new Error('npm is down');
        },
        readTarball: () => new Uint8Array(),
        publish: (tarball) => published.push(tarball),
        log: () => {},
        requireProvenance: true,
      }),
    ).toThrow('npm is down');
    expect(published).toEqual([]);
  });
});
