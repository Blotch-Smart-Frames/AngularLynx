import { describe, expect, it } from 'vitest';

import { judgeReport, reportOf } from './games.ts';

const report = (query: string) => new URLSearchParams(query);

describe('reportOf', () => {
  it("reads the page's last report, and nothing else in the log", () => {
    const log = [
      '2026-01-01T00:00:00.000Z 200 GET /e2e-http.json',
      '2026-01-01T00:00:01.000Z 200 GET /e2e-echo?refresh=screen',
      '2026-01-01T00:00:02.000Z 200 GET /e2e-echo?games=signed-in&unknown=unknown-id&known=skipped',
      '2026-01-01T00:00:03.000Z 200 GET /e2e-echo?games=signed-out&unknown=unknown-id&known=signed-out',
    ].join('\n');
    expect(Object.fromEntries(reportOf(log)!)).toEqual({
      games: 'signed-out',
      unknown: 'unknown-id',
      known: 'signed-out',
    });
    expect(reportOf(log.split('\n').slice(0, 2).join('\n'))).toBeUndefined();
  });
});

describe('judgeReport', () => {
  it.each([
    ['ios', 'games=signed-out&unknown=unknown-id&known=signed-out'],
    ['ios', 'games=signed-in&unknown=unknown-id&known=skipped'],
    ['android', 'games=signed-out&unknown=unknown-id&known=signed-out'],
    // An emulator image without Google Play services.
    ['android', 'games=unavailable&unknown=unknown-id&known=unavailable'],
  ] as const)('passes %s with %s', (platform, query) => {
    expect(judgeReport(platform, report(query))).toEqual([]);
  });

  it('says when the page never reported', () => {
    expect(judgeReport('ios', undefined)).toEqual([
      expect.stringContaining('made no request'),
    ]);
  });

  it('says when the shell has no module', () => {
    expect(
      judgeReport(
        'android',
        report('games=unavailable&unknown=unavailable&known=unavailable'),
      ),
    ).toEqual([expect.stringContaining('no AngularLynxGames module')]);
  });

  it.each([
    // iOS always has Game Center.
    ['games=unavailable&unknown=unknown-id&known=unavailable', 'settled on'],
    ['games=signed-out&unknown=signed-out&known=signed-out', 'unknown-id'],
    // The module couldn't read angular.json's names.
    ['games=signed-out&unknown=unknown-id&known=unknown-id', 'an achievement'],
  ])('fails iOS with %s', (query, message) => {
    expect(judgeReport('ios', report(query))).toEqual([
      expect.stringContaining(message),
    ]);
  });
});
