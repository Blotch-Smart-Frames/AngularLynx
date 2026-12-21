import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pluginAngularLynx } from './plugin-angular-lynx.js';
import {
  assertSameRelease,
  installedVersion,
  ownRelease,
  RUNTIME_PACKAGE,
} from './release-check.js';

const TESTING_LIBRARY = '@blotch/angular-lynx-testing-library';

/** This package's own version, which the check compares against. */
const RELEASE = (
  JSON.parse(
    fs.readFileSync(
      path.resolve(import.meta.dirname, '../package.json'),
      'utf8',
    ),
  ) as { version: string }
).version;

describe('the release check (issue #1529)', () => {
  let root: string;

  beforeEach(() => {
    // Outside the repository, whose node_modules has this release of the
    // runtime, so each test decides what the app has.
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-check-'));
    fs.writeFileSync(path.join(root, 'package.json'), '{"name":"app"}');
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  /**
   * Installs `name` in the app, with `manifest` as its package.json.
   */
  const install = (name: string, manifest: Record<string, unknown>) => {
    const folder = path.join(root, 'node_modules', name);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
      path.join(folder, 'package.json'),
      JSON.stringify({ name, ...manifest }),
    );
    fs.writeFileSync(path.join(folder, 'index.js'), '');
  };

  it("reads this package's own release", () => {
    expect(ownRelease()).toBe(RELEASE);
  });

  describe('installedVersion', () => {
    it("reads the version of a package whose exports list its package.json, as the runtime's do", () => {
      install(RUNTIME_PACKAGE, {
        version: '1.2.3',
        exports: { '.': './index.js', './package.json': './package.json' },
      });
      expect(installedVersion(root, RUNTIME_PACKAGE)).toBe('1.2.3');
    });

    it("finds the package.json of one whose exports leave it out, as the testing library's do", () => {
      install(TESTING_LIBRARY, {
        version: '1.2.4',
        exports: { '.': './index.js' },
      });
      expect(installedVersion(root, TESTING_LIBRARY)).toBe('1.2.4');
    });

    it("is undefined for a package the app doesn't have", () => {
      expect(installedVersion(root, RUNTIME_PACKAGE)).toBeUndefined();
    });

    it('is undefined for a package.json without a version', () => {
      install(RUNTIME_PACKAGE, {});
      expect(installedVersion(root, RUNTIME_PACKAGE)).toBeUndefined();
    });
  });

  describe('assertSameRelease', () => {
    it("passes when the runtime is this release, as the repository's own is", () => {
      install(RUNTIME_PACKAGE, { version: RELEASE });
      expect(() => assertSameRelease(root)).not.toThrow();
      // The repository's apps resolve its own runtime, which set-version
      // keeps at the same version.
      expect(() =>
        assertSameRelease(path.resolve(import.meta.dirname, '..')),
      ).not.toThrow();
    });

    it("passes when the app doesn't have the runtime, whose first import fails the build anyway", () => {
      expect(() => assertSameRelease(root)).not.toThrow();
    });

    it('stops the build on a runtime from another release, naming both and what to run', () => {
      install(RUNTIME_PACKAGE, { version: '0.0.1' });
      expect(() => assertSameRelease(root)).toThrow(
        [
          `AngularLynx's build tools are release ${RELEASE}, but the app has:`,
          `  ${RUNTIME_PACKAGE} 0.0.1`,
          'The runtime, the build tools and the testing library must come from the same release, as @angular/core and @angular/build must. Your package manager installed them anyway, as Yarn and pnpm do when they only warn about a peer dependency.',
          `Run \`ng update ${RUNTIME_PACKAGE}\`, which updates them together, or install each at ${RELEASE}.`,
        ].join('\n'),
      );
    });

    it('lists each package from another release', () => {
      install(RUNTIME_PACKAGE, { version: '0.0.1' });
      install(TESTING_LIBRARY, { version: '0.0.2' });
      expect(() =>
        assertSameRelease(root, [RUNTIME_PACKAGE, TESTING_LIBRARY]),
      ).toThrow(
        `but the app has:\n  ${RUNTIME_PACKAGE} 0.0.1\n  ${TESTING_LIBRARY} 0.0.2\n`,
      );
    });

    it('leaves out a package that is this release', () => {
      install(RUNTIME_PACKAGE, { version: RELEASE });
      install(TESTING_LIBRARY, { version: '0.0.2' });
      expect(() =>
        assertSameRelease(root, [RUNTIME_PACKAGE, TESTING_LIBRARY]),
      ).toThrow(`but the app has:\n  ${TESTING_LIBRARY} 0.0.2\n`);
    });
  });

  it("stops the plugin's setup first, so plain rspeedy builds are checked too", async () => {
    install(RUNTIME_PACKAGE, { version: '0.0.1' });
    const api = { context: { rootPath: root } };
    await expect(
      pluginAngularLynx().setup(api as never) as Promise<void>,
    ).rejects.toThrow(`  ${RUNTIME_PACKAGE} 0.0.1`);
  });
});
