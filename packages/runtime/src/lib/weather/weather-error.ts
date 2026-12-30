/**
 * Why {@link LynxWeather.forecast} failed:
 * - `unavailable`: the app can't ask here. An iOS app needs angular.json's
 *   `weather` or `provideWeatherToken()`, an Android app needs
 *   `provideWeatherToken()`, and the web preview never can.
 * - `refused`: Apple's service turned the request down: the app or its token
 *   isn't set up for it, or, as developers report, the month's calls are used
 *   up.
 * - `network`: the phone couldn't reach the service.
 * - `failed`: anything else, such as an answer that can't be read. The message
 *   says what.
 */
export type WeatherErrorCode = 'unavailable' | 'refused' | 'network' | 'failed';

/** The error {@link LynxWeather.forecast} rejects with. */
export class WeatherError extends Error {
  constructor(
    readonly code: WeatherErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WeatherError';
  }
}

/**
 * The message for each code that has the same one wherever it comes from.
 * None quotes the platform's own message, which could hold the token or the
 * place.
 */
const MESSAGES = {
  unavailable:
    "This app can't ask for the weather here. An iOS app needs angular.json's `weather` or `provideWeatherToken()`, and an Android app needs `provideWeatherToken()`. The web preview can't ask for it.",
  refused:
    "Apple's weather service refused the request. Check that the App ID, or the Services ID and key the token is made with, is set up for WeatherKit, and that the month's calls aren't used up.",
  network: "The phone couldn't reach Apple's weather service.",
} satisfies Partial<Record<WeatherErrorCode, string>>;

/**
 * A {@link WeatherError} with its code's own message.
 *
 * @param reason - The service's name for why, such as `EXPIRED`. It's only
 * added when it's no more than a name in capitals, which can't hold a token or
 * a place.
 */
export const weatherError = (
  code: keyof typeof MESSAGES,
  reason?: unknown,
): WeatherError =>
  new WeatherError(
    code,
    typeof reason === 'string' && /^[A-Z_ ]{1,40}$/.test(reason)
      ? `${MESSAGES[code]} Its reason: ${reason}.`
      : MESSAGES[code],
  );
