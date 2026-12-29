import {
  EnvironmentInjector,
  type EnvironmentProviders,
  inject,
  makeEnvironmentProviders,
  runInInjectionContext,
  untracked,
} from '@angular/core';
import { callOnBackground } from '../background-call';
import { LynxLocale } from '../locale/lynx-locale';
import { nextRelayId } from '../network/relay';
import { WeatherError, weatherError } from './weather-error';
import {
  WEATHER_WEB_SOURCE,
  type WeatherRequest,
  type WeatherSource,
} from './weather-source';

const HOST = 'https://weatherkit.apple.com';

/**
 * A token as Apple's service takes it: a JWT, three parts of base64url. What
 * the app's function gives goes in a header, so it's checked first.
 */
const TOKEN = /^[\w-]+\.[\w-]+\.[\w-]+$/;

/** A token the app gave, and how long to use it without asking again. */
type KeptToken = {
  readonly token: string;
  readonly since: number;
  readonly lasts: number;
};

type Answer = {
  readonly status: number;
  /** The body, or undefined for one that isn't JSON. */
  readonly json: unknown;
};

/**
 * How long a token is good for in all, from the two times its server wrote in
 * it. The phone's clock may be wrong, so neither is compared with it. A token
 * that doesn't say is kept until the service refuses it.
 */
const lifetimeOf = (token: string): number => {
  try {
    const payload = token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const { iat, exp } = JSON.parse(atob(payload)) as {
      iat?: number;
      exp?: number;
    };
    const lasts = (Number(exp) - Number(iat)) * 1000;
    return Number.isNaN(lasts) ? Infinity : lasts;
  } catch {
    return Infinity;
  }
};

/**
 * Runs the app's function when a token is needed, and keeps what it gives, in
 * memory only.
 */
class WeatherToken {
  readonly #ask: () => Promise<string>;
  #kept: KeptToken | undefined;
  #asking: Promise<string> | undefined;

  constructor(ask: () => Promise<string>) {
    this.#ask = ask;
  }

  /**
   * The token that's kept, if it's still good.
   */
  kept(): string | undefined {
    const { token, since, lasts } = this.#kept ?? {};
    return since !== undefined && Date.now() - since < lasts!
      ? token
      : undefined;
  }

  /**
   * A token from the app's function, which calls at the same time share.
   * It's used even when it says it has run out: the phone's clock may be what
   * is wrong, and the service knows better.
   */
  fresh(): Promise<string> {
    this.#asking ??= this.#askForOne().finally(() => {
      this.#asking = undefined;
    });
    return this.#asking;
  }

  /**
   * Forgets a token the service refused, unless another has replaced it.
   */
  drop(token: string): void {
    if (this.#kept?.token === token) this.#kept = undefined;
  }

  async #askForOne(): Promise<string> {
    const token: unknown = await this.#ask();
    if (typeof token !== 'string' || !TOKEN.test(token)) {
      // Without what it gave, which may be a token with something around it.
      throw new TypeError(
        "provideWeatherToken()'s function has to resolve with the token alone: a string of three parts with a dot between each.",
      );
    }
    this.#kept = { token, since: Date.now(), lasts: lifetimeOf(token) };
    return token;
  }
}

/**
 * Sends a GET through the background thread, as the runtime's other requests
 * go: Lynx has no `fetch` on the main thread, and the build adds one only to
 * an app that names it.
 */
const get = async (
  path: string,
  headers: [string, string][] = [],
): Promise<Answer> => {
  let response;
  try {
    response = await callOnBackground('fetch', nextRelayId(), {
      url: HOST + path,
      method: 'GET',
      headers: [['accept', 'application/json'], ...headers],
      body: null,
      options: {},
    });
  } catch {
    // Without the platform's own message, which can quote the address, and
    // with it the place.
    throw weatherError('network');
  }
  const { status, body } = response;
  let json: unknown;
  try {
    // A refusal comes without a type, and so as bytes.
    json = body && JSON.parse('text' in body ? body.text : atob(body.base64));
  } catch {
    // An answer that isn't JSON: the caller says what's missing from it.
  }
  return { status, json };
};

const isRefusal = ({ status }: Answer): boolean =>
  status === 401 || status === 403;

/**
 * The logos in a language, with the full address of each: the service gives
 * only their paths. It answers without a token, and with logos in English for
 * a language it has none in.
 */
const readAttribution = async (language: string): Promise<unknown> => {
  const { json } = await get(`/attribution/${encodeURIComponent(language)}`);
  // Throws for an answer that isn't JSON, which the caller asks for again.
  const from = json as Readonly<Record<string, unknown>>;
  return {
    serviceName: from['serviceName'],
    logoLight: `${HOST}${from['logoLight@3x']}`,
    logoDark: `${HOST}${from['logoDark@3x']}`,
  };
};

/**
 * The address of a forecast. The language is only for the alerts, which
 * aren't asked for, so it says nothing of the person's.
 */
const pathOf = (
  { latitude, longitude, hourlyStart, hourlyEnd, daily }: WeatherRequest,
  timeZone: string,
): string => {
  const dataSets = ['currentWeather'];
  let hourly = '';
  if (hourlyStart !== undefined && hourlyEnd !== undefined) {
    dataSets.push('forecastHourly');
    hourly = `&hourlyStart=${hourlyStart}&hourlyEnd=${hourlyEnd}`;
  }
  if (daily) dataSets.push('forecastDaily');
  return `/api/v1/weather/en/${latitude}/${longitude}?dataSets=${dataSets.join(',')}&timezone=${encodeURIComponent(timeZone)}${hourly}`;
};

/**
 * Apple's web API as a {@link WeatherSource}.
 */
const webSource = (ask: () => Promise<string>): WeatherSource => {
  const injector = inject(EnvironmentInjector);
  const locale = inject(LynxLocale);
  const tokens = new WeatherToken(async () =>
    runInInjectionContext(injector, ask),
  );
  let attribution:
    | { readonly language: string; readonly read: Promise<unknown> }
    | undefined;

  /**
   * The logos, read once for each language the app is in. A forecast without
   * them still has the service's name and the link, so failing isn't an error,
   * and the next forecast tries again.
   */
  const attributionIn = (language: string): Promise<unknown> => {
    if (attribution?.language !== language) {
      const read = readAttribution(language).catch(() => {
        if (attribution?.read === read) attribution = undefined;
      });
      attribution = { language, read };
    }
    return attribution.read;
  };

  /**
   * Asks for the weather, with the kept token if there is one. That one may
   * have run out, or been revoked, since the app gave it, so when the service
   * refuses it, the app is asked for another, once. One the app has only just
   * given isn't asked for again.
   */
  const readForecast = async (path: string): Promise<Answer> => {
    const send = async (token: string): Promise<Answer> => {
      const answer = await get(path, [['authorization', `Bearer ${token}`]]);
      if (isRefusal(answer)) tokens.drop(token);
      return answer;
    };
    const kept = tokens.kept();
    if (kept !== undefined) {
      const answer = await send(kept);
      if (!isRefusal(answer)) return answer;
      // Another call may have met the same refusal first, and have a new
      // one already.
      return send(tokens.kept() ?? (await tokens.fresh()));
    }
    return send(await tokens.fresh());
  };

  return async (request) => {
    const { timeZone } = request;
    if (timeZone === undefined) {
      throw new WeatherError(
        'unavailable',
        "This host doesn't say the phone's time zone, so `timeZone` can't be 'phone' here. Name the place's.",
      );
    }
    const [answer, logos] = await Promise.all([
      readForecast(pathOf(request, timeZone)),
      attributionIn(untracked(locale.locale)),
    ]);
    if (isRefusal(answer)) {
      const { reason } = (answer.json ?? {}) as { readonly reason?: unknown };
      throw weatherError('refused', reason);
    }
    if (answer.status !== 200) {
      throw new WeatherError(
        'failed',
        `Apple's weather service answered with the status ${answer.status}.`,
      );
    }
    return { ...(answer.json as object | null), attribution: logos };
  };
};

/**
 * Lets `LynxWeather` ask Apple's service over the web, which is how an
 * Android app gets the weather. Apple has a framework for it on iOS only,
 * which an iOS app with angular.json's `weather` asks instead, except on an iOS
 * too old for it.
 *
 * `token` resolves with a token your own server signs, since the key it's
 * signed with must not be in an app: anyone can take an app apart. It runs in
 * an injection context when a forecast first needs one. The token is then
 * kept in memory, and `token` runs again once it has run out or the service
 * refuses it. When it fails, `forecast()` rejects with its error.
 *
 * The docs of `LynxWeather` show a server that signs one.
 *
 * @usageNotes
 * ```typescript
 * export const appConfig: ApplicationConfig = {
 *   providers: [
 *     provideRenderer(),
 *     provideWeatherToken(() => inject(MyServer).weatherToken()),
 *   ],
 * };
 * ```
 */
export const provideWeatherToken = (
  token: () => Promise<string>,
): EnvironmentProviders =>
  makeEnvironmentProviders([
    { provide: WEATHER_WEB_SOURCE, useFactory: () => webSource(token) },
  ]);
