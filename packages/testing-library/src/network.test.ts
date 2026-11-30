/**
 * LynxNetwork under the testing library: setOnline() changes the host's
 * global props as the shells do when the phone loses its connection and gets
 * it back, so a spec can check what the app shows offline.
 */

import { Component, effect, inject, signal, untracked } from '@angular/core';
import { LYNX_ELEMENTS, LynxNetwork } from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import { render, screen, setOnline, waitForUpdate } from './index.js';

@Component({
  selector: 'app-orders',
  imports: [LYNX_ELEMENTS],
  template: `
    @if (network.online()) {
      <text>Orders</text>
    } @else {
      <text>An internet connection is required</text>
    }
    <text>Reloads: {{ reloads() }}</text>
  `,
})
class Orders {
  readonly network = inject(LynxNetwork);
  readonly reloads = signal(0);

  constructor() {
    // What an app does once it's back online: load again.
    let wasOffline = false;
    effect(() => {
      const online = this.network.online();
      if (online && wasOffline)
        untracked(() => this.reloads.update((n) => n + 1));
      wasOffline = !online;
    });
  }
}

describe('setOnline()', () => {
  it('takes the phone offline and brings it back', async () => {
    await render(Orders);
    expect(screen.getByText('Orders')).toBeTruthy();

    setOnline(false);
    await waitForUpdate();
    expect(screen.getByText('An internet connection is required')).toBeTruthy();

    setOnline(true);
    await waitForUpdate();
    expect(screen.getByText('Orders')).toBeTruthy();
    expect(screen.getByText('Reloads: 1')).toBeTruthy();
  });

  describe('between tests', () => {
    // These two run in order: the first ends offline, so the second sees
    // whether that reaches the next test.
    it('ends a test offline', async () => {
      await render(Orders);

      setOnline(false);
      await waitForUpdate();
      expect(
        screen.getByText('An internet connection is required'),
      ).toBeTruthy();
    });

    it('starts the next one online', async () => {
      await render(Orders);

      expect(screen.getByText('Orders')).toBeTruthy();
    });
  });

  it('keeps the global props the host sent before', async () => {
    await render(Orders, { initialURL: 'myapp://orders/42' });

    setOnline(false);

    const env = (globalThis as any).lynxTestingEnv;
    for (const thread of [env.mainThread, env.backgroundThread]) {
      expect(thread.globalThis.lynx.__globalProps).toMatchObject({
        initialURL: 'myapp://orders/42',
        online: false,
      });
    }
  });

  it("throws outside the testing library's environment", () => {
    const env = (globalThis as any).lynxTestingEnv;
    (globalThis as any).lynxTestingEnv = undefined;
    try {
      expect(() => setOnline(false)).toThrow(/setOnline\(\).*environment/);
    } finally {
      (globalThis as any).lynxTestingEnv = env;
    }
  });
});
