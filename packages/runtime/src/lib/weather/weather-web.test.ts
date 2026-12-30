// @vitest-environment jsdom
import '@angular/compiler';
import {
  inject,
  Injectable,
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
import { LynxLocale } from '../locale/lynx-locale';
import { WEATHER_WEB_SOURCE } from './weather-source';
import { provideWeatherToken } from './weather-web';

const NOW = Date.parse('2026-06-01T10:20:00Z');

/**
 * A token good for so many seconds from `iat`, as a server signs one.
 */
const tokenOf = (id: string, claims: object = { iat: 0, exp: 1800 }) =>
  `${id}.${btoa(JSON.stringify(claims)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.signature`;

const REQUEST = {
  latitude: 51.5,
  longitude: -0.12,
  timeZone: 'Europe/London',
  hourlyStart: '2026-06-01T09:00:00Z',
  hourlyEnd: '2026-06-02T11:00:00Z',
  daily: true,
};

const FORECAST = { currentWeather: { asOf: '2026-06-01T10:20:00Z' } };
const LOGOS = {
  serviceName: 'Apple Weather',
  'logoLight@3x': '/assets/light.png',
  'logoDark@3x': '/assets/dark.png',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json;charset=UTF-8' },
  });

type Sent = { readonly url: string; readonly headers: Record<string, string> };

const locale = signal('en-GB');

@Injectable({ providedIn: 'root' })
class MyServer {
  weatherToken = vi.fn<() => Promise<string>>();
}

/** The status each forecast's request gets, the last one from then on. */
let statuses: number[];
let forecasts: Sent[];
let attributions: Sent[];
let answerAttribution: () => Response;

const createSource = () => {
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxLocale, useValue: { locale } },
      provideWeatherToken(() => inject(MyServer).weatherToken()),
    ],
  });
  const server = TestBed.inject(MyServer);
  let count = 0;
  server.weatherToken.mockImplementation(async () => tokenOf(`t${++count}`));
  return { read: TestBed.inject(WEATHER_WEB_SOURCE), server };
};

const bearers = () => forecasts.map(({ headers }) => headers['Authorization']);

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  locale.set('en-GB');
  statuses = [200];
  forecasts = [];
  attributions = [];
  answerAttribution = () => json(LOGOS);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { headers: Record<string, string> }) => {
      const sent = { url, headers: init.headers };
      if (url.includes('/attribution/')) {
        attributions.push(sent);
        return answerAttribution();
      }
      forecasts.push(sent);
      const status = statuses.length > 1 ? statuses.shift()! : statuses[0]!;
      return json(status === 200 ? FORECAST : { reason: 'NO' }, status);
    }),
  );
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the request', () => {
  it('asks for the place, the time zone, the hours and the days at once', async () => {
    const { read } = createSource();
    await expect(read(REQUEST)).resolves.toEqual({
      ...FORECAST,
      attribution: {
        serviceName: 'Apple Weather',
        logoLight: 'https://weatherkit.apple.com/assets/light.png',
        logoDark: 'https://weatherkit.apple.com/assets/dark.png',
      },
    });
    expect(forecasts).toEqual([
      {
        url: 'https://weatherkit.apple.com/api/v1/weather/en/51.5/-0.12?dataSets=currentWeather,forecastHourly,forecastDaily&timezone=Europe%2FLondon&hourlyStart=2026-06-01T09:00:00Z&hourlyEnd=2026-06-02T11:00:00Z',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${tokenOf('t1')}`,
        },
      },
    ]);
  });

  it('leaves out the hours and the days nobody asked for', async () => {
    const { read } = createSource();
    const { hourlyStart: _start, hourlyEnd: _end, ...rest } = REQUEST;
    await read({ ...rest, daily: false });
    expect(forecasts[0]!.url).toMatch(
      /\?dataSets=currentWeather&timezone=Europe%2FLondon$/,
    );
  });

  it('is unavailable without a time zone, before it asks for a token', async () => {
    const { read, server } = createSource();
    const { timeZone: _timeZone, ...rest } = REQUEST;
    await expect(read(rest)).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringContaining('time zone'),
    });
    expect(server.weatherToken).not.toHaveBeenCalled();
  });

  it("says when the service can't be reached, without the platform's own words", async () => {
    const { read } = createSource();
    vi.stubGlobal('fetch', () =>
      Promise.reject(new TypeError('No route to /weather/en/51.5/-0.12')),
    );
    const error = await read(REQUEST).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ name: 'WeatherError', code: 'network' });
    expect(String(error)).not.toContain('51.5');
    expect(error).not.toHaveProperty('cause');
  });

  it('fails with the status of any other answer', async () => {
    const { read } = createSource();
    statuses = [503];
    await expect(read(REQUEST)).rejects.toMatchObject({
      code: 'failed',
      message: "Apple's weather service answered with the status 503.",
    });
  });

  it('leaves an answer that is not JSON to the reader, which fails on it', async () => {
    const { read } = createSource();
    for (const type of ['application/json', 'image/png']) {
      vi.stubGlobal(
        'fetch',
        async () =>
          new Response('<html>', { headers: { 'content-type': type } }),
      );
      await expect(read(REQUEST)).resolves.toEqual({ attribution: undefined });
    }
  });
});

describe('the token', () => {
  it('is asked for once, by calls at the same time and after', async () => {
    const { read, server } = createSource();
    await Promise.all([read(REQUEST), read(REQUEST)]);
    await read(REQUEST);
    expect(server.weatherToken).toHaveBeenCalledTimes(1);
    expect(forecasts).toHaveLength(3);
  });

  it('is asked for again once it has lasted as long as its server gave it', async () => {
    const { read, server } = createSource();
    await read(REQUEST);
    vi.setSystemTime(NOW + 1_799_000);
    await read(REQUEST);
    expect(server.weatherToken).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + 1_800_000);
    await read(REQUEST);
    expect(server.weatherToken).toHaveBeenCalledTimes(2);
  });

  it("is used and kept whatever time the phone's clock says", async () => {
    const { read, server } = createSource();
    // Its server wrote 1970 in it, long over by this phone.
    for (let i = 0; i < 3; i++) await read(REQUEST);
    expect(server.weatherToken).toHaveBeenCalledTimes(1);
    expect(forecasts).toHaveLength(3);
  });

  it.each([
    ['no times', tokenOf('t', {})],
    ['no JSON', 'a.b.c'],
  ])('is kept until it is refused when it has %s', async (_what, token) => {
    const { read, server } = createSource();
    server.weatherToken.mockResolvedValue(token);
    await read(REQUEST);
    vi.setSystemTime(NOW + 1e9);
    await read(REQUEST);
    expect(server.weatherToken).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403])(
    'is replaced, once, when the kept one gets a %i',
    async (status) => {
      const { read, server } = createSource();
      await read(REQUEST);
      statuses = [status, 200];
      await expect(read(REQUEST)).resolves.toMatchObject(FORECAST);
      expect(server.weatherToken).toHaveBeenCalledTimes(2);
      expect(bearers()).toEqual(
        ['t1', 't1', 't2'].map((id) => `Bearer ${tokenOf(id)}`),
      );
      // The new one is kept.
      await read(REQUEST);
      expect(server.weatherToken).toHaveBeenCalledTimes(2);
    },
  );

  it.each([401, 403])(
    'is not asked for again when the one just given gets a %i',
    async (status) => {
      const { read, server } = createSource();
      statuses = [status];
      await expect(read(REQUEST)).rejects.toMatchObject({
        name: 'WeatherError',
        code: 'refused',
      });
      expect(server.weatherToken).toHaveBeenCalledTimes(1);
      expect(forecasts).toHaveLength(1);
      // And it isn't kept.
      await expect(read(REQUEST)).rejects.toMatchObject({ code: 'refused' });
      expect(server.weatherToken).toHaveBeenCalledTimes(2);
    },
  );

  it("says the service's reason, unless it could hold more than one", async () => {
    const { read } = createSource();
    const messageFor = async (body: string) => {
      vi.stubGlobal('fetch', async () => {
        const response = new Response(body, { status: 401 });
        // As the service sends it.
        response.headers.delete('content-type');
        return response;
      });
      const error = await read(REQUEST).catch((reason: unknown) => reason);
      expect(error).toMatchObject({ code: 'refused' });
      return (error as Error).message;
    };
    expect(await messageFor('{"reason": "MALFORMED_AUTH"}')).toMatch(
      / Its reason: MALFORMED_AUTH\.$/,
    );
    for (const body of [
      '',
      'null',
      '{}',
      '{"reason": 7}',
      '{"reason": "No access to 51.5"}',
      `{"reason": "${tokenOf('t1')}"}`,
    ]) {
      expect(await messageFor(body)).not.toContain('Its reason');
    }
  });

  it('is asked for twice at most, and never in a loop', async () => {
    const { read, server } = createSource();
    await read(REQUEST);
    statuses = [401];
    await expect(read(REQUEST)).rejects.toMatchObject({ code: 'refused' });
    expect(server.weatherToken).toHaveBeenCalledTimes(2);
    expect(forecasts).toHaveLength(3);
  });

  it('is replaced once for calls that are refused one after another', async () => {
    const { read, server } = createSource();
    await read(REQUEST);
    const old = `Bearer ${tokenOf('t1')}`;
    let answerLast!: () => void;
    const last = new Promise<void>((resolve) => (answerLast = resolve));
    let refusals = 0;
    vi.stubGlobal(
      'fetch',
      async (url: string, { headers }: { headers: Record<string, string> }) => {
        if (url.includes('/attribution/')) return json(LOGOS);
        if (headers['Authorization'] !== old) return json(FORECAST);
        if (++refusals === 2) await last;
        return json({}, 401);
      },
    );
    const [first, second] = [read(REQUEST), read(REQUEST)];
    await first;
    answerLast();
    await expect(second).resolves.toMatchObject(FORECAST);
    expect(refusals).toBe(2);
    expect(server.weatherToken).toHaveBeenCalledTimes(2);
  });

  it("rejects with the app's own error when its function fails", async () => {
    const { read, server } = createSource();
    const error = new Error('Signed out');
    server.weatherToken.mockRejectedValueOnce(error);
    await expect(read(REQUEST)).rejects.toBe(error);
    expect(forecasts).toEqual([]);
    // And asks it again the next time.
    await expect(read(REQUEST)).resolves.toMatchObject(FORECAST);
  });

  it.each([undefined, { token: 'a.b.c' }, '', '"a.b.c"', 'a.b.c\r\nX: 1'])(
    'has to be a token, and not %j',
    async (value) => {
      const { read, server } = createSource();
      server.weatherToken.mockResolvedValue(value as string);
      const error = await read(REQUEST).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(TypeError);
      expect(String(error)).not.toContain('a.b.c');
      expect(forecasts).toEqual([]);
    },
  );
});

describe('the attribution', () => {
  it("is read once, in the app's language, without the token", async () => {
    const { read } = createSource();
    await Promise.all([read(REQUEST), read(REQUEST)]);
    await read(REQUEST);
    expect(attributions).toEqual([
      {
        url: 'https://weatherkit.apple.com/attribution/en-GB',
        headers: { Accept: 'application/json' },
      },
    ]);
    locale.set('ja/..');
    await read(REQUEST);
    expect(attributions[1]!.url).toBe(
      'https://weatherkit.apple.com/attribution/ja%2F..',
    );
  });

  it("doesn't fail the forecast, and is read again the next time", async () => {
    const { read } = createSource();
    answerAttribution = () => new Response('', { status: 500 });
    await expect(read(REQUEST)).resolves.toEqual({
      ...FORECAST,
      attribution: undefined,
    });
    answerAttribution = () => json(LOGOS);
    await expect(read(REQUEST)).resolves.toMatchObject({
      attribution: { serviceName: 'Apple Weather' },
    });
  });

  it('keeps the one in the new language when the old one fails late', async () => {
    const { read } = createSource();
    let failFirst!: () => void;
    const failed = new Promise<Response>((_resolve, reject) => {
      failFirst = () => reject(new TypeError('offline'));
    });
    answerAttribution = () => failed as unknown as Response;
    const first = read(REQUEST);
    locale.set('fr');
    answerAttribution = () => json(LOGOS);
    await read(REQUEST);
    failFirst();
    await first;
    await read(REQUEST);
    expect(attributions).toHaveLength(2);
  });
});
