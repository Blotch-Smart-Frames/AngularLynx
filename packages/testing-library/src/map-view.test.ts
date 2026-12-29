/**
 * `<map-view>` under the testing library, on the real renderer: a map
 * element, as in an app built with angular.json's `map`, that holds the
 * attributes the shells read and sends the events a spec fires.
 */

import { Component, computed, signal } from '@angular/core';
import {
  type BaseLynxElement,
  LYNX_ELEMENTS,
  type LynxEvent,
  type LynxMapMarker,
  type MapMarkerTapDetail,
} from '@blotch/angular-lynx';
import { describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  tapMapMarker,
  waitForUpdate,
} from './index.js';
import { answerMapOnMainThread } from './map-view.js';

@Component({
  selector: 'shops-screen',
  imports: [LYNX_ELEMENTS],
  template: `
    <map-view
      #map
      [camera]="camera()"
      [markers]="markers()"
      show-location
      enable-gestures="false"
      (bindmarkertap)="open($event)"
      (bindmaptap)="picked.set('nothing')"
    />
    <text>picked: {{ picked() }}</text>
    <text (bindtap)="fitAll(map)">Show every shop</text>
  `,
})
class ShopsScreen {
  readonly shops = signal(['bakery', 'florist']);
  readonly camera = signal({ latitude: 51.5, longitude: -0.12, zoom: 12 });
  readonly markers = computed(() =>
    this.shops().map((id, index): LynxMapMarker => ({
      id,
      latitude: 51.5,
      longitude: index,
      title: id,
    })),
  );
  readonly picked = signal('nothing');

  open(event: LynxEvent<MapMarkerTapDetail>) {
    this.picked.set(event.detail.id);
  }

  fitAll(map: BaseLynxElement) {
    map.invoke('fitCoordinates', { coordinates: this.markers(), padding: 24 });
  }
}

const mapOf = () => document.querySelector('map-view')!;

describe('<map-view>', () => {
  it('is a map element with the attributes the shells read', async () => {
    const { componentRef } = await render(ShopsScreen);
    const attribute = (name: string) =>
      JSON.parse(mapOf().getAttribute(name)!) as unknown;
    expect(attribute('camera')).toEqual({
      latitude: 51.5,
      longitude: -0.12,
      zoom: 12,
    });
    expect(attribute('show-location')).toBe(true);
    expect(attribute('enable-gestures')).toBe(false);
    expect(attribute('markers')).toHaveLength(2);

    componentRef.instance.shops.set(['florist']);
    await waitForUpdate();
    expect(attribute('markers')).toEqual([
      { id: 'florist', latitude: 51.5, longitude: 0, title: 'florist' },
    ]);
  });

  it('takes its methods through invoke()', async () => {
    const { componentRef } = await render(ShopsScreen);
    const invoke = vi.spyOn(globalThis as never, '__InvokeUIMethod');
    fireEvent.tap(screen.getByText('Show every shop'));
    await waitForUpdate();
    expect(invoke).toHaveBeenCalledWith(
      mapOf(),
      'fitCoordinates',
      { coordinates: componentRef.instance.markers(), padding: 24 },
      expect.any(Function),
    );
  });

  it('hears the events a spec fires', async () => {
    await render(ShopsScreen);
    tapMapMarker(mapOf(), 'bakery');
    await waitForUpdate();
    expect(screen.getByText('picked: bakery')).toBeInTheDocument();
    fireEvent(
      mapOf(),
      new CustomEvent('bindEvent:maptap', {
        detail: { latitude: 51.5, longitude: 0 },
      }),
    );
    await waitForUpdate();
    expect(screen.getByText('picked: nothing')).toBeInTheDocument();
  });
});

describe('tapMapMarker', () => {
  it("fails for a marker the map doesn't have, naming those it does", async () => {
    const { componentRef } = await render(ShopsScreen);
    expect(() => tapMapMarker(mapOf(), 'baker')).toThrow(
      "tapMapMarker() found no marker 'baker' on the map. It has: bakery, florist.",
    );
    componentRef.instance.shops.set([]);
    await waitForUpdate();
    expect(() => tapMapMarker(mapOf(), 'bakery')).toThrow('It has none.');
    // Nor on something with no markers at all.
    expect(() => tapMapMarker(document.createElement('view'), 'a')).toThrow(
      'It has none.',
    );
  });
});

describe('answerMapOnMainThread', () => {
  it('leaves a thread without lynx alone', () => {
    const globals = {};
    answerMapOnMainThread(globals);
    expect(globals).toEqual({});
  });

  it('answers only for the element, and leaves the other modules to what was there', () => {
    type Module = { invoke: (method: string) => unknown };
    const webgl = { invoke: () => 'gl' };
    const install = (module?: (name: string) => unknown) => {
      const lynx = { module };
      answerMapOnMainThread({ lynx });
      return (name: string) => lynx.module!(name) as Module | undefined;
    };
    const module = install((name) =>
      name === 'AngularLynxWebGL' ? webgl : undefined,
    );
    expect(module('AngularLynxWebGL')).toBe(webgl);
    expect(module('AngularLynxMap')!.invoke('element')).toEqual({
      available: true,
    });
    expect(module('AngularLynxMap')!.invoke('other')).toBeUndefined();
    expect(install()('AngularLynxWebGL')).toBeUndefined();
  });
});
