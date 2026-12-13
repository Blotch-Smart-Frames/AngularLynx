/**
 * LynxPurchases under the testing library: the setup gives the environment's
 * background thread an AngularLynxPurchases module, a fake store that
 * addProduct(), setPurchaseOutcome() and setEntitlements() fill and steer.
 */

import { Component, computed, inject, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  type Product,
  type Purchase,
  type PurchaseError,
  LynxPurchases,
} from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import {
  addProduct,
  fireEvent,
  render,
  screen,
  setEntitlements,
  setPurchaseOutcome,
  waitForUpdate,
} from './index.js';
import { installPurchasesModule } from './purchases.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

@Component({
  selector: 'shop-paywall',
  imports: [LYNX_ELEMENTS],
  template: `
    @for (product of products(); track product.id) {
      <text>{{ product.title }} for {{ product.displayPrice }}</text>
    }
    <view (bindtap)="buy('pro_monthly')"><text>Subscribe</text></view>
    <view (bindtap)="buy('coins_100')"><text>Buy coins</text></view>
    <view (bindtap)="spend()"><text>Spend coins</text></view>
    <text>Status: {{ status() }}</text>
    <text>Owned: {{ owned() }}</text>
  `,
})
class Paywall {
  readonly #store = inject(LynxPurchases);
  readonly products = signal<readonly Product[]>([]);
  readonly status = signal('none');
  readonly owned = computed(
    () =>
      this.#store
        .entitlements()
        .map((purchase) => purchase.productId)
        .join(',') || 'nothing',
  );
  #last: Purchase | undefined;

  constructor() {
    void this.#store
      .products(['pro_monthly', 'coins_100', 'unknown'])
      .then((products) => this.products.set(products));
  }

  async buy(id: string) {
    try {
      const result = await this.#store.purchase(id);
      if (result.status === 'purchased') this.#last = result.purchase;
      this.status.set(result.status);
    } catch (error) {
      this.status.set((error as PurchaseError).code);
    }
  }

  async spend() {
    try {
      await this.#store.finish(this.#last!, { consume: true });
      this.status.set('consumed');
    } catch (error) {
      this.status.set((error as PurchaseError).code);
    }
  }
}

describe('the purchases fake', () => {
  it('sells the products addProduct() adds, at the prices it gives', async () => {
    addProduct({ id: 'pro_monthly', type: 'subscription', title: 'Pro' });
    addProduct({ id: 'coins_100', title: '100 coins', displayPrice: '£0.99' });
    await render(Paywall);
    await settle();
    expect(screen.getByText('Pro for $0.99')).toBeInTheDocument();
    expect(screen.getByText('100 coins for £0.99')).toBeInTheDocument();
    expect(screen.getByText('Owned: nothing')).toBeInTheDocument();
  });

  it('owns what a purchase buys, until a consumable is consumed', async () => {
    addProduct({ id: 'coins_100' });
    await render(Paywall);
    fireEvent.tap(screen.getByText('Buy coins').parentElement!);
    await settle();
    expect(screen.getByText('Status: purchased')).toBeInTheDocument();
    expect(screen.getByText('Owned: coins_100')).toBeInTheDocument();

    fireEvent.tap(screen.getByText('Spend coins').parentElement!);
    await settle();
    expect(screen.getByText('Status: consumed')).toBeInTheDocument();
    expect(screen.getByText('Owned: nothing')).toBeInTheDocument();

    // Consuming it again finds nothing to consume.
    fireEvent.tap(screen.getByText('Spend coins').parentElement!);
    await settle();
    expect(screen.getByText('Status: notFound')).toBeInTheDocument();
  });

  it('ends purchases as setPurchaseOutcome() says', async () => {
    addProduct({ id: 'pro_monthly', type: 'subscription' });
    await render(Paywall);
    const subscribe = screen.getByText('Subscribe').parentElement!;

    setPurchaseOutcome('canceled');
    fireEvent.tap(subscribe);
    await settle();
    expect(screen.getByText('Status: canceled')).toBeInTheDocument();

    setPurchaseOutcome('pending');
    fireEvent.tap(subscribe);
    await settle();
    expect(screen.getByText('Status: pending')).toBeInTheDocument();
    expect(screen.getByText('Owned: nothing')).toBeInTheDocument();

    setPurchaseOutcome({ error: 'notAllowed' });
    fireEvent.tap(subscribe);
    await settle();
    expect(screen.getByText('Status: notAllowed')).toBeInTheDocument();
  });

  it('rejects a purchase of a product it does not sell with notFound', async () => {
    await render(Paywall);
    fireEvent.tap(screen.getByText('Subscribe').parentElement!);
    await settle();
    expect(screen.getByText('Status: notFound')).toBeInTheDocument();
  });

  it('tells the app what setEntitlements() sets, as a pending purchase approved later', async () => {
    const { componentRef } = await render(Paywall);
    const store = componentRef.injector.get(LynxPurchases);
    await settle();
    setEntitlements([
      {
        productId: 'pro_monthly',
        expiresAt: new Date(Date.UTC(2027, 0, 1)),
      },
    ]);
    expect(await screen.findByText('Owned: pro_monthly')).toBeInTheDocument();
    expect(store.entitlements()[0]).toEqual(
      expect.objectContaining({
        productId: 'pro_monthly',
        expiresAt: new Date(Date.UTC(2027, 0, 1)),
        quantity: 1,
        token: expect.stringMatching(/^fake-token-/),
      }),
    );
    await store.restore();
    expect(store.entitlements()).toHaveLength(1);
    // Without consume, finishing marks it delivered and leaves it owned.
    await store.finish(store.entitlements()[0]!);
    expect(store.entitlements()).toHaveLength(1);
    setEntitlements([]);
    expect(await screen.findByText('Owned: nothing')).toBeInTheDocument();
  });

  it('lists what setEntitlements() sets newest first, with ids that never collide', async () => {
    const { componentRef } = await render(Paywall);
    const store = componentRef.injector.get(LynxPurchases);
    await settle();
    setEntitlements([
      {
        productId: 'old',
        id: 'fake-purchase-1',
        purchasedAt: new Date(Date.UTC(2026, 0, 1)),
      },
      { productId: 'new', purchasedAt: new Date(Date.UTC(2026, 5, 1)) },
    ]);
    await screen.findByText('Owned: new,old');
    const [newer, older] = store.entitlements();
    expect(older!.id).toBe('fake-purchase-1');
    expect(newer!.id).not.toBe('fake-purchase-1');

    // Consuming the made-up one leaves the other.
    await store.finish(newer!, { consume: true });
    expect(store.entitlements().map((purchase) => purchase.id)).toEqual([
      'fake-purchase-1',
    ]);

    // A purchase skips the ids the person already owns, too.
    addProduct({ id: 'coins_100' });
    setEntitlements([{ productId: 'old', id: 'fake-purchase-3' }]);
    const result = await store.purchase('coins_100');
    expect(result.status === 'purchased' && result.purchase.id).toBe(
      'fake-purchase-4',
    );
  });

  it('starts each test with no products, nothing owned and purchases that go through', async () => {
    await render(Paywall);
    await settle();
    expect(screen.getByText('Owned: nothing')).toBeInTheDocument();
    expect(screen.queryByText(/ for /)).toBeNull();
  });

  it('keeps the modules the thread already has', () => {
    const other = {};
    const globals: { NativeModules?: Record<string, unknown> } = {
      NativeModules: { Other: other },
    };
    installPurchasesModule(globals);
    expect(globals.NativeModules!['Other']).toBe(other);
    expect(globals.NativeModules!['AngularLynxPurchases']).toBeDefined();
  });

  it('says what it needs outside the environment', () => {
    const env = (globalThis as any).lynxTestingEnv;
    try {
      (globalThis as any).lynxTestingEnv = undefined;
      expect(() => addProduct({ id: 'x' })).toThrow(
        "addProduct() needs the testing library's environment",
      );
    } finally {
      (globalThis as any).lynxTestingEnv = env;
    }
  });
});
