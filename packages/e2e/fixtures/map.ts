import { Component, type ElementRef, signal, viewChild } from '@angular/core';
import {
  LYNX_ELEMENTS,
  type LynxEvent,
  type LynxMapCamera,
  type LynxMapLine,
  type LynxMapMarker,
  type MapCameraIdleDetail,
} from '@blotch/angular-lynx';

const LONDON = { latitude: 51.53, longitude: -0.12 };
const PARIS = { latitude: 48.87, longitude: 2.33 };

/**
 * `<map-view>`, which the app has because the harness turns on angular.json's
 * `map` (addMap in src/scaffold.ts): Apple's map on iOS and Google's on
 * Android, with a marker titled "Cafe" in London, where it opens, and a line
 * from there to Paris.
 *
 * "Camera" shows where the map came to rest, such as `Camera: 51.5 -0.1 at
 * 12`, or `unavailable` on an Android phone that can't draw it. It stays at
 * `none` where there's no map, as in Lynx Explorer. "Tapped" shows the marker
 * a tap was on, or `place` for one on the map itself. "Move map" goes to
 * Paris and "Fit map" shows both cities.
 *
 * `show-location` is on, and nothing on the page asks for the location, so a
 * prompt over the page would be the map's own, which it must never show.
 *
 * It covers the screen, like fonts.ts, and is opened from the places page's
 * "Open map".
 */
@Component({
  selector: 'app-map',
  imports: [LYNX_ELEMENTS],
  template: `
    <view
      style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 999; display: flex; flex-direction: column; background-color: white; padding-top: calc(env(safe-area-inset-top) + 16px); padding-left: 16px; padding-right: 16px;"
    >
      <map-view
        #map
        style="width: 100%; height: 240px;"
        [camera]="start"
        [markers]="markers"
        [lines]="lines"
        show-location
        (bindcameraidle)="settled($event)"
        (bindmarkertap)="tapped.set($event.detail.id)"
        (bindmaptap)="tapped.set('place')"
        (binderror)="camera.set($event.detail.code)"
      />
      <text flatten="false" style="margin-top: 16px;"
        >Camera: {{ camera() }}</text
      >
      <text flatten="false" style="margin-top: 8px;"
        >Tapped: {{ tapped() }}</text
      >
      <text flatten="false" style="margin-top: 8px;" (bindtap)="move()"
        >Move map</text
      >
      <text flatten="false" style="margin-top: 8px;" (bindtap)="fit()"
        >Fit map</text
      >
    </view>
  `,
})
export class MapRoute {
  readonly map = viewChild.required<ElementRef>('map');
  readonly start: LynxMapCamera = { ...LONDON, zoom: 12 };
  readonly markers: readonly LynxMapMarker[] = [
    { id: 'first', title: 'Cafe', ...LONDON },
  ];
  readonly lines: readonly LynxMapLine[] = [
    { coordinates: [LONDON, PARIS], color: '#d6336c', width: 6 },
  ];
  readonly camera = signal('none');
  readonly tapped = signal('nothing');

  settled({ detail }: LynxEvent<MapCameraIdleDetail>): void {
    const { latitude, longitude, zoom } = detail;
    this.camera.set(
      `${latitude.toFixed(1)} ${longitude.toFixed(1)} at ${Math.round(zoom)}`,
    );
  }

  move(): void {
    this.map().nativeElement.invoke('moveCamera', { ...PARIS, zoom: 10 });
  }

  fit(): void {
    this.map().nativeElement.invoke('fitCoordinates', {
      coordinates: [LONDON, PARIS],
      padding: 24,
      smooth: true,
    });
  }
}
