import type {
  WeatherDay,
  WeatherErrorCode,
  WeatherHour,
  WeatherNow,
} from '@blotch/angular-lynx';

/** What `LynxWeather` calls, named as the shell names its module. */
const MODULE = 'AngularLynxWeather';

const HOUR = 3_600_000;

/** As many days as a forecast has. */
const DAYS = 10;

/**
 * The weather for {@link setWeather}: whatever the spec needs of it. The rest
 * is a clear, mild day.
 */
export type FakeWeather = {
  /** The weather now, which is the time of the call. */
  readonly now?: Partial<Omit<WeatherNow, 'time'>>;
  /**
   * The hours from this one, in order. The ones after the last are like
   * `now`, so a forecast has as many as the app asks for. When it asks for all
   * 240 it has one fewer, as on a phone.
   */
  readonly hours?: readonly Partial<Omit<WeatherHour, 'time'>>[];
  /**
   * The days from today, in order. The ones after the last are clear and
   * mild, so a forecast always has as many as the app asks for.
   */
  readonly days?: readonly Partial<Omit<WeatherDay, 'date'>>[];
};

type FakeWeatherModule = {
  /** The weather, or why there's none. */
  weather: FakeWeather | WeatherErrorCode;
  forecast(
    request: {
      readonly timeZone?: string;
      readonly hourlyStart?: string;
      readonly hourlyEnd?: string;
      readonly daily: boolean;
    },
    done: (answer: Readonly<Record<string, unknown>>) => void,
  ): void;
};

const MILD_NOW: Omit<WeatherNow, 'time'> = {
  condition: 'clear',
  isDaylight: true,
  temperature: 20,
  feelsLike: 20,
  humidity: 0.5,
  windSpeed: 10,
  windDirection: 180,
  uvIndex: 3,
};

/**
 * A condition as iOS names it: `mostlyClear` for `mostly-clear`.
 */
const conditionCode = (condition: string): string =>
  condition.replace(/-(.)/g, (_, letter: string) => letter.toUpperCase());

/**
 * The fields the weather now and in an hour have, as the shell names them.
 */
const encodeWeather = (weather: Omit<WeatherNow, 'time'>) => ({
  conditionCode: conditionCode(weather.condition),
  daylight: weather.isDaylight,
  temperature: weather.temperature,
  temperatureApparent: weather.feelsLike,
  humidity: weather.humidity,
  windSpeed: weather.windSpeed,
  windDirection: weather.windDirection,
  uvIndex: weather.uvIndex,
});

/**
 * How far a time zone is ahead of UTC at a time, in milliseconds.
 */
const zoneAhead = (time: number, timeZone: string | undefined): number => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
      .formatToParts(time)
      .map(({ type, value }) => [type, Number(value)]),
  ) as Record<Intl.DateTimeFormatPartTypes, number>;
  const there = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return there - Math.floor(time / 1000) * 1000;
};

/**
 * When a day starts in a time zone, `later` days after the one `time` is in.
 * Its midnight isn't always a multiple of 24 hours away: the clocks may
 * change in between.
 */
const dayStart = (
  time: number,
  timeZone: string | undefined,
  later: number,
): number => {
  const there = new Date(time + zoneAhead(time, timeZone));
  const midnight = Date.UTC(
    there.getUTCFullYear(),
    there.getUTCMonth(),
    there.getUTCDate() + later,
  );
  const near = midnight - zoneAhead(midnight, timeZone);
  return midnight - zoneAhead(near, timeZone);
};

/**
 * Gives the environment's background thread an `AngularLynxWeather` module, as
 * the iOS apps `ng build --platform ios` makes with angular.json's `weather`
 * have. `LynxWeather` reaches it through the background thread, as it reaches
 * the shell's module, and it answers in the same shape, so specs see the
 * runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's globals:
 * when it's created, and on the reset after each test, so each test starts
 * with a clear, mild day.
 */
export const installWeatherModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakeWeatherModule = {
    weather: {},
    forecast({ timeZone, hourlyStart, hourlyEnd, daily }, done) {
      const { weather } = this;
      if (weather === 'unavailable') {
        // What the shell says on an iOS too old for it. LynxWeather then goes
        // on as in an app without the module.
        done({ error: 'unsupported' });
        return;
      }
      if (typeof weather === 'string') {
        done({
          error: weather,
          ...(weather === 'failed' && {
            message: "The fake weather is set to 'failed'.",
          }),
        });
        return;
      }
      const time = Date.now();
      const thisHour = Math.floor(time / HOUR) * HOUR;
      const now = { ...MILD_NOW, ...weather.now };
      const metadata = {
        readTime: new Date(time).toISOString(),
        expireTime: new Date(time + HOUR).toISOString(),
      };
      const hours: object[] = [];
      if (hourlyStart !== undefined && hourlyEnd !== undefined) {
        for (
          let start = Date.parse(hourlyStart);
          start < Date.parse(hourlyEnd);
          start += HOUR
        ) {
          const hour = weather.hours?.[(start - thisHour) / HOUR];
          hours.push({
            forecastStart: new Date(start).toISOString(),
            ...encodeWeather({ ...now, ...hour }),
            precipitationChance: hour?.precipitationChance ?? 0,
          });
        }
      }
      done({
        currentWeather: {
          metadata,
          asOf: new Date(time).toISOString(),
          ...encodeWeather(now),
        },
        ...(hours.length > 0 && { forecastHourly: { metadata, hours } }),
        ...(daily && {
          forecastDaily: {
            metadata,
            days: Array.from({ length: DAYS }, (_, index) => {
              const start = dayStart(time, timeZone, index);
              const day = {
                condition: MILD_NOW.condition,
                high: 22,
                low: 12,
                precipitationChance: 0,
                uvIndex: 5,
                sunrise: new Date(start + 6 * HOUR),
                sunset: new Date(start + 18 * HOUR),
                ...weather.days?.[index],
              };
              return {
                forecastStart: new Date(start).toISOString(),
                conditionCode: conditionCode(day.condition),
                temperatureMax: day.high,
                temperatureMin: day.low,
                precipitationChance: day.precipitationChance,
                maxUvIndex: day.uvIndex,
                sunrise: day.sunrise?.toISOString(),
                sunset: day.sunset?.toISOString(),
              };
            }),
          },
        }),
        attribution: {
          serviceName: 'Apple Weather',
          legalPageURL:
            'https://developer.apple.com/weatherkit/data-source-attribution/',
          logoLight:
            'https://weatherkit.apple.com/assets/branding/en/Apple_Weather_blk_en_3X_090122.png',
          logoDark:
            'https://weatherkit.apple.com/assets/branding/en/Apple_Weather_wht_en_3X_090122.png',
        },
      });
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

/**
 * Sets the weather that `LynxWeather.forecast()` finds, at every place, or
 * the code of the `WeatherError` it rejects with. Each test starts with a
 * clear, mild day.
 *
 * The times are the spec's own: `now` is the time of the call, so set the
 * clock (`vi.setSystemTime()`) for a spec that shows one.
 *
 * `LynxWeather` keeps a forecast for as long as the service says it's good
 * for, which is an hour here, and answers from it meanwhile. So set the
 * weather before the app asks, or move the clock on for it to ask again.
 *
 * `'unavailable'` is a phone without the native module, as every Android
 * phone is: a spec that provides `provideWeatherToken()` then sees its
 * function run and a request to the web API, for which it stubs `fetch`.
 * Without it, `forecast()` rejects with `unavailable`.
 *
 * @example
 * ```ts
 * setWeather({ now: { temperature: 21, condition: 'rain' } });
 * await render(Today);
 *
 * expect(await screen.findByText('21° and rain')).toBeInTheDocument();
 * ```
 */
export const setWeather = (weather: FakeWeather | WeatherErrorCode): void => {
  // Read through the environment rather than kept here: under `ng test`, the
  // setup file and the specs can load different copies of this file.
  const module = (globalThis as any).lynxTestingEnv?.backgroundThread.globalThis
    .NativeModules?.[MODULE] as FakeWeatherModule | undefined;
  if (!module) {
    throw new Error(
      "setWeather() needs the testing library's environment, which its setup file installs.",
    );
  }
  module.weather = weather;
};
