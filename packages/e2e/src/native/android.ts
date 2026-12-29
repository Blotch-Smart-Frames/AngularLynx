// cspell:words Hillsborough keyevent libserval sourceid syncadapter
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  check,
  runAllowFailure,
  type RunResult,
  start,
  step,
  stop,
} from '../process.ts';
import { HTTP_DATA } from '../static-server.ts';
import { photoPermissions, retryAdbForkFailure } from './adb.ts';
import { watchAnrDialogs } from './anr-dialogs.ts';
import { checkBackgroundRefresh } from './background-refresh.ts';
import { EXPLORER, getExplorer } from './explorer.ts';
import { checkLateScreenReader } from './late-screen-reader.ts';
import {
  flowsFor,
  type NativeHost,
  judgeFlow,
  LIBRARY_PHOTO,
  runFlows,
  type Shard,
} from './maestro.ts';
import { countColors } from './png.ts';
import { checkPrivateTaps } from './private-taps.ts';

/**
 * How long the Android layer waits for adb to see the emulator again after
 * Maestro lost it, and for it to answer between two sessions (see the
 * `recover` and `beforeSession` it gives runFlows).
 */
const RECOVER_TIMEOUT_MS = 120_000;

/**
 * How long a command has in the checks Maestro can't do: the background
 * refreshes', the taps' and the late screen reader's. Their own limits can't
 * end one that hangs, since they wait for each to answer. Starting the app
 * takes the longest.
 */
const CHECK_COMMAND_TIMEOUT_MS = 60_000;

/**
 * Layer 6 on Android: installs the app's own APK, or Lynx Explorer, on the
 * running emulator (CI starts it with android-emulator-runner) and runs the
 * same Maestro flows as iOS. `adb reverse` makes the host's static server,
 * which serves Explorer's bundle and the counter fixture's JSON, reachable at
 * the same localhost URL as on iOS.
 */
export const runOnAndroidEmulator = async ({
  host,
  port,
  artifactsDir,
  logFile,
  requestLog,
  shard,
}: {
  host: NativeHost;
  port: number;
  artifactsDir: string;
  logFile: string;
  /** What the app asked the static server for. */
  requestLog: string;
  /** Run only this part of the flows (see {@link Shard}). */
  shard?: Shard;
}) => {
  step(
    `Layer 6: Android emulator (${host.kind === 'shell' ? "the app's own build" : 'Lynx Explorer'})`,
  );
  const apk =
    host.kind === 'shell' ? host.binary : await getExplorer('android', logFile);
  const appId =
    host.kind === 'shell' ? host.appId : EXPLORER.android.packageName;
  /**
   * Runs `adb` with `args`, whatever it answers, failing the host only if
   * it's still running after `timeoutMs`.
   */
  const tryAdb = async (args: string[], timeoutMs?: number) => {
    const result = await runAllowFailure('adb', args, {
      cwd: process.cwd(),
      logFile,
      echo: false,
      ...(timeoutMs === undefined ? {} : { timeout: { ms: timeoutMs } }),
    });
    check(
      !result.timedOut,
      `\`adb ${args.join(' ')}\` was still running after ${(timeoutMs ?? 0) / 1000}s.`,
    );
    return result;
  };
  /**
   * Runs `adb` with `args`, failing the host if it fails, or if it's still
   * running after `timeoutMs`. Every setup command goes through adb's daemon
   * on the emulator, which can fail to start one when the emulator is short
   * of memory (see retryAdbForkFailure).
   */
  const adb = async (args: string[], timeoutMs?: number) => {
    const result = await retryAdbForkFailure(() => tryAdb(args, timeoutMs));
    check(
      result.code === 0,
      `\`adb ${args.join(' ')}\` exited with code ${result.code}. Its output is above.`,
    );
    return result;
  };
  await adb(['wait-for-device']);
  await adb(['install', '-r', apk]);
  // An install over an earlier run's app keeps the runtime permissions it
  // was granted, on an emulator a local run reuses. The location is revoked,
  // so each run starts unasked, as CI's fresh emulator does, and wifi.yaml
  // shows the location prompt the Wi-Fi and geolocation modules share. The
  // app's own build declares both (the harness asks for
  // permissions.location); revoking one that isn't granted does nothing.
  // The contacts permission is revoked for the same reason: contacts.yaml
  // picks a whole contact before getAll() asks for it, and checks that the
  // picker alone gives only the name. And the calendar's, so
  // calendar-events.yaml sees LynxCalendar ask.
  if (host.kind === 'shell') {
    for (const permission of [
      'android.permission.ACCESS_FINE_LOCATION',
      'android.permission.ACCESS_COARSE_LOCATION',
      'android.permission.READ_CONTACTS',
      'android.permission.READ_CALENDAR',
      'android.permission.WRITE_CALENDAR',
    ]) {
      await adb(['shell', 'pm', 'revoke', appId, permission]);
    }
    // And the photos', so photo-albums.yaml sees LynxPhotoAlbums ask.
    const { output: sdk } = await adb([
      'shell',
      'getprop',
      'ro.build.version.sdk',
    ]);
    for (const permission of photoPermissions(sdk)) {
      await adb(['shell', 'pm', 'revoke', appId, permission]);
    }
  }
  await addSampleContact(adb);
  await addSampleCalendar(adb);
  // The emulator's library is empty. MediaProvider indexes a file pushed to
  // shared storage when it's written; the broadcast covers older Androids.
  const photo = '/sdcard/Pictures/angular-lynx-e2e.jpg';
  await adb(['push', LIBRARY_PHOTO, photo]);
  await adb([
    'shell',
    'am',
    'broadcast',
    '-a',
    'android.intent.action.MEDIA_SCANNER_SCAN_FILE',
    '-d',
    `file://${photo}`,
  ]);
  const reversePorts = async () => {
    for (const reversed of new Set([port, HTTP_DATA.port])) {
      await adb(['reverse', `tcp:${reversed}`, `tcp:${reversed}`]);
    }
  };
  await reversePorts();
  await adb(['logcat', '-c']);
  const logcat = start('adb', ['logcat', '-v', 'time'], {
    cwd: process.cwd(),
    logFile: path.join(artifactsDir, `android-${host.kind}-logcat.log`),
    echo: false,
  });

  /**
   * For a Maestro run that hung. The PNG is written on the emulator and
   * pulled, because the harness reads a command's output as text, which
   * `adb exec-out screencap` would garble. Only a debugging aid, so it never
   * fails the host, and has a limit in case the emulator stopped answering.
   */
  const screenshot = async (file: string) => {
    const onDevice = '/data/local/tmp/angular-lynx-e2e.png';
    const options = {
      cwd: process.cwd(),
      logFile,
      echo: false,
      timeout: { ms: 60_000 },
    };
    let result = await runAllowFailure(
      'adb',
      ['shell', 'screencap', '-p', onDevice],
      options,
    );
    if (result.code === 0) {
      result = await runAllowFailure('adb', ['pull', onDevice, file], options);
    }
    if (result.code !== 0) {
      console.warn(
        `The screenshot ${path.basename(file)} failed (adb exited with code ${result.code}).`,
      );
    }
  };

  const failures: string[] = [];
  // Another app hung on the emulator would cover the app with its dialog.
  const stopWatchingAnrDialogs = watchAnrDialogs({ appId, logFile });
  try {
    const device = (await adb(['get-serialno'])).output.trim();
    const outcomes = await runFlows(flowsFor('android', host, shard), {
      device,
      platform: 'android',
      appId,
      host,
      outputDir: path.join(artifactsDir, `android-${host.kind}`),
      logFile,
      screenshot,
      // After Maestro lost the emulator (issue #1254), which went offline to
      // adb with Maestro's device server, and came back by itself. The next
      // Maestro session starts a new device server. adb's reverse ports live
      // in the emulator's adb daemon, which an offline emulator can have
      // restarted without them, so they're set again.
      // The wait has a limit: Maestro's own timeout ended with its session,
      // and an emulator that doesn't come back would otherwise hold the job
      // until GitHub's step limit. On that run it was back within a second.
      recover: async () => {
        await adb(['wait-for-device'], RECOVER_TIMEOUT_MS);
        await reversePorts();
      },
      // now-playing.yaml turns the app's notification access on in Settings,
      // and waits for that screen, which the app doesn't open once it has the
      // access. So it's taken away before each session: an attempt that
      // failed or hung after turning it on would fail the next one too. It
      // isn't a permission `pm` knows, and no other flow needs it.
      ...(host.kind === 'shell' && {
        beforeSession: async () => {
          await adb(
            [
              'shell',
              'cmd',
              'notification',
              'disallow_listener',
              `${appId}/dev.angularlynx.shell.NowPlayingListenerService`,
            ],
            RECOVER_TIMEOUT_MS,
          );
        },
      }),
    });
    for (const [flow, outcome] of outcomes) {
      const failure = judgeFlow(flow, 'android', outcome);
      if (failure) {
        failures.push(failure);
      }
    }
    // Once, on the first shard: together they take as long as eight flows.
    if (host.kind === 'shell' && (shard?.index ?? 1) === 1) {
      // Maestro lost the emulator's in a run (see `recover`).
      await reversePorts();
      failures.push(
        ...(await checkBackgroundRefresh({
          adb: (args) => adb(args, CHECK_COMMAND_TIMEOUT_MS),
          tryAdb: (args) => tryAdb(args, CHECK_COMMAND_TIMEOUT_MS),
          appId,
          requestLog,
          logcat: logcat.output,
        })),
        ...(await checkPrivateTaps({
          adb: (args) => adb(args, CHECK_COMMAND_TIMEOUT_MS),
          tryAdb: (args) => tryAdb(args, CHECK_COMMAND_TIMEOUT_MS),
          appId,
          requestLog,
        })),
      );
    }
    if (host.kind === 'shell') {
      failures.push(
        ...(await checkScreenColors({
          adb,
          appId,
          screenshot,
          file: path.join(artifactsDir, `android-${host.kind}-key-press.png`),
        })),
      );
    }
    // Once too, and last: it leaves Maestro's apps stopped.
    if (host.kind === 'shell' && (shard?.index ?? 1) === 1) {
      failures.push(
        ...(await checkLateScreenReader({
          adb: (args) => adb(args, CHECK_COMMAND_TIMEOUT_MS),
          tryAdb: (args) => tryAdb(args, CHECK_COMMAND_TIMEOUT_MS),
          appId,
          logFile,
          logcat: logcat.output,
        })),
      );
    }
  } finally {
    await stopWatchingAnrDialogs();
    stop(logcat.child);
    await runAllowFailure('adb', ['reverse', '--remove-all'], {
      cwd: process.cwd(),
      logFile,
      echo: false,
    });
  }

  const jsErrors = logcat
    .output()
    .split('\n')
    .filter(
      (line) =>
        /lynx/i.test(line) &&
        /\b(Uncaught|TypeError|ReferenceError|SyntaxError|RangeError)\b/.test(
          line,
        ),
    );
  if (jsErrors.length > 0) {
    failures.push(`The app logged JavaScript errors:\n${jsErrors.join('\n')}`);
  }
  return failures;
};

/**
 * Marks the contact {@link addSampleContact} adds, so a local run on the same
 * emulator replaces it rather than adding a second Kate Bell.
 */
const SAMPLE_CONTACT_SOURCE = 'angular-lynx-e2e';

/**
 * Adds the iOS Simulator's sample contact Kate Bell, with her two numbers, an
 * email, an address and a birthday, to the emulator's address book, which starts empty,
 * for contacts.yaml to pick. A local contact (no account), as one added on
 * the phone is. The shell user may write contacts through the provider once
 * the emulator's user is unlocked, as CI's always is.
 */
const addSampleContact = async (
  adb: (args: string[]) => Promise<RunResult>,
) => {
  const rawContacts = 'content://com.android.contacts/raw_contacts';
  const findId = async () =>
    /_id=(\d+)/.exec(
      (
        await adb([
          'shell',
          'content',
          'query',
          '--uri',
          rawContacts,
          '--projection',
          '_id',
          '--where',
          `"sourceid='${SAMPLE_CONTACT_SOURCE}'"`,
        ])
      ).output,
    )?.[1];
  // An earlier run's contact is replaced rather than kept, since a run
  // stopped between the inserts below leaves one without all its rows. As
  // a sync adapter, the delete removes the rows rather than marking them
  // deleted, so the replacement is the only Kate Bell.
  await adb([
    'shell',
    'content',
    'delete',
    '--uri',
    `"${rawContacts}?caller_is_syncadapter=true"`,
    '--where',
    `"sourceid='${SAMPLE_CONTACT_SOURCE}'"`,
  ]);
  await adb([
    'shell',
    'content',
    'insert',
    '--uri',
    rawContacts,
    '--bind',
    'account_type:n:',
    '--bind',
    'account_name:n:',
    '--bind',
    `sourceid:s:${SAMPLE_CONTACT_SOURCE}`,
  ]);
  const id = await findId();
  check(id !== undefined, "The emulator didn't keep the sample contact.");
  // Each row is the contact's name, a number, an email or an address, as
  // `mimetype` says; `data2` is its type (2 is mobile, 3 work, 2 home).
  // The quotes keep the spaces for the emulator's shell, which adb hands
  // the command to as one line.
  const rows = [
    [
      'vnd.android.cursor.item/name',
      "'Kate Bell'",
      'data2:s:Kate',
      'data3:s:Bell',
    ],
    ['vnd.android.cursor.item/phone_v2', "'(555) 564-8583'", 'data2:i:2'],
    ['vnd.android.cursor.item/phone_v2', "'(415) 555-3695'", 'data2:i:3'],
    ['vnd.android.cursor.item/email_v2', 'kate-bell@mac.com', 'data2:i:2'],
    [
      'vnd.android.cursor.item/postal-address_v2',
      "'165 Davis Street, Hillsborough, CA 94010'",
      'data2:i:2',
    ],
    // A birthday (3) without a year, as Android's contacts app writes one.
    ['vnd.android.cursor.item/contact_event', '--01-20', 'data2:i:3'],
  ];
  for (const [mimetype, value, ...more] of rows) {
    await adb([
      'shell',
      'content',
      'insert',
      '--uri',
      'content://com.android.contacts/data',
      '--bind',
      `raw_contact_id:i:${id}`,
      '--bind',
      `mimetype:s:${mimetype}`,
      '--bind',
      `data1:s:${value}`,
      ...more.flatMap((bind) => ['--bind', bind]),
    ]);
  }
};

/**
 * The account {@link addSampleCalendar}'s calendar is in, so a local run on
 * the same emulator replaces it rather than adding a second.
 */
const SAMPLE_CALENDAR_ACCOUNT = 'angular-lynx-e2e';

/**
 * Adds a local calendar (no account to sync, as a phone's own calendar is)
 * to the emulator, which has none, for calendar-events.yaml's
 * LynxCalendar.saveEvent() to save into: it saves in the first visible
 * calendar the person can add to, a primary one first, and fails without
 * one. Added as a sync adapter,
 * which only may make a calendar; the shell user may, as it may write the
 * contacts.
 */
const addSampleCalendar = async (
  adb: (args: string[]) => Promise<RunResult>,
) => {
  const calendars = `content://com.android.calendar/calendars?caller_is_syncadapter=true&account_name=${SAMPLE_CALENDAR_ACCOUNT}&account_type=LOCAL`;
  // Deleted as its sync adapter, which removes it and its events rather
  // than marking them deleted.
  await adb(['shell', 'content', 'delete', '--uri', `"${calendars}"`]);
  await adb([
    'shell',
    'content',
    'insert',
    '--uri',
    `"${calendars}"`,
    ...[
      `account_name:s:${SAMPLE_CALENDAR_ACCOUNT}`,
      'account_type:s:LOCAL',
      'name:s:E2E',
      'calendar_displayName:s:E2E',
      // CAL_ACCESS_OWNER: the person can add events to it.
      'calendar_access_level:i:700',
      'visible:i:1',
      'sync_events:i:1',
      'isPrimary:i:1',
      `ownerAccount:s:${SAMPLE_CALENDAR_ACCOUNT}`,
      'calendar_timezone:s:UTC',
    ].flatMap((bind) => ['--bind', bind]),
  ]);
  // `content insert` prints the provider's refusal and still exits 0, so
  // the calendar is looked for, as the sample contact is: without it the
  // flow would fail later, at saveEvent(), for a reason that isn't the app's.
  const found = await adb([
    'shell',
    'content',
    'query',
    '--uri',
    `"${calendars}"`,
    '--projection',
    '_id',
    '--where',
    `"account_name='${SAMPLE_CALENDAR_ACCOUNT}' AND calendar_access_level>=700"`,
  ]);
  check(
    /_id=\d+/.test(found.output),
    "The emulator didn't keep the sample calendar.",
  );
};

/**
 * The counter fixture's buttons' gray, `#e0e0e0`, and the same gray darkened
 * by Android's default focus highlight: a 12% black (`#1F000000`).
 */
const BUTTON_GRAY = '224,224,224';
const HIGHLIGHTED_BUTTON_GRAY = '197,197,197';
/**
 * The fill of the counter fixture's 24px `<svg>` circle, `#6366f1`, which no
 * other element on the page uses.
 */
const SVG_INDIGO = '99,102,241';

/**
 * Checks the colors the shell draws on the counter page, which Maestro can't
 * read, from screenshots taken after a key press.
 *
 * The `<svg>` circle must be drawn (issue #693). `xelement.yaml` finds the
 * `<svg>` by its accessibility label, which is there even when ServalSVG's
 * native library didn't load and nothing is drawn: `xelement-svg` used to
 * bring a ServalSVG with no x86_64 library, so on CI's x86_64 emulator every
 * `<svg>` was blank. The circle is about 450 pixels on a 320x640 screen at
 * 160 dpi (more on a denser one); the edges are antialiased, so a third of
 * that is enough.
 *
 * And the shell must draw the page's own colors after a key press (issue
 * #362). A key press takes the display out of touch mode, and the focusable
 * LynxView then takes focus. Android 8 and later draw a default focus
 * highlight over a focused view that doesn't style its own focus, which over
 * a full-screen LynxView made every color about 12% darker. Maestro can't
 * read colors, so this reads the screenshot itself: the buttons' `#e0e0e0`
 * must be on screen, and not darkened. (Darkened, the page's white would be
 * `#e0e0e0` too, so the first alone wouldn't do.)
 */
const checkScreenColors = async ({
  adb,
  appId,
  screenshot,
  file,
}: {
  adb: (args: string[]) => Promise<{ output: string }>;
  appId: string;
  screenshot: (file: string) => Promise<void>;
  file: string;
}): Promise<string[]> => {
  const component = (
    await adb([
      'shell',
      'cmd',
      'package',
      'resolve-activity',
      '--brief',
      '-a',
      'android.intent.action.MAIN',
      '-c',
      'android.intent.category.LAUNCHER',
      appId,
    ])
  ).output
    .trim()
    .split('\n')
    .at(-1)!
    .trim();
  await adb(['shell', 'am', 'start', '-S', '-W', '-n', component]);
  // Enter, as the keyboard's Enter key sends it: any typing or navigation key
  // leaves touch mode.
  await adb(['shell', 'input', 'keyevent', 'KEYCODE_ENTER']);
  let gray = 0;
  let highlighted = 0;
  let indigo = 0;
  // The page takes a moment to draw after the activity starts, and ServalSVG
  // draws on a thread of its own.
  for (let attempt = 0; attempt < 10; attempt++) {
    await delay(2_000);
    await screenshot(file);
    let colors: Map<string, number>;
    try {
      colors = countColors(readFileSync(file));
    } catch {
      // screenshot() has said why it failed; try again.
      continue;
    }
    gray = colors.get(BUTTON_GRAY) ?? 0;
    highlighted = colors.get(HIGHLIGHTED_BUTTON_GRAY) ?? 0;
    indigo = colors.get(SVG_INDIGO) ?? 0;
    if (gray > 2_000 && highlighted < 500 && indigo > 150) {
      return [];
    }
  }
  const failures: string[] = [];
  if (indigo <= 150) {
    failures.push(
      `the <svg> circle wasn't drawn: its #6366f1 covered ${indigo} pixels. ServalSVG's native library may be missing for the emulator's ABI; look for "libserval_svg.so" in the logcat (issue #693). The screenshot is ${path.basename(file)}.`,
    );
  }
  if (!(gray > 2_000 && highlighted < 500)) {
    failures.push(
      `after a key press, the app's colors were darkened: the buttons' #e0e0e0 covered ${gray} pixels and #c5c5c5, the same gray under Android's 12% black focus highlight, ${highlighted} (issue #362). The screenshot is ${path.basename(file)}.`,
    );
  }
  return failures;
};
