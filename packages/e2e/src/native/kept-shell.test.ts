import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { keepShell, shellKey, useKeptShell } from './kept-shell.ts';

let dir: string;
let appDir: string;
let nativeDir: string;
let keptDir: string;
let bundleDir: string;
let outputDir: string;

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

// The builder's copyBundle, cut down to what the tests need of it: it leaves
// out the other platforms' folders and hidden files.
const COPY_BUNDLE = `
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
export const copyBundle = (from, to) => {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (name === 'ios' || name.startsWith('.')) continue;
    cpSync(from + '/' + name, to + '/' + name, { recursive: true });
  }
};
`;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'kept-shell-'));
  appDir = path.join(dir, 'app');
  nativeDir = path.join(dir, 'native');
  keptDir = path.join(dir, 'kept');
  bundleDir = path.join(appDir, 'dist');
  outputDir = path.join(bundleDir, 'ios');
  write(path.join(nativeDir, 'package.json'), '{"version":"1.0.0"}');
  write(path.join(nativeDir, 'dist/generate.js'), COPY_BUNDLE);
  write(path.join(nativeDir, 'templates/ios/App/App.swift'), 'app');
  write(
    path.join(appDir, 'package.json'),
    '{"version":"0.0.0","dependencies":{"@angular/core":"22.0.0"}}',
  );
  write(path.join(appDir, 'package-lock.json'), '{}');
  write(path.join(appDir, 'angular.json'), '{}');
  write(path.join(appDir, 'src/app.ts'), 'app');
  write(path.join(bundleDir, 'main.lynx.bundle'), 'bundle');
  write(path.join(bundleDir, 'assets/logo.png'), 'logo');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('shellKey', () => {
  const key = (xcode = '27A1') => shellKey({ appDir, nativeDir, xcode });

  it.each([
    ["the builder's code", 'native/dist/ios/build.js'],
    ["the builder's templates", 'native/templates/ios/App/App.swift'],
    ["the builder's version", 'native/package.json'],
    ["the app's options", 'app/angular.json'],
    ['a file an option names', 'app/src/Products.storekit'],
    ['a native plugin', 'app/plugins/haptics/ios/Haptics.swift'],
    ["a native plugin's web page", 'app/plugins/player/ios/player.html'],
    ['the features the bundle uses', 'app/dist/.angular-lynx-native.json'],
  ])('changes with %s', (_, file) => {
    const before = key();
    write(path.join(dir, file), '{"changed":true}');
    expect(key()).not.toBe(before);
  });

  it("changes with Xcode and the app's version", () => {
    const before = key();
    expect(key('27B2')).not.toBe(before);
    write(path.join(appDir, 'package.json'), '{"version":"0.0.1"}');
    expect(key()).not.toBe(before);
  });

  it.each([
    ['the bundle', 'app/dist/main.lynx.bundle'],
    ["the bundle's assets", 'app/dist/assets/logo.png'],
    ["the app's code", 'app/src/app.ts'],
    ['the lockfile', 'app/package-lock.json'],
    ['the README', 'app/README.md'],
    ["the builder's dependencies", 'native/node_modules/pngjs/index.js'],
  ])('stays the same with %s', (_, file) => {
    const before = key();
    write(path.join(dir, file), 'changed');
    expect(key()).toBe(before);
  });

  it("stays the same with the app's dependencies", () => {
    const before = key();
    write(
      path.join(appDir, 'package.json'),
      '{"version":"0.0.0","dependencies":{"@angular/core":"22.0.1"}}',
    );
    expect(key()).toBe(before);
  });
});

describe('the kept shell', () => {
  /**
   * What Xcode leaves in dist/ios: the shell with the bundle copied in.
   */
  const build = () => {
    const app = path.join(outputDir, 'myapp-simulator.app');
    write(path.join(app, 'myapp'), 'binary');
    write(path.join(app, 'LynxBundle/main.lynx.bundle'), 'bundle');
    write(path.join(app, 'LynxBundle/assets/logo.png'), 'logo');
    return app;
  };
  const useKept = (key = 'key') =>
    useKeptShell({ key, keptDir, nativeDir, bundleDir, outputDir });

  it('has nothing to use before a build', async () => {
    expect(await useKept()).toBeUndefined();
  });

  it("gets another run's bundle", async () => {
    await keepShell({
      app: build(),
      key: 'key',
      keptDir,
      nativeDir,
      bundleDir,
    });
    // Without the first bundle, so none of its files can reach another app.
    expect(readdirSync(path.join(keptDir, 'myapp-simulator.app'))).toEqual([
      'myapp',
    ]);

    // The next run's app: another bundle, and one asset fewer.
    rmSync(bundleDir, { recursive: true });
    write(path.join(bundleDir, 'main.lynx.bundle'), 'next bundle');
    const app = await useKept();
    expect(app).toBe(path.join(outputDir, 'myapp-simulator.app'));
    expect(readFileSync(path.join(app!, 'myapp'), 'utf8')).toBe('binary');
    expect(
      readFileSync(path.join(app!, 'LynxBundle/main.lynx.bundle'), 'utf8'),
    ).toBe('next bundle');
    expect(readdirSync(path.join(app!, 'LynxBundle'))).toEqual([
      'main.lynx.bundle',
    ]);
  });

  it("isn't used once something its build reads has changed", async () => {
    const app = build();
    await keepShell({ app, key: 'key', keptDir, nativeDir, bundleDir });
    expect(await useKept('another key')).toBeUndefined();
    // Nor when nothing says what it was built from.
    rmSync(path.join(keptDir, 'key'));
    expect(await useKept()).toBeUndefined();
    // The app of an earlier run stays: the build replaces it.
    expect(existsSync(app)).toBe(true);
  });

  it.each([
    ['changes a file', 'main.lynx.bundle'],
    ['adds a file', 'extra.json'],
  ])('fails a build in which Xcode %s of the bundle', async (_, file) => {
    const app = build();
    write(path.join(app, 'LynxBundle', file), 'processed');
    await expect(
      keepShell({ app, key: 'key', keptDir, nativeDir, bundleDir }),
    ).rejects.toThrow(/no longer copies the app's bundle/);
    expect(existsSync(keptDir)).toBe(false);
  });
});
