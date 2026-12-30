import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, it } from 'vitest';

import { ANDROID_WATCH_APP_SOURCES } from './android/project.ts';
import { TEMPLATES_DIR } from './generate.ts';
import { IOS_WATCH_APP_SOURCE } from './ios/project.ts';

const read = (...file: string[]) =>
  readFileSync(path.join(TEMPLATES_DIR, ...file), 'utf8');
const swift = read('ios', IOS_WATCH_APP_SOURCE);
const kotlin = read('android', ANDROID_WATCH_APP_SOURCES[1]);

/**
 * The one number `pattern` finds in `source`, as `32 * 1024` or `10_000L`.
 */
const number = (source: string, pattern: RegExp): number => {
  const found = [...source.matchAll(pattern)];
  expect(found, String(pattern)).toHaveLength(1);
  return found[0]![1]!
    .replace(/[_L]/g, '')
    .split('*')
    .reduce((product, factor) => product * Number(factor), 1);
};

it('has the same limits on both platforms, which the docs give as one', () => {
  expect(number(swift, /mostBytes = ([\d *]+)/g)).toBe(32 * 1024);
  expect(number(kotlin, /MOST_BYTES = ([\d *]+)/g)).toBe(32 * 1024);
  expect(number(swift, /mostWaiting = (\d+)/g)).toBe(200);
  expect(number(kotlin, /MOST_WAITING = (\d+)/g)).toBe(200);
  // Seconds on iOS, and milliseconds on Android.
  expect(number(swift, /answerLimit = ([\d.]+)/g)).toBe(10);
  expect(number(kotlin, /ANSWER_LIMIT = ([\d_L]+)/g)).toBe(10_000);
  expect(number(swift, /utf8\.count <= (\d+)/g)).toBe(100);
  expect(number(kotlin, /MOST_ID_BYTES = (\d+)/g)).toBe(100);
});

it('logs nothing the person sent, only what kind of thing it was and its size', () => {
  const values = [swift, kotlin].map((source) =>
    [...source.matchAll(/\blog\(\s*"(.*)"/g)].flatMap(([, line]) =>
      [...line!.matchAll(/\\\((.*?)\)(?=\W|$)|\$\{(.*?)\}|\$(\w+)/g)].map(
        ([, inSwift, inKotlin, name]) => inSwift ?? inKotlin ?? name,
      ),
    ),
  );
  expect(new Set(values[0])).toEqual(
    new Set([
      'mostWaiting',
      'dropped',
      'kind',
      'size',
      'error.localizedDescription',
    ]),
  );
  expect(new Set(values[1])).toEqual(
    new Set([
      'MOST_WAITING',
      'MOST_ID_BYTES',
      'dropped.size',
      'kind',
      'data?.size ?: "no"',
    ]),
  );
});
