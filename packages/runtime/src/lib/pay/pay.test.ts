import '@angular/compiler';
import { Injector } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHARGE_TIMEOUT_MS,
  LynxPay,
  type Payment,
  PayError,
  type PayRequest,
} from './pay';

type Done = (result: unknown) => void;

const createPay = () => Injector.create({ providers: [LynxPay] }).get(LynxPay);

const TOKEN = 'an-encrypted-token';
const APPROVED = { payment: { token: TOKEN, wallet: 'applePay' } };
const CLOSED = { closed: true };
const REQUEST: PayRequest = { amount: '24.99', currency: 'GBP' };

/**
 * Stands in for the shells' AngularLynxPay module, as the background thread
 * sees it. Each method answers with what it's given; `complete` with each of
 * its answers in turn.
 */
const stubModule = ({
  availability,
  pay,
  complete = [CLOSED],
}: {
  availability?: unknown;
  pay?: unknown;
  complete?: readonly unknown[];
}) => {
  const answers = [...complete];
  const module = {
    availability: vi.fn((done: Done) => done(availability)),
    pay: vi.fn((_order: unknown, done: Done) => done(pay)),
    complete: vi.fn((_outcome: unknown, done: Done) => done(answers.shift())),
  };
  vi.stubGlobal('NativeModules', { AngularLynxPay: module });
  return module;
};

const rejection = async (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => expect.fail('it resolved'),
    (reason: unknown) => reason,
  );

const never = () => expect.fail('it charged the card');

describe('LynxPay', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('availability', () => {
    it.each(['ready', 'setupNeeded', 'unsupported'] as const)(
      'says %s as the shell does',
      async (availability) => {
        stubModule({ availability: { availability } });
        await expect(createPay().availability()).resolves.toBe(availability);
      },
    );

    it.each([undefined, {}, { availability: 'new' }, { error: 'failed' }])(
      'says unsupported for %j',
      async (availability) => {
        stubModule({ availability });
        await expect(createPay().availability()).resolves.toBe('unsupported');
      },
    );

    it('says unsupported where the host has no module', async () => {
      vi.stubGlobal('NativeModules', {});
      await expect(createPay().availability()).resolves.toBe('unsupported');
    });

    // Lynx for Web runs in a page, with no shell behind it.
    it('says unsupported in the web preview', async () => {
      const module = stubModule({ availability: { availability: 'ready' } });
      vi.stubGlobal('SystemInfo', { platform: 'web' });
      await expect(createPay().availability()).resolves.toBe('unsupported');
      expect(module.availability).not.toHaveBeenCalled();
    });
  });

  describe('what it asks for', () => {
    it('asks for the amount alone unless the app wants more', async () => {
      const module = stubModule({ pay: CLOSED });
      await createPay().pay({ amount: '5', currency: 'GBP' }, never);
      expect(module.pay).toHaveBeenCalledWith(
        {
          amount: '5.00',
          currency: 'GBP',
          items: [],
          email: false,
          shippingAddress: false,
          phone: false,
          billingAddress: false,
        },
        expect.any(Function),
      );
    });

    // Apple takes a total of zero, and Google's format has room for one.
    it('asks for a total of zero, such as one a discount covers', async () => {
      const module = stubModule({ pay: CLOSED });
      await createPay().pay(
        {
          amount: '0',
          currency: 'GBP',
          items: [
            { label: 'Tea', amount: '5' },
            { label: 'Gift card', amount: '-5' },
          ],
        },
        never,
      );
      expect(module.pay).toHaveBeenCalledWith(
        expect.objectContaining({ amount: '0.00' }),
        expect.any(Function),
      );
    });

    it('asks for the items, and the contact details the app wants', async () => {
      const module = stubModule({ pay: CLOSED });
      await createPay().pay(
        {
          amount: '20',
          currency: 'JPY',
          items: [
            { label: 'Tea', amount: '25' },
            { label: 'Discount', amount: '-5' },
          ],
          email: true,
          shippingAddress: { phone: true },
          billingAddress: true,
        },
        never,
      );
      expect(module.pay).toHaveBeenCalledWith(
        {
          amount: '20',
          currency: 'JPY',
          items: [
            { label: 'Tea', amount: '25' },
            { label: 'Discount', amount: '-5' },
          ],
          email: true,
          shippingAddress: true,
          phone: true,
          billingAddress: true,
        },
        expect.any(Function),
      );
    });

    it.each([
      [true, { shippingAddress: true, phone: false }],
      [{}, { shippingAddress: true, phone: false }],
      [false, { shippingAddress: false, phone: false }],
    ])('takes shippingAddress: %j', async (shippingAddress, expected) => {
      const module = stubModule({ pay: CLOSED });
      await createPay().pay({ ...REQUEST, shippingAddress }, never);
      expect(module.pay).toHaveBeenCalledWith(
        expect.objectContaining(expected),
        expect.any(Function),
      );
    });

    it.each<[string, unknown, RegExp]>([
      ['a number', { ...REQUEST, amount: 24.99 }, /^amount 24.99 is not/],
      ['no currency', { amount: '5' }, /^currency undefined is not/],
      ['a lowercase currency', { ...REQUEST, currency: 'gbp' }, /"gbp"/],
      ['a total below zero', { ...REQUEST, amount: '-1' }, /below zero/],
      [
        'items that miss the total',
        { ...REQUEST, items: [{ label: 'Tea', amount: '20' }] },
        /^The items add up to 20\.00 GBP, not the amount, 24\.99\./,
      ],
      [
        'an item with no label',
        { ...REQUEST, items: [{ label: ' ', amount: '24.99' }] },
        /^items\[0\] needs a label/,
      ],
      [
        'an item whose label is missing',
        { ...REQUEST, items: [{ amount: '24.99' }] },
        /^items\[0\] needs a label/,
      ],
      [
        "an item's number",
        { ...REQUEST, items: [{ label: 'Tea', amount: 24.99 }] },
        /^items\[0\]\.amount 24\.99 is not/,
      ],
    ])('refuses %s, and shows no sheet', async (_, request, message) => {
      const module = stubModule({ pay: APPROVED });
      const error = await rejection(
        createPay().pay(request as PayRequest, never),
      );
      expect(error).toBeInstanceOf(TypeError);
      expect((error as Error).message).toMatch(message);
      expect(module.pay).not.toHaveBeenCalled();
    });
  });

  describe('a payment the person approves', () => {
    it('is charged, shown as paid, and resolves with what the charge returned', async () => {
      const module = stubModule({ pay: APPROVED });
      const charge = vi.fn(async (_payment: Payment) => 'receipt 1');

      await expect(createPay().pay(REQUEST, charge)).resolves.toEqual({
        status: 'paid',
        value: 'receipt 1',
      });
      expect(charge).toHaveBeenCalledExactlyOnceWith({
        token: TOKEN,
        wallet: 'applePay',
      });
      expect(module.complete).toHaveBeenCalledExactlyOnceWith(
        { success: true, close: false },
        expect.any(Function),
      );
    });

    it('takes a charge that answers at once', async () => {
      stubModule({ pay: APPROVED });
      await expect(createPay().pay(REQUEST, () => 7)).resolves.toEqual({
        status: 'paid',
        value: 7,
      });
    });

    it('has the card and the contact details the person gave', async () => {
      const address = {
        name: 'Ada Lovelace',
        phone: '+44 1632 960000',
        street: 'Flat 1\n12 High Street',
        city: 'London',
        region: 'Greater London',
        postalCode: 'SW1A 1AA',
        country: 'GB',
      };
      const payment = {
        token: TOKEN,
        wallet: 'googlePay',
        card: 'Visa •••• 1234',
        network: 'visa',
        email: 'ada@example.com',
        shippingAddress: address,
        billingAddress: { country: 'GB' },
      };
      stubModule({ pay: { payment: { ...payment, newer: 'part', card: 1 } } });
      const charge = vi.fn();

      await createPay().pay(REQUEST, charge);
      const { card: _, ...rest } = payment;
      expect(charge).toHaveBeenCalledWith(rest);

      stubModule({ pay: { payment } });
      await createPay().pay(REQUEST, charge);
      expect(charge).toHaveBeenLastCalledWith(payment);
    });

    // iOS's sheet shows the result for a moment: the app's next screen waits.
    it('resolves once the sheet has closed', async () => {
      const module = stubModule({ pay: APPROVED });
      let close: Done | undefined;
      module.complete.mockImplementation((_outcome, done) => {
        close = done;
      });
      const settled = vi.fn();
      const paying = createPay()
        .pay(REQUEST, () => 'ok')
        .then(settled);

      await vi.waitFor(() => expect(close).toBeDefined());
      expect(settled).not.toHaveBeenCalled();
      close!(CLOSED);
      await paying;
      expect(settled).toHaveBeenCalledWith({ status: 'paid', value: 'ok' });
    });

    // The charge has been made, whatever the sheet shows.
    it.each([[{ error: 'failed', message: 'No sheet.' }], [undefined]])(
      'is paid though the sheet answers %j',
      async (answer) => {
        stubModule({ pay: APPROVED, complete: [answer] });
        await expect(
          createPay().pay(REQUEST, () => 'ok'),
        ).resolves.toMatchObject({ status: 'paid' });
      },
    );

    it('never reaches the console, or an error', async () => {
      const said = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
        (method) => vi.spyOn(console, method).mockImplementation(() => {}),
      );
      stubModule({ pay: APPROVED });
      await createPay().pay(REQUEST, () => 'ok');
      stubModule({
        pay: { payment: { wallet: 'applePay', card: TOKEN, data: TOKEN } },
      });
      const error = await rejection(createPay().pay(REQUEST, never));

      expect(error).toMatchObject({ name: 'PayError', code: 'failed' });
      expect(String((error as Error).stack)).not.toContain(TOKEN);
      for (const spy of said) {
        expect(JSON.stringify(spy.mock.calls)).not.toContain(TOKEN);
      }
    });
  });

  it('resolves with canceled when the person closes the sheet', async () => {
    const module = stubModule({ pay: CLOSED });
    await expect(createPay().pay(REQUEST, never)).resolves.toEqual({
      status: 'canceled',
    });
    expect(module.complete).not.toHaveBeenCalled();
  });

  describe('a charge that fails', () => {
    const declined = new Error('The bank said no.');

    it('shows as failed, and rejects with its error once the sheet closes', async () => {
      const module = stubModule({ pay: APPROVED });
      await expect(
        rejection(createPay().pay(REQUEST, () => Promise.reject(declined))),
      ).resolves.toBe(declined);
      expect(module.complete).toHaveBeenCalledExactlyOnceWith(
        { success: false, close: false },
        expect.any(Function),
      );
    });

    it('rejects with an error thrown before the charge began', async () => {
      stubModule({ pay: APPROVED });
      await expect(
        rejection(
          createPay().pay(REQUEST, () => {
            throw declined;
          }),
        ),
      ).resolves.toBe(declined);
    });

    // iOS's sheet stays open after a failure, for another card.
    it('is tried again with the payment the person approves next', async () => {
      const module = stubModule({
        pay: APPROVED,
        complete: [
          { payment: { token: 'second', wallet: 'applePay' } },
          CLOSED,
        ],
      });
      const charge = vi
        .fn<(payment: Payment) => Promise<string>>()
        .mockRejectedValueOnce(declined)
        .mockResolvedValueOnce('receipt 2');

      await expect(createPay().pay(REQUEST, charge)).resolves.toEqual({
        status: 'paid',
        value: 'receipt 2',
      });
      expect(charge.mock.calls.map(([payment]) => payment.token)).toEqual([
        TOKEN,
        'second',
      ]);
      expect(module.complete.mock.calls.map(([outcome]) => outcome)).toEqual([
        { success: false, close: false },
        { success: true, close: false },
      ]);
    });

    it('rejects with its error though the sheet has gone', async () => {
      stubModule({
        pay: APPROVED,
        complete: [{ error: 'failed', message: 'No sheet.' }],
      });
      await expect(
        rejection(createPay().pay(REQUEST, () => Promise.reject(declined))),
      ).resolves.toBe(declined);
    });
  });

  describe('a charge that takes too long', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it('takes the sheet away and rejects with timeout, whatever comes after', async () => {
      const module = stubModule({
        pay: APPROVED,
        // Not offered again: the first charge may still go through.
        complete: [CLOSED],
      });
      let fail: (reason: unknown) => void = () => {};
      const charge = vi.fn(
        () => new Promise<never>((_, reject) => (fail = reject)),
      );
      const failed = rejection(createPay().pay(REQUEST, charge));

      await vi.advanceTimersByTimeAsync(CHARGE_TIMEOUT_MS - 1);
      expect(charge).toHaveBeenCalledOnce();
      expect(module.complete).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      const error = await failed;
      expect(error).toBeInstanceOf(PayError);
      expect(error).toMatchObject({
        code: 'timeout',
        message: expect.stringContaining('may still be charged'),
      });
      expect(module.complete).toHaveBeenCalledExactlyOnceWith(
        { success: false, close: true },
        expect.any(Function),
      );
      // Too late to matter, and not an unhandled rejection either.
      fail(new Error('late'));
      await vi.advanceTimersByTimeAsync(0);
      expect(module.complete).toHaveBeenCalledOnce();
    });

    it('leaves no timer behind a charge that came in time', async () => {
      stubModule({ pay: APPROVED });
      await createPay().pay(REQUEST, () => 'ok');
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('a payment that can’t start', () => {
    it('rejects with busy while another is open, then takes the next', async () => {
      const module = stubModule({ pay: CLOSED });
      let close: Done | undefined;
      module.pay.mockImplementationOnce((_order, done) => {
        close = done;
      });
      const pay = createPay();
      const first = pay.pay(REQUEST, never);
      await vi.waitFor(() => expect(close).toBeDefined());

      await expect(rejection(pay.pay(REQUEST, never))).resolves.toMatchObject({
        name: 'PayError',
        code: 'busy',
      });
      expect(module.pay).toHaveBeenCalledOnce();
      close!(CLOSED);
      await expect(first).resolves.toEqual({ status: 'canceled' });
      await expect(pay.pay(REQUEST, never)).resolves.toEqual({
        status: 'canceled',
      });
    });

    it.each([
      [
        { error: 'busy', message: 'Another payment is still open.' },
        { code: 'busy', message: 'Another payment is still open.' },
      ],
      [
        { error: 'unavailable', message: 'This phone has no Google Pay.' },
        { code: 'unavailable', message: 'This phone has no Google Pay.' },
      ],
      [
        { error: 'failed', message: 'Google Pay failed (10).' },
        { code: 'failed', message: 'Google Pay failed (10).' },
      ],
      [
        { error: 'something new' },
        { code: 'failed', message: 'The payment failed without saying why.' },
      ],
      [
        { payment: 'not one' },
        { code: 'failed', message: 'The payment sheet gave no payment token.' },
      ],
    ])('rejects %j', async (answer, expected) => {
      stubModule({ pay: answer });
      await expect(
        rejection(createPay().pay(REQUEST, never)),
      ).resolves.toMatchObject(expected);
    });

    it('rejects with unavailable where the host has no module, and can be tried again', async () => {
      vi.stubGlobal('NativeModules', {});
      const pay = createPay();
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(rejection(pay.pay(REQUEST, never))).resolves.toMatchObject(
          {
            code: 'unavailable',
            message: expect.stringContaining("angular.json's `pay`"),
          },
        );
      }
    });
  });
});
