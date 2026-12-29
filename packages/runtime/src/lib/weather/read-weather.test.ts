import { describe, expect, it } from 'vitest';
import { lastsOf, readWeather, timeOf } from './read-weather';
import { WeatherError } from './weather-error';

const metadata = {
  readTime: '2026-06-01T10:20:00Z',
  expireTime: '2026-06-01T11:20:00Z',
  attributionURL:
    'https://developer.apple.com/weatherkit/data-source-attribution/',
};

const conditions = {
  conditionCode: 'MostlyClear',
  daylight: true,
  humidity: 0.61,
  temperature: 20.100000000000023,
  temperatureApparent: 19.5,
  uvIndex: 4,
  windSpeed: 12.34,
  windDirection: 270,
};

const hour = (forecastStart: string, more: object = {}) => ({
  ...conditions,
  forecastStart,
  precipitationChance: 0.2,
  ...more,
});

const day = (forecastStart: string, more: object = {}) => ({
  forecastStart,
  conditionCode: 'Rain',
  maxUvIndex: 6,
  precipitationChance: 0.8,
  temperatureMax: 22,
  temperatureMin: 11.5,
  sunrise: '2026-06-01T03:49:00Z',
  sunset: '2026-06-01T20:08:00Z',
  ...more,
});

const answer = {
  currentWeather: { metadata, ...conditions, asOf: '2026-06-01T10:20:00Z' },
  forecastHourly: {
    metadata,
    hours: [
      hour('2026-06-01T09:00:00Z'),
      hour('2026-06-01T10:00:00Z'),
      hour('2026-06-01T11:00:00Z'),
      hour('2026-06-01T12:00:00Z'),
    ],
  },
  forecastDaily: {
    metadata,
    days: [day('2026-05-31T23:00:00Z'), day('2026-06-01T23:00:00Z')],
  },
  attribution: {
    serviceName: 'Apple Weather',
    logoLight: 'https://weatherkit.apple.com/assets/light.png',
    logoDark: 'https://weatherkit.apple.com/assets/dark.png',
  },
};

const messageOf = (read: () => unknown): string => {
  try {
    read();
  } catch (error) {
    expect(error).toBeInstanceOf(WeatherError);
    expect(error).toMatchObject({ code: 'failed' });
    return (error as Error).message;
  }
  return 'read';
};

describe('readWeather', () => {
  it('reads the weather now, the hours from this one and the days', () => {
    const { now, hours, days } = readWeather(answer, 24, 10);
    expect(now).toEqual({
      time: new Date('2026-06-01T10:20:00Z'),
      condition: 'mostly-clear',
      isDaylight: true,
      temperature: 20.1,
      feelsLike: 19.5,
      humidity: 0.61,
      windSpeed: 12.34,
      windDirection: 270,
      uvIndex: 4,
    });
    expect(hours.map(({ time }) => time.toISOString())).toEqual([
      '2026-06-01T10:00:00.000Z',
      '2026-06-01T11:00:00.000Z',
      '2026-06-01T12:00:00.000Z',
    ]);
    expect(hours[0]).toMatchObject({
      temperature: 20.1,
      precipitationChance: 0.2,
    });
    expect(days).toHaveLength(2);
    expect(days[0]).toEqual({
      date: new Date('2026-05-31T23:00:00Z'),
      condition: 'rain',
      high: 22,
      low: 11.5,
      precipitationChance: 0.8,
      uvIndex: 6,
      sunrise: new Date('2026-06-01T03:49:00Z'),
      sunset: new Date('2026-06-01T20:08:00Z'),
    });
  });

  it('gives only as many hours and days as asked for, and none without reading them', () => {
    const some = readWeather(answer, 1, 1);
    expect(some.hours).toHaveLength(1);
    expect(some.days).toHaveLength(1);
    const { currentWeather } = answer;
    const none = readWeather({ currentWeather }, 0, 0);
    expect(none.hours).toEqual([]);
    expect(none.days).toEqual([]);
  });

  it('makes a new forecast each time', () => {
    const first = readWeather(answer, 24, 10);
    first.now.time.setFullYear(1970);
    (first.days as unknown[]).length = 0;
    const second = readWeather(answer, 24, 10);
    expect(second.now.time.getFullYear()).toBe(2026);
    expect(second.days).toHaveLength(2);
  });

  it('leaves out what a forecast can be without', () => {
    const {
      daylight: _daylight,
      windDirection: _windDirection,
      ...rest
    } = conditions;
    const { now, days } = readWeather(
      {
        currentWeather: { ...rest, asOf: '2026-06-01T10:20:00Z' },
        forecastDaily: {
          days: [
            day('2026-06-01T00:00:00Z', { sunrise: undefined, sunset: 'no' }),
          ],
        },
      },
      0,
      1,
    );
    expect(now).not.toHaveProperty('isDaylight');
    expect(now).not.toHaveProperty('windDirection');
    expect(days[0]).not.toHaveProperty('sunrise');
    expect(days[0]).not.toHaveProperty('sunset');
  });

  it("names a condition as iOS and the web API do, and unknown when it's new", () => {
    const named = (conditionCode: string) =>
      readWeather(
        { currentWeather: { ...answer.currentWeather, conditionCode } },
        0,
        0,
      ).now.condition;
    expect(named('scatteredThunderstorms')).toBe('scattered-thunderstorms');
    expect(named('ScatteredThunderstorms')).toBe('scattered-thunderstorms');
    expect(named('Clear')).toBe('clear');
    expect(named('RainOfFrogs')).toBe('unknown');
  });

  it('gives 0, not -0, for a temperature just under it', () => {
    const { now } = readWeather(
      { currentWeather: { ...answer.currentWeather, temperature: -0.001 } },
      0,
      0,
    );
    expect(Object.is(now.temperature, 0)).toBe(true);
  });

  it('fails for an answer without what a forecast always has, naming it', () => {
    const { currentWeather, forecastHourly, forecastDaily } = answer;
    const now = (more: object) => () =>
      readWeather({ currentWeather: { ...currentWeather, ...more } }, 0, 0);
    expect(messageOf(now({ temperature: null }))).toContain('temperature');
    expect(messageOf(now({ temperature: '20' }))).toContain('temperature');
    expect(messageOf(now({ humidity: NaN }))).toContain('humidity');
    expect(messageOf(now({ asOf: 'soon' }))).toContain('asOf');
    expect(messageOf(now({ asOf: 12 }))).toContain('asOf');
    expect(messageOf(now({ conditionCode: 7 }))).toContain('conditionCode');
    expect(messageOf(() => readWeather('', 0, 0))).toContain('forecast');
    expect(messageOf(() => readWeather(null, 0, 0))).toContain('forecast');
    expect(messageOf(() => readWeather({}, 0, 0))).toContain('currentWeather');
    expect(messageOf(() => readWeather({ currentWeather }, 1, 0))).toContain(
      'forecastHourly',
    );
    const daily = (days: unknown) => () =>
      readWeather(
        { currentWeather, forecastDaily: { ...forecastDaily, days } },
        0,
        1,
      );
    expect(messageOf(daily(undefined))).toContain('days');
    expect(messageOf(daily([]))).toContain('days');
    expect(messageOf(daily([null]))).toContain('days');
    expect(
      messageOf(daily([day('2026-06-01T00:00:00Z', { temperatureMin: null })])),
    ).toContain('temperatureMin');
    // Only hours that are over, as for a phone whose clock is wrong.
    expect(
      messageOf(() =>
        readWeather(
          {
            currentWeather,
            forecastHourly: {
              ...forecastHourly,
              hours: [hour('2026-06-01T09:00:00Z')],
            },
          },
          1,
          0,
        ),
      ),
    ).toContain('hours');
  });

  it("never says what an answer held instead, which could be the person's place", () => {
    expect(
      messageOf(() =>
        readWeather({ currentWeather: { asOf: '51.5,-0.12' } }, 0, 0),
      ),
    ).not.toContain('51.5');
  });
});

describe("a forecast's attribution", () => {
  const { currentWeather } = answer;
  const attributionOf = (attribution: unknown) =>
    readWeather({ currentWeather, attribution }, 0, 0).attribution;

  it("has the service's name, logos and page", () => {
    expect(readWeather(answer, 0, 0).attribution).toEqual({
      serviceName: 'Apple Weather',
      legalUrl:
        'https://developer.apple.com/weatherkit/data-source-attribution/',
      logoLight: 'https://weatherkit.apple.com/assets/light.png',
      logoDark: 'https://weatherkit.apple.com/assets/dark.png',
    });
    expect(
      attributionOf({
        serviceName: 'Weather',
        legalPageURL: 'https://weatherkit.apple.com/legal-attribution.html',
      }),
    ).toEqual({
      serviceName: 'Weather',
      legalUrl: 'https://weatherkit.apple.com/legal-attribution.html',
    });
  });

  it('still has the name and the page when nothing gave them', () => {
    const { metadata: _metadata, ...rest } = currentWeather;
    expect(
      readWeather(
        { currentWeather: rest, attribution: { serviceName: '' } },
        0,
        0,
      ).attribution,
    ).toEqual({
      serviceName: 'Apple Weather',
      legalUrl:
        'https://developer.apple.com/weatherkit/data-source-attribution/',
    });
  });

  it.each([
    'http://weatherkit.apple.com/logo.png',
    'https://apple.com.example.com/logo.png',
    'https://example.com/apple.com/logo.png',
    'https://notapple.com/logo.png',
    'https://weatherkit.apple.com@example.com/logo.png',
    'https://example.com\\.apple.com/logo.png',
    'https://weatherkit.apple.comundefined',
    'file:///etc/apple.com/logo.png',
    'javascript:alert(1)//apple.com/',
    12,
  ])('leaves out an address that is not one of Apple’s: %s', (url) => {
    expect(
      attributionOf({ legalPageURL: url, logoLight: url, logoDark: url }),
    ).toEqual({
      serviceName: 'Apple Weather',
      legalUrl:
        'https://developer.apple.com/weatherkit/data-source-attribution/',
    });
  });
});

describe('timeOf', () => {
  it("is the service's own time", () => {
    expect(timeOf(answer)).toBe(Date.parse('2026-06-01T10:20:00Z'));
  });
});

describe('lastsOf', () => {
  it('is the shortest time a part of the answer stays good', () => {
    expect(lastsOf(answer)).toBe(3_600_000);
    expect(
      lastsOf({
        ...answer,
        forecastDaily: {
          metadata: { ...metadata, expireTime: '2026-06-01T10:25:00Z' },
        },
      }),
    ).toBe(300_000);
  });

  it('is nothing for an answer that has expired as it was read', () => {
    expect(
      lastsOf({
        currentWeather: {
          metadata: { ...metadata, expireTime: '2026-06-01T10:00:00Z' },
        },
      }),
    ).toBe(0);
  });

  it("fails for an answer that doesn't say", () => {
    expect(messageOf(() => lastsOf({ currentWeather: {} }))).toContain(
      'metadata',
    );
    expect(
      messageOf(() => lastsOf({ currentWeather: { metadata: {} } })),
    ).toContain('expireTime');
  });
});
