// cspell:words keyevent
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

import type { RunResult } from '../process.ts';

const SHELL = 'dev.angularlynx.shell';

/** MainActivity by the name only the app itself may start (PrivateStart.kt). */
export const PRIVATE_NAME = `${SHELL}.PrivateStart`;

/** And by its own, which the app's icon starts. */
const OWN_NAME = `${SHELL}.MainActivity`;

/** Android's shell on the device runs as root what follows. */
const AS_ROOT = ['su', '0'];

/** The action of a tap on a push that Firebase showed (PushModule.kt). */
export const PUSH_ACTION = `${SHELL}.PUSH_TAP`;

type Tap = {
  readonly name: string;
  /** What the tap starts, as `am start` takes it. */
  readonly starts: (appId: string) => string[];
  /** What its intent carries. */
  readonly carries: (route: string) => Record<string, string>;
  /** Its intent's action, when it has one. */
  readonly action?: string;
  /** The scheme of its intent's address, whose rest is the route. */
  readonly scheme?: string;
};

/** The taps on something of the app's own, as the shell makes them. */
export const TAPS: readonly Tap[] = [
  {
    // The launcher starts ShortcutActivity, which starts the app.
    name: 'shortcut',
    starts: (appId) => ['-n', `${appId}/${SHELL}.ShortcutActivity`],
    carries: (route) => ({
      angularLynxShortcutId: 'open-counter',
      angularLynxShortcutRoute: route,
    }),
  },
  {
    name: 'notification',
    starts: (appId) => ['-n', `${appId}/${PRIVATE_NAME}`],
    carries: (route) => ({
      angularLynxNotificationId: 'e2e',
      angularLynxNotificationRoute: route,
    }),
    action: `${SHELL}.NOTIFICATION_TAP`,
  },
  {
    // Firebase names no activity: Android finds it by the action.
    name: 'push',
    starts: (appId) => ['-p', appId],
    carries: (route) => ({ 'google.message_id': 'e2e', route }),
    action: PUSH_ACTION,
  },
  {
    // No test can put a widget on the Home Screen. A live activity's tap
    // carries the same.
    name: 'widget',
    starts: (appId) => ['-n', `${appId}/${PRIVATE_NAME}`],
    carries: (route) => ({ angularLynxWidgetRoute: route }),
    scheme: 'angularlynx-widget',
  },
];

/** How long a tap has to open its page. A closed app starts first. */
const TIMEOUT_MS = 60_000;

/** How long an intent that should open no page has to open one. */
const SETTLE_MS = 3_000;

/**
 * The device's shell reads each command again, so what it would make something
 * of goes in quotes.
 */
const extras = (values: Record<string, string>): string[] =>
  Object.entries(values).flatMap(([key, value]) => ['--es', key, `'${value}'`]);

/**
 * Sends the app what each tap on something of its own sends, with the app
 * closed and open, and says which didn't open its page, and which page opened
 * without a tap.
 *
 * adb sends them as root, which may start an activity that isn't exported, as
 * the app itself may. The page (fixtures/opened.ts) makes a request with its
 * route's `by`, so the server's log has the taps that opened it.
 *
 * A push comes from Firebase's servers, which the tests' made-up project can't
 * use. So adb hands the app one as Google Play services does, and Android says
 * what a tap on its notification sends.
 */
export const checkPrivateTaps = async ({
  adb,
  tryAdb,
  appId,
  requestLog,
  settleMs = SETTLE_MS,
  timeoutMs = TIMEOUT_MS,
}: {
  /** Runs adb, and fails the host when it fails. */
  adb: (args: string[]) => Promise<RunResult>;
  /** Runs adb, whatever it answers. */
  tryAdb: (args: string[]) => Promise<RunResult>;
  appId: string;
  /** The static server's log. */
  requestLog: string;
  settleMs?: number;
  timeoutMs?: number;
}): Promise<string[]> => {
  const failures: string[] = [];
  const from = readFileSync(requestLog, 'utf8').length;
  const opened = (by: string) =>
    new RegExp(`[?&]opened=${by}\\b`).test(
      readFileSync(requestLog, 'utf8').slice(from),
    );
  /**
   * Asks until `answer` says yes, for as long as a tap has to open its page.
   */
  const waitFor = async (answer: () => Promise<boolean> | boolean) => {
    const deadline = Date.now() + timeoutMs;
    while (!(await answer())) {
      if (Date.now() >= deadline) return false;
      await delay(Math.min(1_000, timeoutMs));
    }
    return true;
  };
  const start = async (
    { carries, action, scheme }: Tap,
    target: string[],
    by: string,
    as: string[] = AS_ROOT,
  ) => {
    const route = `/opened?by=${by}`;
    const { output } = await tryAdb([
      'shell',
      ...as,
      'am',
      'start',
      ...target,
      ...(action === undefined ? [] : ['-a', action]),
      ...(scheme === undefined ? [] : ['-d', `'${scheme}:${route}'`]),
      ...extras(carries(route)),
    ]);
    return output.trim();
  };
  const stop = () => adb(['shell', 'am', 'force-stop', appId]);

  const [shortcut] = TAPS;
  const refused = await start(
    shortcut!,
    ['-n', `${appId}/${PRIVATE_NAME}`],
    'refused',
    [],
  );
  if (!refused.includes('Permission Denial')) {
    failures.push(
      `Android let adb's shell start ${PRIVATE_NAME}, which only the app itself may. It answered "${refused}".`,
    );
  }

  const untapped: string[] = ['refused'];
  for (const tap of TAPS) {
    const opens = async (where: 'closed' | 'open') => {
      const by = `${tap.name}-${where}`;
      const answer = await start(tap, tap.starts(appId), by);
      if (!(await waitFor(() => opened(by)))) {
        failures.push(
          `with the app ${where}, a tap on a ${tap.name} didn't open its page: no \`opened=${by}\` request in ${timeoutMs / 1000}s (see android-requests.log). Android answered "${answer}". An emulator image with Google Play has no \`su\`, which this needs.`,
        );
      }
    };
    /**
     * Sends the same intent to the activity's own name, as no tap does. -W
     * waits for the app's first screen, which the splash screen gives way to.
     */
    const opensNothing = async (where: 'closed' | 'open') => {
      const by = `${tap.name}-untapped-${where}`;
      untapped.push(by);
      await start(tap, ['-W', '-n', `${appId}/${OWN_NAME}`], by);
      await delay(settleMs);
    };
    await stop();
    await opensNothing('closed');
    await opens('open');
    await stop();
    await opens('closed');
    await opensNothing('open');
  }
  for (const by of untapped) {
    if (opened(by)) {
      failures.push(
        `the app opened a page that nobody tapped anything for (\`opened=${by}\` in android-requests.log).`,
      );
    }
  }

  // Firebase shows a push only while the app is out of sight, and Android only
  // one the person allowed. Before Android 13 there's no such permission.
  await tryAdb([
    'shell',
    'pm',
    'grant',
    appId,
    'android.permission.POST_NOTIFICATIONS',
  ]);
  await adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME']);
  await delay(settleMs);
  await tryAdb([
    'shell',
    ...AS_ROOT,
    'am',
    'broadcast',
    '-a',
    'com.google.android.c2dm.intent.RECEIVE',
    '-n',
    `${appId}/com.google.firebase.iid.FirebaseInstanceIdReceiver`,
    ...extras({
      'google.message_id': 'e2e-shown',
      'gcm.n.e': '1',
      'gcm.n.title': 'Pushed',
      route: '/opened?by=push-shown',
    }),
  ]);
  const sends = async () => {
    const { output } = await tryAdb([
      'shell',
      'dumpsys',
      'activity',
      '-a',
      'intents',
    ]);
    return output
      .split('\n')
      .some(
        (line) =>
          ` ${line.trim()} `.includes(`act=${PUSH_ACTION} `) &&
          ` ${line.trim()} `.includes(` pkg=${appId} `),
      );
  };
  if (!(await waitFor(sends))) {
    failures.push(
      `a tap on a push that Firebase shows wouldn't open its page: Android has no pending intent of ${appId}'s with the action ${PUSH_ACTION} (\`adb shell dumpsys activity -a intents\`).`,
    );
  }
  // An emulator a local run reuses starts its next one unasked.
  await tryAdb([
    'shell',
    'pm',
    'revoke',
    appId,
    'android.permission.POST_NOTIFICATIONS',
  ]);
  await stop();
  return failures;
};
