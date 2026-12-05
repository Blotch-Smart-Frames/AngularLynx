// node --test benchmarks/apps/react-lynx/scripts
//
// Renders the iOS project build-ios.mjs builds into a folder holding links to
// a scratch Lynx frameworks cache, as after a build, and checks that
// syncProject() leaves the cache alone (issue #1000). The cache is a temporary
// folder: never point this at ~/.cache/angular-lynx.
import assert from 'node:assert/strict';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { listFiles, syncProject } from './sync-project.mjs';

let root;
let cache;
let project;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'react-lynx-sync-'));
  cache = path.join(root, 'cache/LynxFrameworks');
  mkdirSync(path.join(cache, 'Lynx.xcframework'), { recursive: true });
  writeFileSync(
    path.join(cache, 'Lynx.xcframework/Info.plist'),
    'cached plist',
  );
  writeFileSync(path.join(cache, 'VERSIONS'), 'lynx=4.1.0\n');
  project = path.join(root, 'ios');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/**
 * Every file in the scratch cache, with its contents.
 */
const cacheFiles = () =>
  new Map(
    listFiles(cache).map((file) => [
      file,
      readFileSync(path.join(cache, file), 'utf8'),
    ]),
  );

/**
 * The project build-ios.mjs renders, from the native builder, when the app's
 * dependencies are installed; otherwise a stand-in with the same shape, so
 * the test still runs before `npm ci`.
 */
const renderedProject = async () => {
  try {
    const { PACKAGE_VERSION, renderEjectedProject } =
      await import('@blotch/angular-lynx-native');
    return renderEjectedProject({
      platform: 'ios',
      projectRoot: root,
      projectName: 'react-lynx',
      packageVersion: '1.0.0',
      app: {
        appName: 'LaunchPerfReactLynx',
        appId: 'com.angularlynx.bench.reactlynx',
        version: '1.0.0',
      },
      generatorVersion: PACKAGE_VERSION,
      features: { canvas: false, webgl: false },
    });
  } catch (error) {
    if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    return new Map([
      ['App/Info.plist', Buffer.from('<plist/>')],
      ['App/AppDelegate.swift', Buffer.from('// app')],
      ['.angular-lynx-ejected', Buffer.from('ejected')],
    ]);
  }
};

test('keeps the frameworks cache that links in the project point at', async () => {
  const files = await renderedProject();
  syncProject(project, files);
  // What buildNativeApp() adds after a render: the Frameworks link and the bundle.
  symlinkSync(cache, path.join(project, 'Frameworks'), 'dir');
  mkdirSync(path.join(project, 'LynxBundle'), { recursive: true });
  writeFileSync(path.join(project, 'LynxBundle/main.lynx.bundle'), 'bundle');
  // The link renamed while testing a build (the issue), and one deeper down.
  symlinkSync(cache, path.join(project, 'Frameworks.saved'), 'dir');
  symlinkSync(cache, path.join(project, 'App/Frameworks'), 'dir');
  // A file the template has, as a link into the cache: rewriting it mustn't
  // write through the link.
  rmSync(path.join(project, 'App/Info.plist'));
  symlinkSync(
    path.join(cache, 'Lynx.xcframework/Info.plist'),
    path.join(project, 'App/Info.plist'),
  );
  // A file the template no longer has.
  writeFileSync(path.join(project, 'App/Removed.swift'), '// gone');
  const before = cacheFiles();

  syncProject(project, files);

  assert.deepEqual(cacheFiles(), before);
  assert.ok(lstatSync(path.join(project, 'Frameworks')).isSymbolicLink());
  assert.equal(
    readFileSync(path.join(project, 'LynxBundle/main.lynx.bundle'), 'utf8'),
    'bundle',
  );
  for (const link of [
    'Frameworks.saved',
    'App/Frameworks',
    'App/Removed.swift',
  ]) {
    assert.equal(
      lstatSync(path.join(project, link), { throwIfNoEntry: false }),
      undefined,
      `${link} is removed`,
    );
  }
  assert.ok(lstatSync(path.join(project, 'App/Info.plist')).isFile());
  assert.deepEqual(
    readFileSync(path.join(project, 'App/Info.plist')),
    files.get('App/Info.plist'),
  );
  assert.deepEqual(
    new Set(listFiles(project)),
    new Set([...files.keys(), 'Frameworks', 'LynxBundle/main.lynx.bundle']),
  );
});

test('lists a link to a folder as the link, without walking it', () => {
  mkdirSync(project);
  symlinkSync(cache, path.join(project, 'Frameworks.saved'), 'dir');
  assert.deepEqual(listFiles(project), ['Frameworks.saved']);
  assert.ok(readdirSync(cache).length > 0);
});
