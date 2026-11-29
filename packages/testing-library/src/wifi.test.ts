/**
 * LynxWifi in rendered specs (issue #923).
 *
 * There's no Wi-Fi in a spec, so the setup file gives the environment a
 * Wi-Fi module whose network setWifiNetwork() sets and whose joins
 * queueWifiJoinResult() answers. The answers go through the background
 * thread, as the shells' do.
 */

import { Component, inject, signal } from '@angular/core';
import { LYNX_ELEMENTS, LynxWifi, WifiError } from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import {
  allowWifiNetworkRead,
  denyWifiNetworkRead,
  fireEvent,
  queueWifiJoinResult,
  render,
  screen,
  setWifiNetwork,
  waitForUpdate,
  wifiJoins,
  wifiLeaves,
} from './index.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

const describeError = (error: unknown): string =>
  error instanceof WifiError
    ? `Error: ${error.code}, ${error.message}`
    : 'Error';

@Component({
  selector: 'frame-setup',
  imports: [LYNX_ELEMENTS],
  template: `
    <view (bindtap)="read()"><text>Read network</text></view>
    <view (bindtap)="connect()"><text>Connect to the frame</text></view>
    <view (bindtap)="disconnect()"><text>Leave the frame</text></view>
    <text>{{ status() }}</text>
  `,
})
class FrameSetup {
  readonly #wifi = inject(LynxWifi);
  readonly status = signal('Idle');

  async read(): Promise<void> {
    try {
      const network = await this.#wifi.currentNetwork();
      this.status.set(network ? `On ${network.ssid}` : 'Off Wi-Fi');
    } catch (error) {
      this.status.set(describeError(error));
    }
  }

  async connect(): Promise<void> {
    try {
      await this.#wifi.join({ ssid: 'Blotch-1234', joinOnce: true });
      this.status.set('Joined');
    } catch (error) {
      this.status.set(describeError(error));
    }
  }

  async disconnect(): Promise<void> {
    await this.#wifi.leave('Blotch-1234');
    this.status.set('Left');
  }
}

describe('LynxWifi under the testing library', () => {
  it('starts off Wi-Fi, then reads the network setWifiNetwork() sets', async () => {
    await render(FrameSetup);
    fireEvent.tap(screen.getByText('Read network'));
    await settle();
    expect(screen.getByText('Off Wi-Fi')).toBeInTheDocument();

    setWifiNetwork({ ssid: 'Home', bssid: 'A4:2B:B0:12:34:56' });
    fireEvent.tap(screen.getByText('Read network'));
    await settle();
    expect(screen.getByText('On Home')).toBeInTheDocument();
    await expect(TestBedWifi().currentNetwork()).resolves.toEqual({
      ssid: 'Home',
      bssid: 'a4:2b:b0:12:34:56',
    });

    setWifiNetwork(null);
    await expect(TestBedWifi().currentNetwork()).resolves.toBeNull();
  });

  it("rejects the read with denied, and Android's message, until it's allowed again", async () => {
    setWifiNetwork({ ssid: 'Home' });
    denyWifiNetworkRead();
    await render(FrameSetup);
    fireEvent.tap(screen.getByText('Read network'));
    await settle();
    expect(
      screen.getByText(
        /^Error: denied, The person didn't give the app their precise location/,
      ),
    ).toBeInTheDocument();

    denyWifiNetworkRead('unavailable');
    const error = await TestBedWifi()
      .currentNetwork()
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(WifiError);
    expect((error as WifiError).code).toBe('unavailable');

    denyWifiNetworkRead('denied', 'No location.');
    await expect(TestBedWifi().currentNetwork()).rejects.toThrow(
      'No location.',
    );

    allowWifiNetworkRead();
    fireEvent.tap(screen.getByText('Read network'));
    await settle();
    expect(screen.getByText('On Home')).toBeInTheDocument();
  });

  it('joins, putting the phone on the network, and leaves, putting it back', async () => {
    setWifiNetwork({ ssid: 'Home' });
    await render(FrameSetup);
    fireEvent.tap(screen.getByText('Connect to the frame'));
    await settle();
    expect(screen.getByText('Joined')).toBeInTheDocument();
    expect(wifiJoins()).toEqual([{ ssid: 'Blotch-1234', joinOnce: true }]);
    await expect(TestBedWifi().currentNetwork()).resolves.toEqual({
      ssid: 'Blotch-1234',
    });

    fireEvent.tap(screen.getByText('Leave the frame'));
    await settle();
    expect(screen.getByText('Left')).toBeInTheDocument();
    expect(wifiLeaves()).toEqual(['Blotch-1234']);
    await expect(TestBedWifi().currentNetwork()).resolves.toEqual({
      ssid: 'Home',
    });

    // A network the app didn't join stays as it is.
    await TestBedWifi().leave('Elsewhere');
    await expect(TestBedWifi().currentNetwork()).resolves.toEqual({
      ssid: 'Home',
    });
  });

  it('keeps the network from before the first join when the app joins twice, and leaves the phone where it is after leaving a network it moved on from', async () => {
    const wifi = TestBedWifi();
    await wifi.join({ ssid: 'Blotch-1234', password: 'correct horse' });
    await wifi.join({ ssid: 'Blotch-1234' });
    expect(wifiJoins()).toEqual([
      { ssid: 'Blotch-1234', password: 'correct horse', joinOnce: false },
      { ssid: 'Blotch-1234', joinOnce: false },
    ]);
    await wifi.leave('Blotch-1234');
    await expect(wifi.currentNetwork()).resolves.toBeNull();

    setWifiNetwork({ ssid: 'Home' });
    await wifi.join({ ssid: 'Cafe' });
    setWifiNetwork({ ssid: 'Office' });
    await wifi.leave('Cafe');
    await expect(wifi.currentNetwork()).resolves.toEqual({ ssid: 'Office' });
  });

  it('answers the next joins with what queueWifiJoinResult() queued, in turn', async () => {
    queueWifiJoinResult('notFound');
    queueWifiJoinResult('canceled', 'Said no.');
    queueWifiJoinResult('joined');
    await render(FrameSetup);

    fireEvent.tap(screen.getByText('Connect to the frame'));
    await settle();
    expect(
      screen.getByText(
        "Error: notFound, The phone couldn't join the Wi-Fi network.",
      ),
    ).toBeInTheDocument();
    await expect(TestBedWifi().currentNetwork()).resolves.toBeNull();

    fireEvent.tap(screen.getByText('Connect to the frame'));
    await settle();
    expect(screen.getByText('Error: canceled, Said no.')).toBeInTheDocument();

    fireEvent.tap(screen.getByText('Connect to the frame'));
    await settle();
    expect(screen.getByText('Joined')).toBeInTheDocument();
    expect(wifiJoins()).toHaveLength(3);
  });

  it('starts each test off Wi-Fi, with nothing joined or queued', async () => {
    expect(wifiJoins()).toEqual([]);
    expect(wifiLeaves()).toEqual([]);
    await TestBedWifi().join({ ssid: 'Blotch-1234' });
    await expect(TestBedWifi().currentNetwork()).resolves.toEqual({
      ssid: 'Blotch-1234',
    });
  });

  it('says what it needs outside the environment', () => {
    const env = (globalThis as any).lynxTestingEnv;
    (globalThis as any).lynxTestingEnv = undefined;
    try {
      expect(() => setWifiNetwork(null)).toThrow(
        "setWifiNetwork() needs the testing library's environment",
      );
    } finally {
      (globalThis as any).lynxTestingEnv = env;
    }
  });
});

/**
 * The app's LynxWifi, outside a component.
 */
const TestBedWifi = (): LynxWifi => new LynxWifi();
