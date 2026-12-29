import { Injectable } from '@angular/core';
import { callOnBackground } from '../background-call';
import { pageWindow } from '../share/share';
import { fromHundredths, toHundredths } from './amounts';

/**
 * The native module of the apps `ng build --platform` makes with
 * angular.json's `pay` (`PayModule.swift` and `PayModule.kt` in
 * `packages/native/templates`).
 */
const PAY_MODULE = 'AngularLynxPay';

/**
 * How long the app's charge has before the sheet is told it failed. Apple's
 * sheet waits for an answer, so it always gets one, however slow the app's
 * server is. Apple doesn't say how long the sheet itself waits in an app, only
 * that on the web it's 30 seconds: this ends sooner, so the app hears of it,
 * and at the same time on Android.
 */
export const CHARGE_TIMEOUT_MS = 25_000;

/**
 * Whether the person can pay with {@link LynxPay}:
 * - `ready`: yes, with a card they already have in the phone's wallet.
 * - `setupNeeded`: this phone can, but they have no card the app takes yet.
 *   {@link LynxPay.pay} takes them to add one.
 * - `unsupported`: not here: a phone without Apple Pay or Google Pay, Lynx
 *   Explorer, the web preview, or an app without angular.json's `pay`.
 */
export type PayAvailability = 'ready' | 'setupNeeded' | 'unsupported';

/** One line of what the person pays for, as the sheet lists it. */
export type PayItem = {
  /** What it is, in the person's language, such as `Delivery`. */
  readonly label: string;
  /** A decimal string, such as `4.99`, or `-5.00` for a discount. */
  readonly amount: string;
};

/** What {@link LynxPay.pay} asks the person to pay. */
export type PayRequest = {
  /**
   * The total, as a decimal string in {@link currency}: `24.99` in GBP, and
   * `500` in JPY, which has no decimals.
   */
  readonly amount: string;
  /** The ISO 4217 code of the currency, such as `GBP`. */
  readonly currency: string;
  /** What the total is made of. Their amounts must add up to it. */
  readonly items?: readonly PayItem[];
  /** Asks for the person's email address, for a receipt. */
  readonly email?: boolean;
  /**
   * Asks for the address to deliver to, and with `phone` a number to call
   * about it.
   */
  readonly shippingAddress?: boolean | { readonly phone?: boolean };
  /** Asks for the card's billing address. */
  readonly billingAddress?: boolean;
};

/** An address the person picked, with only the parts it has. */
export type PayAddress = {
  /** Who lives there. */
  readonly name?: string;
  /** With `shippingAddress: { phone: true }`. */
  readonly phone?: string;
  /** The street, over as many lines as the person wrote. */
  readonly street?: string;
  readonly city?: string;
  /** The state, province or county. */
  readonly region?: string;
  readonly postalCode?: string;
  /** The country's two-letter code, in capitals, such as `GB`. */
  readonly country?: string;
};

/** A payment the person approved, for the app's server to charge. */
export type Payment = {
  /**
   * The card, encrypted for the app's payment provider: send it to the app's
   * server, which hands it to the provider. Never log or keep it.
   *
   * It's what the wallet gave, unchanged: for `applePay` the payment token's
   * JSON (`paymentData`), and for `googlePay` the `token` of
   * `tokenizationData`, in the form the provider made it.
   */
  readonly token: string;
  /** Whose token it is, which the provider needs to be told. */
  readonly wallet: 'applePay' | 'googlePay';
  /** The card as the wallet names it, to show on a receipt: `Visa 1234`. */
  readonly card?: string;
  /** The card's network, in lowercase: `visa`. */
  readonly network?: string;
  /** With {@link PayRequest.email}. */
  readonly email?: string;
  /** With {@link PayRequest.shippingAddress}. */
  readonly shippingAddress?: PayAddress;
  /** With {@link PayRequest.billingAddress}. */
  readonly billingAddress?: PayAddress;
};

/**
 * How {@link LynxPay.pay} ended:
 * - `paid`: the app charged the card. `value` is what its `charge` returned.
 * - `canceled`: the person closed the sheet, or went to add a card. Nothing
 *   was charged, and there's nothing to tell them.
 */
export type PayResult<T> =
  | { readonly status: 'paid'; readonly value: T }
  | { readonly status: 'canceled' };

/**
 * Why a payment failed:
 * - `unavailable`: there's no paying here, as where
 *   {@link LynxPay.availability} is `unsupported`: the phone has no Apple Pay
 *   or Google Pay, or the host is Lynx Explorer, the web preview, or an app
 *   without angular.json's `pay`.
 * - `busy`: another `pay()` hasn't ended.
 * - `timeout`: `charge` took too long. The card may still be charged: ask the
 *   server what became of the order before the person pays again.
 * - `failed`: the sheet couldn't open or gave no payment; the message says
 *   why. The card wasn't charged.
 */
export type PayErrorCode = 'unavailable' | 'busy' | 'timeout' | 'failed';

/** The error {@link LynxPay.pay} rejects with, unless `charge` threw one. */
export class PayError extends Error {
  constructor(
    readonly code: PayErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PayError';
  }
}

const MESSAGES = {
  unavailable:
    "This host can't take payments. Only the apps `ng build --platform` makes with angular.json's `pay` can.",
  busy: 'Another pay() is still open. Wait for it to end before starting the next.',
  timeout:
    'Charging the card took too long, so the payment sheet was closed. The card may still be charged: ask your server what became of the order before the person pays again.',
  failed: 'The payment failed without saying why.',
} as const;

/**
 * The codes the shells send. A code a newer shell sends that this runtime
 * doesn't know reads as `failed`, so an app's `switch` on the code stays
 * complete.
 */
const NATIVE_ERROR_CODES: ReadonlySet<string> = new Set<PayErrorCode>([
  // The phone has no Apple Pay or Google Pay, or doesn't allow it.
  'unavailable',
  // Android's module has one sheet for the whole app, so another instance
  // of this service (one a component provides) can have it.
  'busy',
  'failed',
]);

/** What the shells answer, before it's checked. */
type Answer = {
  readonly error?: unknown;
  readonly message?: unknown;
  readonly availability?: unknown;
  readonly payment?: unknown;
};

/**
 * Calls the shells' module. Rejects with a {@link PayError}.
 */
const callModule = async (
  method: string,
  args: readonly unknown[],
): Promise<Answer> => {
  let answer: Answer | undefined;
  try {
    // The web preview has no shell to call.
    if (pageWindow()) throw new Error('no shell');
    // callNativeModuleAsync keeps the module's callback on the background
    // thread, where NativeModules lives, so nothing stays registered once
    // it answers.
    answer = (await callOnBackground(
      'callNativeModuleAsync',
      PAY_MODULE,
      method,
      [...args],
    )) as Answer | undefined;
  } catch {
    throw new PayError('unavailable', MESSAGES.unavailable);
  }
  if (answer?.error !== undefined) {
    throw new PayError(
      (NATIVE_ERROR_CODES.has(answer.error as string)
        ? answer.error
        : 'failed') as PayErrorCode,
      typeof answer.message === 'string' ? answer.message : MESSAGES.failed,
    );
  }
  return answer ?? {};
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * The strings `value` has under `keys`.
 */
const textsOf = <K extends string>(
  value: Record<string, unknown>,
  keys: readonly K[],
): { readonly [key in K]?: string } =>
  Object.fromEntries(
    keys
      .filter((key) => typeof value[key] === 'string')
      .map((key) => [key, value[key]]),
  ) as { [key in K]?: string };

/**
 * The addresses `value` has under `keys`.
 */
const addressesOf = <K extends string>(
  value: Record<string, unknown>,
  keys: readonly K[],
): { readonly [key in K]?: PayAddress } =>
  Object.fromEntries(
    keys.flatMap((key) => {
      const address = value[key];
      return isRecord(address)
        ? [
            [
              key,
              textsOf(address, [
                'name',
                'phone',
                'street',
                'city',
                'region',
                'postalCode',
                'country',
              ]),
            ],
          ]
        : [];
    }),
  ) as { [key in K]?: PayAddress };

/**
 * The payment in a shell's answer, or undefined when the sheet closed
 * without one. Its error never quotes the payment, which holds the token.
 */
const paymentIn = ({ payment }: Answer): Payment | undefined => {
  if (payment === undefined) return undefined;
  if (!isRecord(payment) || typeof payment['token'] !== 'string') {
    throw new PayError('failed', 'The payment sheet gave no payment token.');
  }
  return {
    token: payment['token'],
    wallet: payment['wallet'] === 'applePay' ? 'applePay' : 'googlePay',
    ...textsOf(payment, ['card', 'network', 'email']),
    ...addressesOf(payment, ['shippingAddress', 'billingAddress']),
  };
};

/**
 * What the shells take: every part said, and the amounts as both platforms'
 * sheets read them. Throws a TypeError for a request the sheets would refuse,
 * or show wrongly, so it's found while the screen is written.
 */
const toOrder = (request: PayRequest): Record<string, unknown> => {
  const { currency, items = [], shippingAddress = false } = request;
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) {
    throw new TypeError(
      `currency ${JSON.stringify(currency)} is not a currency code. Use its three letters, in capitals, such as 'GBP'.`,
    );
  }
  const total = toHundredths(request.amount, currency, 'amount');
  if (total < 0) {
    throw new TypeError(`amount '${request.amount}' is below zero.`);
  }
  let sum = 0;
  const lines = items.map(({ label, amount }, index) => {
    if (typeof label !== 'string' || !label.trim()) {
      throw new TypeError(
        `items[${index}] needs a label, which the sheet shows beside its amount.`,
      );
    }
    const line = toHundredths(amount, currency, `items[${index}].amount`);
    sum += line;
    return { label, amount: fromHundredths(line, currency) };
  });
  // Apple asks for it, and a person who adds them up would too.
  if (lines.length > 0 && sum !== total) {
    throw new TypeError(
      `The items add up to ${fromHundredths(sum, currency)} ${currency}, not the amount, ${fromHundredths(total, currency)}. Add a line for what's missing, such as delivery, tax or a discount (below zero).`,
    );
  }
  return {
    amount: fromHundredths(total, currency),
    currency,
    items: lines,
    email: request.email === true,
    shippingAddress: shippingAddress !== false,
    phone:
      typeof shippingAddress === 'object' && shippingAddress.phone === true,
    billingAddress: request.billingAddress === true,
  };
};

/**
 * Settles as `work` does, or rejects with `timeout` when it takes too long.
 */
const inTime = <T>(work: Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new PayError('timeout', MESSAGES.timeout)),
      CHARGE_TIMEOUT_MS,
    );
    // Whatever comes after the timeout changes nothing, and isn't reported
    // as an error nobody handled.
    void work.then(resolve, reject).finally(() => clearTimeout(timer));
  });

/**
 * Takes a payment for physical goods and services with the phone's own
 * wallet: Apple Pay on iOS, and Google Pay on Android.
 *
 * {@link pay} shows the platform's payment sheet for an amount and hands the
 * app an encrypted {@link Payment.token}, which its server gives its payment
 * provider to charge. The app never sees a card number. {@link availability}
 * says whether the person can pay this way, and `<pay-button>` is the button
 * both companies ask apps to use.
 *
 * Digital goods, such as a subscription to the app or coins in a game, must go
 * through the stores' own billing instead: see `LynxPurchases`.
 *
 * The native module is in an app only when angular.json's build options set
 * `pay`, which says who is paid. Without it, and in Lynx Explorer and the web
 * preview, {@link availability} is `unsupported` and {@link pay} rejects with
 * `unavailable`. The testing library's `setPayAvailability()` and
 * `setPayOutcome()` steer a fake sheet.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "pay": {
 *   "country": "GB",
 *   "ios": { "merchantId": "merchant.com.example.shop" },
 *   "android": {
 *     "environment": "test",
 *     "tokenization": { "gateway": "example", "gatewayMerchantId": "1234" }
 *   }
 * }
 * ```
 *
 * ```typescript
 * export class Checkout {
 *   readonly #pay = inject(LynxPay);
 *   readonly #orders = inject(Orders);
 *
 *   async buy(order: Order) {
 *     const result = await this.#pay.pay(
 *       { amount: order.total, currency: 'GBP' },
 *       // The server charges the token, and answers with the receipt.
 *       (payment) => this.#orders.charge(order.id, payment),
 *     );
 *     if (result.status === 'paid') this.receipt.set(result.value);
 *   }
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxPay {
  /** Whether a `pay()` is open: the platforms show one sheet at a time. */
  #paying = false;

  /**
   * Whether the person can pay this way. Never rejects. Show `<pay-button>`
   * unless it's `unsupported`: a person with no card yet can add one from it,
   * and Apple asks apps to offer Apple Pay on every device that supports it.
   */
  async availability(): Promise<PayAvailability> {
    const { availability } = await callModule('availability', []).catch(
      (): Answer => ({}),
    );
    return availability === 'ready' || availability === 'setupNeeded'
      ? availability
      : 'unsupported';
  }

  /**
   * Shows the payment sheet for `request`, and calls `charge` with the
   * payment once the person approves it. `charge` sends the token to the
   * app's server, and resolves once the card is charged, or throws when it
   * wasn't: a server that answers with an error must make it throw.
   *
   * On iOS the sheet stays open while `charge` runs, and shows the person
   * whether it worked; after a failure they can try again on the same sheet,
   * such as with another card, which calls `charge` again. On Android the
   * sheet closes first, so show that the app is working. Either way `charge`
   * can run more than once for one order, so give the server the order's ID
   * and have it charge each order once.
   *
   * Resolves with `paid` and what `charge` returned, once the sheet has
   * closed, or with `canceled`, which isn't an error to show. Rejects with
   * what `charge` threw last, for the app to show, or with a {@link PayError}.
   * Rejects with a TypeError for a request that can't be paid, such as items
   * that don't add up to the amount.
   */
  async pay<T>(
    request: PayRequest,
    charge: (payment: Payment) => T | PromiseLike<T>,
  ): Promise<PayResult<T>> {
    const order = toOrder(request);
    if (this.#paying) throw new PayError('busy', MESSAGES.busy);
    this.#paying = true;
    try {
      let payment = paymentIn(await callModule('pay', [order]));
      if (!payment) return { status: 'canceled' };
      for (;;) {
        const approved: Payment = payment;
        try {
          const value = await inTime((async () => charge(approved))());
          await this.#complete(true);
          return { status: 'paid', value };
        } catch (error) {
          // The charge may still go through after a timeout, so the sheet
          // goes rather than offering to pay again.
          const late = error instanceof PayError && error.code === 'timeout';
          payment = await this.#complete(false, late);
          if (!payment) throw error;
        }
      }
    } finally {
      this.#paying = false;
    }
  }

  /**
   * Tells the sheet how the charge went. Resolves once it has closed, or with
   * another payment, when the person tried again after a failure. A sheet
   * that can't be told changes nothing: the charge has been made or not.
   */
  async #complete(
    success: boolean,
    close = false,
  ): Promise<Payment | undefined> {
    try {
      return paymentIn(await callModule('complete', [{ success, close }]));
    } catch {
      return undefined;
    }
  }
}
