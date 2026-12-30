import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { REPO_ROOT } from '../../../release/src/packages.ts';
import { CheckError, runAllowFailure, type RunResult } from '../process.ts';
import { expectedMainThreadGlobals } from './main-thread-globals.ts';
import { countColors } from './png.ts';

export type Platform = 'ios' | 'android';

/**
 * What Layer 6 runs the bundle in: the app's own binary from
 * `ng build --platform` (what users ship), or Lynx Explorer opening the
 * bundle from a local server.
 */
export type NativeHost =
  | {
      readonly kind: 'shell';
      /** The .app or .apk `ng build --platform` wrote. */
      readonly binary: string;
      readonly appId: string;
      /** The iOS process name, for reading its log. */
      readonly processName: string;
    }
  | { readonly kind: 'explorer'; readonly bundleUrl: string };

/** A Maestro flow in packages/e2e/native/, and what it proves. */
export type Flow = {
  readonly file: string;
  readonly description: string;
  /**
   * Set, per platform, while a known bug makes this flow fail: the GitHub
   * issue that tracks it and what goes wrong. A failure is then only reported, and a pass fails the run, so the marker is removed
   * together with the fix (the same contract as Playwright's test.fail()).
   */
  readonly knownFailure?: Partial<Record<Platform, string>>;
  /**
   * The platform or host it runs on, or both, for a flow that can't run on
   * all of them.
   */
  readonly only?: {
    readonly platform?: Platform;
    readonly host?: NativeHost['kind'];
  };
  /**
   * How long the flow takes in CI's iOS job, in seconds: the median of its
   * passed runs there, without a restart after a device fault. CI splits the
   * flows between machines by these times ({@link splitIntoShards}), so a
   * shard holding the slow flows doesn't finish minutes after the others.
   * Every flow CI shards needs one (maestro.test.ts checks); a flow without
   * one counts as {@link DEFAULT_FLOW_SECONDS} until it has a time of its own.
   */
  readonly seconds?: number;
  /**
   * For a flow the device itself can hold up: reads the app's log after the
   * flow failed, and says what in it shows the device was at fault, or
   * returns undefined. The flow then runs once more in a new session (see
   * {@link runFlows}), or as many times as {@link deviceFaultRetries} says,
   * and fails the run only if it fails every time. Any failed flow runs
   * again once anyway (see {@link UNEXPLAINED_FAILURE}), so what a check
   * adds is its reason in the log, which saves digging through the
   * artifacts, and a retry even when more than half the session's flows
   * failed. The log is
   * the session's, so it can hold other flows' lines; `ran` is when this
   * flow ran, for a check that has to tell them apart. `systemLog` is the
   * simulator's whole log while this flow ran, as Maestro saves it, for a
   * check on another process, such as Settings, that the app's log leaves out.
   */
  readonly deviceFault?: DeviceFaultCheck;
  /**
   * How many times the flow runs again for a {@link deviceFault}, for a fault
   * one more run may not clear. {@link DEVICE_FAULT_RETRIES} by default.
   */
  readonly deviceFaultRetries?: number;
  /**
   * For what a flow can check only in its pixels: reads the colors of the
   * screenshots it took with `takeScreenshot`, by name, once Maestro passed
   * it, and says why the flow fails, or returns undefined. Maestro's own
   * assertions read the accessibility tree, which leaves out what has no
   * size, as a label Lynx sized to nothing but still draws.
   */
  readonly screenshots?: ScreenshotCheck;
};

/**
 * Reads a flow's screenshots (see {@link Flow.screenshots}): `colors` counts
 * the pixels of each color in the one named, keyed `"r,g,b"`, or is
 * undefined when the flow saved none by that name.
 */
export type ScreenshotCheck = (
  colors: (name: string) => ReadonlyMap<string, number> | undefined,
) => string | undefined;

/** When a flow ran, in milliseconds since the epoch. */
export type FlowWindow = { readonly start: number; readonly end: number };

/**
 * What a {@link DeviceFaultCheck} found: what it says the device did, or that
 * and `restart`, for a fault that lasts until the device restarts, so the
 * flow runs again only after {@link FlowRunOptions.recover}.
 */
export type DeviceFault =
  | string
  | { readonly reason: string; readonly restart: true };

/** Reads the app's log for a device fault (see {@link Flow.deviceFault}). */
export type DeviceFaultCheck = (
  appLog: string,
  ran?: FlowWindow,
  systemLog?: string,
) => DeviceFault | undefined;

/**
 * A WebKit process that took this long to start was held up by the
 * simulator rather than the app. They start in about a second (1.0 to 1.4s
 * on GitHub's macOS runners), and the slowest seen on a passing run was over
 * 10s on a busy Mac.
 */
const SLOW_WEBKIT_LAUNCH_SECONDS = 30;

/**
 * What WebKit logs once one of a web view's processes has started, with how
 * long it took: "WebContent process (0x1136080c0) took 62.843029 seconds to
 * launch".
 */
const WEBKIT_LAUNCH_LINE =
  /\b(WebContent|GPU|Networking) process \(0x[0-9a-f]+\) took (\d+(?:\.\d+)?) seconds to launch/g;

/**
 * The first WebKit process in `appLog` the simulator took over
 * {@link SLOW_WEBKIT_LAUNCH_SECONDS} to start, as a fault that needs a
 * restart, or undefined. On GitHub's macOS runners, about one iOS job in
 * fifteen has the simulator stall starting one of them for a minute or two
 * (issue #633: WebContent and GPU for 63s on the nightly of 2026-11-24,
 * Networking for 124s on a PR the day after), and the web view loads nothing
 * until then. The other web views in the same jobs, opened by later flows in
 * new app processes, started theirs in about a second.
 *
 * The stall can outlast a new Maestro session on the same boot, though. On
 * #1244's run 47578292422 (issue #1252), WebContent and GPU took 125s to
 * start, past webview.yaml's 2-minute wait, and in the flow's retry, nine
 * minutes later, they took 96s again: "WebContent process (0x1136d80c0) took
 * 96.427375 seconds to launch". That left the retry too little time, and it
 * failed too. So the retry runs on a restarted simulator.
 */
export const slowWebKitLaunch = (appLog: string): DeviceFault | undefined => {
  for (const [, process, seconds] of appLog.matchAll(WEBKIT_LAUNCH_LINE)) {
    if (Number(seconds) >= SLOW_WEBKIT_LAUNCH_SECONDS) {
      return {
        reason: `the simulator took ${Math.round(Number(seconds))}s to start WebKit's ${process} process`,
        restart: true,
      };
    }
  }
  return undefined;
};

/**
 * A system UI process that took this long to start was held up by the
 * simulator rather than the app. Each starts in under a second on GitHub's
 * macOS runners: the photo picker in 0.2 to 0.6s on the passing runs of
 * 2026-11-26, the document picker and the event editor in 0.1 to 0.5s, and
 * the rating prompt in 0.2s, on those of 2026-11-28, and the contact picker
 * in 0.4s on one of 2026-12-01.
 */
const SLOW_SYSTEM_UI_LAUNCH_SECONDS = 30;

/**
 * The time at the start of a `log stream` line, such as
 * "2026-11-26 16:57:23.922154+0000", in parts `Date` can read: the date, the
 * time to the millisecond (it can't take microseconds), and the offset's
 * hours and minutes.
 */
const LOG_LINE_TIME =
  /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d\.\d{3})\d*([+-]\d\d)(\d\d)/;

/**
 * The time of a `log stream` line, in milliseconds, or undefined.
 */
const logLineTime = (line: string): number | undefined => {
  const match = LOG_LINE_TIME.exec(line);
  if (!match) {
    return undefined;
  }
  const [, date, time, hours, minutes] = match;
  return Date.parse(`${date}T${time}${hours}:${minutes}`);
};

/**
 * The ID of the process that logged a `log stream` line: the column after
 * the activity ID ("0x5a3b24a            75118  0    myapp: ...").
 */
export const LOG_LINE_PROCESS = /^\S+ \S+\s+\S+\s+\S+\s+\S+\s+(\d+)\s/;

/**
 * A screen iOS draws in a process of its own, which the app hosts: what the
 * app logs when it asks the simulator for that process, and when the process
 * has started. Until it starts, the app shows the sheet empty, or nothing.
 */
type SystemUi = {
  /** What it is, for the message. */
  readonly name: string;
  readonly asked: RegExp;
  readonly started: RegExp;
};

/**
 * PHPickerViewController runs in com.apple.mobileslideshow.photospicker,
 * which PlugInKit starts for the app.
 */
const PHOTOS_PICKER: SystemUi = {
  name: 'the photo picker',
  asked:
    /\[com\.apple\.mobileslideshow\.photospicker\([^)]*\)\] activating plugin/,
  started:
    /\[com\.apple\.mobileslideshow\.photospicker\([^)]*\)\] got pid from ready request/,
};

/**
 * UIDocumentPickerViewController runs in
 * com.apple.DocumentManagerUICore.Service, which PlugInKit starts for the
 * app, as it does the photo picker's.
 */
const DOCUMENT_PICKER: SystemUi = {
  name: 'the document picker',
  asked:
    /\[com\.apple\.DocumentManagerUICore\.Service\([^)]*\)\] activating plugin/,
  started:
    /\[com\.apple\.DocumentManagerUICore\.Service\([^)]*\)\] got pid from ready request/,
};

/**
 * EKEventEditViewController runs in the EventKitUIRemoteUIExtension
 * extension, which RunningBoard launches for the app. The app asks for it
 * three times as it sets up the editor; the first is the one that starts it.
 */
const EVENT_EDITOR: SystemUi = {
  name: 'the event editor',
  asked:
    /Sending launch request: <RBSLaunchRequest\| extension<com\.apple\.calendar\.EventKitUIRemoteUIExtension\b/,
  started:
    /Starting death monitoring for handle \[extension<com\.apple\.calendar\.EventKitUIRemoteUIExtension\b/,
};

/**
 * SKStoreReviewController's prompt runs in the StoreKitUIService view
 * service, which the app asks the system's shell to open.
 */
const RATING_PROMPT: SystemUi = {
  name: 'the rating prompt',
  asked:
    /Asking defaultShell to open app \w+ com\.apple\.ios\.StoreKitUIService\b/,
  started: /Linking to pid=\d+ for com\.apple\.ios\.StoreKitUIService\b/,
};

/**
 * CNContactPickerViewController runs in
 * com.apple.ContactsUI.ContactsViewService, which PlugInKit starts for the
 * app, as it does the photo picker's. Until it starts, the app shows no
 * picker at all, and ContactsUI logs "Contact picker delayed appearance timed
 * out" every 10 seconds.
 */
const CONTACTS_PICKER: SystemUi = {
  name: 'the contact picker',
  asked:
    /\[com\.apple\.ContactsUI\.ContactsViewService\([^)]*\)\] activating plugin/,
  started:
    /\[com\.apple\.ContactsUI\.ContactsViewService\([^)]*\)\] got pid from ready request/,
};

/**
 * A {@link Flow.deviceFault} that says so when the simulator took over
 * {@link SLOW_SYSTEM_UI_LAUNCH_SECONDS} to start `ui`'s process in `appLog`,
 * or hadn't started it that long after the app asked; otherwise undefined.
 *
 * On GitHub's macOS runners the simulator sometimes stalls starting these
 * processes, as it does WebKit's: the photo picker's for 132s on a PR's run
 * of 2026-11-26 (issue #672), the document picker's for 22s and the event
 * editor's for 15s on runs of 2026-11-28 (issue #987), and the contact
 * picker's for 35s on a PR's run of 2026-12-01 (issue #1115), each starting
 * in under a second on other runs. The app shows the sheet empty or not
 * at all until then, and the flows waiting on it failed. Closing and reopening
 * it doesn't help: the app asks for the process once, and every sheet it opens
 * waits for that one.
 *
 * The simulator creates the process as soon as it's asked, and the launch
 * call returns late, for every process it's starting at the time: on a PR's
 * run of 2026-12-29, the contact picker's took 62s twice, and a daemon's,
 * created just before it, came back in the same second. Maestro looking at
 * the screen isn't the cause, as the simulator starts other processes on time
 * while it looks as often.
 *
 * Only each app process's first request counts, up to its first start: the
 * event editor's later requests come once its process is up. The process may
 * still be starting when the session ends, or when a later flow's launchApp
 * stops the app, so a request with no start after it counts too, timed to
 * the requesting app process's own last line: it keeps logging while it waits
 * (XCTest answers Maestro's queries in it), and another process's lines,
 * such as a later flow's, say nothing about how long it waited.
 */
const slowSystemUiLaunch =
  (ui: SystemUi): DeviceFaultCheck =>
  (appLog) => {
    const requested = new Map<string, number>();
    const started = new Set<string>();
    const lastLine = new Map<string, number>();
    const slow = (seconds: number) => seconds >= SLOW_SYSTEM_UI_LAUNCH_SECONDS;
    for (const line of appLog.split('\n')) {
      const time = logLineTime(line);
      if (time === undefined) {
        continue;
      }
      const process = LOG_LINE_PROCESS.exec(line)?.[1];
      if (process === undefined) {
        continue;
      }
      lastLine.set(process, time);
      if (started.has(process)) {
        continue;
      }
      if (ui.asked.test(line)) {
        if (!requested.has(process)) {
          requested.set(process, time);
        }
      } else if (ui.started.test(line)) {
        const asked = requested.get(process);
        if (asked !== undefined) {
          const seconds = (time - asked) / 1000;
          if (slow(seconds)) {
            return `the simulator took ${Math.round(seconds)}s to start ${ui.name}'s process`;
          }
          started.add(process);
        }
      }
    }
    for (const [process, asked] of requested) {
      if (started.has(process)) {
        continue;
      }
      const seconds = ((lastLine.get(process) ?? asked) - asked) / 1000;
      if (slow(seconds)) {
        return `the simulator hadn't started ${ui.name}'s process ${Math.round(seconds)}s after the app asked for it`;
      }
    }
    return undefined;
  };

export const slowPhotosPickerLaunch = slowSystemUiLaunch(PHOTOS_PICKER);
export const slowDocumentPickerLaunch = slowSystemUiLaunch(DOCUMENT_PICKER);
export const slowEventEditorLaunch = slowSystemUiLaunch(EVENT_EDITOR);
export const slowRatingPromptLaunch = slowSystemUiLaunch(RATING_PROMPT);
export const slowContactsPickerLaunch = slowSystemUiLaunch(CONTACTS_PICKER);

/**
 * What ContactsUI logs in the app while a contact picker the app showed
 * hasn't appeared, once every {@link CONTACTS_PICKER_LATE_SECONDS}: "Contact
 * picker delayed appearance timed out - YES".
 */
const CONTACTS_PICKER_LATE = /\bContact picker delayed appearance timed out\b/;

/** How often ContactsUI logs {@link CONTACTS_PICKER_LATE}, in seconds. */
const CONTACTS_PICKER_LATE_SECONDS = 10;

/**
 * The longest gap, in milliseconds, between two {@link CONTACTS_PICKER_LATE}
 * lines that belong to the same wait: ContactsUI logs them 10.0s apart, and
 * a picker the app shows again logs its first one 10s after that, so no
 * sooner than the person could pick from the last one and the app reopen it.
 */
const CONTACTS_PICKER_LATE_GAP_MS = (CONTACTS_PICKER_LATE_SECONDS + 1) * 1000;

/**
 * A {@link Flow.deviceFault} that says so when ContactsUI's own lines in
 * `appLog` show a contact picker the app showed still hadn't appeared
 * {@link SLOW_SYSTEM_UI_LAUNCH_SECONDS} later; otherwise undefined.
 *
 * {@link slowContactsPickerLaunch} times the picker's process only until
 * PlugInKit has its pid, and the simulator can stall after that too. On a
 * PR's run of 2026-12-04 it took 23s to get the pid, 8s more until the
 * process was ready for the app, and the picker appeared about 41s after the
 * app showed it, past the 30s contacts.yaml waited then. ContactsUI logged
 * that it was late at 10, 20 and 30s. On passing runs it appears in 15s or
 * less, so ContactsUI logs it once at most.
 *
 * Each picker the app shows waits on its own, so only a run of lines 10s
 * apart from one app process counts: three pickers each a little late add up
 * to no 30s wait.
 */
export const lateContactsPicker: DeviceFaultCheck = (appLog) => {
  const waits = new Map<string, { count: number; last: number }>();
  for (const line of appLog.split('\n')) {
    if (!CONTACTS_PICKER_LATE.test(line)) {
      continue;
    }
    const time = logLineTime(line);
    const process = LOG_LINE_PROCESS.exec(line)?.[1];
    if (time === undefined || process === undefined) {
      continue;
    }
    const previous = waits.get(process);
    const count =
      previous && time - previous.last <= CONTACTS_PICKER_LATE_GAP_MS
        ? previous.count + 1
        : 1;
    waits.set(process, { count, last: time });
    const seconds = count * CONTACTS_PICKER_LATE_SECONDS;
    if (seconds >= SLOW_SYSTEM_UI_LAUNCH_SECONDS) {
      return `the contact picker hadn't appeared ${seconds}s after the app showed it`;
    }
  }
  return undefined;
};

/**
 * An app iOS runs in a process of its own, outside the app, so the app's log
 * leaves its start out: Settings, or a sheet iOS shows over the app.
 */
type SystemApp = {
  /** Whose process it is, for the message: "Settings'". */
  readonly whose: string;
  /** Its bundle ID, where `*` stands for any part of one. */
  readonly bundleId: string;
  /**
   * What RunningBoard calls it: `app` for an app, `osservice` for a system
   * service with a UI, as the share sheet's, and `xpcservice` for an app
   * extension, as the app's Share Extension. Defaults to `app`.
   */
  readonly kind?: 'app' | 'osservice' | 'xpcservice';
};

/** Settings, which the app opens on its own page (openAppSettings()). */
const SETTINGS: SystemApp = {
  whose: "Settings'",
  bundleId: 'com.apple.Preferences',
};

/**
 * iOS 27's "How do you want to share contacts?" sheet, which comes up after
 * the app asks for the address book.
 */
const CONTACTS_SHARE_SHEET: SystemApp = {
  whose: "the contacts share sheet's",
  bundleId: 'com.apple.ContactsUI.LimitedAccessPromptView',
};

/** The share sheet LynxShare.share() shows, a system service of its own. */
const SHARE_SHEET: SystemApp = {
  whose: "the share sheet's",
  bundleId: 'com.apple.sharinguiservice',
  kind: 'osservice',
};

/**
 * The app's Share Extension, which iOS starts when the person picks the app
 * in the share sheet. Its bundle ID is the app's with `.ShareExtension` after
 * it, and a device fault isn't told the app's.
 */
const SHARE_EXTENSION: SystemApp = {
  whose: "the app's Share Extension's",
  bundleId: '*.ShareExtension',
  kind: 'xpcservice',
};

/** SpringBoard ending a process whose launch overran its watchdog. */
const WATCHDOG_KILL =
  /Received termination request: .*"watchdog provision violated"/;

/**
 * A {@link Flow.deviceFault} that says so when the simulator took
 * {@link SLOW_SYSTEM_UI_LAUNCH_SECONDS} or more to give `app` a process after
 * RunningBoard created its launch job, in `systemLog`, or hadn't given it one
 * that long after, by the log's last line, or SpringBoard's launch watchdog
 * killed the process it gave; otherwise undefined. `app` runs in
 * a process of its own, which the app's log leaves out, so this reads the
 * simulator's whole log for the flow.
 *
 * RunningBoard logs "Creating and launching job for:
 * app<com.apple.Preferences((null))>" as it starts, and once `app` has a
 * process, FrontBoard names it with its ID in every line about it:
 * "[app<com.apple.Preferences>:19109] Bootstrap success!".
 *
 * On GitHub's macOS runners Settings gets its process within a tenth of a
 * second (0.06s on run 47532492711's passing app-settings.yaml), and
 * sometimes much later: over 15s on the runs in #1173, which app-settings.yaml
 * now waits 60s for. On run 47527250038 (#1232, issue #1241) it never got one:
 * RunningBoard created the job at 14:37:05 and no line named a Settings
 * process for the rest of the flow, a minute later. The contacts share sheet
 * started 62s late on the runs in #1212, and on run 47575288191 (#1243, issue
 * #1251) never: no process 97s after its job. The share sheet's service got
 * its process 0.05s after its job on run 47572468365 (#1242), and none in the
 * 21s share-target.yaml then waited on run 47583904854 (#1243, issue #1253).
 * The app's Share Extension got its process 0.07s after its job on run
 * 47780432561 (#1266), and none in the 24s to the end of share-target.yaml
 * on run 47830799664 (#1266, issue #1267).
 *
 * An extension's identity also names the app it runs for, and RunningBoard
 * writes its pid after the whole identity: "[xpcservice<com.example.myapp.
 * ShareExtension([app<com.example.myapp((null))>:30253])>{vt hash: 0}
 * {definition:com.example.myapp.ShareExtension[extension][client]}:30515]".
 *
 * A process can start and still not finish launching: SpringBoard gives an
 * app's launch 30 seconds, and kills it when it runs over. On run
 * 47655828556 (#1261, issue #1262) the contacts share sheet got its process
 * 0.4s after its job, and SpringBoard's watchdog killed it 31s later:
 * "[app<com.apple.ContactsUI.LimitedAccessPromptView>:35328] Received
 * termination request: <FBSProcessTerminationRequest: …; label: "watchdog
 * provision violated"; …>". iOS then read the sheet as refused, and the app
 * saw the contacts denied. That's the simulator stalling the launch, as
 * when the process never starts, so it's a device fault too.
 *
 * Whether it would start in a new
 * session on the same boot isn't known, so that case restarts the simulator,
 * as {@link unansweredPhotoSave} does for a daemon that stays stuck.
 */
const slowSystemAppLaunch = (app: SystemApp): DeviceFaultCheck => {
  const kind = app.kind ?? 'app';
  const bundleId = app.bundleId
    .replaceAll('.', '\\.')
    .replaceAll('*', '[\\w.-]+');
  const id = `${kind}<${bundleId}`;
  const job = new RegExp(`Creating and launching job for: ${id}\\b`);
  const started =
    kind === 'xpcservice'
      ? new RegExp(`\\[${id}\\(.*\\}:\\d+\\]`)
      : new RegExp(`\\b${id}>:\\d+`);
  return (_appLog, _ran, systemLog = '') => {
    let asked: number | undefined;
    let startedAt: number | undefined;
    // A late start alone is retried as it is, but the same process can then
    // overrun SpringBoard's watchdog, which needs a restart, so the scan
    // reads on before reporting it.
    let slowStart: string | undefined;
    let last: number | undefined;
    for (const line of systemLog.split('\n')) {
      const time = logLineTime(line);
      if (time === undefined) {
        continue;
      }
      last = time;
      if (asked === undefined) {
        if (job.test(line)) {
          asked = time;
        }
      } else if (startedAt === undefined) {
        if (started.test(line)) {
          const seconds = (time - asked) / 1000;
          if (seconds >= SLOW_SYSTEM_UI_LAUNCH_SECONDS) {
            slowStart = `the simulator took ${Math.round(seconds)}s to start ${app.whose} process`;
          }
          startedAt = time;
        }
      } else if (started.test(line) && WATCHDOG_KILL.test(line)) {
        return {
          reason: `SpringBoard's launch watchdog killed ${app.whose} process ${Math.round((time - startedAt) / 1000)}s after it started`,
          restart: true,
        };
      }
    }
    if (asked === undefined || last === undefined || startedAt !== undefined) {
      return slowStart;
    }
    const seconds = (last - asked) / 1000;
    return seconds >= SLOW_SYSTEM_UI_LAUNCH_SECONDS
      ? {
          reason: `the simulator hadn't started ${app.whose} process ${Math.round(seconds)}s after it was asked for`,
          restart: true,
        }
      : undefined;
  };
};

export const slowSettingsLaunch = slowSystemAppLaunch(SETTINGS);
export const slowContactsShareSheetLaunch =
  slowSystemAppLaunch(CONTACTS_SHARE_SHEET);
export const slowShareSheetLaunch = slowSystemAppLaunch(SHARE_SHEET);
export const slowShareExtensionLaunch = slowSystemAppLaunch(SHARE_EXTENSION);

/**
 * A Metal compiler the simulator hadn't started this long after the app
 * asked for it was held up by the simulator rather than the app. It starts
 * in about a second on GitHub's macOS runners (1.1 to 1.4s on the passing
 * runs of 2026-11-27 and 2026-11-28), and the flows that reach it wait 15
 * seconds for what it holds up, so the limit sits under that.
 */
const STALLED_METAL_COMPILER_SECONDS = 10;

/**
 * What Metal logs in the app as it starts compiling a shader, with the app's
 * process ID ("1234  0    myapp: (Metal) Metal Compiling Shader"), and what
 * the simulator's MTLCompilerService logs as it begins a compile for it
 * ("Compilation BEGIN (ParentProcessName=myapp_1234)"). The app's log has
 * the second because the iOS host's log stream takes in MTLCompilerService's
 * lines that name the app (see runIosHost in ios.ts).
 */
const METAL_COMPILE_REQUEST_LINE = /: \(Metal\) Metal Compiling Shader$/;
const METAL_COMPILE_BEGIN_LINE =
  /Compilation BEGIN \(ParentProcessName=[^)]*_(\d+)\)/;

/**
 * Says so when an app process in `appLog` asked the simulator's Metal
 * compiler for shaders while the flow ran (`ran`), and the compiler hadn't
 * begun compiling for it {@link STALLED_METAL_COMPILER_SECONDS} later, or by
 * that process's last line; otherwise undefined. Only a request in the flow's
 * own time counts, and without that time nothing does: eight flows take this
 * check, and the log holds the whole session, so another flow's stall would
 * otherwise give a flow that failed for its own reasons a second run.
 *
 * The first WebGL context an app makes after the simulator boots has ANGLE
 * build its Metal shaders from source, through MTLCompilerService, which the
 * simulator starts for the app. On GitHub's macOS runners it sometimes never
 * started it (issue #890: on 2026-11-27 and 2026-11-28 the first flow to open
 * the canvas page, linking.yaml, connected and waited 18 seconds with nothing
 * started). ANGLE waits for it on Lynx's engine thread, where Angular runs, so
 * the canvas page shows none of its results and the app answers no tap:
 * linking.yaml's "Open linking" did nothing. The next flow, in a new app
 * process, got its compiler in about a second, and later ones find the
 * shaders cached and compile nothing.
 *
 * Only a process's first compile counts: once the compiler has started for
 * it, a later compile is no stall, however long after the first it comes. A
 * process that's stuck keeps logging while it waits (XCTest answers Maestro's
 * queries in it, about 100 lines a second on the failing runs), so its own
 * last line is how long it waited. That's its own rather than the log's last
 * line, since a later flow's launchApp may stop a process just after it asked,
 * and the session's log runs on through the flows after it.
 */
export const stalledMetalCompiler = (
  appLog: string,
  ran?: FlowWindow,
): string | undefined => {
  if (ran === undefined) {
    return undefined;
  }
  // Each app process's first request that hasn't begun, and its last line.
  const waiting = new Map<string, number>();
  const started = new Set<string>();
  const lastLine = new Map<string, number>();
  for (const line of appLog.split('\n')) {
    const time = logLineTime(line);
    if (time === undefined) {
      continue;
    }
    const begun = METAL_COMPILE_BEGIN_LINE.exec(line)?.[1];
    if (begun !== undefined) {
      const asked = waiting.get(begun);
      if (asked !== undefined) {
        const seconds = (time - asked) / 1000;
        if (seconds >= STALLED_METAL_COMPILER_SECONDS) {
          return `the simulator took ${Math.round(seconds)}s to start compiling the app's Metal shaders`;
        }
        waiting.delete(begun);
      }
      started.add(begun);
      continue;
    }
    const process = LOG_LINE_PROCESS.exec(line)?.[1];
    if (process === undefined) {
      continue;
    }
    lastLine.set(process, time);
    if (
      METAL_COMPILE_REQUEST_LINE.test(line) &&
      time >= ran.start &&
      time <= ran.end &&
      !started.has(process) &&
      !waiting.has(process)
    ) {
      waiting.set(process, time);
    }
  }
  for (const [process, asked] of waiting) {
    const seconds = ((lastLine.get(process) ?? asked) - asked) / 1000;
    if (seconds >= STALLED_METAL_COMPILER_SECONDS) {
      return `the simulator hadn't started compiling the app's Metal shaders ${Math.round(seconds)}s after the app asked for it`;
    }
  }
  return undefined;
};

/**
 * A photo library add the simulator's Photos daemon hadn't answered
 * this long after the app sent it was held up by the simulator rather than
 * the app. It answers in under a second (0.2s on a passing run of
 * 2026-11-28, 0.1s on a local Simulator), and save-photo.yaml's page gives up
 * after 20 seconds, so the limit sits under that.
 */
const UNANSWERED_PHOTO_SAVE_SECONDS = 15;

/**
 * What PhotoKit logs in the app for each `performChanges` it sends to
 * the Photos daemon, and for its reply, both with the change's ID.
 */
const PHOTO_CHANGE_SENT = /PhotoKit changes: \[([0-9A-F-]+)\] Request sent\b/;
const PHOTO_CHANGE_REPLIED =
  /PhotoKit changes: \[([0-9A-F-]+)\] Reply received\b/;

/**
 * Says so when a photo library change the app sent in `appLog` got no reply
 * for {@link UNANSWERED_PHOTO_SAVE_SECONDS}, by the sending process's own
 * last line or the reply's arrival; otherwise undefined. With `ran`, only a
 * change sent while the flow ran counts.
 *
 * On GitHub's iOS 27.2 Simulator, the Photos daemon sometimes takes an add and never
 * answers it (runs 46191432671, 46200203580 and 46204301352 of 2026-11-28 and
 * 2026-11-29, #927): it logged "Request received" and nothing more, while
 * other runs of the same commit replied in 70ms. It stays stuck for the rest
 * of the boot: the run that saved three times sent two more adds, and the daemon
 * never logged receiving them. So this asks for a restart, and the flow runs
 * again on a simulator booted afresh.
 *
 * What holds it up is the daemon rebuilding the library's thumbnails (the
 * simulator's sample photos and the harness's): each stuck add came while it
 * had started "Rebuilding thumbs for batch of 6 assets" and opened a
 * VideoToolbox tile decompression session, which never finished, and each
 * answered add came without one (#1041). That happened on the first boot in
 * 21 of 33 iOS jobs from 2026-11-27 to 2026-11-29, and on the restarted one in
 * 3 of 21. Restarting only the daemon didn't help: it began the same rebuild.
 *
 * The rebuild came from the runtime's sample photos, whose thumbnails iOS 27
 * migrates and rebuilds on the first boot, HEIC included, so the harness now
 * empties a new simulator's library before it boots (emptySamplePhotoLibrary
 * in ios.ts, #1053). Since then no shard has restarted for it. This check
 * stays for a stall that has another cause.
 */
export const unansweredPhotoSave: DeviceFaultCheck = (appLog, ran) => {
  const sent = new Map<string, { time: number; process: string }>();
  const lastLine = new Map<string, number>();
  const stuck = (seconds: number) => seconds >= UNANSWERED_PHOTO_SAVE_SECONDS;
  const fault = (reason: string): DeviceFault => ({ reason, restart: true });
  for (const line of appLog.split('\n')) {
    const time = logLineTime(line);
    if (time === undefined) {
      continue;
    }
    const process = LOG_LINE_PROCESS.exec(line)?.[1];
    if (process === undefined) {
      continue;
    }
    lastLine.set(process, time);
    const request = PHOTO_CHANGE_SENT.exec(line)?.[1];
    if (request !== undefined) {
      if (ran === undefined || (time >= ran.start && time <= ran.end)) {
        sent.set(request, { time, process });
      }
      continue;
    }
    const reply = PHOTO_CHANGE_REPLIED.exec(line)?.[1];
    const asked = reply === undefined ? undefined : sent.get(reply);
    if (reply !== undefined && asked !== undefined) {
      const seconds = (time - asked.time) / 1000;
      if (stuck(seconds)) {
        return fault(
          `the simulator's Photos daemon took ${Math.round(seconds)}s to answer the app's photo library change`,
        );
      }
      sent.delete(reply);
    }
  }
  for (const { time, process } of sent.values()) {
    const seconds = ((lastLine.get(process) ?? time) - time) / 1000;
    if (stuck(seconds)) {
      return fault(
        `the simulator's Photos daemon hadn't answered the app's photo library change ${Math.round(seconds)}s after the app sent it`,
      );
    }
  }
  return undefined;
};

/**
 * A {@link Flow.deviceFault} that finds whichever of `checks` comes first.
 */
const anyDeviceFault =
  (...checks: DeviceFaultCheck[]): DeviceFaultCheck =>
  (appLog, ran, systemLog) => {
    for (const check of checks) {
      const fault = check(appLog, ran, systemLog);
      if (fault) {
        return fault;
      }
    }
    return undefined;
  };

// No flow is a known failure on any platform. Android used to fail both flows
// because Maestro couldn't see flattened Lynx elements, which the fixtures now
// avoid (fixtures/counter.ts), and the iOS lazy route failed because Angular's
// Router skipped every navigation without a `URL` global (now polyfilled by
// the runtime).
/**
 * The color of display-none.ts's labels (its `LABEL`), as `countColors` keys
 * it. Nothing else on the screen has it.
 */
export const DISPLAY_NONE_LABEL = '255,0,255';

/**
 * The color of the label display-none.yaml's page keeps shown, under a
 * class that hides it and a later one that shows it: display-none.ts's
 * KEPT, as `r,g,b`.
 */
export const DISPLAY_NONE_KEPT = '0,255,255';

/**
 * A screen's worth of text in a color covers thousands of pixels at 3x; a
 * hundred keeps a few antialiased edges from passing for labels.
 */
const SHOWN_PIXELS = 100;

/**
 * Checks display-none.yaml's screenshots: the labels' color covers some
 * pixels while they're shown, so the check can see them, and none once
 * they're hidden, and the kept label's covers some in both. Lynx for iOS
 * drew the hidden labels at the top left of their container, where nothing
 * clipped them.
 */
export const displayNoneLabels: ScreenshotCheck = (colors) => {
  const shown = colors('display-none-shown');
  const hidden = colors('display-none-hidden');
  if (!shown || !hidden) {
    return 'the flow saved no display-none-shown or display-none-hidden screenshot';
  }
  const shownPixels = shown.get(DISPLAY_NONE_LABEL) ?? 0;
  if (shownPixels < SHOWN_PIXELS) {
    return `the shown labels' ${DISPLAY_NONE_LABEL} covered only ${shownPixels} pixels in display-none-shown.png, too few to tell whether hidden ones are drawn: has display-none.ts's LABEL changed?`;
  }
  const hiddenPixels = hidden.get(DISPLAY_NONE_LABEL) ?? 0;
  if (hiddenPixels > 0) {
    return `text in a display: none element was drawn: the labels' ${DISPLAY_NONE_LABEL} covered ${hiddenPixels} pixels in display-none-hidden.png, at the top left of their container (Lynx for iOS sizes them to nothing and draws them anyway; the runtime adds visibility: hidden to an element laid out as display: none for it)`;
  }
  for (const [name, screenshot] of [
    ['display-none-shown', shown],
    ['display-none-hidden', hidden],
  ] as const) {
    const keptPixels = screenshot.get(DISPLAY_NONE_KEPT) ?? 0;
    if (keptPixels < SHOWN_PIXELS) {
      return `the kept label's ${DISPLAY_NONE_KEPT} covered only ${keptPixels} pixels in ${name}.png: an element whose winning rule shows it was hidden as though display: none won`;
    }
  }
  return undefined;
};

/**
 * The color of the view pay.ts's `<pay-button>` lies on, and covers when it's
 * drawn. Nothing else on the screen has it.
 */
export const PAY_BUTTON_BACKDROP = '255,0,255';

/**
 * The color of the view beside it, as tall and half as wide, so the check
 * needs neither the button's size nor the screen's density.
 */
export const PAY_BUTTON_HALF = '0,255,255';

/**
 * Fails when pay.yaml's `<pay-button>` drew nothing. Its element is on the
 * page with its size either way: the drawing is the platform's, and Google's
 * library has more than one way to draw none (PayButtonUI.kt). The corners are
 * round and a platform may leave a margin, so some of the view under the
 * button still shows, but less than half.
 */
export const payButtonDrawn: ScreenshotCheck = (colors) => {
  const page = colors('pay');
  if (!page) {
    return 'the flow saved no pay screenshot';
  }
  const half = page.get(PAY_BUTTON_HALF) ?? 0;
  if (half < SHOWN_PIXELS) {
    return `the view beside <pay-button> covered only ${half} pixels of ${PAY_BUTTON_HALF} in pay.png, too few to tell whether the button is drawn: has pay.ts changed?`;
  }
  const bare = page.get(PAY_BUTTON_BACKDROP) ?? 0;
  return bare < half
    ? undefined
    : `<pay-button> wasn't drawn: ${bare} pixels of the ${PAY_BUTTON_BACKDROP} under it show in pay.png, and half its size is ${half}`;
};

export const FLOWS: readonly Flow[] = [
  {
    file: 'app.yaml',
    description: 'renders and handles taps',
    seconds: 16,
  },
  {
    file: 'lazy-route.yaml',
    seconds: 19,
    description: 'loads a lazy route from a routerLink',
  },
  {
    file: 'xelement.yaml',
    seconds: 23,
    description: "renders XElement's input, svg and overlay",
  },
  {
    file: 'main-thread.yaml',
    seconds: 16,
    description:
      'runs a main-thread handler beside a template one, and removes it set to null',
  },
  {
    file: 'background.yaml',
    seconds: 21,
    description: 'runs Angular once and reaches the background thread',
  },
  {
    file: 'gestures.yaml',
    seconds: 30,
    description:
      'measures a pan from the touch and ends a fling, again once the swiped element is put back',
  },
  {
    file: 'http.yaml',
    seconds: 10,
    description: 'loads JSON with HttpClient and httpResource',
  },
  {
    file: 'back-button.yaml',
    description: 'goes back a screen with the back button',
    // Only the app's own Android build has a back handler the runtime turns
    // on (AngularLynxShell in the Android template). iOS has no back button,
    // and Lynx Explorer's leaves the page.
    only: { platform: 'android', host: 'shell' },
  },
  {
    file: 'array-slots.yaml',
    seconds: 15,
    description: 'collects what pop() and splice() took out of an array',
  },
  {
    file: 'storage.yaml',
    seconds: 23,
    description: 'keeps local and secure storage after a restart',
    // Only the app's own builds have the storage modules. Lynx Explorer keeps
    // the values in memory, which a restart empties.
    only: { host: 'shell' },
  },
  {
    file: 'clipboard.yaml',
    seconds: 14,
    description: 'copies text to the clipboard and reads it back',
    // Only the app's own builds have the clipboard module. Lynx Explorer
    // rejects the copy.
    only: { host: 'shell' },
  },
  {
    file: 'file-picker.yaml',
    seconds: 29,
    description: "opens the platform's document picker and closes it",
    // Only the app's own builds have the file picker module, and only with
    // angular.json's filePicker, which the harness sets. In Lynx Explorer,
    // pick() rejects with unavailable.
    only: { host: 'shell' },
    deviceFault: slowDocumentPickerLaunch,
  },
  {
    file: 'store-review.yaml',
    seconds: 29,
    description: "asks for the store's rating prompt, which iOS shows",
    // Only the app's own builds have the store review module, and only
    // with angular.json's storeReview, which the harness sets. Lynx
    // Explorer has none, and request() resolves without a prompt.
    only: { host: 'shell' },
    deviceFault: slowRatingPromptLaunch,
  },
  {
    file: 'apple-sign-in.yaml',
    seconds: 22,
    description:
      "opens Sign in with Apple's sheet, which iOS answers with its Apple Account alert",
    // Only the app's own iOS build has the module, and only with
    // angular.json's signInWithApple, which the harness sets. Lynx Explorer
    // and Android have none.
    only: { platform: 'ios', host: 'shell' },
  },
  {
    file: 'google-sign-in.yaml',
    seconds: 22,
    description:
      "starts Google's sign-in through Google's SDK, which iOS asks about first",
    // Only the app's own builds have the module, and only with angular.json's
    // googleSignIn, which the harness sets. Lynx Explorer has none, and on
    // Android what Credential Manager answers depends on the emulator's Google
    // Play services rather than the app.
    only: { platform: 'ios', host: 'shell' },
  },
  {
    file: 'purchases.yaml',
    seconds: 20,
    description:
      'reads two products through StoreKit, which sells the E2E app none',
    // Only the app's own builds have the purchases module, and only with
    // angular.json's inAppPurchases, which the harness sets. Lynx Explorer
    // has none, and the row is below the Android emulator's screen.
    only: { platform: 'ios', host: 'shell' },
  },
  {
    file: 'pay.yaml',
    // A guess until it has run in CI with a page of its own: the 18 it took
    // on the storage page, and two taps and a screenshot more.
    seconds: 24,
    description:
      "asks Apple Pay or Google Pay whether the person can pay, and presses the platform's own button, on Android with a key too",
    // Only the app's own builds have the payment module and its button, and
    // only with angular.json's pay, which the harness sets. Lynx Explorer
    // has neither.
    only: { host: 'shell' },
    screenshots: payButtonDrawn,
  },
  {
    file: 'tracking.yaml',
    seconds: 27,
    description:
      "asks whether the app may track, through iOS's App Tracking Transparency prompt",
    // Only the app's own builds have the tracking module, and only with
    // permissions.tracking, which the harness asks for. Lynx Explorer has
    // none, and answers unsupported.
    only: { host: 'shell' },
    // Through the canvas page, as linking.yaml. It can be the first flow
    // there on its shard: on run 46230656420 (#1041) the simulator took 22s
    // to start the Metal compiler, so "Open linking" did nothing.
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'wifi.yaml',
    seconds: 27,
    description:
      "reads the phone's Wi-Fi network, after asking for the person's location",
    // Only the app's own builds have the Wi-Fi module, and only with
    // angular.json's wifi, which the harness sets. Lynx Explorer has none,
    // and answers unavailable.
    only: { host: 'shell' },
    // Through the canvas page, as linking.yaml.
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'geolocation.yaml',
    seconds: 23,
    description:
      'finds the phone where the simulator is, after asking for the location',
    // Only the app's own builds have the geolocation module, and only with
    // permissions.location, which the harness asks for. Lynx Explorer has
    // none, and rejects with unavailable. It shares the location prompt
    // with wifi.yaml: it sees the coordinates at once when wifi.yaml's read
    // answered it earlier in the session, and answers it itself otherwise,
    // as on a shard of its own.
    only: { host: 'shell' },
    // Through the canvas page, as linking.yaml.
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'motion.yaml',
    // A guess until it has run in CI with its step counter (#973) and Health
    // Connect's screen (#1363): the permission adds a tap and an answer to
    // the 18 the sensors took, and Health Connect's screen a few taps more.
    seconds: 26,
    description:
      "reads the motion sensors, which only the emulator has, asks to count steps, and reads today's",
    // Only the app's own builds have the motion and step counter modules,
    // and only with angular.json's motion and permissions.motion (and
    // Health Connect's reader with permissions.stepHistory), which the
    // harness sets. Lynx Explorer has none, and reports no sensors.
    only: { host: 'shell' },
    // It reaches the photo page through the canvas page, whose WebGL
    // context it can be the first flow to make (see stalledMetalCompiler).
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'linking.yaml',
    seconds: 17,
    description:
      'says which apps it can open, and on Android opens a link in a browser tab',
    // Only the app's own builds have the linking module. In Lynx Explorer,
    // openInApp() rejects and canOpenURL() says no.
    only: { host: 'shell' },
    // It reaches the linking page through the canvas page, whose WebGL
    // context it's often the first flow to make (see stalledMetalCompiler).
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'app-settings.yaml',
    seconds: 22,
    description:
      "opens the app's own page in the phone's Settings, and comes back",
    // Only the app's own builds have the linking module. In Lynx Explorer,
    // openAppSettings() rejects with unavailable.
    only: { host: 'shell' },
    // Through the canvas page, as linking.yaml, and then Settings, which the
    // simulator can be slow to start, or never start (issue #1241).
    deviceFault: anyDeviceFault(stalledMetalCompiler, slowSettingsLaunch),
  },
  {
    file: 'open-mail-app.yaml',
    seconds: 15,
    description:
      'asks for the mail app, which the iOS Simulator answers with failed: it has none',
    // Only the app's own builds have the linking module. In Lynx Explorer,
    // openMailApp() rejects with unavailable. On Android, whether there's a
    // mail app depends on the emulator's system image, and one that opens
    // comes to the front over the app.
    only: { platform: 'ios', host: 'shell' },
    // Through the canvas page, as linking.yaml.
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'app-state.yaml',
    seconds: 22,
    description: 'hears the app come back to the front',
    // Only the app's own builds send the app's state. Lynx Explorer sends
    // none, so the app stays active there.
    only: { host: 'shell' },
    // Through the canvas page, as linking.yaml.
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'canvas.yaml',
    seconds: 17,
    description:
      'draws a texture with WebGL2, a 2D canvas on another, as a texture and through filters, and a video on both, and reads them back',
    // Only the app's own builds have <canvas> and its WebGL module. Lynx
    // Explorer has neither, and its canvas is an empty view.
    only: { host: 'shell' },
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'video-toggle.yaml',
    seconds: 21,
    description:
      'reads a video as it goes from shown to display: none and back, twice',
    // Only the app's own builds have <video> drawn on a canvas, and the
    // photo page that links to it (see webview.yaml).
    only: { host: 'shell' },
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'webview.yaml',
    seconds: 25,
    description: "loads and draws a page in XElement's web view",
    // Only the app's own builds, where a web view that isn't linked or
    // registered would go unnoticed (issue #34). In Lynx Explorer, whose
    // navigation bar sits above the app, the canvas page's links are below
    // the bottom of CI's 320x640 Android emulator.
    only: { host: 'shell' },
    deviceFault: anyDeviceFault(slowWebKitLaunch, stalledMetalCompiler),
  },
  {
    file: 'overlays.yaml',
    seconds: 29,
    description:
      'replaces rows holding overlays, the rows dropping theirs first',
    // Only the app's own builds, where the page linking to it is reached
    // (see webview.yaml).
    only: { host: 'shell' },
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'overlay-back.yaml',
    description:
      "closes an overlay with Android's back three times, by requestclose",
    // Only Android has a back button, and only the app's own build reaches
    // the overlays page (see overlays.yaml) and has the shell's overlay.
    only: { platform: 'android', host: 'shell' },
    // Its path opens the canvas page, as overlays.yaml's does.
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'portal.yaml',
    seconds: 33,
    description:
      'opens a LynxPortal and takes it off the screen with destroy()',
    // On the overlays page, so only the app's own builds (see overlays.yaml).
    only: { host: 'shell' },
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'photo.yaml',
    seconds: 54,
    description: 'picks a photo and uploads it as a Blob',
    // Only the app's own builds have the picker module. Lynx Explorer
    // rejects with unavailable.
    only: { host: 'shell' },
    deviceFault: anyDeviceFault(slowPhotosPickerLaunch, stalledMetalCompiler),
  },
  {
    file: 'scanner.yaml',
    seconds: 17,
    description:
      "opens LynxBarcodeScanner, which the Simulator's shell says it has no camera for",
    // Only the app's own iOS build: Lynx Explorer has no scanner module, and
    // Android's scanner is Play services', which CI's emulator may open or
    // download (see scanner.yaml).
    only: { platform: 'ios', host: 'shell' },
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'camera.yaml',
    seconds: 14,
    description:
      "opens LynxImagePicker's camera, which the Simulator's shell says it has no camera for",
    // Only the app's own iOS build: Lynx Explorer has no picker module, and
    // Android's camera is the emulator's camera app, behind a permission
    // prompt (see camera.yaml).
    only: { platform: 'ios', host: 'shell' },
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'globals.yaml',
    seconds: 15,
    description:
      'has the globals main-thread-globals.d.ts declares and its stand-ins, and no others, and hands uncaught errors and unhandled rejections to ErrorHandler',
  },
  {
    file: 'recycled-list.yaml',
    seconds: 18,
    description:
      'builds a screen of rows, not all 500, for an @for in a <list recycle>',
  },
  {
    file: 'stick-to-end.yaml',
    seconds: 20,
    description:
      'opens a lynxStickToEnd scroll view at its end, and follows it as lines are added',
  },
  {
    file: 'display-none.yaml',
    // Not yet measured in CI: stick-to-end.yaml's time, which it takes the
    // same pages to reach, and a tap more.
    seconds: 22,
    description:
      'draws none of the text in a display: none element, hidden by a class, a [style.display] binding or from the start, and keeps one whose winning class shows it',
    // Only Lynx for iOS drew it; Android's text reads Lynx's display: none.
    only: { platform: 'ios' },
    screenshots: displayNoneLabels,
  },
  {
    file: 'scroll-into-view.yaml',
    seconds: 20,
    description:
      'scrolls a <scroll-view> to an element with scrollIntoView, at each block and as its content grows',
  },
  {
    file: 'contacts.yaml',
    seconds: 55,
    description:
      "picks a contact, a number and an address with LynxContacts' picker, and reads the address book",
    // Only the app's own builds: Lynx Explorer has no contacts modules. The
    // harness adds a contact to the Android emulator's empty address book.
    only: { host: 'shell' },
    // And the share sheet after the address book prompt (issue #1251).
    deviceFault: anyDeviceFault(
      slowContactsPickerLaunch,
      lateContactsPicker,
      slowContactsShareSheetLaunch,
    ),
  },
  {
    file: 'calendar.yaml',
    seconds: 35,
    description: "opens LynxCalendar's event editor and cancels it",
    // Only the app's own iOS build: Lynx Explorer has no calendar module,
    // and CI's Android emulator has no calendar app with an account to
    // open the editor in.
    only: { platform: 'ios', host: 'shell' },
    deviceFault: slowEventEditorLaunch,
  },
  {
    file: 'calendar-events.yaml',
    seconds: 20,
    description:
      'reads the calendar and saves an event with LynxCalendar, after Android asks for it (the harness grants it on iOS)',
    // Only the app's own builds have the calendar module, and its access
    // code only with angular.json's calendar permissions, which the harness
    // sets. Lynx Explorer answers unavailable.
    only: { host: 'shell' },
  },
  {
    file: 'apple-music.yaml',
    seconds: 20,
    description:
      'reads what the Music app plays with LynxAppleMusic, which the harness grants',
    // Android's shell has no module, nor has Lynx Explorer.
    only: { platform: 'ios', host: 'shell' },
  },
  {
    file: 'now-playing.yaml',
    seconds: 45,
    description:
      "asks to read what's playing with LynxNowPlaying, in Android's Settings (the harness grants it on iOS), and reads it",
    // Lynx Explorer has no module.
    only: { host: 'shell' },
  },
  {
    file: 'photo-albums.yaml',
    seconds: 20,
    description:
      "reads the person's albums and photos with LynxPhotoAlbums, after Android asks for them (the harness grants them on iOS)",
    // Only the app's own builds have the module, and only with angular.json's
    // permissions.photos, which the harness sets. Lynx Explorer has none.
    only: { host: 'shell' },
  },
  {
    file: 'reminders.yaml',
    seconds: 20,
    description:
      "asks LynxReminders' module whether it may read, and on iOS, where the harness grants it, reads the person's lists and reminders",
    // Lynx Explorer has no module.
    only: { host: 'shell' },
  },
  {
    file: 'first-page.yaml',
    // A guess, until it has run in CI: a start of the app and two steps.
    seconds: 12,
    description: 'starts the app at its first page, as nobody tapped anything',
    // Explorer opens a page of its own first.
    only: { host: 'shell' },
  },
  {
    file: 'background-refresh.yaml',
    seconds: 16,
    description:
      'turns background refreshes on with LynxBackgroundRefresh, which iOS allows the app',
    // On Android the harness runs them too (background-refresh.ts). Lynx
    // Explorer has no module.
    only: { platform: 'ios', host: 'shell' },
  },
  {
    file: 'synced-storage.yaml',
    seconds: 40,
    description:
      'keeps a value with LynxSyncedStorage after a restart, refuses one without room, and asks the person nothing',
    // Lynx Explorer has no module.
    only: { host: 'shell' },
  },
  {
    file: 'widgets.yaml',
    // A guess near background-refresh.yaml's, which opens a page as deep, until
    // it has run in CI.
    seconds: 25,
    description:
      'fills a Home Screen widget with LynxWidgets, reads which are placed, and names a mistake',
    // Only the app's own builds have the widgets module, and only with
    // angular.json's `widgets`, which the harness sets. Lynx Explorer rejects
    // with unavailable.
    only: { host: 'shell' },
  },
  {
    file: 'live-activities.yaml',
    // A guess, until it has run in CI: about two of widgets.yaml, since it
    // opens the page twice.
    seconds: 50,
    description:
      'starts, changes and ends live activities with LynxLiveActivities, and finds one again after the app was closed',
    // Lynx Explorer has no module.
    only: { host: 'shell' },
  },
  {
    file: 'watch-app.yaml',
    seconds: 18,
    description:
      'says with LynxWatchApp that no watch app is there, and refuses to send to it',
    // Lynx Explorer has no module.
    only: { host: 'shell' },
  },
  {
    file: 'weather.yaml',
    seconds: 27,
    description:
      "asks for a forecast with LynxWeather, which answers with one of its codes, and shows the service's name",
    // Only the app's own builds send the phone's time zone, and only iOS's has
    // the module, with angular.json's weather, which the harness sets.
    only: { host: 'shell' },
  },
  {
    file: 'apple-home.yaml',
    seconds: 12,
    description:
      'reads with LynxAppleHome whether the person was asked for their home, without asking',
    // Android's shell has no module, nor has Lynx Explorer.
    only: { platform: 'ios', host: 'shell' },
  },
  {
    file: 'health.yaml',
    // A guess for Android until it has run in CI: Health Connect's screen
    // takes a few taps more than iOS's 16 seconds.
    seconds: 24,
    description:
      'asks with LynxHealth whether the person was asked about their data, and on Android asks for it and reads it from Health Connect',
    // Only the app's own builds have the module, and only with angular.json's
    // permissions.health, which the harness sets. Lynx Explorer has none.
    only: { host: 'shell' },
  },
  {
    file: 'record-audio.yaml',
    seconds: 24,
    description:
      'records from the microphone with LynxAudioRecorder, after asking for it',
    // Only the app's own builds have the audio recorder module, and only
    // with angular.json's permissions.microphone, which the harness sets.
    // Lynx Explorer answers unavailable.
    only: { host: 'shell' },
    // Through the canvas page, as motion.yaml.
    deviceFault: stalledMetalCompiler,
  },
  {
    file: 'record-away.yaml',
    seconds: 30,
    description:
      'records with LynxAudioRecorder on through the home screen, with backgroundRecording',
    // Only the app's own builds have the audio recorder module. Lynx
    // Explorer answers unavailable.
    only: { host: 'shell' },
  },
  {
    file: 'play-audio.yaml',
    seconds: 30,
    description:
      'plays a track with LynxAudioPlayer, and on through the home screen',
    // Only the app's own builds have the player module. Lynx Explorer
    // answers unavailable.
    only: { host: 'shell' },
  },
  {
    file: 'websocket.yaml',
    seconds: 30,
    description:
      'opens WebSockets against an echo server: close codes, binary, rxjs, cookies and the home screen',
    // Only the app's own builds have the socket module. Lynx Explorer
    // throws NotSupportedError.
    only: { host: 'shell' },
  },
  {
    file: 'background-location.yaml',
    seconds: 40,
    description:
      'follows the phone with a watch that goes on through the home screen',
    // Only the app's own builds have the geolocation module, and the
    // background mode or service only with angular.json's
    // backgroundLocation, which the harness sets. Lynx Explorer answers
    // unavailable.
    only: { host: 'shell' },
  },
  {
    file: 'fonts.yaml',
    seconds: 20,
    description:
      "draws text in a font added at runtime, under an @font-face font's name or its own",
    // Only the app's own builds have the packaged fonts. In Lynx Explorer
    // both fonts are Lynx's own, and the first a text used stays on Android.
    only: { host: 'shell' },
  },
  {
    file: 'map.yaml',
    seconds: 44,
    description:
      'shows a map with <map-view>, moves it and taps it, and on iOS its marker',
    // Only the app's own builds have the map, and only with angular.json's
    // map, which the harness sets. In Lynx Explorer it's an empty view.
    only: { host: 'shell' },
  },
  {
    file: 'wallet-passes.yaml',
    seconds: 26,
    description:
      "finds the platform's own Add to Wallet button, whose press sends one tap, on Android a key's too, and gets a clear error for a pass that isn't one",
    // Only the app's own builds have the wallet module and the button, and
    // only with angular.json's walletPasses, which the harness sets.
    only: { host: 'shell' },
  },
  {
    file: 'region.yaml',
    seconds: 45,
    description:
      'hears the phone enter and leave an area, after asking for the location all the time',
    // Only the app's own builds have the area code, and only with
    // angular.json's permissions.locationAlways, which the harness sets.
    // Lynx Explorer answers unavailable.
    only: { host: 'shell' },
  },
  {
    file: 'save-photo.yaml',
    seconds: 34,
    description: 'saves a photo to the library with LynxPhotoLibrary',
    // Only the app's own builds have the photo library module. Lynx Explorer
    // rejects with unavailable.
    only: { host: 'shell' },
    // Once, as for every flow: it ran again twice while the sample photos'
    // thumbnail rebuild could outlast a reboot, which emptying a new
    // simulator's library stopped (see unansweredPhotoSave).
    deviceFault: anyDeviceFault(unansweredPhotoSave, stalledMetalCompiler),
  },
  {
    file: 'share-target.yaml',
    // A guess near clipboard.yaml's, twice its 12 seconds on a Mac, until
    // it has run in CI.
    seconds: 25,
    description:
      'receives a link shared to it from the share sheet with LynxShareTarget',
    // Only the app's own builds have the share target: the harness turns on
    // angular.json's `shareTarget`. Lynx Explorer is in no share sheet.
    only: { host: 'shell' },
    // The share sheet's service once never started (issue #1253), and the
    // app's Share Extension once never did either (issue #1267).
    deviceFault: anyDeviceFault(slowShareSheetLaunch, slowShareExtensionLaunch),
  },
];

/**
 * A made-up app log in which a process asked the Metal compiler for shaders
 * and was still waiting 12 seconds later, for {@link checkCanvasFlows}.
 */
const METAL_STALL_LOG = [
  '2026-11-29 06:25:19.647066+0000 0x1e686    Default     0x0                  47366  0    myapp: (Metal) Metal Compiling Shader',
  '2026-11-29 06:25:31.647066+0000 0x1e686    Default     0x0                  47366  0    myapp: (Lynx) still waiting',
].join('\n');

/**
 * Fails the run when a flow that opens the canvas page can't tell a Metal
 * compiler the simulator never started from the app's own failure (see
 * {@link stalledMetalCompiler}). Whichever such flow comes first on a shard
 * makes the app's first WebGL context, so each needs the check: tracking.yaml
 * went without it, and failed now and then on a tap the stall swallowed
 * (#1041). Checking here, before any flow runs, catches a new flow that leaves
 * it out on its first run rather than as a flake weeks later.
 */
/**
 * A Maestro tap on "Open canvas", in any form a flow can write it: the
 * command's value plain or quoted (`tapOn: 'Open canvas'`), or the `text` of
 * a `tapOn` map.
 */
const OPENS_CANVAS = /^\s*-?\s*(?:tapOn|text):\s*(['"]?)Open canvas\1\s*$/m;

const checkCanvasFlows = (flows: readonly Flow[]) => {
  const ran = {
    start: Date.parse('2026-11-29T06:25:00Z'),
    end: Date.parse('2026-11-29T06:26:00Z'),
  };
  const unguarded = flows.filter(
    (flow) =>
      OPENS_CANVAS.test(
        readFileSync(
          path.join(REPO_ROOT, 'packages/e2e/native', flow.file),
          'utf8',
        ),
      ) && !flow.deviceFault?.(METAL_STALL_LOG, ran),
  );
  if (unguarded.length > 0) {
    throw new CheckError(
      `${unguarded.map((flow) => `native/${flow.file}`).join(', ')} open${unguarded.length === 1 ? 's' : ''} the canvas page without stalledMetalCompiler in its deviceFault (src/native/maestro.ts). Add it, as linking.yaml has.`,
    );
  }
};

/**
 * The photo native/photo.yaml picks, which the harness adds to the device's
 * library before the flows run: an Android emulator has none, and Maestro's
 * own `addMedia` can't find a file when it runs several flows at once ("not
 * found in workspace", Maestro 2).
 */
export const LIBRARY_PHOTO = path.join(
  REPO_ROOT,
  'packages/e2e/native/photo.jpg',
);

/**
 * One of `count` parts of a host's flows, numbered from 1, for CI to run on
 * that many machines at once (`run-native.ts --shard 1/3`). Every opt-in
 * feature adds flows, and on one simulator the iOS job's flows ran into its
 * limit (#1028).
 */
export type Shard = { readonly index: number; readonly count: number };

/** Reads `--shard`'s `<index>/<count>`, such as `1/2`. */
export const parseShard = (value: string): Shard | undefined => {
  const match = /^(\d+)\/(\d+)$/.exec(value);
  if (!match) {
    return undefined;
  }
  const [index, count] = [Number(match[1]), Number(match[2])];
  return index >= 1 && index <= count ? { index, count } : undefined;
};

/**
 * What a flow with no {@link Flow.seconds} of its own counts as when the
 * flows are split between shards: a little over the flows' median (about
 * 22s), since a new flow usually opens a system sheet, and those are the
 * slower ones.
 */
export const DEFAULT_FLOW_SECONDS = 30;

/**
 * The time iOS shard 1 spends on its own after the flows: e2e.yml's "the iOS
 * shell with code left out" step, which builds two more shells (a median of
 * 80s on the PR runs of 2026-11-29), and its "the iOS app with games" step,
 * which opens one of them once (40s, an estimate). The split counts it as
 * shard 1's head start, so that shard takes fewer flows.
 */
export const IOS_FIRST_SHARD_SECONDS = 120;

/**
 * Splits `flows` between `count` shards so they take about as long: each
 * flow, the longest first, goes to the shard with the least time so far,
 * which starts at `headStart` for shard 1 (see {@link IOS_FIRST_SHARD_SECONDS}).
 *
 * Every other flow, as the shards took before, left the slow flows wherever
 * their position put them: one shard's flows took minutes longer than the
 * other's on most runs. It's deterministic, so a flow stays on its shard from
 * run to run until a time or the list changes, and a tie goes to the flow
 * earlier in the list and the lower shard. Each shard runs its flows in the
 * list's order, as a run without shards does, so a flow finds the device as
 * the comments in the list describe (geolocation.yaml, for one, finds the
 * location prompt already answered when wifi.yaml ran before it).
 */
export const splitIntoShards = (
  flows: readonly Flow[],
  count: number,
  headStart = 0,
): Flow[][] => {
  const loads = Array.from({ length: count }, (_, index) =>
    index === 0 ? headStart : 0,
  );
  const shardOf = new Map<Flow, number>();
  const longestFirst = flows
    .map((flow, position) => ({
      flow,
      position,
      seconds: flow.seconds ?? DEFAULT_FLOW_SECONDS,
    }))
    .sort((a, b) => b.seconds - a.seconds || a.position - b.position);
  for (const { flow, seconds } of longestFirst) {
    const lightest = loads.indexOf(Math.min(...loads));
    loads[lightest] += seconds;
    shardOf.set(flow, lightest);
  }
  return loads.map((_, index) =>
    flows.filter((flow) => shardOf.get(flow) === index),
  );
};

/**
 * The flows to run on a platform's host, or on its `shard`, split by their
 * times ({@link splitIntoShards}). The iOS shell's shard 1 starts with
 * {@link IOS_FIRST_SHARD_SECONDS}: that's the job that builds the shells with
 * code left out. Explorer's flows run in the same jobs, only on nightly
 * runs, so they're split without it.
 */
export const flowsFor = (
  platform: Platform,
  host: Pick<NativeHost, 'kind'>,
  shard?: Shard,
): Flow[] => {
  const flows = FLOWS.filter(
    ({ only }) =>
      (only?.platform === undefined || only.platform === platform) &&
      (only?.host === undefined || only.host === host.kind),
  );
  if (!shard) {
    return flows;
  }
  const headStart =
    platform === 'ios' && host.kind === 'shell' ? IOS_FIRST_SHARD_SECONDS : 0;
  return splitIntoShards(flows, shard.count, headStart)[shard.index - 1]!;
};

/**
 * What became of one flow in a Maestro run. A flow is `not-run` when Maestro
 * never reported on it: it hung, or it stopped before reaching the flow.
 */
export type FlowOutcome =
  | {
      readonly status: 'passed';
      /**
       * Set for a flow that passed only when it ran again after a failure
       * nothing the harness reads explained (see {@link runFlows}): that
       * failure's reason. {@link judgeFlow} reports it as flaky.
       */
      readonly flaky?: string;
    }
  | { readonly status: 'failed' | 'not-run'; readonly reason: string };

/**
 * `text` as a GitHub Actions workflow command's message, which ends at a
 * line break unless it's escaped:
 * https://docs.github.com/actions/reference/workflows-and-actions/workflow-commands
 */
const workflowCommandData = (text: string) =>
  text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

/**
 * Says that `flow` passed on `platform` only when it ran again, after it
 * failed with `failure` and nothing in the device's logs explained why:
 * on the console, and on GitHub Actions as a warning annotation, which the
 * run's summary page and a pull request's checks show. The run still passes,
 * but a flow that keeps turning up here may have a bug that only shows now
 * and then, as two WebSocket bugs did (#1211, #1235), and its retry would
 * otherwise hide it.
 */
const reportFlaky = (flow: Flow, platform: Platform, failure: string) => {
  const message = `native/${flow.file} (the app ${flow.description}) failed on ${platform} with nothing in the device's logs to explain it, then passed when it ran again. Its first failure: ${failure}`;
  console.warn(`! ${message}`);
  if (process.env['GITHUB_ACTIONS'] === 'true') {
    console.log(
      `::warning title=Flaky ${platform} E2E flow::${workflowCommandData(message)}`,
    );
  }
};

/**
 * How much of its timeout a wait may take, in a flow that passed, before the
 * harness warns about it ({@link reportSlowWaits}).
 */
export const SLOW_WAIT_SHARE = 0.5;

/** A wait that took more than {@link SLOW_WAIT_SHARE} of its timeout. */
export type SlowWait = {
  /** What the wait looked for, as the flow wrote it. */
  readonly text: string;
  readonly timeoutMs: number;
  readonly tookMs: number;
};

/** An `extendedWaitUntil` in a flow's `commands.json`. */
type WaitCommand = {
  readonly timeout?: string;
  readonly optional?: boolean;
  readonly condition?: Partial<
    Record<
      'visible' | 'notVisible',
      { readonly textRegex?: string; readonly optional?: boolean }
    >
  >;
};

/**
 * The waits (`extendedWaitUntil`) in `commands`, a flow's `commands.json`,
 * that ended in time but took more than {@link SLOW_WAIT_SHARE} of their
 * timeout. Optional waits are left out: the flows use those to pause, and
 * they may run out.
 */
export const slowWaits = (commands: readonly FlowCommand[]): SlowWait[] =>
  commands.flatMap(({ command, metadata }) => {
    const wait = command?.['assertConditionCommand'] as WaitCommand | undefined;
    const timeoutMs = Number(wait?.timeout);
    const condition = wait?.condition?.visible ?? wait?.condition?.notVisible;
    const tookMs = metadata?.duration ?? 0;
    return wait &&
      timeoutMs > 0 &&
      !wait.optional &&
      !condition?.optional &&
      metadata?.status === 'COMPLETED' &&
      tookMs > timeoutMs * SLOW_WAIT_SHARE
      ? [
          {
            text: condition?.textRegex ?? JSON.stringify(wait.condition),
            timeoutMs,
            tookMs,
          },
        ]
      : [];
  });

/**
 * Warns about each wait that took more than {@link SLOW_WAIT_SHARE} of its
 * timeout in a flow that passed: on the console, and on GitHub Actions as a
 * warning annotation, once per wait however many flows it was slow in.
 *
 * A wait sized from how long a step usually takes fails on the runner's slow
 * days, and GitHub's macOS runners have a long tail: over six passing PR runs
 * in December 2026, open-app.yaml's wait for the app's first screen took 5.7
 * seconds at the median, over 10 seconds in 18 of 264 flows, and 23.3 seconds
 * once, past its 20-second timeout (Maestro's last look found it). Most of the
 * flakes before then were waits like it that had crept up on their timeout,
 * each found only when it failed a run and fixed by raising it. This finds
 * them in the runs that still pass.
 */
export const reportSlowWaits = (
  slow: readonly { readonly flow: Flow; readonly wait: SlowWait }[],
  platform: Platform | undefined,
) => {
  const byWait = new Map<string, (typeof slow)[number][]>();
  for (const entry of slow) {
    const key = `${entry.wait.timeoutMs} ${entry.wait.text}`;
    byWait.set(key, [...(byWait.get(key) ?? []), entry]);
  }
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  for (const entries of byWait.values()) {
    const [{ wait }] = entries as [(typeof slow)[number]];
    const flows = [...new Set(entries.map(({ flow }) => flow.file))];
    const longest = Math.max(...entries.map((entry) => entry.wait.tookMs));
    const message = `The wait for "${wait.text}" took ${entries.length > 1 ? 'up to ' : ''}${seconds(longest)} of its ${seconds(wait.timeoutMs)}${platform ? ` on ${platform}` : ''}, in ${flows.map((file) => `native/${file}`).join(', ')}, which passed. A wait this close to its limit is the next flaky failure: give it more time (a wait ends as soon as its text shows, so a passing run loses nothing), or find out what made it slow.`;
    console.warn(`! ${message}`);
    if (process.env['GITHUB_ACTIONS'] === 'true') {
      console.log(
        `::warning title=Slow ${platform ?? 'native'} E2E wait::${workflowCommandData(message)}`,
      );
    }
  }
};

/** Turns a flow's outcome into a failure message, or undefined if it's fine. */
export const judgeFlow = (
  flow: Flow,
  platform: Platform,
  outcome: FlowOutcome,
): string | undefined => {
  // A flow that never ran says nothing about the app, known failure or not.
  if (outcome.status === 'not-run') {
    return `native/${flow.file} (the app ${flow.description}) didn't run: ${outcome.reason}`;
  }
  const knownFailure = flow.knownFailure?.[platform];
  if (knownFailure) {
    if (outcome.status === 'passed') {
      return `native/${flow.file} (the app ${flow.description}) now passes on ${platform}, but is marked as a known failure (${knownFailure}). Remove it from knownFailure in src/native/maestro.ts, and close the bug's issue once no platform has it.`;
    }
    console.warn(`! native/${flow.file} failed as expected: ${knownFailure}`);
    return undefined;
  }
  if (outcome.status === 'passed') {
    if (outcome.flaky !== undefined) {
      reportFlaky(flow, platform, outcome.flaky);
    }
    return undefined;
  }
  return `the app ${flow.description} check failed (native/${flow.file}): ${outcome.reason}`;
};

export type FlowRunOptions = {
  readonly device: string;
  readonly appId: string;
  readonly host: NativeHost;
  /**
   * The platform the flows run on, so that a flow marked as a known failure
   * on it ({@link Flow.knownFailure}) isn't run again after it fails as
   * expected.
   */
  readonly platform?: Platform;
  /**
   * Maestro writes each run's flows here, in a folder per run: every flow's
   * `takeScreenshot` images, commands and logs.
   */
  readonly outputDir: string;
  readonly logFile: string;
  /** Saves a screenshot of the device to `file`, for a run that hung. */
  readonly screenshot: (file: string) => Promise<void>;
  /**
   * The app's log so far, for the flows' {@link Flow.deviceFault}. Without
   * it, a flow that failed isn't run again.
   */
  readonly appLog?: () => string;
  /**
   * Whether {@link appLog}'s stream still runs. {@link silentLaunch} reads the
   * app's silence as a launch the simulator never ran only while it does: a
   * stream that stopped leaves its earlier lines, and then logs nothing.
   */
  readonly appLogLive?: () => boolean;
  /**
   * Brings the device back after Maestro lost it (see
   * {@link DEVICE_LOST_RETRIES}), or after a device fault that lasts until
   * it restarts (see {@link DeviceFault}), before the flows that failed run
   * again. The iOS Simulator restarts. The Android emulator comes back by
   * itself, so Android waits for adb to see it again.
   */
  readonly recover?: () => Promise<void>;
  /**
   * Puts back what a flow changes on the device outside the app, before every
   * Maestro session: the first, and each that runs flows again. Unlike
   * {@link recover}, that's also after a session that hung.
   */
  readonly beforeSession?: () => Promise<void>;
  /**
   * Whether the device has shut down, asked after a session that didn't pass
   * every flow (see {@link SIMULATOR_OFF_RETRIES}). The iOS Simulator also
   * saves CoreSimulator's log when it finds itself off, since why it shut
   * down is still unknown.
   */
  readonly deviceOff?: () => Promise<boolean>;
  /**
   * The environment Maestro runs in, before the settings runMaestro adds.
   * Defaults to this process's. iOS gives it {@link withoutAndroidSdk}'s.
   */
  readonly env?: NodeJS.ProcessEnv;
};

/**
 * The variables Maestro finds the Android SDK by (its `AndroidEnvUtils`).
 */
const ANDROID_SDK_VARIABLES = [
  'ANDROID_HOME',
  'ANDROID_SDK_ROOT',
  'ANDROID_SDK_HOME',
  'ANDROID_SDK',
  'ANDROID',
] as const;

/**
 * `env` without the variables Maestro finds the Android SDK by, for a session
 * on the iOS Simulator (issue #1030). Each `maestro test` lists every device
 * it can see three times as it starts, and with the SDK found each listing
 * runs `avdmanager -h` and `avdmanager list avd`: 3 to 4.5 seconds a listing
 * on GitHub's macOS runners, whose image sets `ANDROID_HOME`, so 9 to 14 a
 * session. An iOS session has no use for the Android SDK.
 */
export const withoutAndroidSdk = (
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv => {
  const ios = { ...env };
  for (const name of ANDROID_SDK_VARIABLES) delete ios[name];
  return ios;
};

/**
 * How long Maestro gives its XCTest driver to start. Its default is 15s. On
 * GitHub's macOS runners the first start (which installs the driver on the
 * fresh simulator) takes longer, and every flow then failed with "iOS driver
 * not ready in time" before touching the app.
 */
const DRIVER_STARTUP_TIMEOUT_MS = Number(
  process.env['MAESTRO_DRIVER_STARTUP_TIMEOUT'] ?? 180_000,
);

/**
 * The longest one flow may take. The slowest to pass in ten iOS and Android
 * CI jobs' logs took 97s. One that fails stops at the wait it failed on, the
 * longest of which are webview.yaml's 120s for WebKit's processes to start
 * (issue #633), after about 15s of opening the app and its pages,
 * photo.yaml's 120s for Maestro's driver to give up on the closed picker's
 * process, after about 50s, and contacts.yaml's 150s for the contact picker's
 * process, after 12 to 27s.
 * open-app.yaml's for Explorer is 60s, tried twice, which with starting
 * Explorer each time comes to about as long.
 */
const FLOW_TIMEOUT_MS = 4 * 60_000;

/**
 * How long Maestro may go without finishing a flow before the harness
 * counts it as hung and stops it: room for the driver to start, which it
 * does before the first flow, and for a flow. A hang used to run until
 * GitHub killed the job hours later, without the logs to say where: one PR's
 * iOS job sat in the Layer 6 step for over 80 minutes.
 */
const STALL_TIMEOUT_MS = DRIVER_STARTUP_TIMEOUT_MS + FLOW_TIMEOUT_MS;

/**
 * {@link STALL_TIMEOUT_MS} for messages, to a tenth of a minute.
 */
const stallMinutes = Math.round(STALL_TIMEOUT_MS / 6_000) / 10;

/**
 * The line Maestro prints for each finished flow when it runs them as a
 * suite:
 *
 *   [Passed] app (4s)
 *   [Failed] http (19s) (Assertion is false: "HTTP: pong/pong" is visible)
 *
 * The name is the flow's file name, since none of our flows sets `name:`. A
 * flow that passed with warnings ends in "(Warning)".
 */
const RESULT_LINE =
  /^\[(Passed|Failed)\] (\S+)(?: \(\d[^)]*\))?(?: \((.*)\))?$/;

/**
 * Lines that show Maestro is getting on: the driver started, or a flow
 * finished. They restart the stall timeout.
 */
const PROGRESS_LINE = /^(Waiting for flows to complete|\[(Passed|Failed)\] )/;

/**
 * What Maestro prints when its XCTest driver didn't start on the simulator in
 * time. The flows then fail before touching the app, so they say nothing
 * about the app.
 */
const DRIVER_NOT_READY = 'iOS driver not ready in time';

/**
 * How many times flows are run again when Maestro's iOS driver didn't start.
 * Once wasn't enough: on #35's CI run and the 2026-10-18 nightly (#31) the
 * driver missed its timeout twice in a row, and on #35's run a third start
 * succeeded.
 */
const DRIVER_RETRIES = 2;

/**
 * How many times the flows left over are run again after Maestro hung. Like
 * the driver errors above, the hangs seen so far were in Maestro rather than
 * the app: in 7 of 60 runs the Android job's Maestro sat 6 to 18 minutes in
 * launchApp's permission setup, talking to the emulator over adb, before it
 * launched anything (open-app.yaml now skips that). A new session gets past
 * such a hang; one that comes back fails the host.
 */
const STALL_RETRIES = 1;

/**
 * How many times a flow that failed runs again when its
 * {@link Flow.deviceFault} finds the device at fault. Once: a stall like
 * issue #633's was over by the next session, and a second failure is more
 * likely the app's.
 */
const DEVICE_FAULT_RETRIES = 1;

/**
 * Why a flow that failed runs again when nothing the harness reads explains
 * its failure. It runs once more all the same, in a new session after the
 * iOS Simulator restarts (see {@link FlowRunOptions.recover}), out of the
 * same allowance as a device fault ({@link DEVICE_FAULT_RETRIES}).
 *
 * Until 2026-12-10 only a failure a check could pin on the device ran again,
 * and a check was added for each new way the simulator held a flow up: the
 * contacts picker and share sheet, Settings, WebKit, the photo and document
 * pickers, the event editor, the Metal compiler, the Photos daemon. Each new
 * one failed the run until it had a check. From 2026-11-26 to 2026-12-10,
 * 48 iOS jobs failed, 40 of them without the failed flow running a second
 * time, and 25 of the 36 workflow runs rerun by hand then passed. The
 * flows that failed first most often were contacts.yaml (14 jobs),
 * app-settings.yaml (7) and calendar-events.yaml (5), each waiting on a part
 * of iOS that started late on GitHub's 3-core runners.
 *
 * A failure the app causes fails again on the restarted device, so it still
 * fails the run, and one that passes the second time is reported as flaky
 * (see {@link judgeFlow}). Not when more than half of a session's flows
 * failed (see {@link retriesUnexplained}): that points at the app, and
 * running them all again would only double a broken run's time.
 */
const UNEXPLAINED_FAILURE =
  "nothing in the device's logs explains the failure, so it runs again in a new session to tell a flake from a bug";

/**
 * Whether the flows that failed in a session without a device fault to
 * explain it run again (see {@link UNEXPLAINED_FAILURE}): when one flow
 * failed, or no more than half of the `total` flows the host runs.
 */
export const retriesUnexplained = (failed: number, total: number) =>
  failed <= 1 || failed * 2 <= total;

/**
 * How many flows in a row fail before the harness stops a Maestro session.
 * A flow that leaves the device in a state no other flow can start from
 * fails every flow after it: on the nightly run of 2026-12-10 (#1313),
 * calendar-events.yaml's full-access alert came up after the flow had
 * stopped waiting for it and stayed over the app, and the 4 flows after it
 * in the session, and the 6 in Lynx Explorer's session after that, all
 * failed at open-app.yaml's "Count: 0". On run 48260948416, after the
 * session's first flow passed, the next 12 failed with no reason given, most
 * of them taking 2 to 3 minutes, until the step's 40-minute limit stopped the
 * job before it could report. In the 48 failed iOS jobs above, every run of three or more
 * failures in a row was the device's (that alert in five jobs, a lost
 * device, a simulator that shut down, SpringBoard's screen read for the
 * app's), and no flow that failed on its own had another fail straight
 * after it. So three in a row stop the session, the device restarts, and
 * the flows that failed, and the ones the session didn't reach, run in a
 * new one.
 */
const FAILURE_STREAK = 3;

/**
 * How many times a host's flows have a session stopped for
 * {@link FAILURE_STREAK}. Once: if the flows fail in a row again on the
 * restarted device, the app is the likelier cause, and the rest of the
 * flows run on, so the run reports every flow that fails.
 */
const FAILURE_STREAK_STOPS = 1;

/**
 * A {@link RunOptions.stopOn} for a Maestro session running `total` flows:
 * stops it once {@link FAILURE_STREAK} of them fail in a row, unless that
 * was the last flow, after which there's nothing left to save.
 */
export const failureStreak = (total: number) => {
  let streak = 0;
  let finished = 0;
  return (line: string): string | undefined => {
    const result = RESULT_LINE.exec(stripVTControlCharacters(line).trim());
    if (!result) {
      return undefined;
    }
    finished++;
    streak = result[1] === 'Failed' ? streak + 1 : 0;
    return streak >= FAILURE_STREAK && finished < total
      ? `${streak} flows in a row failed, the last native/${result[2]}.yaml, which points at the device rather than each flow`
      : undefined;
  };
};

/**
 * What Maestro reports for a flow when it lost the device: its XCTest driver
 * stopped answering, so the command it was running, and every flow after it,
 * failed without reaching the app. Maestro prints no reason for these on its
 * result lines, only in the JUnit report, and sometimes only in the flow's
 * commands (see {@link lostDevice}).
 *
 * Android's counterpart is its device server dying. On #1243's run
 * 47588544485 (issue #1254) it died during geolocation.yaml's
 * `viewHierarchy`: "maestro.android.DeviceServerDiedException: Device server
 * died during 'viewHierarchy' on emulator-5554 …". adb then had the emulator
 * offline for a moment, so the next 19 flows failed in milliseconds, their
 * commands failing with "Command failed (host:transport:emulator-5554):
 * device offline" and the report saying only "Unknown error". The emulator
 * came back by itself: the last two flows reached it, and Lynx Explorer's
 * flows passed on it in a new session straight after.
 */
const DEVICE_LOST =
  /DeviceUnreachableException|Device became unreachable|DeviceServerDiedException|\bdevice offline\b/;

/**
 * How many times the flows that failed in a session where Maestro lost the
 * device run again, after {@link FlowRunOptions.recover}. Once, as for
 * {@link DEVICE_FAULT_RETRIES}. On a PR's run of 2026-11-27 (#862), the app
 * the simulator launched for the first flow sat on a blank screen and logged
 * nothing at all, the simulator having taken 24 seconds to start its
 * process. The flow failed, the driver timed out trying to stop the app for
 * the next one, and every flow after it failed in a second, so 18 of 18
 * failed. The same commit passed on a re-run. That counts every failure of
 * the session, not just the ones Maestro blamed on the device: the flows
 * before it can have failed on the same stall, as app.yaml did. Those run
 * again at most {@link DEVICE_FAULT_RETRIES} times (or their own
 * {@link Flow.deviceFaultRetries}) for either kind of device fault. A flow
 * that failed because Maestro lost the device never reached the app, so its
 * run again doesn't count toward that (issue #1246).
 */
const DEVICE_LOST_RETRIES = 1;

/**
 * What Maestro prints when the simulator isn't booted. It looks `--device` up
 * among the simulators simctl lists as `Booted`, then among the physical
 * devices Xcode lists. On GitHub's runners a shut-down simulator's UDID
 * matched there: Maestro took it for a connected iPhone, and quit, since
 * building its driver for a real iPhone needs a team ID. On a Mac whose Xcode
 * doesn't list it, Maestro says the device "was requested, but it is not
 * connected".
 */
const SIMULATOR_OFF =
  /Detected connected iPhone|team ID must be specified|was requested, but it is not connected/;

/**
 * How many times the flows of a session in which the simulator shut down run
 * again, after {@link FlowRunOptions.recover} boots it. Once: twice in 60 of
 * the iOS job's failed runs (issue #1140, 2026-11-27 and 2026-12-02), the
 * simulator was booted when Maestro started and off by the time it looked
 * it up, so Maestro quit without running a flow. The 2026-12-02 job passed
 * when it was run again. Why the simulator shut down is still unknown.
 */
const SIMULATOR_OFF_RETRIES = 1;

/**
 * Runs `flows` against a booted simulator or emulator in one Maestro session.
 * Maestro is a standalone CLI (https://maestro.mobile.dev), installed by CI
 * with its install script; it isn't an npm package.
 *
 * One session per host rather than per flow: on GitHub's macOS runners, each
 * `maestro test` took 36 seconds (the median; up to 112) to start its XCTest
 * driver, about as long as the flow it then ran, so a session per flow cost
 * the iOS job about 9 minutes. Every flow still starts from a fresh app
 * process: they all open the app with open-app.yaml, whose launchApp stops it
 * first, as it did when each flow had its own session.
 */
const runMaestro = (
  flows: readonly Flow[],
  { device, appId, host, outputDir, logFile, env }: FlowRunOptions,
  run: number,
  stopOn?: (line: string) => string | undefined,
): Promise<RunResult> => {
  mkdirSync(outputDir, { recursive: true });
  return runAllowFailure(
    'maestro',
    [
      '--device',
      device,
      'test',
      // Plain result lines for RESULT_LINE.
      '--no-ansi',
      '-e',
      `APP_ID=${appId}`,
      '-e',
      `OPEN_WITH=${host.kind}`,
      '-e',
      `BUNDLE_URL=${host.kind === 'explorer' ? host.bundleUrl : ''}`,
      // What native/globals.yaml expects the globals page to list.
      '-e',
      `MAIN_THREAD_GLOBALS=${expectedMainThreadGlobals()}`,
      // Asking for a report also makes Maestro run a single flow as a suite,
      // so a retry of one flow prints the same result lines.
      '--format',
      'junit',
      '--output',
      path.join(outputDir, `report-${run}.xml`),
      // Maestro 2 saves `takeScreenshot` images here, and refuses paths
      // outside it.
      '--test-output-dir',
      outputDir,
      '--debug-output',
      outputDir,
      ...flows.map((flow) =>
        path.join(REPO_ROOT, 'packages/e2e/native', flow.file),
      ),
    ],
    {
      cwd: REPO_ROOT,
      logFile,
      env: {
        ...(env ?? process.env),
        // Maestro sends usage analytics and prints promotional banners by
        // default; neither belongs in a test run.
        MAESTRO_CLI_NO_ANALYTICS: '1',
        MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true',
        MAESTRO_DRIVER_STARTUP_TIMEOUT: String(DRIVER_STARTUP_TIMEOUT_MS),
      },
      timeout: { ms: STALL_TIMEOUT_MS, progress: PROGRESS_LINE },
      stopOn,
    },
  );
};

/**
 * Each failed flow's message in Maestro's JUnit report, by the flow's name,
 * or an empty map if there's no report. The report has a reason for every
 * failure, where Maestro's result lines leave some out (see
 * {@link DEVICE_LOST}).
 */
const reportFailures = (report: string): Map<string, string> => {
  const failures = new Map<string, string>();
  if (!existsSync(report)) {
    return failures;
  }
  const testCase =
    /<testcase id="([^"]+)"[^>]*>\s*<failure>([\s\S]*?)<\/failure>/g;
  for (const [, id, message] of readFileSync(report, 'utf8').matchAll(
    testCase,
  )) {
    failures.set(id!, message!.trim());
  }
  return failures;
};

/**
 * The flows Maestro reported on in `output`, with how each went. A failure
 * with no reason on its result line takes the first line of its message in
 * `reported` (from {@link reportFailures}).
 */
const parseResults = (
  output: string,
  flows: readonly Flow[],
  reported: ReadonlyMap<string, string> = new Map(),
) => {
  const results = new Map<Flow, FlowOutcome>();
  for (const line of stripVTControlCharacters(output).split('\n')) {
    const match = RESULT_LINE.exec(line.trim());
    const flow =
      match &&
      flows.find(
        (candidate) => path.basename(candidate.file, '.yaml') === match[2],
      );
    if (flow) {
      results.set(
        flow,
        match[1] === 'Passed'
          ? { status: 'passed' }
          : {
              status: 'failed',
              reason:
                match[3] ??
                reported.get(match[2]!)?.split('\n')[0] ??
                'Maestro gave no reason',
            },
      );
    }
  }
  return results;
};

/**
 * The end of `text`, at most `count` lines.
 */
const lastLines = (text: string, count: number) =>
  text.trimEnd().split('\n').slice(-count).join('\n');

/**
 * The log of Maestro's latest session in `outputDir`. It records every
 * command as it starts, unlike Maestro's output, which has a line per
 * finished flow.
 */
const latestMaestroLog = (outputDir: string): string | undefined => {
  const sessions = path.join(outputDir, '.maestro/tests');
  if (!existsSync(sessions)) {
    return undefined;
  }
  // Session folders are named by their start time, so the last sorts last.
  const latest = readdirSync(sessions).sort().at(-1);
  const log = latest && path.join(sessions, latest, 'maestro.log');
  return log && existsSync(log) ? log : undefined;
};

/**
 * The folder of Maestro's latest session in `outputDir` that ran `flow`, or
 * undefined. Maestro names each session's folder by its start time, and gives
 * every flow the session ran a folder in it.
 */
const flowSession = (outputDir: string, flow: Flow): string | undefined => {
  if (!existsSync(outputDir)) {
    return undefined;
  }
  const name = path.basename(flow.file, '.yaml');
  const session = readdirSync(outputDir)
    .filter((entry) => existsSync(path.join(outputDir, entry, name)))
    .sort()
    .at(-1);
  return session && path.join(outputDir, session);
};

/** One command in a flow's `commands.json`, as far as the harness reads it. */
type FlowCommand = {
  command?: Record<string, unknown>;
  metadata?: {
    timestamp?: number;
    duration?: number;
    status?: string;
    error?: { message?: string };
  };
};

/**
 * The commands `flow` ran in Maestro's latest session in `outputDir`, or
 * undefined. Maestro writes each flow's commands, with when each started, how
 * long it took and how it ended, to `<outputDir>/<session>/<flow>/commands.json`,
 * a session folder named by its start time.
 */
const flowCommands = (
  outputDir: string,
  flow: Flow,
): FlowCommand[] | undefined => {
  const session = flowSession(outputDir, flow);
  const file =
    session &&
    path.join(session, path.basename(flow.file, '.yaml'), 'commands.json');
  if (!file || !existsSync(file)) {
    return undefined;
  }
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as FlowCommand[];
  } catch {
    // A file Maestro was still writing when it stopped: no commands, so a
    // check that needs them finds no fault.
    return undefined;
  }
};

/**
 * The colors of the screenshot `flow` saved as `name` in Maestro's latest
 * session in `outputDir` (see {@link Flow.screenshots}), or undefined.
 * Maestro saves a `takeScreenshot` to
 * `<outputDir>/<session>/<flow>/takeScreenshot/<name>.png`.
 */
const screenshotColors = (
  outputDir: string,
  flow: Flow,
  name: string,
): ReadonlyMap<string, number> | undefined => {
  const session = flowSession(outputDir, flow);
  const file =
    session &&
    path.join(
      session,
      path.basename(flow.file, '.yaml'),
      'takeScreenshot',
      `${name}.png`,
    );
  if (!file || !existsSync(file)) {
    return undefined;
  }
  try {
    return countColors(readFileSync(file));
  } catch {
    // A screenshot Maestro left unfinished, or in a form countColors doesn't
    // read: the same as none, which the check reports.
    return undefined;
  }
};

/**
 * When `flow` ran in Maestro's latest session in `outputDir`, from its first
 * command's start to its last one's end, or undefined.
 */
const flowWindow = (outputDir: string, flow: Flow): FlowWindow | undefined => {
  const times = (flowCommands(outputDir, flow) ?? []).flatMap(({ metadata }) =>
    metadata?.timestamp === undefined
      ? []
      : [metadata.timestamp, metadata.timestamp + (metadata.duration ?? 0)],
  );
  return times.length > 0
    ? { start: Math.min(...times), end: Math.max(...times) }
    : undefined;
};

/**
 * The simulator's log while `flow` ran in Maestro's latest session in
 * `outputDir`, which Maestro saves as the flow's `logs/device-simulator.log`,
 * or undefined. It has every process's lines, where the app's log has only
 * the app's.
 */
const flowSystemLog = (outputDir: string, flow: Flow): string | undefined => {
  const session = flowSession(outputDir, flow);
  const file =
    session &&
    path.join(
      session,
      path.basename(flow.file, '.yaml'),
      'logs/device-simulator.log',
    );
  return file && existsSync(file) ? readFileSync(file, 'utf8') : undefined;
};

/**
 * What simctl prints when the simulator didn't start the app it was asked to
 * launch, and said nothing about why.
 */
const SIMULATOR_LAUNCH_FAULT =
  /did not return a process handle nor launch error/;

/**
 * What simctl prints when it crashed in CoreSimulator, the Mac's framework
 * that runs the simulators: an Objective-C exception whose stack goes through
 * CoreSimulator. The app's own crashes can't look like this, since simctl
 * prints only its own, and an app on the simulator doesn't load the Mac's
 * CoreSimulator.
 */
const SIMCTL_CRASH = /uncaught exception[\s\S]*\bCoreSimulator\b/;

/**
 * Whether Maestro lost the device during `flow` in its latest session in
 * `outputDir`: one of its commands failed with {@link DEVICE_LOST}.
 *
 * Maestro's JUnit report doesn't always say so. On run 47532492711 (#1232,
 * issue #1246), webview.yaml's retry failed with "Unknown error" in the report,
 * while its commands.json had launchApp failing with "Device became
 * unreachable while processing terminateApp", so the flow never reached the
 * app.
 */
export const lostDevice = (outputDir: string, flow: Flow): boolean =>
  (flowCommands(outputDir, flow) ?? []).some(
    ({ metadata }) =>
      metadata?.status === 'FAILED' &&
      DEVICE_LOST.test(metadata.error?.message ?? ''),
  );

/**
 * Says so when the simulator, rather than the app, failed one of `flow`'s
 * commands in Maestro's latest session in `outputDir`; otherwise undefined.
 * Every flow can take it, since every flow opens the app (open-app.yaml).
 *
 * Maestro reports a failed simctl call as "Unknown error", and its `retry`
 * command can't catch one: it retries only Maestro's own failures, and a
 * failed simctl call is an IllegalStateException. So the harness reads the
 * error from the flow's commands, and runs the flow once more. It finds:
 *
 * - `launchApp` failing because the simulator didn't start the app. On
 *   GitHub's macOS runners the simulator sometimes fails to start the app
 *   that Maestro has just stopped: `xcrun simctl launch` gives up after 10 to
 *   15 seconds with "Application launch for '<app>' did not return a process
 *   handle nor launch error" (issue #987: main-thread.yaml and lazy-route.yaml
 *   on runs of 2026-11-28). The flows after it, in the same session, launched
 *   the app at once.
 * - simctl crashing in CoreSimulator ({@link SIMCTL_CRASH}), in any command
 *   that calls it. On the nightly of 2026-11-30 (issue #1090), the simctl
 *   that wifi.yaml's `launchApp` ran crashed as it connected to the
 *   simulators, on a "device pair added" notification (the runner's
 *   simulators include iPhones paired with Apple Watches) that carried no
 *   pair: `NSInternalInconsistencyException`, "Invalid parameter not
 *   satisfying: devicePair". The six flows after it, in the same session,
 *   launched the app at once. Any command that calls simctl connects the same
 *   way first, so a crash there says as little about the app.
 */
export const simulatorFault = (
  outputDir: string,
  flow: Flow,
): string | undefined => {
  const failed = (flowCommands(outputDir, flow) ?? []).filter(
    ({ metadata }) => metadata?.status === 'FAILED',
  );
  const message = ({ metadata }: FlowCommand) => metadata?.error?.message ?? '';
  if (
    failed.some(
      (command) =>
        command.command?.['launchAppCommand'] !== undefined &&
        SIMULATOR_LAUNCH_FAULT.test(message(command)),
    )
  ) {
    return "the simulator didn't start the app";
  }
  return failed.some((command) => SIMCTL_CRASH.test(message(command)))
    ? 'simctl crashed in CoreSimulator'
    : undefined;
};

/**
 * How long an app process the simulator has launched may go without logging a
 * line before it counts as never having run. A launched app logs UIKit's
 * setup within a second, and the first launch of an app installed moments
 * before took 25s at worst (see warmUpLaunch in ios.ts). The flows wait 20s
 * for the app's first screen (open-app.yaml).
 */
const SILENT_LAUNCH_SECONDS = 15;

/**
 * Says so when the app process the simulator launched for `flow`, in its last
 * launchApp before the command that failed, logged nothing in `appLog` from
 * then until that command gave up, at least {@link SILENT_LAUNCH_SECONDS};
 * otherwise undefined. Every flow can take it, since every flow opens the app
 * (open-app.yaml), and it needs the app's log, which only the iOS hosts give.
 *
 * On GitHub's macOS runners the simulator sometimes launches the app and then
 * doesn't run it: on run 47569472493 (#1242, issue #1249), store-review.yaml's
 * launchApp ended at 21:22:44.8 with FrontBoard reporting "Bootstrap success"
 * for the new process, which then logged no line at all, and drew nothing,
 * until open-app.yaml's wait for "Count: 0" failed at 21:23:05.7. The
 * simulator was swamped (its push service logged about 72,000 lines in those
 * 22 seconds), and the next flow's app process logged as usual. #862 and
 * #1041 saw the same blank, silent launch.
 *
 * An app that breaks on launch logs as it does (UIKit's setup, Lynx's errors),
 * so silence says the simulator never ran it. A line counts from the launch's
 * start when a process that hadn't logged before it wrote it (the new app,
 * which can log before Maestro reports the launch done), and from the
 * launch's end from any process. The log has to have lines from before the
 * launch, and runFlows asks only while the log's stream still runs
 * ({@link RunFlowsOptions.appLogLive}), so a stream that stopped can't look
 * like a silent app. A launch with `stopApp: false` (app-state.yaml's)
 * brings back the process that was running rather than starting one, so
 * silence after it says nothing about the simulator, and it finds nothing.
 */
export const silentLaunch = (
  outputDir: string,
  flow: Flow,
  appLog: string,
): string | undefined => {
  const commands = flowCommands(outputDir, flow) ?? [];
  const spans = (status: string, name?: string) =>
    commands.flatMap(({ command, metadata }) =>
      metadata?.status === status &&
      metadata.timestamp !== undefined &&
      (name === undefined || command?.[name] !== undefined)
        ? [
            {
              start: metadata.timestamp,
              end: metadata.timestamp + (metadata.duration ?? 0),
              resumes:
                (command?.[name ?? ''] as { stopApp?: boolean } | undefined)
                  ?.stopApp === false,
            },
          ]
        : [],
    );
  const gaveUp = Math.max(...spans('FAILED').map(({ end }) => end));
  const launch = spans('COMPLETED', 'launchAppCommand')
    .filter(({ end }) => end <= gaveUp)
    .reduce<{ start: number; end: number; resumes: boolean } | undefined>(
      (last, span) => (last === undefined || span.end > last.end ? span : last),
      undefined,
    );
  if (
    !Number.isFinite(gaveUp) ||
    launch === undefined ||
    launch.resumes ||
    gaveUp - launch.end < SILENT_LAUNCH_SECONDS * 1000
  ) {
    return undefined;
  }
  // The processes that logged before the launch: the app the launch replaced.
  const earlier = new Set<string>();
  let logging = false;
  for (const line of appLog.split('\n')) {
    const time = logLineTime(line);
    if (time === undefined) {
      continue;
    }
    // log stream's columns: date, time, thread, type, activity, then the pid.
    const pid = line.split(/\s+/)[5] ?? '';
    if (time < launch.start) {
      logging = true;
      earlier.add(pid);
    } else if (time < launch.end) {
      if (!earlier.has(pid)) {
        return undefined;
      }
    } else if (time <= gaveUp) {
      return undefined;
    }
  }
  return logging
    ? `the app's process logged nothing for ${Math.round((gaveUp - launch.end) / 1000)}s after the simulator launched it`
    : undefined;
};

/**
 * A line of the log Maestro's XCTest driver writes to its session's folder
 * (`xctest_runner_<time>.log`): the time it was logged, in UTC to the
 * microsecond, and the message after the process tag.
 */
const DRIVER_LOG_LINE =
  /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d\.\d{3})\d*\+0000 \S+ (.*)$/;

/**
 * What Maestro's iOS driver logs when it reads the screen and finds no app
 * in front: it then answers with SpringBoard's hierarchy instead.
 */
const DRIVER_NO_FOREGROUND_APP =
  'No foreground app found returning springboard app hierarchy';

/**
 * Says so when, during `flow`'s last failed command in Maestro's latest
 * session in `outputDir`, Maestro's iOS driver read SpringBoard's screen
 * rather than the app's, every time, while the app was running; otherwise
 * undefined. Every flow can take it, since each reads the app's screen.
 *
 * Maestro 2.10's driver reads the screen of the app XCTest reports as
 * `runningForeground` (`RunningApp.getForegroundApp()`), and SpringBoard's
 * when there's none. On the iOS 27 simulators of GitHub's macOS runners,
 * XCTest sometimes went on reporting Lynx Explorer as running but not in
 * front for minutes after launchApp started it, with the app on screen and
 * active (issue #1168: the nightly runs of 2026-12-04 and 2026-12-05). Every
 * check then read SpringBoard's app switcher, so app.yaml and lazy-route.yaml
 * failed on "Count: 0" with the counter showing in their screenshots. It
 * cleared by itself 3 minutes later in the same session, and the 2026-12-04
 * nightly passed both in a new one, so the flow runs once more.
 */
export const driverMissedApp = (
  outputDir: string,
  flow: Flow,
  appId: string,
): string | undefined => {
  const session = flowSession(outputDir, flow);
  const failed = (flowCommands(outputDir, flow) ?? [])
    .flatMap(({ metadata }) =>
      metadata?.status === 'FAILED' && metadata.timestamp !== undefined
        ? [
            {
              start: metadata.timestamp,
              end: metadata.timestamp + (metadata.duration ?? 0),
            },
          ]
        : [],
    )
    // The failed command that started last is the one that failed: the
    // runFlow and retry around it fail with it, and start before it.
    .sort((a, b) => a.start - b.start)
    .at(-1);
  if (!session || !failed) {
    return undefined;
  }
  const driverLog = readdirSync(session).find((entry) =>
    /^xctest_runner_.*\.log$/.test(entry),
  );
  if (!driverLog) {
    return undefined;
  }
  let springboard = 0;
  let running = false;
  for (const line of readFileSync(path.join(session, driverLog), 'utf8').split(
    '\n',
  )) {
    const match = DRIVER_LOG_LINE.exec(line);
    const time = match && Date.parse(`${match[1]}T${match[2]}Z`);
    if (!match || !time || time < failed.start || time > failed.end) {
      continue;
    }
    const message = match[3]!;
    if (
      message.includes(`View hierarchy snapshot for Application '${appId}'`)
    ) {
      // The driver read the app's screen at least once, so the check failed
      // on what the app showed.
      return undefined;
    }
    if (message.includes(DRIVER_NO_FOREGROUND_APP)) {
      springboard++;
    }
    // The latest report decides: an app that stopped during the command
    // failed it itself, whatever the driver read before.
    if (message.startsWith('Detected running apps:')) {
      running = message.includes(`"${appId}"`);
    }
  }
  return springboard > 0 && running
    ? "Maestro's iOS driver read SpringBoard's screen throughout, as XCTest didn't count the running app as in front"
    : undefined;
};

/**
 * Saves what a maintainer needs to see why Maestro hung, since the CI log
 * only shows that a flow never finished: a screenshot of the device, and the
 * end of Maestro's output and log, where the last command started is the one
 * it hung on. Prints the log's end too. Returns the report's path.
 */
const reportStall = async (
  flow: Flow,
  result: RunResult,
  { outputDir, screenshot }: FlowRunOptions,
  run: number,
) => {
  const report = path.join(outputDir, `hung-${run}.log`);
  await screenshot(path.join(outputDir, `hung-${run}.png`));
  const log = latestMaestroLog(outputDir);
  const logEnd = log
    ? lastLines(readFileSync(log, 'utf8'), 80)
    : '(Maestro wrote no log.)';
  writeFileSync(
    report,
    `Maestro finished no flow for ${stallMinutes} minutes while running native/${flow.file}, so it was stopped.\n\n` +
      `The end of its output:\n${lastLines(result.output, 40)}\n\n` +
      `The end of its log (${log ?? 'none'}):\n${logEnd}\n`,
  );
  console.error(
    `\n! Maestro hung on native/${flow.file}. The end of its log:\n${lastLines(logEnd, 15)}\n(More in ${report}, with a screenshot.)`,
  );
  return report;
};

/**
 * Runs `flows` with {@link runMaestro} and returns each one's outcome, in
 * order. When Maestro stops before reporting on every flow, only the flows
 * it didn't report on run again, in a new session:
 *
 * - up to {@link DRIVER_RETRIES} times when its iOS driver didn't start.
 *   Even with the driver's startup timeout at 180s, it sometimes isn't up in
 *   time on GitHub's macOS runners (the nightly of 2026-10-14 and PR runs on
 *   2026-10-13 and 2026-10-15). It's always the first session on the fresh
 *   simulator, and the next, with the driver installed, gets going.
 * - up to {@link STALL_RETRIES} times when it hung, after saving what it was
 *   doing (see {@link reportStall}).
 *
 * A flow that ran and failed an assertion also runs again, up to
 * {@link DEVICE_FAULT_RETRIES} times, when its {@link Flow.deviceFault}
 * finds the device at fault in the app's log, when the simulator failed
 * one of its commands (see {@link simulatorFault}), when the app the
 * simulator launched never ran (see {@link silentLaunch}), or when Maestro's
 * iOS driver read SpringBoard's screen instead of the running app's (see
 * {@link driverMissedApp}). When that fault lasts until the device
 * restarts, so do the flows that failed after it in the same session, which
 * ran on the device it left behind. And every flow
 * that failed in
 * a session where Maestro lost the device runs again, once (see
 * {@link DEVICE_LOST_RETRIES}), after the device is brought back. So does
 * every flow that failed or wasn't reached in a session in which the
 * simulator shut down (see {@link SIMULATOR_OFF_RETRIES}).
 *
 * Any other flow that failed runs once more too, on a restarted device, with
 * the same allowance as a device fault, unless more than half of the
 * session's flows failed (see {@link UNEXPLAINED_FAILURE}). If it passes, its
 * outcome says it's flaky. And a session in which {@link FAILURE_STREAK}
 * flows fail in a row is stopped, once per host: the device restarts, and
 * those flows and the ones the session didn't reach run in a new session.
 */
export const runFlows = async (
  flows: readonly Flow[],
  options: FlowRunOptions,
): Promise<Map<Flow, FlowOutcome>> => {
  checkCanvasFlows(flows);
  const outcomes = new Map<Flow, FlowOutcome>();
  let driverRetries = 0;
  let stallRetries = 0;
  let deviceLostRetries = 0;
  let simulatorOffRetries = 0;
  let streakStops = 0;
  const deviceFaultRetries = new Map<Flow, number>();
  // The failure each flow running again for a device fault had, which stands
  // if the session ends before it runs.
  const deviceFaultFailures = new Map<Flow, FlowOutcome>();
  // The flows running again with no device fault to explain their failure
  // (UNEXPLAINED_FAILURE), with that failure's reason, which a pass then
  // reports as flaky.
  const unexplained = new Map<Flow, string>();
  // The waits that came near their timeout in the flows that passed
  // (reportSlowWaits).
  const slow: { flow: Flow; wait: SlowWait }[] = [];
  /**
   * Whether `flow` is marked as a known failure ({@link Flow.knownFailure})
   * on this platform, or on either without one: failing again says nothing
   * new.
   */
  const expectedToFail = (flow: Flow) =>
    options.platform === undefined
      ? flow.knownFailure !== undefined
      : flow.knownFailure?.[options.platform] !== undefined;
  for (let run = 1; ; run++) {
    const pending = flows.filter((flow) => !outcomes.has(flow));
    // Only this session's part of the app's log counts as a device fault:
    // the log runs for the whole host, so a slow launch an earlier session
    // logged would otherwise rerun a flow that failed this time with WebKit
    // starting normally.
    const appLogStart = options.appLog?.().length ?? 0;
    await options.beforeSession?.();
    const result = await runMaestro(
      pending,
      options,
      run,
      streakStops < FAILURE_STREAK_STOPS
        ? failureStreak(pending.length)
        : undefined,
    );
    if (result.stopped) {
      streakStops++;
    }
    // What Maestro printed before it was stopped: told to stop, it reports
    // the flow it was running, and every flow after it, as failed.
    const output =
      result.timedOut?.output ?? result.stopped?.output ?? result.output;
    const reported = reportFailures(
      path.join(options.outputDir, `report-${run}.xml`),
    );
    const results = parseResults(output, pending, reported);
    // A flow Maestro passed fails on its pixels as on an assertion, so a
    // failure here runs again like any other.
    for (const [flow, outcome] of results) {
      const reason =
        outcome.status === 'passed' &&
        flow.screenshots?.((name) =>
          screenshotColors(options.outputDir, flow, name),
        );
      if (reason) {
        results.set(flow, { status: 'failed', reason });
      }
    }
    for (const [flow, outcome] of results) {
      if (outcome.status === 'passed') {
        for (const wait of slowWaits(
          flowCommands(options.outputDir, flow) ?? [],
        )) {
          slow.push({ flow, wait });
        }
      }
    }
    // The flows that failed because Maestro lost the device, by the report or
    // by their own commands, which say so when the report doesn't (see
    // lostDevice).
    const lostIn = new Set(
      [...results]
        .filter(
          ([flow, outcome]) =>
            outcome.status === 'failed' &&
            (DEVICE_LOST.test(
              reported.get(path.basename(flow.file, '.yaml')) ?? '',
            ) ||
              lostDevice(options.outputDir, flow)),
        )
        .map(([flow]) => flow),
    );
    const deviceLost =
      deviceLostRetries < DEVICE_LOST_RETRIES &&
      ([...reported.values()].some((message) => DEVICE_LOST.test(message)) ||
        lostIn.size > 0);
    // Asked only after a session that didn't pass every flow. deviceOff comes
    // first so that the iOS Simulator saves its logs even when Maestro's
    // output already says it was off.
    const simulatorOff =
      result.code !== 0 &&
      ((await options.deviceOff?.()) === true || SIMULATOR_OFF.test(output));
    // Every flow that failed or wasn't reached runs again in a new session,
    // after the simulator boots again: none of them says anything about the
    // app.
    const restartOff =
      simulatorOff &&
      options.recover !== undefined &&
      simulatorOffRetries < SIMULATOR_OFF_RETRIES;
    const deviceFaulted: Flow[] = [];
    // Whether a device fault this session lasts until the device restarts.
    let restart = false;
    // Whether this session's failures that nothing explains run again: not
    // when so many flows failed that the app is the likelier cause. A flow
    // Maestro's driver failed before it reached the app doesn't count: it
    // says nothing about the app, and runs again anyway (DRIVER_RETRIES).
    const failedHere = [...results.values()].filter(
      (outcome) =>
        outcome.status === 'failed' &&
        !outcome.reason.includes(DRIVER_NOT_READY),
    ).length;
    const retryUnexplained = retriesUnexplained(failedHere, flows.length);
    // The first flow this session whose device fault lasts until the device
    // restarts. The device restarts only after the session, so every flow
    // after it ran on the device that fault left behind: on run 47627180461
    // (#1256, issue #1258), calendar-events.yaml launched the app under the
    // contacts share sheet contacts.yaml's slow launch left on screen, and
    // failed with no check of its own to find that. So a flow that fails
    // after it runs again too, within its own allowance. Results come in the
    // order Maestro ran the flows, so the flows that failed before it keep
    // their failures.
    let restartFault: Flow | undefined;
    for (const [flow, outcome] of results) {
      // Failed before touching the app, so it runs again.
      if (
        outcome.status === 'failed' &&
        outcome.reason.includes(DRIVER_NOT_READY)
      ) {
        continue;
      }
      // Failed because Maestro lost the device, so its failure says nothing
      // about the app, and it runs again without spending its allowance below.
      // A flow's device-fault retry can be the session that loses the device:
      // on run 47532492711 (#1232, issue #1246) webview.yaml ran again after
      // a slow WebKit launch, and Maestro lost the device in its launchApp.
      // The session's own limit (DEVICE_LOST_RETRIES) still stops a device
      // that keeps dropping Maestro. If the flow doesn't run again, the
      // failure that stands is an earlier one that reached the app, when it
      // had one (see below).
      if (outcome.status === 'failed' && deviceLost && lostIn.has(flow)) {
        if (!deviceFaultFailures.has(flow)) {
          deviceFaultFailures.set(flow, outcome);
        }
        console.warn(
          `! native/${flow.file} failed (${outcome.reason}) because Maestro lost the device; running it again.`,
        );
        deviceFaulted.push(flow);
        continue;
      }
      // One allowance per flow (DEVICE_FAULT_RETRIES, or the flow's own
      // deviceFaultRetries) for both kinds of device fault, so a flow that
      // failed in a session where Maestro lost the device, before the loss,
      // doesn't get another run when its log then shows a slow launch: a flow
      // that fails twice on the app fails the run. The second failure is the
      // one reported, as for any device fault: it happened on a device that
      // answered, where the first can be only Maestro's
      // DeviceUnreachableException. (The first stands only when the session
      // ends before the flow runs again.)
      const retries = deviceFaultRetries.get(flow) ?? 0;
      const allowed = flow.deviceFaultRetries ?? DEVICE_FAULT_RETRIES;
      // A flow Maestro lost the device in, once DEVICE_LOST_RETRIES is spent,
      // doesn't run again on the strength of a check of its log, which says
      // nothing about a session that never reached the app: that would be a
      // way around the limit. A simulator that shut down still restarts it.
      if (
        outcome.status === 'failed' &&
        retries < allowed &&
        (!lostIn.has(flow) || restartOff)
      ) {
        const fault = restartOff
          ? 'the simulator shut down in that session'
          : deviceLost
            ? 'Maestro lost the device in that session'
            : (simulatorFault(options.outputDir, flow) ??
              // Before driverMissedApp, whose fault never needs a restart,
              // so that a flow's own fault that does (unansweredPhotoSave)
              // still restarts the device.
              flow.deviceFault?.(
                options.appLog?.().slice(appLogStart) ?? '',
                flowWindow(options.outputDir, flow),
                flowSystemLog(options.outputDir, flow),
              ) ??
              (options.appLog && options.appLogLive?.() === true
                ? silentLaunch(options.outputDir, flow, options.appLog())
                : undefined) ??
              driverMissedApp(options.outputDir, flow, options.appId) ??
              (restartFault && {
                reason: `it ran after native/${restartFault.file} failed, on the device that failure left, which restarts before the flows run again`,
                restart: true,
              }) ??
              // Last, so that a fault a check found keeps its own reason. It
              // needs a restart, so the flows that fail after this one in the
              // session are put down to the device it left (restartFault).
              (retryUnexplained && !expectedToFail(flow)
                ? { reason: UNEXPLAINED_FAILURE, restart: true as const }
                : undefined));
        if (fault) {
          const reason = typeof fault === 'string' ? fault : fault.reason;
          if (typeof fault !== 'string') {
            restart = true;
            restartFault ??= flow;
          }
          if (reason === UNEXPLAINED_FAILURE) {
            unexplained.set(flow, outcome.reason);
          }
          deviceFaultRetries.set(flow, retries + 1);
          deviceFaultFailures.set(flow, outcome);
          console.warn(
            `! native/${flow.file} failed (${outcome.reason}), and ${reason}; running it again (${retries + 1} of ${allowed}).`,
          );
          deviceFaulted.push(flow);
          continue;
        }
      }
      // A flow that failed because Maestro lost the device, with no run left,
      // keeps the failure it had on the app before, if any, which says more
      // than the "Unknown error" Maestro can report for a lost device.
      const flaky =
        outcome.status === 'passed' ? unexplained.get(flow) : undefined;
      outcomes.set(
        flow,
        flaky === undefined
          ? (lostIn.has(flow) && deviceFaultFailures.get(flow)) || outcome
          : { status: 'passed', flaky },
      );
    }
    const unfinished = pending.filter(
      (flow) => !outcomes.has(flow) && !deviceFaulted.includes(flow),
    );
    // A session stopped for a streak of failures (FAILURE_STREAK) left the
    // device in a state the flows after it couldn't start from either, so it
    // restarts before they run, as before a flow that failed runs again.
    const stoppedEarly =
      result.stopped !== undefined &&
      (unfinished.length > 0 || deviceFaulted.length > 0);
    if (restartOff) {
      simulatorOffRetries++;
      console.warn(
        `! The simulator shut down during that Maestro session; restarting it, and running the flows it failed or didn't reach again in a new session (${simulatorOffRetries} of ${SIMULATOR_OFF_RETRIES}).`,
      );
      await options.recover!();
    } else if (deviceLost && deviceFaulted.length > 0) {
      deviceLostRetries++;
      console.warn(
        `! Maestro lost the device; ${deviceFaulted.length} flow(s) failed in that session, and run again in a new one once the device is back (${deviceLostRetries} of ${DEVICE_LOST_RETRIES}).`,
      );
      await options.recover?.();
    } else if ((restart && deviceFaulted.length > 0) || stoppedEarly) {
      // Android's recover only waits for the emulator to answer adb.
      const back =
        options.platform === 'android'
          ? 'once the emulator answers'
          : 'after the device restarts';
      console.warn(
        stoppedEarly
          ? `! The flows that failed, and the ones that session didn't reach, run in a new session ${back}.`
          : `! The flows that failed run again in a new session ${back}.`,
      );
      await options.recover?.();
    }
    if (unfinished.length === 0) {
      if (deviceFaulted.length > 0) {
        continue;
      }
      break;
    }
    const names = unfinished.map((flow) => `native/${flow.file}`).join(', ');
    const [first] = unfinished as [Flow, ...Flow[]];
    if (restartOff) {
      continue;
    }
    // The device is back (recover above) and these flows never reached it, so
    // they run in the new session with the ones Maestro lost.
    if (deviceLost && deviceFaulted.length > 0) {
      continue;
    }
    // The device restarted (above), and these flows never ran on it.
    if (result.stopped) {
      continue;
    }
    let reason: (flow: Flow) => string;
    if (simulatorOff) {
      // Said rather than "exited without reporting on it", which reads as
      // Maestro's own fault.
      reason = () =>
        `the device shut down during Maestro's session${simulatorOffRetries > 0 ? ', again after it was restarted' : ''}`;
    } else if (result.timedOut) {
      const report = await reportStall(first, result, options, run);
      if (stallRetries < STALL_RETRIES) {
        stallRetries++;
        console.warn(
          `! Running ${names} again in a new Maestro session (${stallRetries} of ${STALL_RETRIES}).`,
        );
        continue;
      }
      reason = (flow) =>
        flow === first
          ? `Maestro hung on it in ${STALL_RETRIES + 1} sessions, finishing no flow for ${stallMinutes} minutes each time (see ${report})`
          : `Maestro hung on native/${first.file} before it`;
    } else if (result.output.includes(DRIVER_NOT_READY)) {
      if (driverRetries < DRIVER_RETRIES) {
        driverRetries++;
        console.warn(
          `! Maestro's iOS driver didn't start in time; running ${names} again (${driverRetries} of ${DRIVER_RETRIES}).`,
        );
        continue;
      }
      reason = () =>
        `Maestro's iOS driver didn't start in time in ${DRIVER_RETRIES + 1} sessions`;
    } else {
      reason = () =>
        `Maestro exited with code ${result.code} without reporting on it (its output is above)`;
    }
    for (const flow of unfinished) {
      outcomes.set(
        flow,
        deviceFaultFailures.get(flow) ?? {
          status: 'not-run',
          reason: reason(flow),
        },
      );
    }
    for (const flow of deviceFaulted) {
      outcomes.set(flow, deviceFaultFailures.get(flow)!);
    }
    break;
  }
  reportSlowWaits(slow, options.platform);
  return new Map(flows.map((flow) => [flow, outcomes.get(flow)!]));
};
