/**
 * Runs the Android shell's JVM unit tests (templates/android/app/src/test)
 * with Gradle, in a project made from the template as
 * `ng build --platform android` makes an app's. The template doesn't build
 * by itself: the generator writes manifest entries it needs, such as the
 * override that lets Health Connect's library, which asks for Android 8,
 * into an app that runs on Android 7. The project is for an app with
 * `permissions.stepHistory`, `permissions.health`,
 * `permissions.reminders.googleTasks` and `syncedStorage`, whose code the
 * tests cover, and keeps all of the shell's optional code and the tests, which
 * leaveOut takes out of an app's project. Its name has what a string resource
 * reads as quoting, which the Gradle build has to escape.
 *
 * Run with `npm run test:android -w packages/native`. It needs what an
 * Android build needs: the Android SDK and JDK 17 or later. CI runs it in
 * ci.yml's android-unit-tests job. Arguments go to Gradle, such as
 * `--tests '*StepHistoryTest*'`. A failed run keeps the project, with
 * Gradle's test report in app/build/reports/tests.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { androidGenerator, findAndroidSdk } from '../src/android/project.ts';
import { TEMPLATES_DIR } from '../src/generate.ts';
import { resolveAppOptions } from '../src/options.ts';

const template = path.join(TEMPLATES_DIR, 'android');
const dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-android-tests-'));
// Not what Gradle leaves in the template when someone builds it there
// (its .gitignore).
const gradleOutput = new Set([
  '.gradle',
  '.kotlin',
  'build',
  'app/build',
  'local.properties',
]);
cpSync(template, dir, {
  recursive: true,
  filter: (source) =>
    !gradleOutput.has(
      path.relative(template, source).split(path.sep).join('/'),
    ),
});
androidGenerator.configure(
  dir,
  resolveAppOptions(
    {
      appName: `Cook's "50%" & \\more`,
      motion: true,
      syncedStorage: true,
      widgets: [{ id: 'walk', name: 'Walk', sizes: ['small', 'large'] }],
      liveActivities: [{ kind: 'timer' }],
      permissions: {
        notifications: 'Shows how long your timer has left',
        motion: 'Counts your steps',
        stepHistory: 'Shows the steps you took',
        health: {
          reason: 'Shows your sleep',
          data: ['steps', 'sleep'],
        },
        reminders: { reason: 'Shows what is due today', googleTasks: true },
      },
    },
    { projectName: 'unit-tests' },
  ),
  dir,
);

const sdk = findAndroidSdk();
const gradlew = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
// Gradle retries a download that Maven Central answers with 429 (Too Many
// Requests), but only 3 times, 1 and then 2 seconds apart, and Maven Central
// rate-limits the shared addresses of GitHub's runners for longer than that.
// 6 attempts, from 5 seconds apart and doubling, wait up to 155 seconds.
// The properties are Gradle's internal ones, read by dependency resolution's
// retry loop (ErrorHandlingModuleComponentRepository). Not the similar
// org.gradle.internal.network.retry.* ones (NetworkOperationBackOffAndRetry),
// which only publishing reads. If a release renames them, Gradle ignores them
// and retries as before.
const retry = [
  '-Dorg.gradle.internal.repository.max.tentatives=6',
  '-Dorg.gradle.internal.repository.initial.backoff=5000',
];
const { status } = spawnSync(
  gradlew,
  [
    ':app:testDebugUnitTest',
    '--console=plain',
    ...retry,
    ...process.argv.slice(2),
  ],
  {
    cwd: dir,
    stdio: 'inherit',
    // A .bat file runs only through a shell.
    shell: process.platform === 'win32',
    env: { ...process.env, ...(sdk && { ANDROID_HOME: sdk }) },
  },
);
if (status === 0) {
  rmSync(dir, { recursive: true, force: true });
} else {
  console.error(`The project, with Gradle's test report, is in ${dir}`);
  process.exitCode = status ?? 1;
}
