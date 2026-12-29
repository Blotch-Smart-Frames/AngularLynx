/**
 * Where {@link LynxWeather.forecast} looks: a place on Earth, and its time
 * zone, which says where its days start.
 *
 * Only Apple's web API takes the time zone. WeatherKit, which an iOS app with
 * angular.json's `weather` asks from iOS 16, decides itself where a day starts.
 */
export type WeatherPlace = {
  /** Degrees north, from -90 to 90. */
  readonly latitude: number;
  /** Degrees east, from -180 to 180. */
  readonly longitude: number;
  /**
   * The place's time zone, by its IANA name, such as `Asia/Tokyo`, or
   * `'phone'` for a place that's in the phone's own.
   */
  readonly timeZone: string;
};

/** How much {@link LynxWeather.forecast} reads. */
export type WeatherOptions = {
  /** How many hours, from this one: 0 to 240, and 24 by default. */
  readonly hours?: number;
  /** How many days, from today: 0 to 10, and 10 by default. */
  readonly days?: number;
};

/**
 * What the weather is like, in a word. `unknown` is one this version of the
 * runtime has no name for.
 */
export type WeatherCondition =
  | 'blizzard'
  | 'blowing-dust'
  | 'blowing-snow'
  | 'breezy'
  | 'clear'
  | 'cloudy'
  | 'drizzle'
  | 'flurries'
  | 'foggy'
  | 'freezing-drizzle'
  | 'freezing-rain'
  | 'frigid'
  | 'hail'
  | 'haze'
  | 'heavy-rain'
  | 'heavy-snow'
  | 'hot'
  | 'hurricane'
  | 'isolated-thunderstorms'
  | 'mostly-clear'
  | 'mostly-cloudy'
  | 'partly-cloudy'
  | 'rain'
  | 'scattered-thunderstorms'
  | 'sleet'
  | 'smoky'
  | 'snow'
  | 'strong-storms'
  | 'sun-flurries'
  | 'sun-showers'
  | 'thunderstorms'
  | 'tropical-storm'
  | 'windy'
  | 'wintry-mix'
  | 'unknown';

/** The weather now. */
export type WeatherNow = {
  /** When it's of. */
  readonly time: Date;
  /** What it's like. */
  readonly condition: WeatherCondition;
  /** Whether the sun is up, to choose between a sun and a moon. */
  readonly isDaylight?: boolean;
  /** The temperature, in degrees Celsius. */
  readonly temperature: number;
  /** What the temperature feels like, in degrees Celsius. */
  readonly feelsLike: number;
  /** The relative humidity, from 0 to 1. */
  readonly humidity: number;
  /** The wind's speed, in kilometers an hour. */
  readonly windSpeed: number;
  /** Where the wind blows from, in degrees clockwise from north. */
  readonly windDirection?: number;
  /** The UV index. */
  readonly uvIndex: number;
};

/** The weather in one hour, whose `time` is the hour's start. */
export type WeatherHour = WeatherNow & {
  /** How likely rain or snow is, from 0 to 1. */
  readonly precipitationChance: number;
};

/** The weather on one day. */
export type WeatherDay = {
  /**
   * The day's start: in the `timeZone` of the {@link WeatherPlace}, or where
   * WeatherKit puts it.
   */
  readonly date: Date;
  /** What most of it is like. */
  readonly condition: WeatherCondition;
  /** The highest temperature, in degrees Celsius. */
  readonly high: number;
  /** The lowest temperature, in degrees Celsius. */
  readonly low: number;
  /** How likely rain or snow is, from 0 to 1. */
  readonly precipitationChance: number;
  /** The highest UV index. */
  readonly uvIndex: number;
  /** When the sun rises. Near the poles it doesn't on some days. */
  readonly sunrise?: Date;
  /** When the sun sets. Near the poles it doesn't on some days. */
  readonly sunset?: Date;
};

/**
 * Whose weather it is, which an app has to say wherever it shows it.
 * `<lynx-weather-attribution>` draws it.
 */
export type WeatherAttribution = {
  /** The service's name, for where a logo can't be. */
  readonly serviceName: string;
  /** The page that names the other sources of the data, to link to. */
  readonly legalUrl: string;
  /** The service's logo for a light background, if it could be found. */
  readonly logoLight?: string;
  /** The service's logo for a dark background, if it could be found. */
  readonly logoDark?: string;
};

/** What {@link LynxWeather.forecast} resolves with. */
export type WeatherForecast = {
  /** The weather now. */
  readonly now: WeatherNow;
  /**
   * The next hours, as many as were asked for or as there are. The first is
   * the one `now` is in.
   */
  readonly hours: readonly WeatherHour[];
  /** The next days, as many as were asked for. The first is today. */
  readonly days: readonly WeatherDay[];
  /**
   * When it's worth asking again, by the phone's own clock. Until then the
   * service gives the same forecast without a request.
   */
  readonly expiresAt: Date;
  /** Whose weather it is, to show with it. */
  readonly attribution: WeatherAttribution;
};
