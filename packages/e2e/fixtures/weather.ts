import { Component, inject, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxNativeModule,
  LynxWeather,
  LynxWeatherAttribution,
  WeatherError,
} from '@blotch/angular-lynx';

/**
 * LynxWeather, which native/weather.yaml checks, and which the app can ask
 * because the harness sets angular.json's `weather` and gives
 * provideWeatherToken() a made-up token (addWeather in src/scaffold.ts).
 *
 * "Weather" asks for the forecast where the phone's time zone is, and shows
 * how much of one it got or the WeatherError's code. No forecast can come:
 * the token isn't one, and the iOS app isn't signed by a team that may have
 * the weather. "Weather module" shows whether the shell has the native module,
 * which the iOS app asks and the Android app is without: with the token the
 * iOS app would ask Apple's web API too, and so answer without the module.
 *
 * Below them is `<lynx-weather-attribution>`, for a forecast of its own.
 *
 * It covers the screen, like refresh.ts, whose "Open weather" opens it.
 */
@Component({
  selector: 'app-weather',
  imports: [LYNX_ELEMENTS, LynxWeatherAttribution],
  template: `
    <view
      style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 999; display: flex; flex-direction: column; background-color: white; padding-top: calc(env(safe-area-inset-top) + 16px); padding-left: 16px; padding-right: 16px;"
    >
      <text flatten="false">Weather module: {{ module() }}</text>
      <text flatten="false" style="margin-top: 16px;" (bindtap)="read()"
        >Weather: {{ weather() }}</text
      >
      <lynx-weather-attribution [forecast]="sample" />
    </view>
  `,
})
export class WeatherRoute {
  readonly #weather = inject(LynxWeather);
  readonly module = signal('…');
  readonly weather = signal('tap');
  readonly sample = {
    attribution: {
      serviceName: 'Apple Weather',
      legalUrl:
        'https://developer.apple.com/weatherkit/data-source-attribution/',
      logoLight:
        'https://weatherkit.apple.com/assets/branding/combined-mark-light@3x.png',
      logoDark:
        'https://weatherkit.apple.com/assets/branding/combined-mark-dark@3x.png',
    },
  };

  constructor() {
    const module = inject(LynxNativeModule).getNativeModule(
      'AngularLynxWeather',
    ) as
      | {
          forecast(
            request: object,
            done: (answer: object) => void,
          ): Promise<unknown>;
        }
      | undefined;
    // Without a place, which the module says at once that it needs.
    module
      ?.forecast({}, () => this.module.set('there'))
      .catch(() => this.module.set('missing'));
  }

  async read(): Promise<void> {
    this.weather.set('…');
    try {
      const { hours, days } = await this.#weather.forecast(
        { latitude: 51.5, longitude: -0.12, timeZone: 'phone' },
        { hours: 3, days: 1 },
      );
      this.weather.set(`forecast, ${hours.length} hours, ${days.length} days`);
    } catch (error) {
      this.weather.set(
        error instanceof WeatherError
          ? `${error.code}, ${error.message}`
          : String(error),
      );
    }
  }
}
