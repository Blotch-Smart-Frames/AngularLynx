/**
 * LynxWalletPasses and <add-to-wallet-button> under the testing library: the
 * setup gives the environment's background thread an AngularLynxWalletPasses
 * module, whose sheet ends as a spec says, so a spec can drive the app's
 * ticket screen without Apple Wallet or Google Wallet.
 */

import { Component, Injector, inject, resource, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxWalletPasses,
  type WalletPassSources,
} from '@blotch/angular-lynx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  offeredWalletPasses,
  render,
  screen,
  setWallet,
  setWalletPassOutcome,
} from './index.js';
import {
  answerAddToWalletButtonOnMainThread,
  installWalletPassesModule,
} from './wallet-passes.js';

const SOURCES: WalletPassSources = {
  ios: () => new Blob([new Uint8Array([80, 75, 3, 255])]),
  android: () => 'header.payload.signature',
};

@Component({
  selector: 'ticket-screen',
  imports: [LYNX_ELEMENTS],
  template: `
    @if (canAdd.value()) {
      <add-to-wallet-button
        class="h-12 w-full"
        button-style="black-outline"
        (bindtap)="add()"
      />
    }
    <text>{{ status() }}</text>
  `,
})
class TicketScreen {
  readonly #wallet = inject(LynxWalletPasses);
  readonly canAdd = resource({ loader: () => this.#wallet.canAdd() });
  readonly status = signal('your ticket');

  async add() {
    this.status.set(
      await this.#wallet
        .add(SOURCES)
        .catch((error: { code: string }) => error.code),
    );
  }
}

/**
 * The service outside a component, for checks that need no screen.
 */
const service = () =>
  Injector.create({ providers: [LynxWalletPasses] }).get(LynxWalletPasses);

/**
 * The platform's button once canAdd() has answered.
 */
const button = () =>
  vi.waitFor(() => {
    const found = document.querySelector('add-to-wallet-button');
    expect(found).not.toBeNull();
    return found!;
  });

describe('the fake wallet', () => {
  it("takes a pass from the platform's button, as the person decides", async () => {
    await render(TicketScreen);
    expect((await button()).getAttribute('button-style')).toBe('black-outline');

    // Until a spec says otherwise, the person closes the sheet.
    fireEvent.tap(await button());
    expect(await screen.findByText('canceled')).toBeInTheDocument();

    setWalletPassOutcome('added');
    fireEvent.tap(await button());
    expect(await screen.findByText('added')).toBeInTheDocument();
    const offer = {
      wallet: 'ios',
      files: [new Uint8Array([80, 75, 3, 255])],
    };
    expect(offeredWalletPasses()).toEqual([offer, offer]);
  });

  it('starts each test with an iPhone and nothing offered', async () => {
    expect(offeredWalletPasses()).toEqual([]);
    await expect(service().canAdd()).resolves.toBe(true);
    await service().add(SOURCES);
    expect(offeredWalletPasses()).toMatchObject([{ wallet: 'ios' }]);
  });

  it("gives Android's wallet the token, and never calls the app's ios source", async () => {
    setWallet('android');
    setWalletPassOutcome('added');
    const ios = vi.fn(SOURCES.ios);
    await expect(service().add({ ...SOURCES, ios })).resolves.toBe('added');
    expect(ios).not.toHaveBeenCalled();
    expect(offeredWalletPasses()).toEqual([
      { wallet: 'android', token: 'header.payload.signature' },
    ]);
  });

  it('stands for a phone that can add no passes', async () => {
    setWallet('none');
    await expect(service().canAdd()).resolves.toBe(false);
    await expect(service().add(SOURCES)).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(offeredWalletPasses()).toEqual([]);
  });

  it.each(['invalid', 'failed'] as const)(
    'rejects with %s when told to',
    async (outcome) => {
      setWalletPassOutcome(outcome);
      await expect(service().add(SOURCES)).rejects.toMatchObject({
        code: outcome,
        message: expect.stringContaining(outcome),
      });
    },
  );
});

describe('without the environment', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says so, and lists nothing', () => {
    vi.stubGlobal('lynxTestingEnv', undefined);
    expect(() => setWallet('android')).toThrow(
      "setWallet() needs the testing library's environment",
    );
    expect(() => setWalletPassOutcome('added')).toThrow(
      "setWalletPassOutcome() needs the testing library's environment",
    );
    expect(offeredWalletPasses()).toEqual([]);
  });
});

describe('installWalletPassesModule', () => {
  it('keeps the modules a thread already has', () => {
    const other = {};
    const threadGlobals: { NativeModules?: Record<string, unknown> } = {
      NativeModules: { Other: other },
    };
    installWalletPassesModule(threadGlobals);
    expect(threadGlobals.NativeModules).toMatchObject({
      Other: other,
      AngularLynxWalletPasses: expect.anything(),
    });
  });
});

describe('answerAddToWalletButtonOnMainThread', () => {
  it("answers only for the wallet's module, and leaves a thread without lynx alone", () => {
    const other = {};
    const lynx: { module?: (name: string) => any } = { module: () => other };
    answerAddToWalletButtonOnMainThread({ lynx });
    expect(lynx.module!('Other')).toBe(other);
    const wallet = lynx.module!('AngularLynxWalletPasses');
    expect(wallet.invoke('button')).toEqual({ available: true });
    expect(wallet.invoke('add')).toBeUndefined();

    const bare: { module?: (name: string) => any } = {};
    answerAddToWalletButtonOnMainThread({ lynx: bare });
    expect(bare.module!('Other')).toBeUndefined();
    expect(() => answerAddToWalletButtonOnMainThread({})).not.toThrow();
  });
});
