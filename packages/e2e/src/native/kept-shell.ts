import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { check, run } from '../process.ts';

/**
 * The iOS shell without the app's JavaScript, kept from one CI run to the
 * next.
 *
 * Building it took each shard of the ios job 4 to 13 minutes, beside the
 * simulator's first boot (issue #1658), yet most pull requests change only
 * the JavaScript it loads, which Xcode copies into the `.app` as it is, in a
 * folder of its own. So a pull request that changes nothing the build reads
 * ({@link shellKey}) takes the last build's `.app`, puts its own bundle in,
 * and signs it again. Any other run builds the app as `ng build --platform
 * ios` does, and checks that this would have made the same app
 * ({@link keepShell}).
 */

/** The folder in the `.app` that holds the app's JavaScript and assets. */
const BUNDLE = 'LynxBundle';

/** What the build plugin says the app uses, which decides the shell's code. */
const FEATURES = '.angular-lynx-native.json';

/** The file beside a kept shell that holds the {@link shellKey} it was built for. */
const KEY = 'key';

/**
 * The app's own code, which reaches the shell only through the bundle. Only
 * in `src/`: anywhere else, such a file can be a native plugin's resource,
 * which the builder copies into the shell.
 */
const APP_CODE = /^src[\\/].*\.(ts|js|html|css)$/;

/**
 * The parts of this harness that decide what the shell is: which options the
 * builder gets, and what's kept of the `.app` it makes.
 */
const HARNESS = ['native-package.ts', 'kept-shell.ts'];

const filesIn = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) =>
          path.relative(dir, path.join(entry.parentPath, entry.name)),
        )
        .sort()
    : [];

/**
 * A hash of everything the shell's build reads but the bundle: Xcode's
 * version, the native builder (its code, its templates and its version), the
 * harness's code that calls it, and the app's files.
 *
 * Every file of the app counts unless it's known not to matter, rather than
 * the few angular.json names today: an option that names a new kind of file
 * must not leave the flows running on a shell built without it. What's left
 * out is the app's code, the lockfile (its hashes of our own packages change
 * on every commit), and what only names the versions the app was made with:
 * the README, and all of package.json but the app's own version.
 */
export const shellKey = ({
  appDir,
  nativeDir,
  xcode,
}: {
  appDir: string;
  nativeDir: string;
  /** Xcode's build version, such as `27A9275`. */
  xcode: string;
}): string => {
  const hash = createHash('sha256').update(xcode);
  const add = (name: string, content: Buffer | string) =>
    // The length too, so no content can pass for the next file's name.
    hash.update(`\n${name} ${content.length}\n`).update(content);
  for (const file of HARNESS) {
    add(`harness/${file}`, readFileSync(path.join(import.meta.dirname, file)));
  }
  add('builder', readFileSync(path.join(nativeDir, 'package.json')));
  for (const folder of ['dist', 'templates']) {
    for (const file of filesIn(path.join(nativeDir, folder))) {
      add(
        `builder/${folder}/${file}`,
        readFileSync(path.join(nativeDir, folder, file)),
      );
    }
  }
  const { version } = JSON.parse(
    readFileSync(path.join(appDir, 'package.json'), 'utf8'),
  ) as { version: string };
  add('version', version);
  for (const file of filesIn(appDir)) {
    const ignored =
      file === 'package.json' ||
      file === 'package-lock.json' ||
      file === 'README.md' ||
      APP_CODE.test(file) ||
      (file.startsWith(`dist${path.sep}`) &&
        file !== path.join('dist', FEATURES));
    if (!ignored) add(`app/${file}`, readFileSync(path.join(appDir, file)));
  }
  return hash.digest('hex');
};

/**
 * The simulator app's name in `dir`, if there's one.
 */
const appIn = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir).find((name) => name.endsWith('-simulator.app'))
    : undefined;

/**
 * The tested native builder's own copy of the bundle into the project, so the
 * app gets the files a build would have given it.
 */
const bundleCopier = async (nativeDir: string) =>
  (
    (await import(
      pathToFileURL(path.join(nativeDir, 'dist/generate.js')).href
    )) as { copyBundle: (from: string, to: string) => void }
  ).copyBundle;

/**
 * Xcode's build version, such as `27A9275`, for {@link shellKey}. From Xcode's
 * own files, since `xcodebuild -version` takes far longer to start on a runner
 * whose simulator is booting. Not with run(), which prints each command: CI
 * reads the key from this script's output.
 */
export const xcodeVersion = (): string => {
  const read = (command: string, args: string[]) =>
    execFileSync(command, args, { encoding: 'utf8' }).trim();
  return read('defaults', [
    'read',
    path.join(read('xcode-select', ['-p']), '../version'),
    'ProductBuildVersion',
  ]);
};

/**
 * Writes the shell kept in `keptDir` to `outputDir`, with the bundle in
 * `bundleDir`, as the native builder would. Returns the `.app`, or undefined
 * if the folder holds no shell built for `key`. CI's cache has the same key,
 * but a folder kept on a developer's Mac has only this to say it's stale.
 */
export const useKeptShell = async ({
  key,
  keptDir,
  nativeDir,
  bundleDir,
  outputDir,
}: {
  /** What {@link shellKey} gives for this app and builder. */
  key: string;
  keptDir: string;
  nativeDir: string;
  bundleDir: string;
  outputDir: string;
}): Promise<string | undefined> => {
  const name = appIn(keptDir);
  const keyFile = path.join(keptDir, KEY);
  if (
    name === undefined ||
    !existsSync(keyFile) ||
    readFileSync(keyFile, 'utf8') !== key
  ) {
    return undefined;
  }
  const app = path.join(outputDir, name);
  rmSync(outputDir, { recursive: true, force: true });
  mkdirSync(outputDir, { recursive: true });
  cpSync(path.join(keptDir, name), app, {
    recursive: true,
    verbatimSymlinks: true,
  });
  const copyBundle = await bundleCopier(nativeDir);
  copyBundle(bundleDir, path.join(app, BUNDLE));
  return app;
};

/**
 * Signs the app again, since its signature covers the bundle's files. Ad hoc,
 * as Xcode signs for the simulator, keeping what else Xcode signed it with.
 */
export const signApp = (app: string, logFile: string) =>
  run(
    'codesign',
    [
      '--force',
      '--sign',
      '-',
      '--preserve-metadata=identifier,entitlements,flags',
      app,
    ],
    { cwd: path.dirname(app), logFile },
  );

/**
 * Keeps the `.app` Xcode just built in `keptDir`, without its bundle.
 *
 * First checks that putting the bundle in by hand gives what Xcode did. If a
 * change to the shell's project has Xcode process the bundle's files or move
 * them, this build fails rather than later runs testing an app that no
 * longer matches what users build. It sees only that folder: a builder that
 * put something else from the bundle in the `.app`, as it does with what
 * {@link FEATURES} says, needs that in {@link shellKey} too.
 */
export const keepShell = async ({
  app,
  key,
  keptDir,
  nativeDir,
  bundleDir,
}: {
  app: string;
  /** What {@link shellKey} gives for this app and builder. */
  key: string;
  keptDir: string;
  nativeDir: string;
  bundleDir: string;
}) => {
  const copyBundle = await bundleCopier(nativeDir);
  const temp = mkdtempSync(path.join(tmpdir(), 'angular-lynx-e2e-bundle-'));
  try {
    const byHand = path.join(temp, BUNDLE);
    copyBundle(bundleDir, byHand);
    const built = path.join(app, BUNDLE);
    const expected = filesIn(byHand);
    const same =
      expected.join('\n') === filesIn(built).join('\n') &&
      expected.every((file) =>
        readFileSync(path.join(byHand, file)).equals(
          readFileSync(path.join(built, file)),
        ),
      );
    check(
      same,
      `Xcode no longer copies the app's bundle into ${BUNDLE}/ of the .app as it is, so CI can't reuse a built shell with another bundle. Update src/native/kept-shell.ts to do what Xcode does now, or stop keeping the shell.`,
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  // Through a rename, so a run stopped partway leaves no half a shell for CI
  // to cache.
  const partial = `${keptDir}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  const kept = path.join(partial, path.basename(app));
  cpSync(app, kept, { recursive: true, verbatimSymlinks: true });
  rmSync(path.join(kept, BUNDLE), { recursive: true });
  writeFileSync(path.join(partial, KEY), key);
  rmSync(keptDir, { recursive: true, force: true });
  renameSync(partial, keptDir);
};

// The key of an app's shell, for the ios job's cache:
//   node kept-shell.ts --app <app> --native <builder>
if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      app: { type: 'string' },
      native: { type: 'string' },
    },
  });
  check(values.app && values.native, 'Pass --app and --native.');
  console.log(
    shellKey({
      appDir: values.app,
      nativeDir: values.native,
      xcode: xcodeVersion(),
    }),
  );
}
