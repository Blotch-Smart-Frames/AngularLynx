import { Directive } from '@angular/core';
import { booleanInput, LynxElementBase } from './base';

/** A place on the globe, in degrees. */
export type LynxMapCoordinate = {
  /** From -90 (the South Pole) to 90. */
  readonly latitude: number;
  /** From -180 to 180, east of Greenwich being positive. */
  readonly longitude: number;
};

/** What a `<map-view>` shows: the place in its middle, and how close. */
export type LynxMapCamera = LynxMapCoordinate & {
  /**
   * How close, from 0 to 22. At 0 the world is 256 points wide, and each step
   * doubles it: about 10 shows a city, and 15 its streets. Each platform's map
   * has limits of its own within that, so one may stop short of what's asked:
   * `bindcameraidle` says where it is.
   */
  readonly zoom: number;
};

/** A pin on a `<map-view>`. */
export type LynxMapMarker = LynxMapCoordinate & {
  /** What `bindmarkertap` names it by. The last marker with an id wins. */
  readonly id: string;
  /**
   * What a screen reader says for the marker. iOS writes it under the pin
   * too; Android shows only the pin.
   */
  readonly title?: string;
};

/** A line on a `<map-view>`, such as a route. */
export type LynxMapLine = {
  /** The places it joins, in order: two or more. */
  readonly coordinates: readonly LynxMapCoordinate[];
  /** A CSS color. @default '#007aff' */
  readonly color?: string;
  /** Its thickness in points (iOS) or dp (Android). @default 4 */
  readonly width?: number;
};

/**
 * A map: Apple's (MapKit) on iOS and Google's on Android, in an app built with
 * angular.json's `map`. Elsewhere (the web preview, Lynx Explorer, an app
 * without the option) it's an empty view.
 *
 * Give it a size; it takes no children. Move it with the `moveCamera` and
 * `fitCoordinates` UI methods, through `invoke()`.
 *
 * Keep the app's own UI off its bottom edge: Apple and Google each write
 * their name there, and both ask that it stay visible.
 */
@Directive({
  selector: 'map-view',
  inputs: [
    'camera',
    'markers',
    'lines',
    { name: 'show-location', transform: booleanInput },
    'color-scheme',
    { name: 'enable-gestures', transform: booleanInput },
  ],
})
export class LynxMapView extends LynxElementBase {
  /**
   * Where the map is. It moves there at once when the value changes, and the
   * person can move it on from there: setting the same place again doesn't
   * bring it back, which `moveCamera` does. As far out as the map goes
   * without it.
   */
  declare camera?: LynxMapCamera;
  /** The pins. One whose place isn't on the globe is left out. */
  declare markers?: readonly LynxMapMarker[];
  /** The lines, each over the ones before it. */
  declare lines?: readonly LynxMapLine[];
  /**
   * Whether a dot shows where the person is. It needs angular.json's
   * `permissions.location`, and shows once the person has allowed it: the map
   * never asks, so call `LynxGeolocation.requestPermission()` first.
   * @default false
   */
  declare 'show-location'?: boolean;
  /** The map's colors. The app's own color scheme without it. */
  declare 'color-scheme'?: 'light' | 'dark';
  /**
   * Whether a finger moves and zooms the map. Off, a swipe that starts on it
   * scrolls the page or goes back, and taps still arrive. @default true
   */
  declare 'enable-gestures'?: boolean;
}
