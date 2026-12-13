import {
  DestroyRef,
  effect,
  inject,
  Injectable,
  type Signal,
  signal,
  untracked,
} from '@angular/core';
import { LynxAppState } from '../app-state/app-state';
import { callOnBackground } from '../background-call';
import { LynxNativeModule } from '../native-module/native-module';
import { pageWindow } from '../share/share';

/**
 * The native module and global event of the apps `ng build --platform` makes
 * with angular.json's `inAppPurchases` (`PurchasesModule.swift` and
 * `PurchasesModule.kt` in `packages/native/templates`). The event carries
 * nothing: it says the purchases the person owns have changed, and the
 * runtime asks for them.
 */
const PURCHASES_MODULE = 'AngularLynxPurchases';
const PURCHASES_EVENT = 'angularLynxPurchases';

/**
 * What a product is, as both stores sell it:
 * - `oneTime`: bought once, as App Store Connect's consumables,
 *   non-consumables and non-renewing subscriptions, and Play's one-time
 *   products. Whether it can be bought again is the app's choice: see
 *   {@link LynxPurchases.finish}.
 * - `subscription`: renews itself until the person cancels, as App Store
 *   Connect's auto-renewable subscriptions and Play's subscriptions.
 */
export type ProductType = 'oneTime' | 'subscription';

/** How often a subscription renews: every `value` `unit`s. */
export type SubscriptionPeriod = {
  readonly unit: 'day' | 'week' | 'month' | 'year';
  readonly value: number;
};

/** A product as the store sells it to this person, in their currency. */
export type Product = {
  /** Its product ID, as App Store Connect and the Play Console have it. */
  readonly id: string;
  readonly type: ProductType;
  /** Its name, in the person's language. */
  readonly title: string;
  readonly description: string;
  /**
   * Its price as the store shows it, with the currency, such as `£4.99`.
   * Show this rather than formatting {@link price}: the store's is what the
   * sheet shows.
   */
  readonly displayPrice: string;
  /** Its price, in {@link currency}: `4.99` for £4.99. */
  readonly price: number;
  /** The ISO 4217 code of the currency the person pays in, such as `GBP`. */
  readonly currency: string;
  /**
   * How often a subscription renews, at {@link price}. Undefined for a
   * one-time product.
   */
  readonly subscriptionPeriod?: SubscriptionPeriod;
};

/** A purchase the person made, as the store recorded it. */
export type Purchase = {
  /**
   * The store's ID for it: the transaction ID on iOS, and the order ID on
   * Android, or the purchase token for a purchase Play gave none.
   */
  readonly id: string;
  /** The product's ID. */
  readonly productId: string;
  readonly purchasedAt: Date;
  /**
   * When a subscription's period ends unless it renews. iOS gives it; Play
   * keeps it on its server, which the app's server asks with
   * {@link token}, so it's undefined on Android.
   */
  readonly expiresAt?: Date;
  /**
   * What the app's server sends the store to check the purchase is real
   * and to read its state: on iOS the transaction as Apple signed it (a
   * JWS, which the App Store Server Library verifies), and on Android the
   * purchase token, which the Google Play Developer API takes.
   */
  readonly token: string;
  /** How many the person bought: 1 unless the product allows more. */
  readonly quantity: number;
};

/**
 * How {@link LynxPurchases.purchase} ended:
 * - `purchased`: paid for, with the {@link Purchase}.
 * - `pending`: waiting on someone else, such as a parent approving it (Ask
 *   to Buy) or a payment in cash at a shop. Once it goes through, it shows
 *   in {@link LynxPurchases.entitlements}.
 * - `canceled`: the person closed the store's sheet.
 */
export type PurchaseResult =
  | { readonly status: 'purchased'; readonly purchase: Purchase }
  | { readonly status: 'pending' }
  | { readonly status: 'canceled' };

/** What {@link LynxPurchases.finish} does beyond marking a purchase delivered. */
export type FinishPurchaseOptions = {
  /**
   * Uses up a consumable, such as a pack of coins, so the person can buy
   * it again and it leaves {@link LynxPurchases.entitlements}. Only for a
   * product the app sells as a consumable: a non-consumable that's
   * consumed is gone from the person's purchases, and they would pay
   * again for it.
   */
  readonly consume?: boolean;
};

/**
 * Why a call failed:
 * - `unavailable`: the host has no store to buy from: Lynx Explorer, the
 *   web preview, or an app without angular.json's `inAppPurchases`.
 * - `notAllowed`: this person can't pay in the app, such as when Screen
 *   Time forbids purchases, or the phone has no Play Store account.
 * - `notFound`: the store doesn't sell that product here, or knows no such
 *   purchase.
 * - `alreadyOwned`: the person owns it, and hasn't consumed it.
 * - `network`: the store couldn't be reached.
 * - `busy`: another `purchase()` hasn't ended.
 * - `failed`: anything else; the message has the store's reason.
 */
export type PurchaseErrorCode =
  | 'unavailable'
  | 'notAllowed'
  | 'notFound'
  | 'alreadyOwned'
  | 'network'
  | 'busy'
  | 'failed';

/**
 * The codes the shells send. A code a newer shell sends that this runtime
 * doesn't know reads as `failed`, so an app's `switch` on the code stays
 * complete.
 */
const NATIVE_ERROR_CODES: ReadonlySet<string> = new Set<PurchaseErrorCode>([
  'notAllowed',
  'notFound',
  'alreadyOwned',
  'network',
  // Android's module holds one purchase sheet for the whole app, so a
  // purchase from another instance of this service (one a component
  // provides) can find it taken.
  'busy',
  'failed',
]);

/** The error {@link LynxPurchases} rejects with. */
export class PurchaseError extends Error {
  constructor(
    readonly code: PurchaseErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PurchaseError';
  }
}

const MESSAGES = {
  unavailable:
    "This host can't sell in-app purchases. Only the apps `ng build --platform` makes with angular.json's `inAppPurchases` can.",
  busy: 'Another purchase() is still open. Wait for it to end before starting the next.',
  failed: 'The store failed without saying why.',
} as const;

/** What the shells answer, before it's checked. */
type Answer = {
  readonly error?: unknown;
  readonly message?: unknown;
  readonly products?: unknown;
  readonly purchases?: unknown;
  readonly status?: unknown;
  readonly purchase?: unknown;
};

/** What {@link callModule} resolves with where the host has no module. */
const NO_MODULE = Symbol('no native module');

/**
 * Calls the shells' module, and resolves with {@link NO_MODULE} when
 * there's none. Rejects with a {@link PurchaseError} for an answer with an
 * error.
 */
const callModule = async (
  method: string,
  args: readonly unknown[],
): Promise<Answer | typeof NO_MODULE> => {
  // The web preview has no shell to call.
  if (pageWindow()) return NO_MODULE;
  let answer: Answer | undefined;
  try {
    // callNativeModuleAsync keeps the module's callback on the background
    // thread, where NativeModules lives, so nothing stays registered once
    // it answers.
    answer = (await callOnBackground(
      'callNativeModuleAsync',
      PURCHASES_MODULE,
      method,
      [...args],
    )) as Answer | undefined;
  } catch {
    return NO_MODULE;
  }
  if (answer?.error !== undefined) {
    const code = (
      NATIVE_ERROR_CODES.has(answer.error as string) ? answer.error : 'failed'
    ) as PurchaseErrorCode;
    throw new PurchaseError(
      code,
      typeof answer.message === 'string' ? answer.message : MESSAGES.failed,
    );
  }
  return answer ?? {};
};

/**
 * Like {@link callModule}, but rejects with `unavailable` without a module.
 */
const call = async (
  method: string,
  args: readonly unknown[],
): Promise<Answer> => {
  const answer = await callModule(method, args);
  if (answer === NO_MODULE) {
    throw new PurchaseError('unavailable', MESSAGES.unavailable);
  }
  return answer;
};

const PERIOD_UNITS: ReadonlySet<string> = new Set([
  'day',
  'week',
  'month',
  'year',
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * A product the shells handed over, or undefined for one that's malformed.
 */
const toProduct = (value: unknown): Product | undefined => {
  if (!isRecord(value) || typeof value['id'] !== 'string') return undefined;
  const period = value['subscriptionPeriod'];
  const subscription = value['type'] === 'subscription';
  return {
    id: value['id'],
    type: subscription ? 'subscription' : 'oneTime',
    title: String(value['title'] ?? ''),
    description: String(value['description'] ?? ''),
    displayPrice: String(value['displayPrice'] ?? ''),
    price: Number(value['price'] ?? 0),
    currency: String(value['currency'] ?? ''),
    ...(subscription &&
      isRecord(period) &&
      PERIOD_UNITS.has(period['unit'] as string) &&
      typeof period['value'] === 'number' && {
        subscriptionPeriod: {
          unit: period['unit'] as SubscriptionPeriod['unit'],
          value: period['value'],
        },
      }),
  };
};

/**
 * A purchase the shells handed over, its times in milliseconds since 1970,
 * or undefined for one that's malformed.
 */
const toPurchase = (value: unknown): Purchase | undefined => {
  if (
    !isRecord(value) ||
    typeof value['id'] !== 'string' ||
    typeof value['productId'] !== 'string' ||
    typeof value['token'] !== 'string'
  ) {
    return undefined;
  }
  const expiresAt = value['expiresAt'];
  return {
    id: value['id'],
    productId: value['productId'],
    purchasedAt: new Date(Number(value['purchasedAt'] ?? 0)),
    ...(typeof expiresAt === 'number' && { expiresAt: new Date(expiresAt) }),
    token: value['token'],
    quantity:
      typeof value['quantity'] === 'number' && value['quantity'] > 0
        ? value['quantity']
        : 1,
  };
};

const toPurchases = (value: unknown): Purchase[] =>
  Array.isArray(value)
    ? value.map(toPurchase).filter((purchase) => purchase !== undefined)
    : [];

type GlobalEventEmitter = {
  addListener(name: string, listener: () => void): unknown;
  removeListener(name: string, listener: () => void): unknown;
};

/**
 * Sells digital goods and subscriptions in the app, through the App Store
 * (StoreKit 2) on iOS and Google Play's Billing Library on Android. Both
 * stores require their own billing for anything unlocked in the app (Apple's
 * guideline 3.1.1, Play's payments policy).
 *
 * {@link products} reads the products' prices, in the person's currency,
 * {@link purchase} shows the store's sheet to buy one, and
 * {@link entitlements} lists what the person owns: the one-time products
 * they bought and haven't consumed, and the subscriptions running now. It
 * follows the store, as purchases go through, renew, expire or are
 * refunded, including ones made on another device or approved later.
 * {@link restore} brings back purchases made on another account's phone,
 * which App Review asks for a button for.
 *
 * Unlock a feature from {@link entitlements}, not from what
 * {@link purchase} resolved with, so the feature follows refunds and
 * expiry. A consumable, such as coins, stays in it until the app credits
 * it and calls {@link finish} with `consume: true`, which lets the person
 * buy it again. The shells finish every other purchase themselves: Play
 * refunds a purchase the app doesn't acknowledge within 3 days.
 *
 * The phone checks each purchase came from the store, but an app whose
 * server grants anything (a subscription to its content, coins in an
 * account) should check it there too, with the purchase's {@link Purchase.token}
 * and the store's server API: the app can't prove itself honest to its own
 * server.
 *
 * The native module is in an app only when angular.json's build options set
 * `inAppPurchases`, which on Android adds Play's Billing Library and the
 * BILLING permission. Without it, and in Lynx Explorer and the web preview,
 * every call rejects with `unavailable`, and {@link entitlements} stays
 * empty. The testing library's `addProduct()`, `setPurchaseOutcome()` and
 * `setEntitlements()` steer a fake store.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "inAppPurchases": { "storeKitConfig": "src/Products.storekit" }
 * ```
 *
 * ```typescript
 * export class Paywall {
 *   readonly #store = inject(LynxPurchases);
 *   readonly product = resource({
 *     loader: async () => (await this.#store.products(['pro_monthly']))[0],
 *   });
 *   readonly pro = computed(() =>
 *     this.#store.entitlements().some((p) => p.productId === 'pro_monthly'),
 *   );
 *
 *   readonly waiting = signal(false);
 *
 *   async subscribe() {
 *     // entitlements() shows the subscription once it goes through, now or
 *     // after a parent approves it.
 *     const result = await this.#store.purchase('pro_monthly');
 *     this.waiting.set(result.status === 'pending');
 *   }
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxPurchases {
  readonly #entitlements = signal<readonly Purchase[]>([]);
  /** Set once the app's injector is destroyed. */
  #destroyed = false;
  /** Whether a `purchase()` is open, which the store shows one at a time. */
  #purchasing = false;
  /**
   * How many reads of the entitlements have started, numbering each, and
   * the number of the one {@link entitlements} holds. A read that answers
   * after a later one was kept leaves the later one's; a later read that
   * failed doesn't stop an earlier one from being kept.
   */
  #reads = 0;
  #kept = 0;

  /**
   * What the person owns now: the one-time products they bought and haven't
   * consumed, and the subscriptions in their current period, newest first.
   * It's read as the app starts and each time it comes back to the front,
   * and follows the store while it runs: a purchase going through, one
   * approved later, a renewal, a refund. A purchase made on another device
   * shows once the store hands it to this one, or after {@link restore}.
   *
   * Empty until the first read answers, and where the host can't sell
   * purchases.
   */
  readonly entitlements: Signal<readonly Purchase[]> =
    this.#entitlements.asReadonly();

  constructor() {
    // Listening before the first read, so a change that comes meanwhile
    // isn't missed.
    const emitter =
      inject(LynxNativeModule).getJSModule<GlobalEventEmitter>(
        'GlobalEventEmitter',
      );
    const listener = () => void this.#read();
    const added = Promise.resolve().then(() =>
      emitter?.addListener(PURCHASES_EVENT, listener),
    );
    void added
      .catch(() => {
        // Without a background thread there are no global events to hear.
      })
      .then(() => this.#read());
    // Play tells a running app only about the purchases it made itself, not
    // renewals, refunds or purchases from another device, so its guidance is
    // to read them again as the app comes back. iOS's Transaction.updates
    // hears those, but reading again costs little.
    const appState = inject(LynxAppState);
    let wasActive = untracked(appState.active);
    effect(() => {
      const active = appState.active();
      if (active && !wasActive) untracked(() => void this.#read());
      wasActive = active;
    });
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      const remove = () => emitter?.removeListener(PURCHASES_EVENT, listener);
      void added.then(remove, remove).catch(() => {
        // Without a background thread there's nothing to take off.
      });
    });
  }

  /**
   * Asks the shell what the person owns, and keeps it unless a later read
   * has been kept first. A read that fails leaves what the app knows.
   */
  async #read(): Promise<void> {
    if (this.#destroyed) return;
    const read = ++this.#reads;
    let answer: Answer | typeof NO_MODULE;
    try {
      answer = await callModule('entitlements', []);
    } catch {
      return;
    }
    if (answer === NO_MODULE || this.#destroyed || read < this.#kept) {
      return;
    }
    this.#kept = read;
    this.#entitlements.set(toPurchases(answer.purchases));
  }

  /**
   * Reads the products with these IDs from the store, with their prices in
   * the person's currency. A product the store doesn't sell here, or that
   * isn't ready for sale (in App Store Connect, one without its agreements,
   * tax and banking done; in the Play Console, one that isn't active), is
   * left out rather than failing the others, so check for the ones you
   * need. The order is the store's.
   *
   * Rejects with a {@link PurchaseError}: `unavailable` where the host can't
   * sell purchases, `network` when the store can't be reached, `notAllowed`
   * where the phone has no store to buy from, and `failed` otherwise.
   *
   * @throws TypeError - When `ids` holds something other than product IDs.
   */
  async products(ids: readonly string[]): Promise<readonly Product[]> {
    if (
      !Array.isArray(ids) ||
      ids.some((id) => typeof id !== 'string' || !id)
    ) {
      throw new TypeError(
        'products() takes the product IDs as App Store Connect and the Play Console have them, e.g. products(["pro_monthly"]).',
      );
    }
    const answer = await call('products', [{ ids: [...new Set(ids)] }]);
    return Array.isArray(answer.products)
      ? answer.products
          .map(toProduct)
          .filter((product) => product !== undefined)
      : [];
  }

  /**
   * Shows the store's sheet to buy the product with this ID, and resolves
   * once it closes: with the purchase, as pending, or as canceled (see
   * {@link PurchaseResult}). A purchase that goes through shows in
   * {@link entitlements} too.
   *
   * Rejects with a {@link PurchaseError}: `unavailable` where the host can't
   * sell purchases; `notFound` for a product the store doesn't sell here;
   * `alreadyOwned` for one the person owns and hasn't consumed (Android
   * only: iOS restores it instead); `notAllowed` when the person can't pay
   * in the app; `busy` while another purchase is open; `network` and
   * `failed`.
   */
  async purchase(productId: string): Promise<PurchaseResult> {
    if (typeof productId !== 'string' || !productId) {
      throw new TypeError(
        'purchase() takes a product ID, e.g. purchase("pro_monthly").',
      );
    }
    if (this.#purchasing) {
      throw new PurchaseError('busy', MESSAGES.busy);
    }
    this.#purchasing = true;
    try {
      const answer = await call('purchase', [{ productId }]);
      if (answer.status === 'pending') return { status: 'pending' };
      if (answer.status === 'canceled') return { status: 'canceled' };
      const purchase = toPurchase(answer.purchase);
      if (answer.status !== 'purchased' || !purchase) {
        throw new PurchaseError('failed', MESSAGES.failed);
      }
      void this.#read();
      return { status: 'purchased', purchase };
    } finally {
      this.#purchasing = false;
    }
  }

  /**
   * Tells the store the app has delivered a purchase. Call it with
   * `consume: true` for a consumable, once the app has credited it (on its
   * server, for one the server keeps): the store then lets the person buy
   * it again, and it leaves {@link entitlements}. Until then it stays
   * there, through restarts, so a crash between paying and crediting
   * loses nothing.
   *
   * The shells finish every other purchase themselves, as it goes through,
   * so without `consume` this only does what they did: it's safe to call
   * for any purchase.
   *
   * Rejects with a {@link PurchaseError}: `unavailable` where the host can't
   * sell purchases, `notFound` for a purchase the store doesn't have for
   * this person, or that's consumed, `network` and `failed`.
   */
  async finish(
    purchase: Purchase,
    options: FinishPurchaseOptions = {},
  ): Promise<void> {
    if (
      !isRecord(purchase) ||
      typeof purchase.id !== 'string' ||
      typeof purchase.token !== 'string'
    ) {
      throw new TypeError(
        'finish() takes a purchase as LynxPurchases gave it, from purchase() or entitlements().',
      );
    }
    await call('finish', [
      {
        id: purchase.id,
        productId: purchase.productId,
        token: purchase.token,
        consume: options.consume === true,
      },
    ]);
    if (options.consume === true) {
      // Gone from what the person owns now, whether or not the read below
      // answers, and newer than any read still waiting, which started
      // before the consume and would bring it back.
      this.#kept = ++this.#reads;
      this.#entitlements.update((owned) =>
        owned.filter((other) => other.id !== purchase.id),
      );
    }
    await this.#read();
  }

  /**
   * Asks the store for the person's purchases again, and resolves once
   * {@link entitlements} has them. On iOS it signs in to the App Store,
   * which may ask the person for their password; on Android, Play has them
   * already. Call it only from a "Restore purchases" button, which App
   * Review asks every app with non-consumables or subscriptions to have:
   * {@link entitlements} follows the store without it.
   *
   * Resolves, with the purchases as they were, if the person cancels
   * signing in. Rejects with a {@link PurchaseError}: `unavailable` where
   * the host can't sell purchases, `network` and `failed`.
   */
  async restore(): Promise<void> {
    const answer = await call('restore', []);
    // Newer than any read still waiting, which started before this answer.
    this.#kept = ++this.#reads;
    this.#entitlements.set(toPurchases(answer.purchases));
  }
}
