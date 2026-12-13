/** What `LynxPurchases` calls and hears, named as the shells name them. */
const MODULE = 'AngularLynxPurchases';
const EVENT = 'angularLynxPurchases';

/**
 * A product as {@link addProduct} takes it: what App Store Connect or the
 * Play Console would sell. What's left out is made up from the ID.
 */
export type FakeProduct = {
  readonly id: string;
  /** Defaults to `oneTime`. */
  readonly type?: 'oneTime' | 'subscription';
  /** Defaults to the ID. */
  readonly title?: string;
  readonly description?: string;
  /** Defaults to `0.99`. */
  readonly price?: number;
  /** Defaults to `USD`. */
  readonly currency?: string;
  /** Defaults to the price with a `$`, such as `$0.99`. */
  readonly displayPrice?: string;
  /** Defaults to a month for a subscription. */
  readonly subscriptionPeriod?: {
    readonly unit: 'day' | 'week' | 'month' | 'year';
    readonly value: number;
  };
};

/**
 * A purchase as {@link setEntitlements} takes it: one the person owns.
 * What's left out is made up.
 */
export type FakePurchase = {
  readonly productId: string;
  readonly id?: string;
  /** Defaults to now. */
  readonly purchasedAt?: Date;
  readonly expiresAt?: Date;
  /** What the app's server would check. Defaults to `fake-token-<id>`. */
  readonly token?: string;
  readonly quantity?: number;
};

/**
 * How the next `LynxPurchases.purchase()` ends, as {@link setPurchaseOutcome}
 * sets it: `purchased`, `pending` or `canceled`, as the store's sheet ends,
 * or an `{ error }` the call rejects with, such as `notAllowed` for a phone
 * where Screen Time forbids purchases.
 */
export type FakePurchaseOutcome =
  | 'purchased'
  | 'pending'
  | 'canceled'
  | {
      readonly error:
        | 'notAllowed'
        | 'notFound'
        | 'alreadyOwned'
        | 'network'
        | 'failed';
      readonly message?: string;
    };

type Done = (answer: Record<string, unknown>) => void;

/** A purchase as the shells hand it over, its times in milliseconds. */
type NativePurchase = {
  id: string;
  productId: string;
  purchasedAt: number;
  expiresAt?: number;
  token: string;
  quantity: number;
};

type FakePurchasesModule = {
  /** The products the store sells, by ID. */
  readonly catalog: Map<string, Record<string, unknown>>;
  outcome: FakePurchaseOutcome;
  owned: NativePurchase[];
  /** How many purchases have been made up ids for. */
  count: number;
  // The runtime always sends these, having checked them.
  products(options: { ids: string[] }, done: Done): void;
  purchase(options: { productId: string }, done: Done): void;
  finish(options: { id?: string; consume?: boolean }, done: Done): void;
  restore(done: Done): void;
  entitlements(done: Done): void;
};

type BackgroundGlobals = {
  NativeModules?: Record<string, unknown>;
  lynx?: {
    getJSModule?(name: string): { emit(name: string): void } | undefined;
  };
};

/** The part of `@lynx-js/testing-environment`'s environment this uses. */
type TestingEnvironment = {
  readonly backgroundThread: { readonly globalThis: BackgroundGlobals };
  switchToBackgroundThread(): void;
  switchToMainThread(): void;
};

/**
 * A purchase the fake made up an id for, or took from {@link FakePurchase}.
 * A made-up id skips the ids in `taken`, so `finish()`, which finds a
 * purchase by its id, consumes the one the app means.
 */
const toNative = (
  module: FakePurchasesModule,
  purchase: FakePurchase,
  taken: ReadonlySet<string>,
): NativePurchase => {
  let id = purchase.id;
  while (id === undefined || (purchase.id === undefined && taken.has(id))) {
    id = `fake-purchase-${++module.count}`;
  }
  return {
    id,
    productId: purchase.productId,
    purchasedAt: (purchase.purchasedAt ?? new Date()).getTime(),
    ...(purchase.expiresAt && { expiresAt: purchase.expiresAt.getTime() }),
    token: purchase.token ?? `fake-token-${id}`,
    quantity: purchase.quantity ?? 1,
  };
};

/**
 * Gives the environment's background thread an `AngularLynxPurchases`
 * module, as the apps `ng build --platform` makes with angular.json's
 * `inAppPurchases` have, which sells the products {@link addProduct} adds,
 * ends each purchase as {@link setPurchaseOutcome} says, and owns what
 * {@link setEntitlements} sets and the purchases add. `LynxPurchases`
 * reaches it through the background thread, as it reaches the shells'
 * module, so specs see the runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test, so each
 * test starts with no products, nothing owned, and purchases that go
 * through.
 */
export const installPurchasesModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakePurchasesModule = {
    catalog: new Map(),
    outcome: 'purchased',
    owned: [],
    count: 0,
    products(options, done) {
      // As the stores: the IDs it doesn't sell are left out.
      done({
        products: options.ids.flatMap((id) => {
          const product = this.catalog.get(id);
          return product ? [product] : [];
        }),
      });
    },
    purchase(options, done) {
      const id = options.productId;
      if (!this.catalog.has(id)) {
        return done({
          error: 'notFound',
          message: `The fake store sells no product ${id}: add it with addProduct().`,
        });
      }
      const outcome = this.outcome;
      if (typeof outcome === 'object') {
        return done({
          error: outcome.error,
          message:
            outcome.message ?? `The fake store failed (${outcome.error}).`,
        });
      }
      if (outcome !== 'purchased') return done({ status: outcome });
      const purchase = toNative(
        this,
        { productId: id },
        new Set(this.owned.map((owned) => owned.id)),
      );
      this.owned.unshift(purchase);
      done({ status: 'purchased', purchase });
    },
    finish(options, done) {
      if (!options.consume) return done({});
      const index = this.owned.findIndex((owned) => owned.id === options.id);
      if (index < 0) {
        return done({
          error: 'notFound',
          message: `The fake store has no purchase ${options.id} to consume.`,
        });
      }
      this.owned.splice(index, 1);
      done({});
    },
    restore(done) {
      done({ purchases: [...this.owned] });
    },
    entitlements(done) {
      done({ purchases: [...this.owned] });
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

/**
 * The fake module and the environment, read through the environment rather
 * than kept here: under `ng test`, the setup file and the specs can load
 * different copies of this file.
 */
const fakeModule = (
  name: string,
): { env: TestingEnvironment; module: FakePurchasesModule } => {
  const env = (globalThis as any).lynxTestingEnv as
    | TestingEnvironment
    | undefined;
  const module = env?.backgroundThread.globalThis.NativeModules?.[MODULE] as
    | FakePurchasesModule
    | undefined;
  if (!env || !module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return { env, module };
};

/**
 * Sends the global event from the background thread, where the shells'
 * events arrive. Specs run on the main thread, which comes back afterwards.
 */
const send = (env: TestingEnvironment): void => {
  const background = env.backgroundThread.globalThis;
  env.switchToBackgroundThread();
  try {
    background.lynx?.getJSModule?.('GlobalEventEmitter')?.emit(EVENT);
  } finally {
    env.switchToMainThread();
  }
};

/**
 * Puts a product in the fake store, which `LynxPurchases.products()` then
 * reads and `purchase()` sells. Each test starts with none, so
 * `products()` resolves with none and `purchase()` rejects with
 * `notFound`, as for an ID App Store Connect or the Play Console doesn't
 * have.
 *
 * @example
 * ```ts
 * addProduct({ id: 'pro_monthly', type: 'subscription', displayPrice: '£4.99' });
 * await render(Paywall);
 * expect(await screen.findByText('Pro for £4.99 a month')).toBeInTheDocument();
 * ```
 */
export const addProduct = (product: FakeProduct): void => {
  const { module } = fakeModule('addProduct');
  const type = product.type ?? 'oneTime';
  const price = product.price ?? 0.99;
  module.catalog.set(product.id, {
    id: product.id,
    type,
    title: product.title ?? product.id,
    description: product.description ?? '',
    displayPrice: product.displayPrice ?? `$${price.toFixed(2)}`,
    price,
    currency: product.currency ?? 'USD',
    ...(type === 'subscription' && {
      subscriptionPeriod: product.subscriptionPeriod ?? {
        unit: 'month',
        value: 1,
      },
    }),
  });
};

/**
 * Sets how each `LynxPurchases.purchase()` ends from now on, which is
 * `purchased` as each test starts: the product joins the entitlements. With
 * `pending`, nothing is owned until the spec says so with
 * {@link setEntitlements}, as a parent approving it would.
 *
 * @example
 * ```ts
 * setPurchaseOutcome('canceled');
 * fireEvent.tap(screen.getByText('Subscribe'));
 * expect(await screen.findByText('Maybe later')).toBeInTheDocument();
 * ```
 */
export const setPurchaseOutcome = (outcome: FakePurchaseOutcome): void => {
  fakeModule('setPurchaseOutcome').module.outcome = outcome;
};

/**
 * Sets what the person owns, as a purchase made on another device, one
 * approved later, a renewal or a refund changes it, and tells the app:
 * `LynxPurchases.entitlements` follows once the update after it has run, so
 * wait with `findByText()`. Each test starts with nothing owned.
 *
 * @example
 * ```ts
 * await render(Settings);
 * setEntitlements([{ productId: 'pro_monthly' }]);
 * expect(await screen.findByText('Pro')).toBeInTheDocument();
 * ```
 */
export const setEntitlements = (purchases: readonly FakePurchase[]): void => {
  const { env, module } = fakeModule('setEntitlements');
  const taken = new Set(purchases.flatMap((purchase) => purchase.id ?? []));
  // Newest first, as the shells list them and `entitlements` promises.
  module.owned = purchases
    .map((purchase) => toNative(module, purchase, taken))
    .sort((a, b) => b.purchasedAt - a.purchasedAt);
  send(env);
};
