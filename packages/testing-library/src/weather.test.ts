/**
 * LynxWeather in rendered specs.
 *
 * There's no weather service in a spec, so the setup file gives the
 * environment a weather module that setWeather() steers. The answers go
 * through the background thread, as the shell's do.
 */

import { Component, inject, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxWeather,
  provideWeatherToken,
  type WeatherErrorCode,
  type WeatherForecast,
} from '@blotch/angular-lynx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, setWeather, waitForUpdate } from './index.js';

const LONDON = {
  latitude: 51.5,
  longitude: -0.12,
  timeZone: 'Europe/London',
} as const;

@Component({
  selector: 'weather-today',
  imports: [LYNX_ELEMENTS],
  template: `
    @if (forecast(); as weather) {
      <text
        >{{ weather.now.temperature }}° and {{ weather.now.condition }}, from
        {{ weather.attribution.serviceName }}</text
      >
    }
  `,
})
class Today {
  static last: Today;
  readonly weather = inject(LynxWeather);
  readonly forecast = signal<WeatherForecast | undefined>(undefined);

  constructor() {
    Today.last = this;
  }
}

/**
 * The service of a component a spec renders, as an app injects it.
 */
const renderWeather = async (
  options: Parameters<typeof render>[1] = {},
): Promise<LynxWeather> => {
  await render(Today, options);
  return Today.last.weather;
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('LynxWeather in specs', () => {
  it('starts with a clear, mild day, with as many hours and days as asked for', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 5, 1, 9, 20), toFake: ['Date'] });
    const weather = await renderWeather();
    const forecast = await weather.forecast(LONDON);
    expect(forecast.now).toEqual({
      time: new Date('2026-06-01T09:20:00Z'),
      condition: 'clear',
      isDaylight: true,
      temperature: 20,
      feelsLike: 20,
      humidity: 0.5,
      windSpeed: 10,
      windDirection: 180,
      uvIndex: 3,
    });
    expect(forecast.hours).toHaveLength(24);
    expect(forecast.hours[0]).toEqual({
      ...forecast.now,
      time: new Date('2026-06-01T09:00:00Z'),
      precipitationChance: 0,
    });
    expect(forecast.days).toHaveLength(10);
    // The place's own midnight, an hour before UTC's in the summer.
    expect(forecast.days[0]).toEqual({
      date: new Date('2026-05-31T23:00:00Z'),
      condition: 'clear',
      high: 22,
      low: 12,
      precipitationChance: 0,
      uvIndex: 5,
      sunrise: new Date('2026-06-01T05:00:00Z'),
      sunset: new Date('2026-06-01T17:00:00Z'),
    });
    expect(forecast.expiresAt).toEqual(new Date('2026-06-01T10:20:00Z'));
    expect(forecast.attribution.serviceName).toBe('Apple Weather');
  });

  it('has the weather setWeather() gives, and fills in the rest', async () => {
    setWeather({
      now: { temperature: 3, condition: 'mostly-cloudy' },
      hours: [{ temperature: 4 }, { precipitationChance: 0.8 }],
      days: [
        { high: 6, condition: 'heavy-snow' },
        { sunrise: undefined, sunset: undefined },
      ],
    });
    const weather = await renderWeather();
    const { now, hours, days } = await weather.forecast(LONDON, {
      hours: 3,
      days: 3,
    });
    expect(now).toMatchObject({ temperature: 3, condition: 'mostly-cloudy' });
    expect(hours).toMatchObject([
      { temperature: 4, precipitationChance: 0, condition: 'mostly-cloudy' },
      { temperature: 3, precipitationChance: 0.8 },
      { temperature: 3, precipitationChance: 0 },
    ]);
    expect(days).toMatchObject([
      { high: 6, low: 12, condition: 'heavy-snow' },
      { high: 22, condition: 'clear' },
      { high: 22, condition: 'clear' },
    ]);
    // Near the poles the sun doesn't rise on some days.
    expect(days[1]).not.toHaveProperty('sunrise');
    expect(days[1]).not.toHaveProperty('sunset');
    expect(days[2]).toHaveProperty('sunrise');
  });

  it('gives no hours or days to an app that asks for none', async () => {
    const weather = await renderWeather();
    await expect(
      weather.forecast(LONDON, { hours: 0, days: 0 }),
    ).resolves.toMatchObject({ hours: [], days: [] });
  });

  it.each([
    // The clocks go back on the first of November.
    {
      timeZone: 'America/New_York',
      now: '2026-11-01T02:00:00Z',
      days: ['2026-10-31T04:00', '2026-11-01T04:00', '2026-11-02T05:00'],
    },
    // They go back on the fifth of April, which has begun there while it's
    // still the fourth in UTC.
    {
      timeZone: 'Pacific/Auckland',
      now: '2026-04-04T02:00:00Z',
      days: ['2026-04-03T11:00', '2026-04-04T11:00', '2026-04-05T12:00'],
    },
  ])(
    'starts each day at midnight in $timeZone, also where the clocks change',
    async ({ timeZone, now, days: starts }) => {
      vi.useFakeTimers({ now: Date.parse(now), toFake: ['Date'] });
      const weather = await renderWeather();
      const { days } = await weather.forecast(
        { ...LONDON, timeZone },
        { days: 3 },
      );
      expect(days.map(({ date }) => date.toISOString().slice(0, 16))).toEqual(
        starts,
      );
    },
  );

  it('keeps a forecast for the hour it is good for', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 5, 1, 9), toFake: ['Date'] });
    const weather = await renderWeather();
    const read = async () => (await weather.forecast(LONDON)).now.temperature;
    expect(await read()).toBe(20);
    setWeather({ now: { temperature: 25 } });
    expect(await read()).toBe(20);
    vi.setSystemTime(Date.UTC(2026, 5, 1, 10));
    expect(await read()).toBe(25);
  });

  it.each(['refused', 'network', 'failed', 'unavailable'] as const)(
    'rejects with %s',
    async (code: WeatherErrorCode) => {
      setWeather(code);
      const weather = await renderWeather();
      await expect(weather.forecast(LONDON)).rejects.toMatchObject({
        name: 'WeatherError',
        code,
      });
      setWeather({});
      await expect(weather.forecast(LONDON)).resolves.toHaveProperty('now');
    },
  );

  it("asks over the web when it's unavailable and the spec gives a token", async () => {
    setWeather('unavailable');
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (url: string | URL | Request) => {
      requests.push(url instanceof Request ? url.url : String(url));
      return new Response('{}', { status: 401 });
    });
    const token = vi.fn(async () => 'made.up.token');
    const weather = await renderWeather({
      providers: [provideWeatherToken(token)],
    });
    await expect(weather.forecast(LONDON)).rejects.toMatchObject({
      code: 'refused',
    });
    expect(token).toHaveBeenCalledOnce();
    expect(requests).toContainEqual(
      expect.stringContaining('/api/v1/weather/en/51.5/-0.12?'),
    );
  });

  it('shows what the app reads', async () => {
    setWeather({ now: { temperature: 21, condition: 'rain' } });
    const weather = await renderWeather();
    Today.last.forecast.set(await weather.forecast(LONDON));
    await waitForUpdate();
    expect(
      screen.getByText('21° and rain, from Apple Weather'),
    ).toBeInTheDocument();
  });
});

describe('without the setup file', () => {
  const environment = (globalThis as any).lynxTestingEnv;

  afterEach(() => {
    (globalThis as any).lynxTestingEnv = environment;
  });

  it('says what setWeather() needs', () => {
    (globalThis as any).lynxTestingEnv = undefined;
    expect(() => setWeather({})).toThrow(
      "setWeather() needs the testing library's environment",
    );
  });
});
