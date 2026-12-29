// cspell:words keyevent
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

import type { RunResult } from '../process.ts';

/** The job BackgroundRefreshModule.kt has Android run (its `JOB_ID`). */
const JOB_ID = '-16716';

/** The refresh page's link (fixtures/refresh.ts), which turns the job on. */
const REFRESH_LINK = 'angularlynx-e2e://refresh';

/** How long each refresh has to reach the server. */
const TIMEOUT_MS = 45_000;

/**
 * Where the app can be when Android runs its refresh, and the request
 * fixtures/refresh.ts makes from there.
 */
const PLACES = [
  { name: 'on the screen', request: 'refresh=screen' },
  { name: 'behind the home screen', request: 'refresh=hidden' },
  { name: 'closed', request: 'refresh=closed' },
  // Its process is still there, with the first one's page destroyed.
  { name: 'closed, a second time', request: 'refresh=closed' },
] as const;

/**
 * The lines of `logcat` that say the app crashed: Android's for an exception,
 * and the one for a signal in native code.
 */
export const crashesOf = (logcat: string, appId: string): string[] =>
  logcat
    .split('\n')
    .filter(
      (line) =>
        line.includes(`Process: ${appId}, PID:`) ||
        line.includes(`>>> ${appId} <<<`),
    );

/**
 * Has Android run the app's background refresh in each of {@link PLACES}, as
 * it does by itself now and then, and says where none reached the server.
 * Maestro can't: it closes the app with a force stop, after which Android runs
 * none of its jobs until it's opened again.
 */
export const checkBackgroundRefresh = async ({
  adb,
  tryAdb,
  appId,
  requestLog,
  logcat,
}: {
  /** Runs adb, and fails the host when it fails. */
  adb: (args: string[]) => Promise<RunResult>;
  /** Runs adb, whatever it answers. */
  tryAdb: (args: string[]) => Promise<RunResult>;
  appId: string;
  /** The static server's log. */
  requestLog: string;
  /** The device's log so far. */
  logcat: () => string;
}): Promise<string[]> => {
  const failures: string[] = [];
  const logStart = logcat().length;
  await adb([
    'shell',
    'am',
    'start',
    '-W',
    '-a',
    'android.intent.action.VIEW',
    '-d',
    REFRESH_LINK,
    appId,
  ]);
  for (const { name, request } of PLACES) {
    if (name === 'behind the home screen') {
      await adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME']);
      // Most often enough for the app to have left. A refresh that ran before
      // it had says so in its request, which isn't the one waited for, and
      // the job is run again.
      await delay(1_000);
    } else if (name === 'closed') {
      // Not a force stop: this ends the process as Android does when it wants
      // the memory, and keeps the job.
      await adb(['shell', 'am', 'kill', appId]);
      await delay(2_000);
      const { output } = await tryAdb(['shell', 'pidof', appId]);
      if (output.trim() !== '') {
        failures.push(
          `the app was still running after \`am kill\`, so its background refresh couldn't be tried with the app closed.`,
        );
        break;
      }
    }
    const from = readFileSync(requestLog, 'utf8').length;
    const deadline = Date.now() + TIMEOUT_MS;
    let answer = '';
    let ran = false;
    while (!ran && Date.now() < deadline) {
      // -f runs it whatever its constraints say. Android has no such job until
      // the page has turned it on, so it's asked again until it runs.
      answer = (
        await tryAdb([
          'shell',
          'cmd',
          'jobscheduler',
          'run',
          '-f',
          appId,
          JOB_ID,
        ])
      ).output.trim();
      for (let i = 0; i < 10 && !ran; i++) {
        await delay(1_000);
        ran = readFileSync(requestLog, 'utf8').slice(from).includes(request);
      }
    }
    if (!ran) {
      failures.push(
        `with the app ${name}, its background refresh made no \`${request}\` request in ${TIMEOUT_MS / 1000}s (see android-requests.log). Android last answered "${answer}" to running the job.`,
      );
    }
  }
  const crashes = crashesOf(logcat().slice(logStart), appId);
  if (crashes.length > 0) {
    failures.push(
      `the app crashed while it refreshed in the background:\n${crashes.join('\n')}`,
    );
  }
  // An emulator a local run reuses would go on running the job.
  await adb(['shell', 'am', 'force-stop', appId]);
  return failures;
};
