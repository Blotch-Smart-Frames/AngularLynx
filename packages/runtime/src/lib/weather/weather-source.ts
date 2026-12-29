import { InjectionToken } from '@angular/core';

/** What a source is asked for. The place is already rounded. */
export type WeatherRequest = {
  readonly latitude: number;
  readonly longitude: number;
  /** The place's time zone. Missing on a host that doesn't say the phone's. */
  readonly timeZone?: string;
  /** The first hour's start, as an ISO 8601 date. Missing for no hours. */
  readonly hourlyStart?: string;
  /** The end of the last hour, as an ISO 8601 date. Missing for no hours. */
  readonly hourlyEnd?: string;
  /** Whether to read the days too. */
  readonly daily: boolean;
};

/**
 * Asks for the weather, and resolves with it in the shape of Apple's web
 * API, whose fields the native module names its own after, so one reader
 * (`readWeather()`) checks both.
 */
export type WeatherSource = (request: WeatherRequest) => Promise<unknown>;

/**
 * Apple's web API, which `provideWeatherToken()` provides. A token rather
 * than an import, so an app that only needs the native module doesn't bundle
 * it.
 */
export const WEATHER_WEB_SOURCE = new InjectionToken<WeatherSource>(
  'WEATHER_WEB_SOURCE',
);
