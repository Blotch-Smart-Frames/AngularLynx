import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { crashesOf } from './background-refresh.ts';

describe('crashesOf', () => {
  it("finds the app's crashes, and no other app's", () => {
    const log = [
      '12-29 10:00:00.000 E/AndroidRuntime( 811): FATAL EXCEPTION: main',
      '12-29 10:00:00.000 E/AndroidRuntime( 811): Process: com.example.app, PID: 811',
      '12-29 10:00:01.000 E/AndroidRuntime( 812): Process: com.example.other, PID: 812',
      '12-29 10:00:02.000 F/DEBUG   ( 900): pid: 813, tid: 820, name: lynx  >>> com.example.app <<<',
      '12-29 10:00:03.000 I/ActivityManager( 500): Killing 814:com.example.app/u0a1 (adj 900)',
    ].join('\n');
    expect(crashesOf(log, 'com.example.app')).toEqual([
      expect.stringContaining('PID: 811'),
      expect.stringContaining('pid: 813'),
    ]);
  });
});

it("runs the job by the shell's own id", () => {
  const module = readFileSync(
    path.join(
      import.meta.dirname,
      '../../../native/templates/android/app/src/main/java/dev/angularlynx/shell/BackgroundRefreshModule.kt',
    ),
    'utf8',
  );
  const id = Number(/JOB_ID = (-0x[0-9A-F]+)/.exec(module)![1]!.slice(1)) * -1;
  const check = readFileSync(
    path.join(import.meta.dirname, 'background-refresh.ts'),
    'utf8',
  );
  expect(check).toContain(`JOB_ID = '${id}'`);
});
