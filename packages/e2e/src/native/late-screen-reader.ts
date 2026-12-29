import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { check, type RunResult } from '../process.ts';
import {
  buildScreenReader,
  READER_PACKAGE,
  READER_SERVICE,
} from './screen-reader-app.ts';

/** The link of the page that's read (fixtures/screen-reader.ts). */
const PAGE_LINK = 'angularlynx-e2e://screen-reader';

/** A page to leave it for, which does nothing by itself (fixtures/fonts.ts). */
const OTHER_LINK = 'angularlynx-e2e://fonts';

/** The two apps Maestro drives the emulator with. */
const MAESTRO_APPS = ['dev.mobile.maestro', 'dev.mobile.maestro.test'];

/** An element a screen reader reaches, as ReaderService.java prints it. */
export type ReaderNode = {
  readonly name: string;
  readonly clickable: boolean;
  /** Its middle on the screen, in pixels. */
  readonly x: number;
  readonly y: number;
};

/**
 * The elements in the stand-in screen reader's answer to `tree`, or undefined
 * when it didn't answer: Android hasn't started it yet.
 */
export const readerNodes = (output: string): ReaderNode[] | undefined => {
  // dumpsys indents what a service prints, and ends lines as Windows does on
  // some hosts.
  const lines = output.split('\n').map((line) => line.trim());
  if (!lines.includes('reader|done')) return undefined;
  return lines.flatMap((line) => {
    const node =
      /^reader\|node\|(click|-)\|(-?\d+),(-?\d+),(-?\d+),(-?\d+)\|(.+)$/.exec(
        line,
      );
    if (!node) return [];
    const [left, top, right, bottom] = node.slice(2, 6).map(Number) as [
      number,
      number,
      number,
      number,
    ];
    return [
      {
        name: node[6]!,
        clickable: node[1] === 'click',
        x: Math.round((left + right) / 2),
        y: Math.round((top + bottom) / 2),
      },
    ];
  });
};

/**
 * Starts a screen reader while a page is open, and says what it can't read or
 * use there (issue #1740). Lynx readies an element for a screen reader only
 * as it builds it, so on the page open as TalkBack started, text and controls
 * were missing; the shell's ScreenReaderCatchUp.kt goes over it.
 *
 * Maestro can't check this: it reads the screen as an accessibility service
 * itself, without touch exploration, and Android stops the others while it
 * runs. So a small app stands in for TalkBack (screen-reader-app.ts).
 *
 * Twice, and each time it first shows that the elements are missing, since
 * without that it would prove nothing:
 *
 * 1. A page with text, a control and a list.
 * 2. After the screen reader went off again, a new page in the same app, with
 *    a sheet open over it. The page under the sheet counts too.
 */
export const checkLateScreenReader = async ({
  adb,
  tryAdb,
  appId,
  logFile,
  logcat,
  build = buildScreenReader,
  pollMs = 500,
  timeoutMs = 20_000,
}: {
  /** Runs adb, and fails the host when it fails. */
  adb: (args: string[]) => Promise<RunResult>;
  /** Runs adb, whatever it answers. */
  tryAdb: (args: string[]) => Promise<RunResult>;
  appId: string;
  logFile: string;
  /** The device's log so far. */
  logcat: () => string;
  /** Builds the stand-in in a folder. */
  build?: (dir: string, logFile: string) => Promise<string>;
  pollMs?: number;
  /** How long an element has to appear. */
  timeoutMs?: number;
}): Promise<string[]> => {
  const ask = (...args: string[]) =>
    tryAdb([
      'shell',
      'dumpsys',
      'activity',
      'service',
      READER_SERVICE,
      ...args,
    ]);
  const secureSetting = async (name: string) =>
    (await adb(['shell', 'settings', 'get', 'secure', name])).output.trim();
  const open = (link: string) =>
    adb([
      'shell',
      'am',
      'start',
      '-W',
      '-a',
      'android.intent.action.VIEW',
      '-d',
      link,
      appId,
    ]);

  /**
   * Reads the screen until `ready`, or fails with `problem` and the names
   * that were there.
   */
  const read = async (
    ready: (nodes: ReaderNode[]) => boolean,
    problem: string,
  ): Promise<ReaderNode[]> => {
    const deadline = Date.now() + timeoutMs;
    let nodes: ReaderNode[] | undefined;
    do {
      nodes = readerNodes((await ask('tree', appId)).output);
      if (nodes && ready(nodes)) return nodes;
      await delay(pollMs);
    } while (Date.now() < deadline);
    const seen = nodes
      ? `It reached: ${nodes.map(({ name }) => name).join(', ') || 'nothing'}.`
      : "Android hadn't started it.";
    check(false, `${problem} within ${timeoutMs / 1000}s. ${seen}`);
  };
  const has = (nodes: ReaderNode[], name: string, clickable = false) =>
    nodes.some((node) => node.name === name && (node.clickable || !clickable));

  const explore = async (on: boolean) => {
    await ask('explore', on ? 'on' : 'off');
    const deadline = Date.now() + timeoutMs;
    while (
      (await secureSetting('touch_exploration_enabled')) !== (on ? '1' : '0')
    ) {
      check(
        Date.now() < deadline,
        `Android didn't turn touch exploration ${on ? 'on' : 'off'} for the stand-in screen reader within ${timeoutMs / 1000}s.`,
      );
      await delay(pollMs);
    }
  };

  /**
   * Turns the screen reader on over the page that's open, and waits for it to
   * reach `texts` and `controls`, none of which it may reach before.
   */
  const startOver = async (texts: string[], controls: string[]) => {
    const names = [...texts, ...controls];
    const before = readerNodes((await ask('tree', appId)).output) ?? [];
    const already = names.filter((name) => has(before, name));
    check(
      already.length === 0,
      `a page built with no screen reader on already showed one "${already.join('", "')}", so this check proves nothing. Lynx may no longer draw them into the view around them; change fixtures/screen-reader.ts to elements it does.`,
    );
    await explore(true);
    return read(
      (nodes) =>
        texts.every((name) => has(nodes, name)) &&
        controls.every((name) => has(nodes, name, true)),
      `a screen reader that started with the page open didn't reach "${names.join('", "')}"`,
    );
  };

  const click = async (name: string, then: string) => {
    const { output } = await ask('click', appId, name);
    check(
      output.includes('reader|done'),
      `a screen reader that started with the page open couldn't click "${name}".`,
    );
    await read(
      (nodes) => has(nodes, then),
      `"${name}" was clicked by a screen reader that started with the page open, and "${then}" didn't show`,
    );
  };

  const dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-e2e-reader-'));
  const services = 'enabled_accessibility_services';
  let servicesBefore: string | undefined;
  const logStart = logcat().length;
  try {
    await adb(['install', '-r', await build(dir, logFile)]);
    // Android runs no other accessibility service while Maestro's holds the
    // screen.
    for (const app of MAESTRO_APPS) {
      await tryAdb(['shell', 'am', 'force-stop', app]);
    }
    servicesBefore = await secureSetting(services);
    await adb(['shell', 'settings', 'put', 'secure', services, READER_SERVICE]);
    await adb([
      'shell',
      'settings',
      'put',
      'secure',
      'accessibility_enabled',
      '1',
    ]);

    await adb(['shell', 'am', 'force-stop', appId]);
    await open(PAGE_LINK);
    await read(
      (nodes) => has(nodes, 'Reader page 1'),
      `the stand-in screen reader didn't see the page ${PAGE_LINK} opens`,
    );
    const nodes = await startOver(
      ['Read 0 times', 'Reader row 1'],
      ['Read again', 'Last row'],
    );
    check(
      !has(nodes, 'Not for the reader'),
      'a screen reader that started with the page open reached the text with `accessibility-element="false"`.',
    );
    await click('Read again', 'Read 1 times');
    await click('Last row', 'Reader row 30');

    await explore(false);
    await open(OTHER_LINK);
    await read(
      (nodes) => !has(nodes, 'Reader page 1'),
      `${OTHER_LINK} didn't take the place of the page the screen reader read`,
    );
    await open(PAGE_LINK);
    const page = await read(
      (nodes) => has(nodes, 'Reader page 2') && has(nodes, 'Open reader sheet'),
      `${PAGE_LINK} didn't open its page a second time`,
    );
    // Lynx answers a screen reader's click only once it's on, so this is a tap.
    const { x, y } = page.find(({ name }) => name === 'Open reader sheet')!;
    await adb(['shell', 'input', 'tap', String(x), String(y)]);
    await read(
      (nodes) => has(nodes, 'Reader sheet'),
      `tapping "Open reader sheet" didn't open the sheet`,
    );
    await startOver(['In the sheet'], ['Close reader sheet']);
    await click('Close reader sheet', 'Read 0 times');
    await click('Read again', 'Read 1 times');
    return [];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  } finally {
    // How many elements and how long, on a machine whose speed varies, so
    // it's printed rather than checked.
    for (const line of logcat().slice(logStart).split('\n')) {
      if (/for the screen reader|The screen reader can't/.test(line)) {
        console.log(line.trim());
      }
    }
    // A local run reuses the emulator: it gets its own services back, and
    // touch exploration off. Uninstalling stops the stand-in.
    if (servicesBefore !== undefined) {
      await tryAdb(
        servicesBefore === 'null' || servicesBefore === ''
          ? ['shell', 'settings', 'delete', 'secure', services]
          : ['shell', 'settings', 'put', 'secure', services, servicesBefore],
      );
    }
    await tryAdb(['uninstall', READER_PACKAGE]);
    await tryAdb(['shell', 'am', 'force-stop', appId]);
    rmSync(dir, { recursive: true, force: true });
  }
};
