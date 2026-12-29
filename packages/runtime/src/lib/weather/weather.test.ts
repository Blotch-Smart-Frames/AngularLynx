// @vitest-environment jsdom
import '@angular/compiler';
import {
  type EnvironmentProviders,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { LynxGlobalData } from '../data-flow/global-data';
import { LynxWeather } from './weather';
import { WEATHER_WEB_SOURCE, type WeatherRequest } from './weather-source';

type Done = (answer: Record<string, unknown> | undefined) => void;

const HOUR = 3_600_000;
const NOW = Date.parse('2026-06-01T10:20:00Z');
const LONDON = {
  latitude: 51.5007,
  longitude: -0.1246,
  timeZone: 'Europe/London',
};

const isoOf = (time: number) => new Date(time).toISOString();

/** The service's own time, which the phone's may differ from. */
let serviceTime: number;
/** How long an answer stays good. */
let lasts: number;

/**
 * What Apple's service answers a request with: the hours and days it asks
 * for.
 */
const answerTo = ({ hourlyStart, hourlyEnd, daily }: WeatherRequest) => {
  const metadata = {
    readTime: isoOf(serviceTime),
    expireTime: isoOf(serviceTime + lasts),
  };
  const conditions = {
    conditionCode: 'Clear',
    humidity: 0.5,
    temperature: 20,
    temperatureApparent: 19,
    uvIndex: 3,
    windSpeed: 10,
    precipitationChance: 0,
  };
  const hours = [];
  if (hourlyStart && hourlyEnd) {
    const end = Date.parse(hourlyEnd);
    for (let time = Date.parse(hourlyStart); time < end; time += HOUR) {
      hours.push({ ...conditions, forecastStart: isoOf(time) });
    }
  }
  return {
    currentWeather: { ...conditions, metadata, asOf: isoOf(serviceTime) },
    ...(hourlyStart && { forecastHourly: { metadata, hours } }),
    ...(daily && {
      forecastDaily: {
        metadata,
        days: Array.from({ length: 10 }, (_, day) => ({
          forecastStart: isoOf(serviceTime + day * 24 * HOUR),
          conditionCode: 'Rain',
          maxUvIndex: 1,
          precipitationChance: 1,
          temperatureMax: 21,
          temperatureMin: 11,
        })),
      },
    }),
  };
};

const forecast = vi.fn((request: WeatherRequest, done: Done) => {
  done(answerTo(request));
});

const globalData = signal<Record<string, unknown>>({});

const createWeather = (...providers: EnvironmentProviders[]) => {
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxGlobalData, useValue: { globalData } },
      ...providers,
    ],
  });
  return TestBed.inject(LynxWeather);
};

const withWeb = (
  web = vi.fn(async (request: WeatherRequest) => answerTo(request)),
) => {
  TestBed.configureTestingModule({
    providers: [{ provide: WEATHER_WEB_SOURCE, useValue: web }],
  });
  return { weather: createWeather(), web };
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  serviceTime = NOW;
  lasts = 30 * 60_000;
  globalData.set({ appTimeZone: 'Asia/Tokyo' });
  vi.stubGlobal('NativeModules', { AngularLynxWeather: { forecast } });
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  forecast.mockClear();
});

describe('LynxWeather.forecast', () => {
  it('gives the weather now, 24 hours and 10 days', async () => {
    const { now, hours, days, expiresAt, attribution } =
      await createWeather().forecast(LONDON);
    expect(now).toMatchObject({ temperature: 20, condition: 'clear' });
    expect(hours).toHaveLength(24);
    expect(hours[0]!.time).toEqual(new Date('2026-06-01T10:00:00Z'));
    expect(days).toHaveLength(10);
    expect(expiresAt).toEqual(new Date(NOW + lasts));
    expect(attribution.serviceName).toBe('Apple Weather');
    expect(forecast.mock.calls.map(([request]) => request)).toEqual([
      {
        latitude: 51.5,
        longitude: -0.12,
        timeZone: 'Europe/London',
        hourlyStart: '2026-06-01T09:00:00Z',
        hourlyEnd: '2026-06-02T11:00:00Z',
        daily: true,
      },
    ]);
  });

  it('asks for no hours or days when the app wants none', async () => {
    const { hours, days } = await createWeather().forecast(LONDON, {
      hours: 0,
      days: 0,
    });
    expect([hours, days]).toEqual([[], []]);
    const [request] = forecast.mock.calls[0]!;
    expect(request).not.toHaveProperty('hourlyStart');
    expect(request).not.toHaveProperty('hourlyEnd');
    expect(request.daily).toBe(false);
  });

  it('asks for no more than the service gives at once', async () => {
    await createWeather().forecast(LONDON, { hours: 240 });
    const { hourlyStart, hourlyEnd } = forecast.mock.calls[0]![0];
    expect(Date.parse(hourlyEnd!) - Date.parse(hourlyStart!)).toBe(240 * HOUR);
  });

  it("takes the phone's time zone from the shell", async () => {
    const weather = createWeather();
    await weather.forecast({ ...LONDON, timeZone: 'phone' });
    expect(forecast.mock.calls[0]![0].timeZone).toBe('Asia/Tokyo');
    globalData.set({});
    await weather.forecast({ ...LONDON, timeZone: 'phone' });
    expect(forecast.mock.calls[1]![0]).not.toHaveProperty('timeZone');
  });

  it.each([
    [{ latitude: 90.01 }, {}, /^latitude .* not 90.01/],
    [{ latitude: NaN }, {}, /^latitude .* not NaN/],
    [{ longitude: -181 }, {}, /^longitude .* not -181/],
    [{ timeZone: 'Asia/Tokio' }, {}, /^timeZone .* not "Asia\/Tokio"/],
    [{ timeZone: undefined }, {}, /^timeZone .* not undefined/],
    [{}, { hours: 241 }, /^hours .* 0 to 240, not 241/],
    [{}, { hours: 1.5 }, /^hours .* not 1.5/],
    [{}, { days: 11 }, /^days .* 0 to 10, not 11/],
    [{}, { days: -1 }, /^days .* not -1/],
  ])('throws a RangeError for %j and %j', (place, options, message) => {
    const weather = createWeather();
    const ask = () =>
      weather.forecast({ ...LONDON, ...(place as typeof LONDON) }, options);
    expect(ask).toThrow(RangeError);
    expect(ask).toThrow(message);
    expect(forecast).not.toHaveBeenCalled();
  });
});

describe('which service it asks', () => {
  it("is Apple's framework where the app has it, and never the web API", async () => {
    const { weather, web } = withWeb();
    await weather.forecast(LONDON);
    expect(forecast).toHaveBeenCalledTimes(1);
    expect(web).not.toHaveBeenCalled();
  });

  it.each([
    ['refused', 'refused'],
    ['network', 'network'],
    ['failed', 'failed'],
    ['something new', 'failed'],
  ])('is not the web API after the framework says %s', async (error, code) => {
    const { weather, web } = withWeb();
    forecast.mockImplementationOnce((_request, done) =>
      done({ error, message: 'WeatherKit: 2' }),
    );
    await expect(weather.forecast(LONDON)).rejects.toMatchObject({
      name: 'WeatherError',
      code,
      message:
        code === 'failed'
          ? 'WeatherKit: 2'
          : expect.stringContaining("Apple's weather service"),
    });
    expect(web).not.toHaveBeenCalled();
  });

  it('says so when the framework gives no reason', async () => {
    forecast.mockImplementationOnce((_request, done) =>
      done({ error: 'failed' }),
    );
    await expect(createWeather().forecast(LONDON)).rejects.toMatchObject({
      code: 'failed',
      message: expect.stringContaining("didn't say why"),
    });
  });

  it.each([
    ['no module', undefined],
    ['a phone too old for it', { error: 'unsupported' }],
  ])('is the web API with %s, or none without a token', async (_, answer) => {
    vi.stubGlobal(
      'NativeModules',
      answer && {
        AngularLynxWeather: {
          forecast: (_request: unknown, done: Done) => done(answer),
        },
      },
    );
    const { weather, web } = withWeb();
    await expect(weather.forecast(LONDON)).resolves.toMatchObject({
      now: { temperature: 20 },
    });
    expect(web).toHaveBeenCalledTimes(1);
    TestBed.resetTestingModule();
    await expect(createWeather().forecast(LONDON)).rejects.toMatchObject({
      code: 'unavailable',
    });
  });

  it('is none in the web preview, whatever the app has', async () => {
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    const { weather, web } = withWeb();
    await expect(weather.forecast(LONDON)).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(forecast).not.toHaveBeenCalled();
    expect(web).not.toHaveBeenCalled();
  });
});

describe('the forecasts it keeps', () => {
  it('answer again for as long as the service said, and no longer', async () => {
    const weather = createWeather();
    await weather.forecast(LONDON);
    vi.setSystemTime(NOW + lasts - 1);
    await weather.forecast(LONDON);
    expect(forecast).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + lasts);
    await weather.forecast(LONDON);
    expect(forecast).toHaveBeenCalledTimes(2);
  });

  it("last as long whatever time the phone's clock says", async () => {
    const weather = createWeather();
    // Ten years ahead, and then ten behind.
    for (const years of [10, -10]) {
      const wrong = NOW + years * 365 * 24 * HOUR;
      vi.setSystemTime(wrong);
      await weather.forecast(LONDON, { hours: 0 });
      forecast.mockClear();
      vi.setSystemTime(wrong + lasts - 1);
      const { expiresAt } = await weather.forecast(LONDON, { hours: 0 });
      expect(expiresAt).toEqual(new Date(wrong + lasts));
      expect(forecast).not.toHaveBeenCalled();
    }
  });

  it('are asked for again after the clock was set back', async () => {
    const weather = createWeather();
    await weather.forecast(LONDON);
    vi.setSystemTime(NOW - 1);
    await weather.forecast(LONDON);
    expect(forecast).toHaveBeenCalledTimes(2);
  });

  it('answer calls at the same time with one request', async () => {
    const weather = createWeather();
    await Promise.all([weather.forecast(LONDON), weather.forecast(LONDON)]);
    expect(forecast).toHaveBeenCalledTimes(1);
  });

  it('answer for a phone that moved a little, but not for another time zone', async () => {
    const weather = createWeather();
    await weather.forecast(LONDON);
    await weather.forecast({ ...LONDON, latitude: 51.4951 });
    expect(forecast).toHaveBeenCalledTimes(1);
    await weather.forecast({ ...LONDON, timeZone: 'UTC' });
    await weather.forecast({ ...LONDON, latitude: 51.4949 });
    expect(forecast).toHaveBeenCalledTimes(3);
  });

  it('answer for fewer hours and days, and grow for more', async () => {
    const weather = createWeather();
    await weather.forecast(LONDON, { hours: 12, days: 2 });
    const less = await weather.forecast(LONDON, { hours: 3, days: 1 });
    expect([less.hours.length, less.days.length]).toEqual([3, 1]);
    expect(forecast).toHaveBeenCalledTimes(1);
    // The new one has what the last one had too, so both go on sharing it.
    await weather.forecast(LONDON, { hours: 24, days: 0 });
    await weather.forecast(LONDON, { hours: 12, days: 2 });
    expect(forecast).toHaveBeenCalledTimes(2);
    await weather.forecast(LONDON, { hours: 0, days: 5 });
    await weather.forecast(LONDON, { hours: 24, days: 5 });
    expect(forecast).toHaveBeenCalledTimes(3);
  });

  it('are the caller’s own copy', async () => {
    const weather = createWeather();
    const [first, second] = await Promise.all([
      weather.forecast(LONDON),
      weather.forecast(LONDON),
    ]);
    first.now.time.setTime(0);
    first.expiresAt.setTime(0);
    (first.hours as unknown[]).length = 0;
    for (const { now, hours, expiresAt } of [
      second,
      await weather.forecast(LONDON),
    ]) {
      expect(now.time).toEqual(new Date(NOW));
      expect(expiresAt).toEqual(new Date(NOW + lasts));
      expect(hours).toHaveLength(24);
    }
    expect(forecast).toHaveBeenCalledTimes(1);
  });

  it('are of the last 8 places the app asked for', async () => {
    const weather = createWeather();
    const at = (latitude: number) =>
      weather.forecast({ ...LONDON, latitude }, { hours: 0 });
    for (let latitude = 1; latitude <= 8; latitude++) await at(latitude);
    // Used again, so the second is now the one used longest ago.
    await at(1);
    await at(9);
    expect(forecast).toHaveBeenCalledTimes(9);
    await at(1);
    expect(forecast).toHaveBeenCalledTimes(9);
    await at(2);
    expect(forecast).toHaveBeenCalledTimes(10);
  });

  it('are not failures, nor answers that cannot be read', async () => {
    const weather = createWeather();
    forecast.mockImplementationOnce((_request, done) =>
      done({ error: 'network' }),
    );
    await expect(weather.forecast(LONDON)).rejects.toMatchObject({
      code: 'network',
    });
    forecast.mockImplementationOnce((request, done) => {
      const { forecastDaily: _days, ...rest } = answerTo(request);
      done(rest);
    });
    await expect(weather.forecast(LONDON)).rejects.toMatchObject({
      code: 'failed',
    });
    await expect(weather.forecast(LONDON)).resolves.toMatchObject({
      now: { temperature: 20 },
    });
  });

  it('are not lost to an older request that fails late', async () => {
    const weather = createWeather();
    let failFirst!: () => void;
    forecast.mockImplementationOnce((_request, done) => {
      failFirst = () => done({ error: 'network' });
    });
    const first = weather.forecast(LONDON, { hours: 1 });
    await weather.forecast(LONDON);
    failFirst();
    await expect(first).rejects.toMatchObject({ code: 'network' });
    await weather.forecast(LONDON);
    expect(forecast).toHaveBeenCalledTimes(2);
  });
});

describe('a phone whose clock is wrong', () => {
  it.each([
    ['an hour ahead', HOUR],
    ['an hour behind', -HOUR],
  ])('gets the right hours from one request when it is %s', async (_, off) => {
    vi.setSystemTime(NOW + off);
    const { hours } = await createWeather().forecast(LONDON);
    expect(hours).toHaveLength(24);
    expect(hours[0]!.time).toEqual(new Date('2026-06-01T10:00:00Z'));
    expect(forecast).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a day ahead', 24 * HOUR],
    ['a day behind', -24 * HOUR],
  ])('asks once more when it is %s, and then knows', async (_, off) => {
    vi.setSystemTime(NOW + off);
    const weather = createWeather();
    const { hours } = await weather.forecast(LONDON);
    expect(hours).toHaveLength(24);
    expect(hours[0]!.time).toEqual(new Date('2026-06-01T10:00:00Z'));
    expect(forecast).toHaveBeenCalledTimes(2);
    await weather.forecast({ ...LONDON, latitude: 1 });
    expect(forecast).toHaveBeenCalledTimes(3);
  });

  it('asks no more than twice, whatever the service says', async () => {
    let more = 0;
    forecast.mockImplementation((request, done) => {
      serviceTime = NOW + ++more * 48 * HOUR;
      done(answerTo(request));
    });
    try {
      await expect(createWeather().forecast(LONDON)).rejects.toMatchObject({
        code: 'failed',
      });
      expect(forecast).toHaveBeenCalledTimes(2);
    } finally {
      forecast.mockImplementation((request, done) => done(answerTo(request)));
    }
  });
});
