import { inject, Injectable, untracked } from '@angular/core';
import { callOnBackground } from '../background-call';
import { LynxGlobalData } from '../data-flow/global-data';
import { checkWhole } from '../personal-data/personal-data';
import { pageWindow } from '../share/share';
import { HOUR, lastsOf, readWeather, timeOf } from './read-weather';
import { isTimeZone } from './time-zones';
import type {
  WeatherForecast,
  WeatherOptions,
  WeatherPlace,
} from './weather.types';
import { WeatherError, weatherError } from './weather-error';
import { WEATHER_WEB_SOURCE, type WeatherRequest } from './weather-source';

/**
 * The native module of the iOS apps `ng build --platform ios` makes with
 * angular.json's `weather` (`WeatherModule.swift` in
 * `packages/native/templates`).
 */
const WEATHER_MODULE = 'AngularLynxWeather';

const DEFAULT_HOURS = 24;
const DEFAULT_DAYS = 10;
/** As far ahead as Apple's service sees, in hours and in days. */
const MOST_HOURS = 240;
const MOST_DAYS = 10;

/**
 * How many places' forecasts are kept. Enough for an app that shows a few
 * cities, and few enough that one that follows the person as they travel
 * doesn't fill the memory.
 */
const PLACES_KEPT = 8;

/** An answer from the service, and until when to use it. */
type Answer = {
  readonly answer: unknown;
  /** When it came, by the phone's clock. */
  readonly at: number;
  /** How long it's good for from then, in milliseconds. */
  readonly lasts: number;
};

/** The forecast of a place: one that's kept, or one on its way. */
type Entry = {
  readonly hours: number;
  readonly days: number;
  readonly asked: Promise<Answer>;
  /** What `asked` resolved with, once it has. */
  arrived?: Answer;
};

/** What the native module answers with: a forecast, or its error. */
type NativeAnswer = {
  readonly error?: string;
  readonly message?: string;
};

/**
 * Whether an entry can answer now. A clock set back since it came can't say
 * how old it is, so then it can't.
 */
const isGood = ({ arrived }: Entry): boolean => {
  if (!arrived) return true;
  const age = Date.now() - arrived.at;
  return age >= 0 && age < arrived.lasts;
};

/**
 * A coordinate to two decimals, at most 0.8 km away: near enough for the
 * weather, and it says less of where the person is. It also lets a kept
 * forecast answer for a phone that moved a little.
 */
const roundedCoordinate = (
  name: 'latitude' | 'longitude',
  value: number,
  most: number,
): number => {
  if (!Number.isFinite(value) || Math.abs(value) > most) {
    throw new RangeError(
      `${name} has to be a number from -${most} to ${most}, not ${value}.`,
    );
  }
  // Adding 0 turns -0 into 0, which is the same place.
  return Math.round(value * 100) / 100 + 0;
};

const isoOf = (time: number): string =>
  new Date(time).toISOString().replace('.000Z', 'Z');

const errorOf = ({ error, message }: NativeAnswer): WeatherError =>
  error === 'refused' || error === 'network'
    ? weatherError(error)
    : new WeatherError(
        'failed',
        message ?? "iOS couldn't get the weather, and didn't say why.",
      );

/**
 * The weather at a place: now, in the next hours and on the next days, from
 * Apple's weather service on both platforms.
 *
 * It takes a place rather than look for the person, so there's no permission
 * to ask for. For the weather where they are, read their place with
 * `LynxGeolocation` first.
 *
 * - **iOS:** Apple's WeatherKit framework, with angular.json's `weather`, on
 *   iOS 16 and later. On an older one, or without `weather`, it goes as on
 *   Android.
 * - **Android:** Apple's web API, with a token your server signs, which
 *   {@link provideWeatherToken} gives.
 * - **Web preview:** `unavailable`, since Apple's web API doesn't let a
 *   browser call it. The testing library's `setWeather()` gives a forecast.
 *
 * Both need a paid membership of the Apple Developer Program, which includes
 * a number of calls a month. So a forecast is kept in memory for as long as
 * Apple says it's good for, and calls for the same place meanwhile get it
 * without a request.
 *
 * Wherever an app shows the weather, it has to show whose it is: put a
 * `<lynx-weather-attribution>` next to it.
 *
 * @usageNotes
 * ```json
 * "weather": true
 * ```
 *
 * ```typescript
 * const { latitude, longitude } = await this.#geolocation.getCurrentPosition();
 * const forecast = await this.#weather.forecast({
 *   latitude,
 *   longitude,
 *   timeZone: 'phone',
 * });
 * console.log(forecast.now.temperature, forecast.now.condition);
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxWeather {
  readonly #web = inject(WEATHER_WEB_SOURCE, { optional: true });
  readonly #globalData = inject(LynxGlobalData);

  /** Each place's forecast, the one used longest ago first. */
  readonly #entries = new Map<string, Entry>();

  /**
   * How far the phone's clock is behind the service's, in milliseconds, once
   * an answer showed it's wrong. The hours to ask for depend on the time.
   */
  #clockIsBehind = 0;

  /**
   * Reads the weather at a place. The coordinates are rounded to two
   * decimals before they leave the phone, at most 0.8 km away.
   *
   * It rejects with a {@link WeatherError}, or with the error of
   * {@link provideWeatherToken}'s function when that fails.
   *
   * @throws A `RangeError` for a place that isn't on Earth, a time zone that
   * isn't one, or more hours or days than there are.
   */
  forecast(
    place: WeatherPlace,
    options: WeatherOptions = {},
  ): Promise<WeatherForecast> {
    const { hours = DEFAULT_HOURS, days = DEFAULT_DAYS } = options;
    checkWhole('hours', hours, 0, MOST_HOURS);
    checkWhole('days', days, 0, MOST_DAYS);
    const latitude = roundedCoordinate('latitude', place.latitude, 90);
    const longitude = roundedCoordinate('longitude', place.longitude, 180);
    const timeZone = this.#timeZoneOf(place);
    const entry = this.#entryFor(
      `${latitude},${longitude},${timeZone}`,
      hours,
      days,
      (hours, days) => this.#ask(latitude, longitude, timeZone, hours, days),
    );
    return entry.asked.then(({ answer, at, lasts }) => ({
      ...readWeather(answer, hours, days),
      expiresAt: new Date(at + lasts),
    }));
  }

  /**
   * The name of the place's time zone, or undefined for the phone's on a host
   * that doesn't say it, as Lynx Explorer doesn't.
   */
  #timeZoneOf({ timeZone }: WeatherPlace): string | undefined {
    if (timeZone === 'phone') {
      const { appTimeZone } = untracked(this.#globalData.globalData) as {
        appTimeZone?: unknown;
      };
      return typeof appTimeZone === 'string' ? appTimeZone : undefined;
    }
    if (!isTimeZone(timeZone)) {
      throw new RangeError(
        `timeZone has to be the name of a time zone, such as 'Asia/Tokyo', or 'phone', not ${JSON.stringify(timeZone)}.`,
      );
    }
    return timeZone;
  }

  /**
   * The place's entry, if it can still answer for so many hours and days, or
   * a new one that `ask` fills. It asks for as many as the last one did, so
   * two parts of an app that each show their own share a request the next
   * time.
   */
  #entryFor(
    key: string,
    hours: number,
    days: number,
    ask: (hours: number, days: number) => Promise<Answer>,
  ): Entry {
    const held = this.#entries.get(key);
    let entry = held;
    if (!entry || !isGood(entry) || entry.hours < hours || entry.days < days) {
      const most = {
        hours: Math.max(hours, held?.hours ?? 0),
        days: Math.max(days, held?.days ?? 0),
      };
      const made: Entry = { ...most, asked: ask(most.hours, most.days) };
      made.asked.then(
        (answer) => {
          made.arrived = answer;
        },
        () => {
          // The next call asks again.
          if (this.#entries.get(key) === made) this.#entries.delete(key);
        },
      );
      entry = made;
    }
    // Set again, so it's the last to go.
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    if (this.#entries.size > PLACES_KEPT) {
      this.#entries.delete(this.#entries.keys().next().value!);
    }
    return entry;
  }

  async #ask(
    latitude: number,
    longitude: number,
    timeZone: string | undefined,
    hours: number,
    days: number,
  ): Promise<Answer> {
    const read = (now: number): Promise<unknown> => {
      const hour = Math.floor(now / HOUR) * HOUR;
      return this.#read({
        latitude,
        longitude,
        ...(timeZone !== undefined && { timeZone }),
        // An hour more on each side, for a clock that's a little off, and a
        // time zone whose hours start at half past. Not more in all than the
        // service gives at once.
        ...(hours > 0 && {
          hourlyStart: isoOf(hour - HOUR),
          hourlyEnd: isoOf(hour + Math.min(hours + 1, MOST_HOURS - 1) * HOUR),
        }),
        daily: days > 0,
      });
    };
    const asked = Date.now() + this.#clockIsBehind;
    let answer = await read(asked);
    // The answer says what time it is there. A phone whose clock is wrong
    // asked for other hours, and asks once more with the right time, which
    // the next forecasts then start from.
    const time = timeOf(answer);
    if (hours > 0 && Math.abs(time - asked) > HOUR) {
      this.#clockIsBehind = time - Date.now();
      answer = await read(time);
    }
    // An answer that can't be read fails here, where it isn't kept, so the
    // next call asks again.
    readWeather(answer, hours, days);
    return { answer, at: Date.now(), lasts: lastsOf(answer) };
  }

  /**
   * Asks Apple's framework where the app has it, and else the web API, if the
   * app gives a token for it. A refusal from the framework is the app's
   * answer: the web API would only hide that it isn't set up.
   */
  async #read(request: WeatherRequest): Promise<unknown> {
    if (pageWindow()) throw weatherError('unavailable');
    let answer: NativeAnswer | undefined;
    try {
      answer = (await callOnBackground(
        'callNativeModuleAsync',
        WEATHER_MODULE,
        'forecast',
        [request],
      )) as NativeAnswer | undefined;
    } catch {
      // The host has no module.
    }
    if (answer && answer.error !== 'unsupported') {
      if (answer.error !== undefined) throw errorOf(answer);
      return answer;
    }
    if (!this.#web) throw weatherError('unavailable');
    return this.#web(request);
  }
}
