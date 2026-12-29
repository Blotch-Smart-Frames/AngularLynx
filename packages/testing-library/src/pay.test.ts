/**
 * LynxPay and <pay-button> under the testing library: the setup gives the
 * environment's background thread an AngularLynxPay module, whose payment
 * sheet ends as a spec says, so a spec can drive the app's checkout without
 * Apple Pay or Google Pay.
 */

import { Component, Injector, inject, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxPay,
  type Payment,
  type PayRequest,
} from '@blotch/angular-lynx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  payRequests,
  render,
  screen,
  setPayAvailability,
  setPayOutcome,
  waitForUpdate,
} from './index.js';
import { answerPayButtonOnMainThread, installPayModule } from './pay.js';

@Component({
  selector: 'checkout-screen',
  imports: [LYNX_ELEMENTS],
  template: `
    <pay-button
      class="h-12 w-full"
      type="buy"
      [button-style]="buttonStyle()"
      corner-radius="8"
      (bindtap)="pay()"
    />
    <text>{{ status() }}</text>
  `,
})
class CheckoutScreen {
  readonly #pay = inject(LynxPay);
  readonly buttonStyle = signal<'black' | 'white'>('black');
  readonly status = signal('in the basket');

  async pay() {
    const result = await this.#pay.pay(
      { amount: '24.9', currency: 'GBP' },
      (payment) => `Paid with ${payment.card}`,
    );
    this.status.set(result.status === 'paid' ? result.value : result.status);
  }
}

/**
 * The service outside a component, for checks that need no screen.
 */
const service = () => Injector.create({ providers: [LynxPay] }).get(LynxPay);

const REQUEST: PayRequest = { amount: '5', currency: 'GBP' };

/**
 * Pays, and returns the payment the app was given to charge.
 */
const charged = async (request: PayRequest): Promise<Payment> => {
  const result = await service().pay(request, (payment) => payment);
  if (result.status !== 'paid') expect.fail(result.status);
  return result.value;
};

describe('the fake payment sheet', () => {
  it('is paid from a <pay-button>, as the person approves it', async () => {
    const { componentRef } = await render(CheckoutScreen);
    const button = document.querySelector('pay-button')!;
    expect(button.getAttribute('type')).toBe('buy');
    expect(button.getAttribute('button-style')).toBe('black');
    expect(button.getAttribute('corner-radius')).toBe('8');
    componentRef.instance.buttonStyle.set('white');
    await waitForUpdate();
    expect(button.getAttribute('button-style')).toBe('white');

    // Until a spec says how the person pays, they close the sheet.
    fireEvent.tap(button);
    expect(await screen.findByText('canceled')).toBeInTheDocument();

    setPayOutcome({ card: 'Visa 1234' });
    fireEvent.tap(button);
    expect(await screen.findByText('Paid with Visa 1234')).toBeInTheDocument();
    expect(payRequests()).toEqual([
      {
        amount: '24.90',
        currency: 'GBP',
        items: [],
        email: false,
        shippingAddress: false,
        phone: false,
        billingAddress: false,
        charges: [],
      },
      expect.objectContaining({ charges: ['paid'] }),
    ]);
  });

  it('starts each test with no payments, and a person who has a card', async () => {
    expect(payRequests()).toEqual([]);
    await expect(service().availability()).resolves.toBe('ready');
  });

  it('gives only what the app asked for, with test values for the rest', async () => {
    setPayOutcome({ email: 'ada@example.com' });
    await expect(charged(REQUEST)).resolves.toEqual({
      token: 'test-payment-token',
      wallet: 'applePay',
    });
    await expect(
      charged({
        ...REQUEST,
        email: true,
        shippingAddress: { phone: true },
        billingAddress: true,
      }),
    ).resolves.toEqual({
      token: 'test-payment-token',
      wallet: 'applePay',
      email: 'ada@example.com',
      shippingAddress: {
        name: 'Test Person',
        phone: '+44 1632 960000',
        street: '1 Test Street',
        city: 'London',
        postalCode: 'SW1A 1AA',
        country: 'GB',
      },
      billingAddress: expect.objectContaining({ country: 'GB' }),
    });

    setPayOutcome({
      token: 't',
      wallet: 'googlePay',
      shippingAddress: { country: 'FR' },
      billingAddress: { country: 'DE' },
    });
    await expect(
      charged({
        ...REQUEST,
        email: true,
        shippingAddress: true,
        billingAddress: true,
      }),
    ).resolves.toEqual({
      token: 't',
      wallet: 'googlePay',
      email: 'test@example.com',
      shippingAddress: { country: 'FR' },
      billingAddress: { country: 'DE' },
    });

    setPayOutcome({});
    await expect(
      charged({ ...REQUEST, shippingAddress: true }),
    ).resolves.toMatchObject({
      shippingAddress: expect.not.objectContaining({
        phone: expect.anything(),
      }),
    });
  });

  it('lets the person try again after a charge that failed', async () => {
    setPayOutcome({ token: 'declined' }, { token: 'accepted' });
    const charge = vi.fn(({ token }: Payment) => {
      if (token === 'declined') throw new Error('declined');
      return token;
    });
    await expect(service().pay(REQUEST, charge)).resolves.toEqual({
      status: 'paid',
      value: 'accepted',
    });
    expect(payRequests()).toMatchObject([{ charges: ['failed', 'paid'] }]);
  });

  it('closes after a charge that failed, unless there is more to try', async () => {
    setPayOutcome({});
    await expect(
      service().pay(REQUEST, () => Promise.reject(new Error('declined'))),
    ).rejects.toThrow('declined');
    expect(payRequests()).toMatchObject([{ charges: ['failed'] }]);
  });

  describe('with a charge that never ends', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('closes for the timeout, and offers no second try', async () => {
      vi.useFakeTimers();
      setPayOutcome({}, { token: 'never used' });
      const charge = vi.fn(() => new Promise<never>(() => {}));
      const failed = service()
        .pay(REQUEST, charge)
        .catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(60_000);
      await expect(failed).resolves.toMatchObject({ code: 'timeout' });
      expect(charge).toHaveBeenCalledOnce();
    });
  });

  it('can fail to open', async () => {
    setPayOutcome('failed');
    await expect(service().pay(REQUEST, () => 1)).rejects.toMatchObject({
      code: 'failed',
      message: 'The payment sheet failed.',
    });
  });

  it('can stand for a person with no card yet', async () => {
    setPayAvailability('setupNeeded');
    await expect(service().availability()).resolves.toBe('setupNeeded');
  });

  it('can stand for a phone or an app that takes no payments', async () => {
    setPayAvailability('unsupported');
    await expect(service().availability()).resolves.toBe('unsupported');
    await expect(service().pay(REQUEST, () => 1)).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(payRequests()).toEqual([]);

    await render(CheckoutScreen);
    expect(document.querySelector('pay-button')).toBeNull();
    expect(screen.getByText('in the basket')).toBeInTheDocument();
  });
});

describe('the fake module', () => {
  it('leaves the other modules as they were, on both threads', () => {
    const other = {};
    const background: { NativeModules?: Record<string, unknown> } = {
      NativeModules: { Other: other },
    };
    installPayModule(background);
    expect(background.NativeModules).toEqual({
      Other: other,
      AngularLynxPay: expect.any(Object),
    });

    const main = { lynx: { module: vi.fn((_name: string): unknown => other) } };
    answerPayButtonOnMainThread(main);
    expect(main.lynx.module('Other')).toBe(other);
    const pay = main.lynx.module('AngularLynxPay') as {
      invoke(method: string): unknown;
    };
    expect(pay.invoke('button')).toEqual({ available: true });
    expect(pay.invoke('something else')).toBeUndefined();
  });

  it('needs no other modules, and no lynx', () => {
    const main: { lynx?: { module?: (name: string) => unknown } } = {};
    answerPayButtonOnMainThread(main);
    expect(main).toEqual({});
    main.lynx = {};
    answerPayButtonOnMainThread(main);
    expect(main.lynx.module!('Other')).toBeUndefined();
  });

  it('says which call needs the environment', () => {
    vi.stubGlobal('lynxTestingEnv', undefined);
    try {
      expect(() => setPayOutcome('canceled')).toThrow(
        /^setPayOutcome\(\) needs the testing library's environment/,
      );
      expect(payRequests()).toEqual([]);
      const main: { lynx: { module?: (name: string) => unknown } } = {
        lynx: {},
      };
      answerPayButtonOnMainThread(main);
      const pay = main.lynx.module!('AngularLynxPay') as {
        invoke(method: string): unknown;
      };
      expect(pay.invoke('button')).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
