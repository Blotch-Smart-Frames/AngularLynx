import { describe, expect, it } from 'vitest';
import { isTimeZone } from './time-zones';

describe('isTimeZone', () => {
  it('knows every time zone this Node.js does', () => {
    // It fails once Node.js knows of a new one, which the list then needs.
    expect(
      Intl.supportedValuesOf('timeZone').filter((name) => !isTimeZone(name)),
    ).toEqual([]);
  });

  it.each([
    'UTC',
    'GMT',
    'Etc/GMT+5',
    'Europe/Kiev',
    'Asia/Saigon',
    'Europe/Kyiv',
    'US/Pacific',
    'America/Argentina/Buenos_Aires',
  ])('knows %s', (name) => {
    expect(isTimeZone(name)).toBe(true);
  });

  it.each([
    '',
    'phone',
    'Tokyo',
    'asia/tokyo',
    'Asia/Tokio',
    'Asia/',
    'GMT+02:00',
    '+02:00',
    'constructor',
  ])('does not know %j', (name) => {
    expect(isTimeZone(name)).toBe(false);
  });
});
