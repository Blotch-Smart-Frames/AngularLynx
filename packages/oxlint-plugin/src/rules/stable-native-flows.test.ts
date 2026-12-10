import type * as fs from 'node:fs';

import { beforeEach, describe, expect, it, vi } from 'vitest';

// The rule reads the flows from packages/e2e/native. Every call goes through
// to the real files unless a test answers it, so one test checks the real
// flows and the others drive the reports with flows of their own.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    readdirSync: vi.fn(actual.readdirSync),
    readFileSync: vi.fn(actual.readFileSync),
  };
});

/**
 * The rule, loaded again so that it reads the flows again: it keeps what it
 * found for the rest of a lint run.
 */
const loadRule = async () => {
  vi.resetModules();
  return import('./stable-native-flows.mjs');
};

/**
 * The problems `checkFlow` finds in `steps`, a flow's commands, as
 * `messageId where` lines.
 */
const problems = async (steps: string) => {
  const { checkFlow } = await loadRule();
  return checkFlow('flow.yaml', `appId: \${APP_ID}\n---\n${steps}`).map(
    ({ messageId, data }) => `${messageId} ${data.where}`,
  );
};

describe('alternatives', () => {
  it("splits a pattern at its top-level |, keeping groups', classes' and escaped ones", async () => {
    const { alternatives } = await loadRule();

    expect(
      alternatives(
        'Allow|(Allow only while|While) using the app|[|]|a\\|b|Count: 0',
      ),
    ).toEqual([
      'Allow',
      '(Allow only while|While) using the app',
      '[|]',
      'a\\|b',
      'Count: 0',
    ]);
  });
});

describe('checkFlow', () => {
  it('turns away a permission prompt answered where the flow runs on iOS', async () => {
    expect(
      await problems(`- tapOn: Allow
- runFlow:
    when:
      platform: iOS
    commands:
      - tapOn:
          text: 'Allow Full Access|Allow'
- runFlow:
    when:
      platform: Android
    commands:
      - tapOn: '(Allow only while|While) using the app'
`),
    ).toEqual([
      'promptOnIos native/flow.yaml:3',
      'promptOnIos native/flow.yaml:8',
    ]);
  });

  it("lets iOS answer App Tracking Transparency's prompt, which can't be granted, but only in an iOS block", async () => {
    expect(
      await problems(`- runFlow:
    when:
      platform: iOS
    commands:
      - tapOn: Ask App Not to Track
- tapOn: Ask App Not to Track
`),
    ).toEqual(['promptOnIos native/flow.yaml:8']);
  });

  it('leaves taps on anything else alone', async () => {
    expect(
      await problems(`- tapOn: Open contacts
- tapOn:
    id: counter
- tapOn:
- back
`),
    ).toEqual([]);
  });

  it('turns away a wait for a permission prompt under a minute', async () => {
    const { checkFlow } = await loadRule();

    expect(
      checkFlow(
        'flow.yaml',
        `- extendedWaitUntil:
    visible: 'Allow|Count: 0'
    timeout: 15000
- extendedWaitUntil:
    visible: 'Share All \\d+ Contacts|Contacts: \\d+ read'
- extendedWaitUntil:
    visible: 'Allow|Count: 0'
    timeout: 60000
- extendedWaitUntil:
    visible: 'Count: 0'
    timeout: 5000
- extendedWaitUntil:
    notVisible: Allow
    timeout: 5000
`,
      ).map(({ data }) => `${data.where} ${data.timeout}`),
    ).toEqual(['native/flow.yaml:1 15000 ms', 'native/flow.yaml:4 no timeout']);
  });

  it('turns away a `when: visible` decided on one look', async () => {
    expect(
      await problems(`- tapOn: Cancel
- runFlow:
    when:
      visible: Discard Changes
    commands:
      - tapOn: Discard Changes
- extendedWaitUntil:
    visible: 'Discard Changes|Calendar: canceled'
    timeout: 60000
- runFlow:
    when:
      notVisible: 'Calendar: canceled'
    commands:
      - tapOn: Discard Changes
- tapOn: Done
- runFlow:
    when:
      notVisible: 'Calendar: canceled'
    commands:
      - back
`),
    ).toEqual([
      'singleLook native/flow.yaml:4',
      'singleLook native/flow.yaml:18',
    ]);
  });

  it('accepts a `when` after a wait that lists every alternative, through screenshots, checks and a chain of `when`s', async () => {
    expect(
      await problems(`- extendedWaitUntil:
    visible: 'Change to Always Allow|Allow all the time|Area: (enter|failed)'
    timeout: 60000
- takeScreenshot: prompt
- assertVisible: 'Area: .*'
- runFlow:
    when:
      visible: Change to Always Allow
      platform: Android
    commands:
      - tapOn: Change to Always Allow
- runFlow:
    when:
      platform: Android
      visible: 'Allow all the time|Area: (enter|failed)'
    commands:
      - back
`),
    ).toEqual([]);
  });

  it('carries what a wait settled into a platform block, but not past one', async () => {
    expect(
      await problems(`- extendedWaitUntil:
    visible: 'Discard Changes|Calendar: canceled'
    timeout: 60000
- runFlow:
    when:
      platform: iOS
    commands:
      - runFlow:
          when:
            visible: Discard Changes
          commands:
            - takeScreenshot: discard
- runFlow:
    when:
      visible: Discard Changes
    commands:
      - takeScreenshot: discard
`),
    ).toEqual(['singleLook native/flow.yaml:15']);
  });

  it('accepts a `when` that a retry starts with, which looks at what the failed try left', async () => {
    expect(
      await problems(`- retry:
    maxRetries: 2
    commands:
      - runFlow:
          when:
            visible: Cancel
          commands:
            - tapOn: Cancel
      - runFlow:
          when:
            visible: Cancel
          commands:
            - tapOn: Cancel
- repeat:
    times: 2
    commands:
      - runFlow:
          when:
            visible: Cancel
          commands:
            - tapOn: Cancel
`),
    ).toEqual([
      'singleLook native/flow.yaml:11',
      'singleLook native/flow.yaml:19',
    ]);
  });

  it('counts any other step as one that changes the screen', async () => {
    expect(
      await problems(`- extendedWaitUntil:
    visible: 'Allow|Done'
    timeout: 60000
- runFlow: open-app.yaml
- runFlow:
    when:
      visible: Done
    commands:
      - back
- extendedWaitUntil:
    visible: Done
    timeout: 60000
- runFlow:
    when:
      true: \${OPEN_WITH == 'shell'}
    commands:
      - back
- runFlow:
    when:
      visible: Done
    commands:
      - back
- extendedWaitUntil: Done
- retry
- repeat
- runFlow:
    when:
      visible: Done
    commands:
      - back
- runFlow:
    file: open-app.yaml
`),
    ).toEqual([
      'singleLook native/flow.yaml:7',
      'singleLook native/flow.yaml:20',
      'singleLook native/flow.yaml:28',
    ]);
  });

  it('finds nothing in a file without steps', async () => {
    const { checkFlow } = await loadRule();

    expect(checkFlow('empty.yaml', '')).toEqual([]);
    expect(checkFlow('header.yaml', 'appId: ${APP_ID}\n')).toEqual([]);
  });

  it("says when a flow isn't valid YAML", async () => {
    const { checkFlow } = await loadRule();

    expect(checkFlow('broken.yaml', '- tapOn: [Allow\n')).toEqual([
      {
        messageId: 'unreadable',
        data: {
          where: 'native/broken.yaml',
          error: expect.any(String),
        },
      },
    ]);
  });
});

describe('stable-native-flows', () => {
  const maestroTs = '/repo/packages/e2e/src/native/maestro.ts';

  // A new copy of the rule for each test, since it keeps what it found for
  // the rest of a lint run, and the mocked fs it reads through, which reads
  // the real files until a test answers for it.
  beforeEach(async () => {
    vi.resetModules();
    const actual = await vi.importActual<typeof fs>('node:fs');
    const { readdirSync, readFileSync } = await import('node:fs');
    vi.mocked(readdirSync).mockReset();
    vi.mocked(readdirSync).mockImplementation(actual.readdirSync as never);
    vi.mocked(readFileSync).mockReset();
    vi.mocked(readFileSync).mockImplementation(actual.readFileSync as never);
  });

  it('finds nothing in the real flows', async () => {
    const { default: rule } = await import('./stable-native-flows.mjs');
    const context = { filename: maestroTs, report: vi.fn() };

    rule.create(context as never).Program();

    expect(context.report).not.toHaveBeenCalled();
  });

  it("reports each flow's problems on the file that lists the flows, reading them once a lint run", async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    vi.mocked(readdirSync).mockReturnValue([
      'open-app.yaml',
      'contacts.yaml',
      'README.md',
    ] as never);
    vi.mocked(readFileSync).mockImplementation(((file: string) =>
      file.endsWith('contacts.yaml')
        ? '- tapOn: Allow\n- tapOn: OK\n'
        : '- tapOn: Open\n') as never);
    const { default: rule } = await import('./stable-native-flows.mjs');
    const context = { filename: maestroTs, report: vi.fn() };
    const visitors = rule.create(context as never);

    visitors.Program();
    visitors.Program();

    // One problem, reported by each of the two Program() calls.
    expect(context.report).toHaveBeenCalledTimes(2);
    expect(context.report).toHaveBeenCalledWith({
      loc: { line: 1, column: 0 },
      messageId: 'promptOnIos',
      data: { where: 'native/contacts.yaml:1' },
    });
    expect(readFileSync).toHaveBeenCalledTimes(2);
  });

  it('reports nothing on any other file', async () => {
    const { readdirSync } = await import('node:fs');
    const { default: rule } = await import('./stable-native-flows.mjs');
    const context = {
      filename: '/repo/packages/e2e/src/native/ios.ts',
      report: vi.fn(),
    };

    rule.create(context as never).Program();

    expect(context.report).not.toHaveBeenCalled();
    expect(readdirSync).not.toHaveBeenCalled();
  });
});
