/**
 * An AngularLynx app is zoneless, as Angular is by default without Zone.js,
 * and Angular then provides NgZone as a no-op zone rather than leaving it out.
 * Libraries written for Zone.js inject NgZone to call run() and
 * runOutsideAngular(), so the docs promise that both work on Lynx as in a
 * zoneless web app: they call the function. These tests keep that promise.
 */

import { Component, inject, NgZone, signal, ɵNoopNgZone } from '@angular/core';
import { describe, expect, it } from 'vitest';
import { render, waitForUpdate } from './index.js';

@Component({
  selector: 'test-zone-user',
  template: `<text>{{ label() }}</text>`,
})
class ZoneUser {
  readonly zone = inject(NgZone);
  readonly label = signal('idle');
}

describe('NgZone', () => {
  it("injects as Angular's no-op zone, as in a zoneless web app", async () => {
    const { componentRef } = await render(ZoneUser);

    expect(componentRef.instance.zone).toBeInstanceOf(ɵNoopNgZone);
    expect(NgZone.isInAngularZone()).toBe(false);
  });

  it('runs the function given to run() and runOutsideAngular(), and returns its result', async () => {
    const { componentRef } = await render(ZoneUser);
    const { zone } = componentRef.instance;

    expect(zone.run(() => 'inside')).toBe('inside');
    expect(zone.runOutsideAngular(() => 'outside')).toBe('outside');
  });

  it('updates the screen when run() sets a signal, as a library written for Zone.js does', async () => {
    const { container, componentRef } = await render(ZoneUser);

    componentRef.instance.zone.run(() =>
      componentRef.instance.label.set('ran'),
    );
    await waitForUpdate();

    expect(container.querySelector('text')!.textContent).toBe('ran');
  });
});
