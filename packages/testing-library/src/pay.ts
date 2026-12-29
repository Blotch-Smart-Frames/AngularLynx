/** What `LynxPay` calls, named as the shells name their module. */
const MODULE = 'AngularLynxPay';

/** Whether the person can pay, for {@link setPayAvailability}. */
export type FakePayAvailability = 'ready' | 'setupNeeded' | 'unsupported';

/** An address the person picks in the fake sheet. */
export type FakePayAddress = {
  readonly name?: string;
  readonly phone?: string;
  readonly street?: string;
  readonly city?: string;
  readonly region?: string;
  readonly postalCode?: string;
  readonly country?: string;
};

/**
 * A payment the person approves, for {@link setPayOutcome}. Without a `token`
 * it's `test-payment-token`, and without a `wallet` it's `applePay`. `card`
 * and `network` are left out of the payment unless they're given. The contact
 * details are there only when the app asks for them, and then each left out
 * has a test value.
 */
export type FakePayment = {
  readonly token?: string;
  readonly wallet?: 'applePay' | 'googlePay';
  readonly card?: string;
  readonly network?: string;
  readonly email?: string;
  readonly shippingAddress?: FakePayAddress;
  readonly billingAddress?: FakePayAddress;
};

/**
 * How the fake payment sheet ends: `canceled` for a person who closes it,
 * `failed` for a sheet that couldn't open, or the payment they approve.
 */
export type FakePayOutcome = 'canceled' | 'failed' | FakePayment;

/** A payment sheet the app opened, as {@link payRequests} lists it. */
export type FakePayRequest = {
  /** The total, as the sheet shows it: `24.90` for an app's `24.9`. */
  readonly amount: string;
  readonly currency: string;
  readonly items: readonly {
    readonly label: string;
    readonly amount: string;
  }[];
  readonly email: boolean;
  readonly shippingAddress: boolean;
  /** Whether it asks for a phone number with the shipping address. */
  readonly phone: boolean;
  readonly billingAddress: boolean;
  /**
   * What the app told the sheet each charge came to, in turn: more than one
   * when the person tried again after a failure.
   */
  readonly charges: readonly ('paid' | 'failed')[];
};

type Order = Omit<FakePayRequest, 'charges'>;
type OpenRequest = Order & { readonly charges: ('paid' | 'failed')[] };
type Done = (answer: Record<string, unknown>) => void;

type FakePayModule = {
  /** Set by {@link setPayAvailability}. */
  state: FakePayAvailability;
  /** Set by {@link setPayOutcome}. */
  outcomes: readonly FakePayOutcome[];
  readonly requests: OpenRequest[];
  availability(done: Done): void;
  pay(order: Order, done: Done): void;
  complete(
    outcome: { readonly success: boolean; readonly close: boolean },
    done: Done,
  ): void;
};

type BackgroundGlobals = { NativeModules?: Record<string, unknown> };

const ADDRESS: FakePayAddress = {
  name: 'Test Person',
  street: '1 Test Street',
  city: 'London',
  postalCode: 'SW1A 1AA',
  country: 'GB',
};

/**
 * What the sheet for `order` answers when it ends with `outcome`.
 */
const answerOf = (
  order: Order,
  outcome: FakePayOutcome,
): Record<string, unknown> => {
  if (outcome === 'canceled') return { closed: true };
  if (outcome === 'failed') {
    return { error: 'failed', message: 'The payment sheet failed.' };
  }
  // Only what the app asked for, as the wallets give no more.
  const { email, shippingAddress, billingAddress, ...card } = outcome;
  return {
    payment: {
      token: 'test-payment-token',
      wallet: 'applePay',
      ...card,
      ...(order.email && { email: email ?? 'test@example.com' }),
      ...(order.shippingAddress && {
        shippingAddress: shippingAddress ?? {
          ...ADDRESS,
          ...(order.phone && { phone: '+44 1632 960000' }),
        },
      }),
      ...(order.billingAddress && {
        billingAddress: billingAddress ?? ADDRESS,
      }),
    },
  };
};

/**
 * Gives the environment's background thread an `AngularLynxPay` module, as the
 * apps `ng build --platform` makes with angular.json's `pay` have. It stands
 * for a person with a card who closes the sheet until a spec says how they pay
 * ({@link setPayOutcome}). `LynxPay` reaches it through the background thread,
 * as it reaches the shells' module, so specs see the runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's globals,
 * once as it's created and again on every reset, so each test starts with a
 * person who hasn't paid.
 */
export const installPayModule = (threadGlobals: BackgroundGlobals): void => {
  /**
   * Fails a call as the runtime's relay does for a host without the module,
   * which `LynxPay` reads as one that takes no payments.
   */
  const refuse = (method: string): never => {
    throw new Error(`NativeModules: ${MODULE}.${method} is not available`);
  };
  const module: FakePayModule = {
    state: 'ready',
    outcomes: ['canceled'],
    requests: [],
    availability(done) {
      if (this.state === 'unsupported') refuse('availability');
      done({ availability: this.state });
    },
    pay(order, done) {
      if (this.state === 'unsupported') refuse('pay');
      this.requests.push({ ...order, charges: [] });
      done(answerOf(order, this.outcomes[0]!));
    },
    // As iOS's sheet, which stays open after a failure for the person to try
    // again: the next outcome is what they do. Once they've none left, or the
    // app takes the sheet away, it closes.
    complete({ success, close }, done) {
      const request = this.requests.at(-1)!;
      request.charges.push(success ? 'paid' : 'failed');
      const next = this.outcomes[request.charges.length] ?? 'canceled';
      done(success || close ? { closed: true } : answerOf(request, next));
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

/**
 * The fake module when the environment has one.
 */
const installedModule = (): FakePayModule | undefined =>
  (globalThis as any).lynxTestingEnv?.backgroundThread.globalThis
    .NativeModules?.[MODULE] as FakePayModule | undefined;

/**
 * The fake module. The setup installs it on every reset, and nothing takes
 * it away.
 */
const fakeModule = (name: string): FakePayModule => {
  // Read through the environment rather than kept here: under `ng test`, the
  // setup file and the specs can load different copies of this module.
  const module = installedModule();
  if (!module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return module;
};

/**
 * Has the environment's main thread answer for the shells' module as an app
 * with `pay` does: `lynx.module('AngularLynxPay')`'s `button` says the
 * platform's `<pay-button>` is there, so the runtime makes that element. After
 * {@link setPayAvailability}`('unsupported')` it makes an empty view, as the
 * web preview does. Other modules answer as they did.
 *
 * It runs each time the environment injects the main thread's globals, which
 * give it a new `lynx`.
 */
export const answerPayButtonOnMainThread = (threadGlobals: {
  lynx?: { module?: (name: string) => unknown };
}): void => {
  const { lynx } = threadGlobals;
  if (!lynx) return;
  const otherModule = lynx.module;
  lynx.module = (name: string) =>
    name === MODULE
      ? {
          invoke: (method: string) =>
            method === 'button' &&
            (installedModule()?.state ?? 'unsupported') !== 'unsupported'
              ? { available: true }
              : undefined,
        }
      : otherModule?.(name);
};

/**
 * Sets whether the person can pay with `LynxPay` in this test: `ready` as each
 * test starts, `setupNeeded` for one with no card yet, or `unsupported` for an
 * app or phone that takes no payments, where `pay()` rejects with
 * `unavailable` and a `<pay-button>` made from then on is empty. Set it before
 * you render.
 *
 * @example
 * ```ts
 * setPayAvailability('unsupported');
 * await render(Checkout);
 * expect(await screen.findByText('Pay by card')).toBeInTheDocument();
 * ```
 */
export const setPayAvailability = (availability: FakePayAvailability): void => {
  fakeModule('setPayAvailability').state = availability;
};

/**
 * Sets how each payment sheet ends from now on in this test. Until a spec
 * calls it, the person closes the sheet, and `LynxPay.pay()` resolves with
 * `canceled`.
 *
 * Give a payment, `{}` for one of test values, for a person who approves it:
 * `pay()` then calls the app's `charge` with it. When the charge fails, the
 * person closes the sheet, or does what you give next, as iOS's sheet lets
 * them try again: `charge` runs again, for the same order.
 *
 * @example
 * ```ts
 * setPayOutcome({ card: 'Visa 1234' });
 * fireEvent.tap(document.querySelector('pay-button')!);
 * expect(await screen.findByText('Paid with Visa 1234')).toBeInTheDocument();
 *
 * // The first card is declined, and the second isn't.
 * setPayOutcome({ token: 'declined' }, { token: 'accepted' });
 * ```
 */
export const setPayOutcome = (
  outcome: FakePayOutcome,
  ...afterFailedCharges: readonly FakePayOutcome[]
): void => {
  fakeModule('setPayOutcome').outcomes = [outcome, ...afterFailedCharges];
};

/**
 * The payment sheets the app has opened in this test, oldest first: what each
 * asked for, and what the app told it each charge came to.
 *
 * @example
 * ```ts
 * expect(payRequests()).toMatchObject([
 *   { amount: '24.99', currency: 'GBP', charges: ['paid'] },
 * ]);
 * ```
 */
export const payRequests = (): readonly FakePayRequest[] => [
  ...(installedModule()?.requests ?? []),
];
