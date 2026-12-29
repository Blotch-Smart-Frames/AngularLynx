import { Component, inject, Injector, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  LYNX_ELEMENTS,
  LynxGeolocation,
  LynxNowPlaying,
  type GeolocationError,
  type GeolocationWatch,
  NowPlayingError,
} from '@blotch/angular-lynx';

/**
 * The area "Area" watches: 200 meters around the Palace of Westminster,
 * where geolocation.yaml puts the simulator too.
 */
const WESTMINSTER = { latitude: 51.5007, longitude: -0.1246, radius: 200 };

/**
 * LynxGeolocation's background watches and areas (issue #1007), which the
 * app has because the harness turns on angular.json's `backgroundLocation`
 * and `permissions.locationAlways` (addLocation in src/scaffold.ts).
 *
 * "Run" starts a watch that goes on in the background, and lists each
 * latitude it hears to two decimals, once each, such as `Run: 51.50 51.52`.
 * background-location.yaml moves the simulator while the app is on the home
 * screen: a latitude it was at only meanwhile shows the watch went on there,
 * since a watch the platform stops or slows hears only where the phone is
 * once the app is back.
 *
 * "Area" watches 200 meters around Westminster with watchRegion(), and lists
 * its events, such as `Area: enter exit`, after asking for the location all
 * the time. region.yaml puts the simulator inside first, then far away.
 *
 * Each shows the error's code instead when it fails: `unavailable` in Lynx
 * Explorer, which has no module. "Stop places" stops both.
 *
 * "Playing", which native/now-playing.yaml checks, asks with LynxNowPlaying to
 * read what's playing, then reads it and its artwork, which the app can because
 * the harness sets angular.json's `permissions.nowPlaying`. It shows what each
 * found, the permission when that isn't `granted`, or the NowPlayingError's
 * code. It has nothing to do with places: the pages with the other data have
 * no room for one more line on Android.
 *
 * A page of its own, opened from the audio page's "Open places": the pages
 * under the counter page fill CI's 320x640 Android emulator screen.
 * "Open fonts" and "Open refresh", beside "Stop places", open fonts.ts and
 * refresh.ts, and "Open widgets", beside "Run", opens widgets.ts. "Open
 * passes" and "Open map", beside "Area", open wallet-passes.ts and map.ts.
 */
@Component({
  selector: 'app-places',
  imports: [LYNX_ELEMENTS, RouterLink],
  template: `
    <view style="display: flex; flex-direction: row; margin-top: 16px;">
      <text flatten="false" (bindtap)="startRun()">Run: {{ run() }}</text>
      <text flatten="false" style="margin-left: 16px;" routerLink="/widgets"
        >Open widgets</text
      >
    </view>
    <view style="display: flex; flex-direction: row; margin-top: 8px;">
      <text flatten="false" (bindtap)="watchArea()">Area: {{ area() }}</text>
      <text
        flatten="false"
        style="margin-left: 16px;"
        routerLink="/wallet-passes"
        >Open passes</text
      >
      <text flatten="false" style="margin-left: 16px;" routerLink="/map"
        >Open map</text
      >
    </view>
    <view style="display: flex; flex-direction: row; margin-top: 8px;">
      <text flatten="false" (bindtap)="stop()">Stop places</text>
      <text flatten="false" style="margin-left: 16px;" routerLink="/fonts"
        >Open fonts</text
      >
      <text flatten="false" style="margin-left: 16px;" routerLink="/refresh"
        >Open refresh</text
      >
    </view>
    <text flatten="false" style="margin-top: 8px;" (bindtap)="readPlaying()"
      >Playing: {{ playing() }}</text
    >
  `,
})
export class PlacesRoute {
  readonly #geolocation = inject(LynxGeolocation);
  // Started from a tap, outside the injection context: the injector ties
  // the watches to the page, so they stop as it goes.
  readonly #injector = inject(Injector);
  readonly run = signal('tap');
  readonly area = signal('tap');
  readonly #nowPlaying = inject(LynxNowPlaying);
  readonly playing = signal('tap');
  readonly #watches: GeolocationWatch[] = [];

  startRun(): void {
    this.run.set('…');
    const latitudes: string[] = [];
    this.#geolocation
      .watchPosition(
        {
          background: {
            title: 'End-to-end run',
            text: 'Following the simulator',
          },
        },
        ({ latitude }) => {
          const at = latitude.toFixed(2);
          if (latitudes.at(-1) === at) return;
          latitudes.push(at);
          this.run.set(latitudes.join(' '));
        },
        { injector: this.#injector },
      )
      .then(
        (watch) => {
          this.#watches.push(watch);
          if (latitudes.length === 0) this.run.set('watching');
        },
        (error: GeolocationError) => this.run.set(error.code),
      );
  }

  async readPlaying(): Promise<void> {
    this.playing.set('…');
    let step = 'asking';
    try {
      const permission = await this.#nowPlaying.requestPermission();
      if (permission !== 'granted') {
        this.playing.set(permission);
        return;
      }
      step = 'current';
      const item = await this.#nowPlaying.current();
      step = 'artwork';
      const artwork = await this.#nowPlaying.artwork(item?.id ?? '1');
      this.playing.set(
        `${permission}, ${item ? `${item.title} in ${item.app.id}` : 'nothing playing'}, ${artwork ? 'artwork' : 'no artwork'}`,
      );
    } catch (error) {
      this.playing.set(
        `${step}: ${error instanceof NowPlayingError ? `${error.code}, ${error.message}` : String(error)}`,
      );
    }
  }

  watchArea(): void {
    this.area.set('…');
    const events: string[] = [];
    this.#geolocation
      .watchRegion(
        WESTMINSTER,
        (event) => {
          events.push(event);
          this.area.set(events.join(' '));
        },
        { injector: this.#injector },
      )
      .then(
        (watch) => {
          this.#watches.push(watch);
          if (events.length === 0) this.area.set('watching');
        },
        (error: GeolocationError) => this.area.set(error.code),
      );
  }

  stop(): void {
    for (const watch of this.#watches.splice(0)) void watch.stop();
    this.run.set('tap');
    this.area.set('tap');
  }
}
