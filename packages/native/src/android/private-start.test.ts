import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TEMPLATES_DIR } from '../generate.ts';
import { resolveAppOptions } from '../options.ts';
import { androidGenerator } from './project.ts';

const SHELL = 'app/src/main/java/dev/angularlynx/shell';
const MANIFEST = 'app/src/main/AndroidManifest.xml';

/** The options of an app with everything a person can tap, and a share target. */
const EVERYTHING = {
  permissions: { notifications: 'News' },
  pushNotifications: true,
  shareTarget: { mimeTypes: ['image/*'] },
  widgets: [{ id: 'walk', name: 'Walk', sizes: ['small'] }],
  liveActivities: [{ kind: 'timer' }],
};

/** What takes a tap out of an intent. */
const TAKES =
  /ShortcutsModule\.run\(|(?:NotificationsModule|PushModule)\.tapped\(|RouteTap\.route\(/g;

/** What MainActivity asks first: whether the intent is the app's own. */
const ASKS = 'if (PrivateStart.sent(intent)) {';

/**
 * The blocks of `source` that `opening` starts, each to its closing brace, and
 * what's left without them.
 */
const blocksOf = (source: string, opening: string) => {
  const blocks: string[] = [];
  let rest = source;
  for (let at = rest.indexOf(opening); at !== -1; at = rest.indexOf(opening)) {
    let end = at + opening.length;
    for (let depth = 1; depth > 0; end++) {
      if (rest[end] === '{') depth++;
      if (rest[end] === '}') depth--;
    }
    blocks.push(rest.slice(at, end));
    rest = rest.slice(0, at) + rest.slice(end);
  }
  return { blocks, rest };
};

describe("A tap on something of the app's own", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'private-start-'));
  });

  afterEach(() => rmSync(dir, { recursive: true }));

  const generate = (options: object = {}) => {
    cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'google-services.json'),
      JSON.stringify({
        project_info: { project_number: '42', project_id: 'chat-app' },
        client: [
          {
            client_info: {
              mobilesdk_app_id: '1:42:android:abc',
              android_client_info: { package_name: 'com.example.chat' },
            },
            api_key: [{ current_key: 'AIza-key' }],
          },
        ],
      }),
    );
    const app = resolveAppOptions(
      { appId: 'com.example.chat', ...options },
      { projectName: 'chat' },
    );
    androidGenerator.configure(dir, app, dir);
    androidGenerator.leaveOut(
      dir,
      { canvas: true, webgl: true, secureRandom: true, webSocket: true },
      app,
    );
  };
  const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
  const alias = () =>
    /<activity-alias\s+android:name="\.PrivateStart"[\s\S]*?<\/activity-alias>/.exec(
      read(MANIFEST),
    )![0];

  it('has a name of its own to start every app by, which only the app can use', () => {
    generate();
    expect(alias()).toContain('android:exported="false"');
    expect(alias()).toContain('android:targetActivity=".MainActivity"');
    // Android refuses an alias that comes before its activity.
    expect(read(MANIFEST).indexOf(alias())).toBeGreaterThan(
      read(MANIFEST).indexOf('android:name=".MainActivity"'),
    );
    const start = read(`${SHELL}/PrivateStart.kt`);
    expect(start).toContain('NAME = "dev.angularlynx.shell.PrivateStart"');
    // What the JVM's tests can't try: they have no intents.
    expect(start).toContain(
      'fun sent(intent: Intent): Boolean = isName(intent.component?.className)',
    );
    expect(start).toContain('Intent().setClassName(context, NAME)');
  });

  it('starts the app by that name', () => {
    generate(EVERYTHING);
    for (const file of [
      'ShortcutActivity.kt',
      'Notifications.kt',
      'WidgetsModule.kt',
      'LiveActivityNotifications.kt',
    ]) {
      expect(read(`${SHELL}/${file}`), file).toContain('PrivateStart.intent(');
    }
    // A widget or a live activity without a route opens the app as its icon
    // does.
    const files = readdirSync(path.join(dir, SHELL)).filter(
      (file) =>
        file.endsWith('.kt') &&
        !['WidgetsModule.kt', 'LiveActivityNotifications.kt'].includes(file),
    );
    for (const file of files) {
      expect(read(`${SHELL}/${file}`), file).not.toContain(
        'MainActivity::class.java',
      );
    }
  });

  it('is what MainActivity takes from an intent only when it came by that name', () => {
    generate(EVERYTHING);
    const { blocks, rest } = blocksOf(read(`${SHELL}/MainActivity.kt`), ASKS);
    // As it starts, and while it's open.
    expect(blocks.map((block) => block.match(TAKES))).toEqual([
      [
        'ShortcutsModule.run(',
        'NotificationsModule.tapped(',
        'PushModule.tapped(',
      ],
      // The router starts at a widget's route, as it does at a link.
      ['RouteTap.route('],
      [
        'ShortcutsModule.run(',
        'RouteTap.route(',
        'NotificationsModule.tapped(',
        'PushModule.tapped(',
      ],
    ]);
    expect(rest).not.toMatch(TAKES);
    // Links and shares come from other apps, so they don't ask.
    expect(rest).toContain(
      'ShareTargetModule.receive(this, intent, isStart = ',
    );
    expect(rest).toContain('initialURL = intent.dataString');
  });

  it('starts the app by that name from a push that Firebase shows too', () => {
    generate(EVERYTHING);
    const push = read(`${SHELL}/PushModule.kt`);
    const action = /const val ACTION = "([^"]+)"/.exec(push)![1]!;
    const filter = alias().replace(/\s+/g, ' ');
    expect(filter).toContain(
      `<intent-filter> <action android:name="${action}" /> <category android:name="android.intent.category.DEFAULT" /> </intent-filter>`,
    );
    // No other activity takes it.
    expect(read(MANIFEST).split(action)).toHaveLength(2);
    // The service asks for it before Firebase reads the push, which all have to
    // go through the service.
    expect(push).toMatch(
      /override fun handleIntent\(intent: Intent\) \{\s*PushTap\.openByPrivateStart\(intent\)\s*super\.handleIntent\(intent\)/,
    );
    expect(push).toContain('setNotificationDelegationEnabled(false)');
    expect(read(`${SHELL}/ShellApplication.kt`)).toContain(
      'PushModule.showsItsOwn()',
    );
  });

  it('has nothing for pushes in an app without them', () => {
    generate({ permissions: { notifications: 'News' } });
    expect(alias()).not.toContain('<intent-filter>');
    expect(read(`${SHELL}/ShellApplication.kt`)).not.toContain('PushModule');
  });
});
