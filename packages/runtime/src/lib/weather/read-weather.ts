import type {
  WeatherAttribution,
  WeatherCondition,
  WeatherDay,
  WeatherForecast,
  WeatherHour,
  WeatherNow,
} from './weather.types';
import { WeatherError } from './weather-error';

/** An hour, in milliseconds. */
export const HOUR = 3_600_000;

const CONDITIONS: ReadonlySet<string> = new Set<WeatherCondition>([
  'blizzard',
  'blowing-dust',
  'blowing-snow',
  'breezy',
  'clear',
  'cloudy',
  'drizzle',
  'flurries',
  'foggy',
  'freezing-drizzle',
  'freezing-rain',
  'frigid',
  'hail',
  'haze',
  'heavy-rain',
  'heavy-snow',
  'hot',
  'hurricane',
  'isolated-thunderstorms',
  'mostly-clear',
  'mostly-cloudy',
  'partly-cloudy',
  'rain',
  'scattered-thunderstorms',
  'sleet',
  'smoky',
  'snow',
  'strong-storms',
  'sun-flurries',
  'sun-showers',
  'thunderstorms',
  'tropical-storm',
  'windy',
  'wintry-mix',
]);

/** Where Apple lists the other sources of its data. */
const LEGAL_URL =
  'https://developer.apple.com/weatherkit/data-source-attribution/';

type Fields = Readonly<Record<string, unknown>>;

/**
 * The error for an answer without a field it has to have. It names the field
 * and not what's there instead, which could be anything.
 */
const missing = (field: string): WeatherError =>
  new WeatherError(
    'failed',
    `The weather service's answer has no ${field} that can be read.`,
  );

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null;

const fieldsOf = (from: Fields, field: string): Fields => {
  const value = from[field];
  if (!isFields(value)) throw missing(field);
  return value;
};

/**
 * A number to two decimals, so one that iOS converted reads the same as
 * Android's (20.1, not 20.100000000000023), or undefined. Adding 0 turns
 * -0, which `Intl` writes as "-0", into 0.
 */
const optionalNumber = (from: Fields, field: string): number | undefined => {
  const value = from[field];
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.round(value * 100) / 100 + 0
    : undefined;
};

const optionalDate = (from: Fields, field: string): Date | undefined => {
  const value = from[field];
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(time) ? undefined : new Date(time);
};

const numberOf = (from: Fields, field: string): number => {
  const value = optionalNumber(from, field);
  if (value === undefined) throw missing(field);
  return value;
};

const dateOf = (from: Fields, field: string): Date => {
  const value = optionalDate(from, field);
  if (value === undefined) throw missing(field);
  return value;
};

/**
 * The items of a data set's list, read by `from`. Without any it's as good as
 * missing: it's only read when the app asked for some.
 */
const listOf = <T>(
  answer: Fields,
  dataSet: string,
  list: string,
  from: (item: Fields) => T,
  wanted: (item: T) => boolean = () => true,
): T[] => {
  const items: unknown = fieldsOf(answer, dataSet)[list];
  if (!Array.isArray(items) || !items.every(isFields)) throw missing(list);
  const read = items.map(from).filter(wanted);
  if (read.length === 0) throw missing(list);
  return read;
};

/**
 * `MostlyClear`, as the web API names a condition, or `mostlyClear`, as iOS
 * does, as `mostly-clear`.
 */
const conditionOf = (from: Fields): WeatherCondition => {
  const code = from['conditionCode'];
  if (typeof code !== 'string') throw missing('conditionCode');
  const name = code
    .replace(/[A-Z]/g, (letter, index: number) =>
      index === 0 ? letter : `-${letter}`,
    )
    .toLowerCase();
  return CONDITIONS.has(name) ? (name as WeatherCondition) : 'unknown';
};

/**
 * What the weather now and in an hour have in common, `time` being the name
 * of the field that says when.
 */
const weatherOf = (from: Fields, time: string): WeatherNow => {
  const isDaylight = from['daylight'];
  const windDirection = optionalNumber(from, 'windDirection');
  return {
    time: dateOf(from, time),
    condition: conditionOf(from),
    ...(typeof isDaylight === 'boolean' && { isDaylight }),
    temperature: numberOf(from, 'temperature'),
    feelsLike: numberOf(from, 'temperatureApparent'),
    humidity: numberOf(from, 'humidity'),
    windSpeed: numberOf(from, 'windSpeed'),
    ...(windDirection !== undefined && { windDirection }),
    uvIndex: numberOf(from, 'uvIndex'),
  };
};

const hourOf = (from: Fields): WeatherHour => ({
  ...weatherOf(from, 'forecastStart'),
  precipitationChance: numberOf(from, 'precipitationChance'),
});

const dayOf = (from: Fields): WeatherDay => {
  const sunrise = optionalDate(from, 'sunrise');
  const sunset = optionalDate(from, 'sunset');
  return {
    date: dateOf(from, 'forecastStart'),
    condition: conditionOf(from),
    high: numberOf(from, 'temperatureMax'),
    low: numberOf(from, 'temperatureMin'),
    precipitationChance: numberOf(from, 'precipitationChance'),
    uvIndex: numberOf(from, 'maxUvIndex'),
    ...(sunrise && { sunrise }),
    ...(sunset && { sunset }),
  };
};

/**
 * An address of Apple's own over HTTPS, or undefined. The app opens the page
 * and draws the logos, so an answer can't lead it anywhere else.
 */
const appleUrl = (value: unknown): string | undefined =>
  typeof value === 'string' &&
  /^https:\/\/(?:[a-z0-9-]+\.)*apple\.com\/[^\s\\]*$/i.test(value)
    ? value
    : undefined;

const attributionOf = (answer: Fields): WeatherAttribution => {
  const from = isFields(answer['attribution']) ? answer['attribution'] : {};
  const { serviceName } = from;
  const logoLight = appleUrl(from['logoLight']);
  const logoDark = appleUrl(from['logoDark']);
  // The web API gives the page with each part of the forecast instead.
  const { metadata } = fieldsOf(answer, 'currentWeather');
  const page = isFields(metadata) ? metadata['attributionURL'] : undefined;
  return {
    serviceName:
      typeof serviceName === 'string' && serviceName !== ''
        ? serviceName
        : 'Apple Weather',
    legalUrl: appleUrl(from['legalPageURL']) ?? appleUrl(page) ?? LEGAL_URL,
    ...(logoLight !== undefined && { logoLight }),
    ...(logoDark !== undefined && { logoDark }),
  };
};

const answerOf = (answer: unknown): Fields => {
  if (!isFields(answer)) throw missing('forecast');
  return answer;
};

/**
 * When an answer is of, by the service's own clock.
 */
export const timeOf = (answer: unknown): number =>
  dateOf(fieldsOf(answerOf(answer), 'currentWeather'), 'asOf').getTime();

/**
 * How long an answer stays good, in milliseconds: until the first of its
 * parts expires, counted from when the service read them. Both times are the
 * service's, so the phone's clock doesn't matter.
 */
export const lastsOf = (answer: unknown): number => {
  const fields = answerOf(answer);
  const lasts = ['currentWeather', 'forecastHourly', 'forecastDaily']
    .filter((dataSet) => fields[dataSet] !== undefined)
    .map((dataSet) => {
      const metadata = fieldsOf(fieldsOf(fields, dataSet), 'metadata');
      return (
        dateOf(metadata, 'expireTime').getTime() -
        dateOf(metadata, 'readTime').getTime()
      );
    });
  return Math.max(0, Math.min(...lasts));
};

/**
 * The forecast in an answer, made new each time, so an app that changes the
 * one it got doesn't change another's.
 *
 * It throws `failed` for an answer without something a forecast always has,
 * rather than put a 0 or a `NaN` in its place, and leaves out what a forecast
 * can be without.
 *
 * @param answer - What a {@link WeatherSource} resolved with.
 * @param hours - How many hours to give, from the one the answer is of.
 * @param days - How many days to give.
 */
export const readWeather = (
  answer: unknown,
  hours: number,
  days: number,
): Omit<WeatherForecast, 'expiresAt'> => {
  const fields = answerOf(answer);
  const now = weatherOf(fieldsOf(fields, 'currentWeather'), 'asOf');
  return {
    now,
    hours:
      hours === 0
        ? []
        : listOf(
            fields,
            'forecastHourly',
            'hours',
            hourOf,
            ({ time }) => time.getTime() + HOUR > now.time.getTime(),
          ).slice(0, hours),
    days:
      days === 0
        ? []
        : listOf(fields, 'forecastDaily', 'days', dayOf).slice(0, days),
    attribution: attributionOf(fields),
  };
};
