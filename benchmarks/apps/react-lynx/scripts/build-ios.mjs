#!/usr/bin/env node
// Builds the ReactLynx app into the iOS shell that `ng build --platform ios`
// generates for AngularLynx apps, so the two Lynx apps differ only in the
// JavaScript bundle they load.
//
//   node scripts/build-ios.mjs                 rspeedy build, then the Release simulator app
//   node scripts/build-ios.mjs --skip-bundle   reuse dist/main.lynx.bundle
//   node scripts/build-ios.mjs --project-only  render the Xcode project and copy the bundle in, no xcodebuild
//
// Environment:
//   FIXTURE_ORIGIN  the fixture server (default http://localhost:8787), read by lynx.config.ts
//   BENCH_SCREEN    a benchmark screen to open on instead of the tabs, e.g. mount?kind=view&count=1500
//   APP_ID          the bundle ID (default com.angularlynx.bench.reactlynx)
//   APP_NAME        the name under the icon (default LaunchPerfReactLynx)
//   TEAM_ID         the Apple team, written into the project as DEVELOPMENT_TEAM for a phone build
//
// How: @blotch/angular-lynx-native's buildNativeApp() is what the AngularLynx
// builder calls. It builds a project it generates from its template, or a
// project the app has ejected (a folder with the eject marker, built as it
// is). The release template leaves out NSLocalNetworkUsageDescription, which
// a phone needs to reach the fixture server on the Mac (SPEC.md, "Data"), and
// buildNativeApp generates and builds in one call, with no step between. So
// this renders the same project with renderEjectedProject() (the generator
// the builder uses, on every build, so it follows the template), adds that
// one Info.plist key, and hands the folder to buildNativeApp as an ejected
// project, which copies dist/ in and runs xcodebuild exactly as for an
// AngularLynx app.
//
// The builder leaves the shell's optional native code an app doesn't use out
// of a project it generates (what the AngularLynx build plugin's
// .angular-lynx-native.json says), but builds an ejected project as it is.
// So the project is rendered with `features` saying what the bundle uses, and
// the ReactLynx shell is built from the same code as the AngularLynx
// benchmark app's (issue #858).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  EJECT_MARKER,
  PACKAGE_VERSION,
  buildNativeApp,
  copyBundle,
  renderEjectedProject,
} from '@blotch/angular-lynx-native';

import { syncProject } from './sync-project.mjs';

const APP_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const BUILD_DIR = path.join(APP_DIR, 'build');
// buildNativeApp's "project root": it looks for the ejected project in ios/.
const PROJECT_ROOT = path.join(BUILD_DIR, 'native');
const IOS_DIR = path.join(PROJECT_ROOT, 'ios');
const BUNDLE_DIR = path.join(APP_DIR, 'dist');

const flags = new Set(process.argv.slice(2));

// The original's icon and launch screen (apps/react-native/app.json): the
// logo on white. The AngularLynx app's angular.json sets the same, so both
// Lynx apps open on the same launch screen (issue #1436). The original turns
// it black in dark mode, but both Lynx apps leave that out: they draw the
// list in light colors either way, and the switch from black to white makes
// iOS recolor its home indicator for half a second, which XCTest waits for
// before it taps.
const ORIGINAL_IMAGES = path.join(
  APP_DIR,
  '..',
  'react-native',
  'assets',
  'images',
);
const LOOK = {
  icon: path.join(ORIGINAL_IMAGES, 'icon.png'),
  splash: {
    image: path.join(ORIGINAL_IMAGES, 'splash-icon.png'),
    imageWidth: 200,
    backgroundColor: '#ffffff',
  },
};

// The options an AngularLynx app sets in angular.json, as the AngularLynx
// benchmark app sets them. Everything else (the thread strategy, the
// modules, 120 fps) is the template's.
const app = {
  appName: process.env.APP_NAME ?? 'LaunchPerfReactLynx',
  appId: process.env.APP_ID ?? 'com.angularlynx.bench.reactlynx',
  version: '1.0.0',
  ...LOOK,
  ...(process.env.TEAM_ID && { ios: { teamId: process.env.TEAM_ID } }),
};
// buildNativeApp empties its output folder first, so each app ID (the
// Pokédex and each BENCH_SCREEN variant) gets its own.
const OUTPUT_DIR = path.join(BUILD_DIR, 'ios', app.appId);

// The original's reason (apps/react-native/app.json).
const LOCAL_NETWORK_REASON =
  'Loads the benchmark data from the fixture server on your Mac.';

// The shell's optional native code the bundle uses. Neither app draws on a
// canvas, so the shell leaves out the canvas, WebGL and video frame code and
// ANGLE's frameworks, as the AngularLynx app's does (its build plugin writes
// `canvas: false`, issue #837). build-android.mjs writes the same into the
// features file the builder reads for a generated project.
const FEATURES = { canvas: false, webgl: false };

if (!flags.has('--skip-bundle')) {
  execFileSync('npx', ['rspeedy', 'build'], { cwd: APP_DIR, stdio: 'inherit' });
}

renderProject();

if (flags.has('--project-only')) {
  copyBundle(BUNDLE_DIR, path.join(IOS_DIR, 'LynxBundle'));
  // buildNativeApp links the project's Frameworks to the cached Lynx
  // XCFrameworks (downloading them the first time); without a build, there's
  // no link for xcodebuild to find them by.
  if (!existsSync(path.join(IOS_DIR, 'Frameworks'))) {
    console.warn(
      'No Frameworks link yet: run `npm run build:ios` once first, which downloads and links the Lynx frameworks.',
    );
  }
  console.log(`Project: ${IOS_DIR}`);
  process.exit(0);
}

const { artifacts } = await buildNativeApp({
  platform: 'ios',
  projectRoot: PROJECT_ROOT,
  workDir: path.join(BUILD_DIR, 'work'),
  projectName: 'react-lynx',
  packageVersion: app.version,
  bundleDir: BUNDLE_DIR,
  outputDir: OUTPUT_DIR,
  app,
  log: (message) => console.log(message),
});
for (const artifact of artifacts) console.log(`Built ${artifact}`);

/**
 * Writes the generated project into build/native/ios, with the eject marker
 * and NSLocalNetworkUsageDescription, and without the native code FEATURES
 * leaves out, with syncProject().
 */
function renderProject() {
  const files = renderEjectedProject({
    platform: 'ios',
    projectRoot: PROJECT_ROOT,
    projectName: 'react-lynx',
    packageVersion: app.version,
    app,
    generatorVersion: PACKAGE_VERSION,
    features: FEATURES,
  });
  const plistPath = 'App/Info.plist';
  const plist = files.get(plistPath).toString('utf8');
  if (!plist.includes('NSLocalNetworkUsageDescription')) {
    files.set(
      plistPath,
      Buffer.from(
        plist.replace(
          '<!-- /angular-lynx:info -->',
          `<key>NSLocalNetworkUsageDescription</key>\n<string>${LOCAL_NETWORK_REASON}</string>\n<!-- /angular-lynx:info -->`,
        ),
      ),
    );
  }
  if (!files.has(EJECT_MARKER))
    throw new Error('renderEjectedProject() wrote no eject marker');

  syncProject(IOS_DIR, files);
}
