// cspell:words aapt apksigner dname genkeypair javac keyalg keystore storepass zipalign
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { check, runAllowFailure } from '../process.ts';

/** The stand-in screen reader's sources (ReaderService.java says what it does). */
const SOURCES_DIR = path.join(
  import.meta.dirname,
  '../../android-screen-reader',
);

export const READER_PACKAGE = 'dev.angularlynx.e2e.reader';
export const READER_SERVICE = `${READER_PACKAGE}/${READER_PACKAGE}.ReaderService`;

/** The Android the app is compiled for: the first with all it calls. */
const MIN_SDK = 33;

/**
 * The numbers in an SDK folder's name: `[35, 0, 1]` for `35.0.1`, `[36]` for
 * `android-36`. None for a preview (`36.0.0-rc1`, `android-Baklava`) or an
 * extension's (`android-34-ext8`).
 */
const versionOf = (name: string): number[] | undefined =>
  /^(?:android-)?\d+(?:\.\d+)*$/.test(name)
    ? name
        .replace('android-', '')
        .split('.')
        .map((part) => Number(part))
    : undefined;

/**
 * The SDK folders in `names` that are releases, the oldest first.
 */
export const releasesOf = (names: readonly string[]): string[] =>
  names
    .flatMap((name) => {
      const version = versionOf(name);
      return version ? [{ name, version }] : [];
    })
    .sort((a, b) => {
      const length = Math.max(a.version.length, b.version.length);
      for (let i = 0; i < length; i++) {
        const order = (a.version[i] ?? 0) - (b.version[i] ?? 0);
        if (order !== 0) return order;
      }
      return 0;
    })
    .map(({ name }) => name);

/**
 * Builds the stand-in screen reader in `dir` and returns its APK. With the
 * SDK's own tools, in a few seconds: the job that runs it has no Gradle, and
 * the app is one class.
 */
export const buildScreenReader = async (
  dir: string,
  logFile: string,
): Promise<string> => {
  const sdk = process.env['ANDROID_HOME'] ?? process.env['ANDROID_SDK_ROOT'];
  check(
    sdk !== undefined && existsSync(path.join(sdk, 'build-tools')),
    'ANDROID_HOME names no Android SDK with build-tools, which build the stand-in screen reader.',
  );
  const buildTools = releasesOf(readdirSync(path.join(sdk, 'build-tools'))).at(
    -1,
  );
  // The oldest that will do: an older javac can't read a newer android.jar.
  const platform = releasesOf(readdirSync(path.join(sdk, 'platforms'))).find(
    (name) => versionOf(name)![0]! >= MIN_SDK,
  );
  check(
    buildTools !== undefined && platform !== undefined,
    `The Android SDK in ${sdk} needs build-tools and a platform from ${MIN_SDK} on to build the stand-in screen reader.`,
  );
  const androidJar = path.join(sdk, 'platforms', platform, 'android.jar');
  const run = async (command: string, args: string[]) => {
    const { code, output } = await runAllowFailure(command, args, {
      cwd: dir,
      logFile,
      echo: false,
      timeout: { ms: 120_000 },
    });
    check(
      code === 0,
      `\`${path.basename(command)}\` couldn't build the stand-in screen reader (code ${code}):\n${output}`,
    );
  };
  const tool = (name: string) =>
    path.join(sdk, 'build-tools', buildTools, name);

  mkdirSync(path.join(dir, 'classes'), { recursive: true });
  await run(tool('aapt2'), [
    'compile',
    '--dir',
    path.join(SOURCES_DIR, 'res'),
    '-o',
    'res.zip',
  ]);
  await run(tool('aapt2'), [
    'link',
    '-I',
    androidJar,
    '--manifest',
    path.join(SOURCES_DIR, 'AndroidManifest.xml'),
    '--min-sdk-version',
    String(MIN_SDK),
    '--target-sdk-version',
    String(MIN_SDK),
    '-o',
    'unaligned.apk',
    'res.zip',
  ]);
  await run('javac', [
    '--release',
    '11',
    '-classpath',
    androidJar,
    '-d',
    'classes',
    path.join(SOURCES_DIR, 'ReaderService.java'),
  ]);
  await run(tool('d8'), [
    '--min-api',
    String(MIN_SDK),
    '--lib',
    androidJar,
    '--output',
    '.',
    path.join('classes', ...READER_PACKAGE.split('.'), 'ReaderService.class'),
  ]);
  await run('zip', ['-q', '-j', 'unaligned.apk', 'classes.dex']);
  // Android installs an app for 11 or later only with its resources aligned.
  await run(tool('zipalign'), ['-f', '4', 'unaligned.apk', 'reader.apk']);
  // A key of its own for each build: the app is uninstalled after its run.
  await run('keytool', [
    '-genkeypair',
    '-keystore',
    'reader.keystore',
    '-storepass',
    'reader',
    '-alias',
    'reader',
    '-keyalg',
    'RSA',
    '-dname',
    'CN=reader',
  ]);
  await run(tool('apksigner'), [
    'sign',
    '--ks',
    'reader.keystore',
    '--ks-pass',
    'pass:reader',
    'reader.apk',
  ]);
  return path.join(dir, 'reader.apk');
};
