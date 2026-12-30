import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  checkPrivateTaps,
  PRIVATE_NAME,
  PUSH_ACTION,
  TAPS,
} from './private-taps.ts';

const APP = 'com.example.app';

describe('checkPrivateTaps', () => {
  let dir: string;
  let requestLog: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'private-taps-'));
    requestLog = path.join(dir, 'requests.log');
    // An earlier run's, which says nothing about this one.
    writeFileSync(requestLog, 'GET /e2e-echo?opened=push-untapped-open\n');
  });

  afterEach(() => rmSync(dir, { recursive: true }));

  /**
   * Runs the check on a phone that opens a page when `opens` says so.
   */
  const checkOn = ({
    opens = (by) => !by.includes('untapped'),
    lets = false,
    showsPushesOf = PUSH_ACTION,
  }: {
    /** Whether an intent whose route ends in `by` opens its page. */
    opens?: (by: string) => boolean;
    /** Whether Android lets anyone start the private name. */
    lets?: boolean;
    /** The action of the pending intent Firebase's notification has. */
    showsPushesOf?: string;
  } = {}) => {
    let pushed = false;
    const run = async (args: string[]) => {
      const command = args.join(' ');
      if (command.startsWith('shell su 0 am broadcast')) pushed = true;
      if (command === 'shell dumpsys activity -a intents') {
        const intent = `      requestIntent=act=${showsPushesOf} flg=0x14000000 pkg=${APP} (has extras)`;
        return { code: 0, output: pushed ? `* ${APP}\n${intent}\n` : '' };
      }
      const by = /am start .*opened\?by=([\w-]+)'/.exec(command)?.[1];
      if (by === undefined) return { code: 0, output: '' };
      if (!command.startsWith('shell su 0') && !lets) {
        return { code: 255, output: 'Permission Denial: not exported' };
      }
      if (opens(by) || (by === 'refused' && lets)) {
        appendFileSync(requestLog, `GET /e2e-echo?opened=${by}\n`);
      }
      return { code: 0, output: 'Status: ok' };
    };
    return checkPrivateTaps({
      adb: run,
      tryAdb: run,
      appId: APP,
      requestLog,
      settleMs: 0,
      timeoutMs: 20,
    });
  };

  it('passes when each tap opens its page, and nothing else does', async () => {
    expect(await checkOn()).toEqual([]);
  });

  it.each(TAPS.map(({ name }) => name))(
    'says when a tap on a %s opens nothing',
    async (name) => {
      expect(
        await checkOn({
          opens: (by) => !by.startsWith(name) && !by.includes('untapped'),
        }),
      ).toEqual([
        expect.stringContaining(`with the app open, a tap on a ${name}`),
        expect.stringContaining(`with the app closed, a tap on a ${name}`),
      ]);
    },
  );

  it.each(TAPS.map(({ name }) => name))(
    "says when a %s's page opens without a tap",
    async (name) => {
      expect(
        await checkOn({
          opens: (by) => !by.includes('untapped') || by.startsWith(name),
        }),
      ).toEqual([
        expect.stringContaining(`\`opened=${name}-untapped-closed\``),
        expect.stringContaining(`\`opened=${name}-untapped-open\``),
      ]);
    },
  );

  it('says when Android lets anyone start the private name', async () => {
    expect(await checkOn({ lets: true })).toEqual([
      expect.stringContaining("let adb's shell start"),
      expect.stringContaining('`opened=refused`'),
    ]);
  });

  it('says when a push that Firebase shows opens the app another way', async () => {
    expect(
      await checkOn({ showsPushesOf: 'android.intent.action.MAIN' }),
    ).toEqual([expect.stringContaining('a tap on a push that Firebase shows')]);
  });
});

// Under other names Android starts nothing, or the shell reads nothing.
it('sends each tap as the shell does', () => {
  const shell = path.join(
    import.meta.dirname,
    '../../../native/templates/android/app/src/main/java/dev/angularlynx/shell',
  );
  const constants = (file: string) =>
    [
      ...readFileSync(path.join(shell, file), 'utf8').matchAll(
        /const val \w+ = "([^"]+)"/g,
      ),
    ].map(([, value]) => value);
  expect(constants('PrivateStart.kt')).toEqual([PRIVATE_NAME]);
  const [shortcut, notification, push, widget] = TAPS;
  for (const [tap, file] of [
    [shortcut!, 'ShortcutsModule.kt'],
    [notification!, 'Notifications.kt'],
    [push!, 'PushModule.kt'],
    [widget!, 'WidgetsModule.kt'],
  ] as const) {
    const names = Object.keys(tap.carries('/')).filter(
      // The key an app's server puts the route in, which the runtime reads.
      (name) => name !== 'route',
    );
    expect(constants(file)).toEqual(
      expect.arrayContaining([...names, ...(tap.action ? [tap.action] : [])]),
    );
  }
});
