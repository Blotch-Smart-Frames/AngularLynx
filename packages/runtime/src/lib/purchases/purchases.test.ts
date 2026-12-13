// @vitest-environment jsdom
import '@angular/compiler';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { LynxAppState } from '../app-state/app-state';
import { LynxPurchases, PurchaseError } from './purchases';

type Callback = (answer: unknown) => void;

/** The global events the shell would send, by name. */
let listeners: Record<string, () => void>;
/** What the module's methods answer, by name, unless a test says otherwise. */
let answers: Record<string, unknown>;
/** The calls to the module, in order, with their argument. */
let calls: { method: string; arg?: unknown }[];
const active = signal(true);

/**
 * A purchase as the shells hand it over.
 */
const nativePurchase = (overrides: Record<string, unknown> = {}) => ({
  id: '2000000123',
  productId: 'pro_monthly',
  purchasedAt: Date.UTC(2026, 11, 1),
  expiresAt: Date.UTC(2027, 0, 1),
  token: 'signed-transaction',
  quantity: 1,
  ...overrides,
});

/**
 * Stands in for an app `ng build --platform` made with inAppPurchases: its
 * module and global event, as the background thread sees them.
 */
const stubHost = (
  opts: { module?: Record<string, unknown> | null; emitter?: null } = {},
) => {
  const method =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push({ method: name, ...(args.length > 1 && { arg: args[0] }) });
      const done = args.at(-1) as Callback;
      const answer = answers[name] ?? {};
      done(typeof answer === 'function' ? answer(args[0]) : answer);
    };
  vi.stubGlobal('NativeModules', {
    ...(opts.module !== null && {
      AngularLynxPurchases: opts.module ?? {
        products: method('products'),
        purchase: method('purchase'),
        finish: method('finish'),
        restore: method('restore'),
        entitlements: method('entitlements'),
      },
    }),
  });
  vi.stubGlobal('lynx', {
    getJSModule: (name: string) =>
      name === 'GlobalEventEmitter' && opts.emitter !== null
        ? {
            addListener: (event: string, fn: () => void) =>
              (listeners[event] = fn),
            removeListener: (event: string, fn: () => void) => {
              if (listeners[event] === fn) delete listeners[event];
            },
          }
        : undefined,
  });
};

/**
 * Lets the calls to the background thread, and what follows them, settle.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve));

const create = async () => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxAppState, useValue: { active } },
    ],
  });
  const store = TestBed.inject(LynxPurchases);
  TestBed.tick();
  await settle();
  return store;
};

const reject = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as PurchaseError;
  }
  throw new Error('It resolved.');
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

beforeEach(() => {
  listeners = {};
  answers = {};
  calls = [];
  active.set(true);
  stubHost();
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

describe('LynxPurchases', () => {
  describe('entitlements', () => {
    it('reads what the person owns as the app starts', async () => {
      answers['entitlements'] = { purchases: [nativePurchase()] };
      const store = await create();
      expect(store.entitlements()).toEqual([
        {
          id: '2000000123',
          productId: 'pro_monthly',
          purchasedAt: new Date(Date.UTC(2026, 11, 1)),
          expiresAt: new Date(Date.UTC(2027, 0, 1)),
          token: 'signed-transaction',
          quantity: 1,
        },
      ]);
    });

    it('reads them again when the shell says they changed', async () => {
      const store = await create();
      expect(store.entitlements()).toEqual([]);
      answers['entitlements'] = {
        purchases: [nativePurchase({ expiresAt: undefined, quantity: 0 })],
      };
      listeners['angularLynxPurchases']!();
      await settle();
      expect(store.entitlements()).toEqual([
        {
          id: '2000000123',
          productId: 'pro_monthly',
          purchasedAt: new Date(Date.UTC(2026, 11, 1)),
          token: 'signed-transaction',
          quantity: 1,
        },
      ]);
    });

    it('reads them again as the app comes back to the front', async () => {
      await create();
      calls = [];
      active.set(false);
      TestBed.tick();
      await settle();
      expect(calls).toEqual([]);
      active.set(true);
      TestBed.tick();
      await settle();
      expect(calls.map((c) => c.method)).toEqual(['entitlements']);
    });

    it('leaves out purchases the shell handed over malformed', async () => {
      answers['entitlements'] = {
        purchases: [nativePurchase(), { id: 'x' }, null, 'y'],
      };
      const store = await create();
      expect(store.entitlements().map((p) => p.id)).toEqual(['2000000123']);
    });

    it('is empty for an answer without purchases', async () => {
      answers['entitlements'] = { purchases: 'nope' };
      const store = await create();
      expect(store.entitlements()).toEqual([]);
    });

    it('keeps the later read when an earlier one answers after it', async () => {
      const waiting: Callback[] = [];
      stubHost({
        module: {
          entitlements: (done: Callback) => waiting.push(done),
        },
      });
      const store = await create();
      listeners['angularLynxPurchases']!();
      await settle();
      expect(waiting).toHaveLength(2);
      waiting[1]!({ purchases: [nativePurchase({ id: 'later' })] });
      await settle();
      waiting[0]!({ purchases: [nativePurchase({ id: 'earlier' })] });
      await settle();
      expect(store.entitlements().map((p) => p.id)).toEqual(['later']);
    });

    it('keeps an earlier read when a later one fails', async () => {
      const waiting: Callback[] = [];
      stubHost({
        module: {
          entitlements: (done: Callback) => waiting.push(done),
        },
      });
      const store = await create();
      listeners['angularLynxPurchases']!();
      await settle();
      expect(waiting).toHaveLength(2);
      waiting[1]!({ error: 'network', message: 'Offline.' });
      await settle();
      waiting[0]!({ purchases: [nativePurchase({ id: 'earlier' })] });
      await settle();
      expect(store.entitlements().map((p) => p.id)).toEqual(['earlier']);
    });

    it('keeps what it knows when a read fails', async () => {
      answers['entitlements'] = { purchases: [nativePurchase()] };
      const store = await create();
      answers['entitlements'] = { error: 'network', message: 'Offline.' };
      listeners['angularLynxPurchases']!();
      await settle();
      expect(store.entitlements()).toHaveLength(1);
    });

    it('stays empty where the host has no module', async () => {
      stubHost({ module: null });
      const store = await create();
      expect(store.entitlements()).toEqual([]);
    });

    it('still reads them without global events', async () => {
      stubHost({ emitter: null });
      answers['entitlements'] = { purchases: [nativePurchase()] };
      const store = await create();
      expect(store.entitlements()).toHaveLength(1);
    });

    it('reads them, and is destroyed, when the global events fail', async () => {
      answers['entitlements'] = { purchases: [nativePurchase()] };
      // A background thread whose emitter throws, as one torn down mid-call.
      vi.stubGlobal('lynx', {
        getJSModule: () => ({
          addListener: () => {
            throw new Error('No thread.');
          },
          removeListener: () => {
            throw new Error('No thread.');
          },
        }),
      });
      const store = await create();
      expect(store.entitlements()).toHaveLength(1);
      TestBed.resetTestingModule();
      await settle();
    });

    it('dates a purchase the shell gave no time at 1970', async () => {
      answers['entitlements'] = {
        purchases: [nativePurchase({ purchasedAt: undefined })],
      };
      const store = await create();
      expect(store.entitlements()[0]!.purchasedAt.getTime()).toBe(0);
    });

    it('stops listening, and reading, once the app is destroyed', async () => {
      await create();
      const listener = listeners['angularLynxPurchases']!;
      TestBed.resetTestingModule();
      await settle();
      expect(listeners['angularLynxPurchases']).toBeUndefined();
      calls = [];
      listener();
      await settle();
      expect(calls).toEqual([]);
    });
  });

  describe('products()', () => {
    it('reads the products from the store, each ID once', async () => {
      answers['products'] = {
        products: [
          {
            id: 'coins_100',
            type: 'oneTime',
            title: '100 coins',
            description: 'A bag of coins',
            displayPrice: '£0.99',
            price: 0.99,
            currency: 'GBP',
          },
          {
            id: 'pro_monthly',
            type: 'subscription',
            title: 'Pro',
            description: 'Everything',
            displayPrice: '£4.99',
            price: 4.99,
            currency: 'GBP',
            subscriptionPeriod: { unit: 'month', value: 1 },
          },
        ],
      };
      const store = await create();
      const products = await store.products([
        'coins_100',
        'pro_monthly',
        'coins_100',
      ]);
      expect(calls.at(-1)).toEqual({
        method: 'products',
        arg: { ids: ['coins_100', 'pro_monthly'] },
      });
      expect(products).toEqual([
        {
          id: 'coins_100',
          type: 'oneTime',
          title: '100 coins',
          description: 'A bag of coins',
          displayPrice: '£0.99',
          price: 0.99,
          currency: 'GBP',
        },
        {
          id: 'pro_monthly',
          type: 'subscription',
          title: 'Pro',
          description: 'Everything',
          displayPrice: '£4.99',
          price: 4.99,
          currency: 'GBP',
          subscriptionPeriod: { unit: 'month', value: 1 },
        },
      ]);
    });

    it('fills in what a product left out, and drops a malformed one', async () => {
      answers['products'] = {
        products: [
          { id: 'bare' },
          { id: 'odd', type: 'subscription', subscriptionPeriod: 'P1M' },
          { title: 'no id' },
        ],
      };
      const store = await create();
      expect(await store.products(['bare', 'odd'])).toEqual([
        {
          id: 'bare',
          type: 'oneTime',
          title: '',
          description: '',
          displayPrice: '',
          price: 0,
          currency: '',
        },
        {
          id: 'odd',
          type: 'subscription',
          title: '',
          description: '',
          displayPrice: '',
          price: 0,
          currency: '',
        },
      ]);
    });

    it('resolves with none for an answer without products', async () => {
      const store = await create();
      expect(await store.products(['coins_100'])).toEqual([]);
    });

    it('rejects anything but product IDs before asking', async () => {
      const store = await create();
      calls = [];
      await expect(store.products([''])).rejects.toThrow(TypeError);
      await expect(store.products('coins' as never)).rejects.toThrow(TypeError);
      await expect(store.products([1 as never])).rejects.toThrow(TypeError);
      expect(calls).toEqual([]);
    });

    it('rejects with unavailable where the host has no module', async () => {
      stubHost({ module: null });
      const store = await create();
      const error = await reject(store.products(['coins_100']));
      expect(error).toBeInstanceOf(PurchaseError);
      expect(error.code).toBe('unavailable');
      expect(error.name).toBe('PurchaseError');
    });

    it("rejects with the shell's code and message", async () => {
      answers['products'] = { error: 'network', message: 'Offline.' };
      const store = await create();
      const error = await reject(store.products(['coins_100']));
      expect(error.code).toBe('network');
      expect(error.message).toBe('Offline.');
    });

    it("keeps the shell's busy, from another instance's open purchase", async () => {
      answers['purchase'] = {
        error: 'busy',
        message: 'Another purchase is still open.',
      };
      const store = await create();
      const error = await reject(store.purchase('pro_monthly'));
      expect(error.code).toBe('busy');
    });

    it('reads a code it does not know as failed', async () => {
      answers['products'] = { error: 'somethingNew' };
      const store = await create();
      const error = await reject(store.products(['coins_100']));
      expect(error.code).toBe('failed');
      expect(error.message).toBe('The store failed without saying why.');
    });
  });

  describe('purchase()', () => {
    it('resolves with the purchase, and reads the entitlements again', async () => {
      const store = await create();
      answers['purchase'] = {
        status: 'purchased',
        purchase: nativePurchase(),
      };
      answers['entitlements'] = { purchases: [nativePurchase()] };
      const result = await store.purchase('pro_monthly');
      expect(calls.find((c) => c.method === 'purchase')).toEqual({
        method: 'purchase',
        arg: { productId: 'pro_monthly' },
      });
      expect(result).toEqual({
        status: 'purchased',
        purchase: expect.objectContaining({ id: '2000000123' }),
      });
      await settle();
      expect(store.entitlements()).toHaveLength(1);
    });

    it('resolves as pending or canceled', async () => {
      const store = await create();
      answers['purchase'] = { status: 'pending' };
      expect(await store.purchase('pro_monthly')).toEqual({
        status: 'pending',
      });
      answers['purchase'] = { status: 'canceled' };
      expect(await store.purchase('pro_monthly')).toEqual({
        status: 'canceled',
      });
    });

    it('rejects with failed for an answer it can not read', async () => {
      const store = await create();
      answers['purchase'] = { status: 'purchased', purchase: { id: 'x' } };
      expect((await reject(store.purchase('pro_monthly'))).code).toBe('failed');
      answers['purchase'] = {};
      expect((await reject(store.purchase('pro_monthly'))).code).toBe('failed');
    });

    it('rejects with busy while another purchase is open', async () => {
      let open: Callback | undefined;
      stubHost({
        module: {
          entitlements: (done: Callback) => done({}),
          purchase: (_: unknown, done: Callback) => (open = done),
        },
      });
      const store = await create();
      const first = store.purchase('pro_monthly');
      const error = await reject(store.purchase('coins_100'));
      expect(error.code).toBe('busy');
      open!({ status: 'canceled' });
      expect(await first).toEqual({ status: 'canceled' });
      // Once it ends, the next can start.
      const next = store.purchase('coins_100');
      open!({ status: 'canceled' });
      expect(await next).toEqual({ status: 'canceled' });
    });

    it("rejects with the shell's code, and lets the next one start", async () => {
      const store = await create();
      answers['purchase'] = { error: 'alreadyOwned', message: 'Owned.' };
      expect((await reject(store.purchase('pro_monthly'))).code).toBe(
        'alreadyOwned',
      );
      answers['purchase'] = { status: 'canceled' };
      expect(await store.purchase('pro_monthly')).toEqual({
        status: 'canceled',
      });
    });

    it('rejects a missing product ID before asking', async () => {
      const store = await create();
      await expect(store.purchase('')).rejects.toThrow(TypeError);
    });

    it('rejects with unavailable where the host has no module', async () => {
      stubHost({ module: null });
      const store = await create();
      expect((await reject(store.purchase('pro_monthly'))).code).toBe(
        'unavailable',
      );
    });
  });

  describe('finish()', () => {
    const purchase = {
      id: '2000000123',
      productId: 'coins_100',
      purchasedAt: new Date(0),
      token: 'token',
      quantity: 1,
    };

    it('consumes a purchase, and reads the entitlements again', async () => {
      answers['entitlements'] = { purchases: [nativePurchase()] };
      const store = await create();
      answers['entitlements'] = { purchases: [] };
      await store.finish(purchase, { consume: true });
      expect(calls.find((c) => c.method === 'finish')).toEqual({
        method: 'finish',
        arg: {
          id: '2000000123',
          productId: 'coins_100',
          token: 'token',
          consume: true,
        },
      });
      expect(store.entitlements()).toEqual([]);
    });

    it('leaves a consumed purchase out, though a read from before it answers after and the next fails', async () => {
      const waiting: Callback[] = [];
      stubHost({
        module: {
          entitlements: (done: Callback) => waiting.push(done),
          finish: (_: unknown, done: Callback) => done({}),
        },
      });
      const store = await create();
      waiting.shift()!({
        purchases: [nativePurchase(), nativePurchase({ id: 'other' })],
      });
      await settle();
      // A read starts, such as the one a purchase makes, then the consume.
      listeners['angularLynxPurchases']!();
      await settle();
      const finished = store.finish(purchase, { consume: true });
      await settle();
      expect(store.entitlements().map((p) => p.id)).toEqual(['other']);

      waiting[1]!({ error: 'network', message: 'Offline.' });
      await finished;
      waiting[0]!({
        purchases: [nativePurchase(), nativePurchase({ id: 'other' })],
      });
      await settle();
      expect(store.entitlements().map((p) => p.id)).toEqual(['other']);
    });

    it('resolves when the shell answers with nothing', async () => {
      const store = await create();
      answers['finish'] = () => undefined;
      await expect(store.finish(purchase)).resolves.toBeUndefined();
    });

    it('only marks it delivered without consume', async () => {
      const store = await create();
      await store.finish(purchase);
      expect(calls.find((c) => c.method === 'finish')?.arg).toEqual(
        expect.objectContaining({ consume: false }),
      );
    });

    it('rejects anything but a purchase before asking', async () => {
      const store = await create();
      calls = [];
      await expect(store.finish(null as never)).rejects.toThrow(TypeError);
      await expect(store.finish({ id: 'x' } as never)).rejects.toThrow(
        TypeError,
      );
      expect(calls).toEqual([]);
    });

    it("rejects with the shell's code", async () => {
      const store = await create();
      answers['finish'] = { error: 'notFound', message: 'Consumed.' };
      expect((await reject(store.finish(purchase))).code).toBe('notFound');
    });
  });

  describe('restore()', () => {
    it('sets the entitlements the store answers with', async () => {
      const store = await create();
      answers['restore'] = { purchases: [nativePurchase()] };
      await store.restore();
      expect(store.entitlements()).toHaveLength(1);
    });

    it('wins over a read that answers after it', async () => {
      const waiting: Callback[] = [];
      stubHost({
        module: {
          entitlements: (done: Callback) => waiting.push(done),
          restore: (done: Callback) =>
            done({ purchases: [nativePurchase({ id: 'restored' })] }),
        },
      });
      const store = await create();
      await store.restore();
      waiting[0]!({ purchases: [] });
      await settle();
      expect(store.entitlements().map((p) => p.id)).toEqual(['restored']);
    });

    it('rejects with unavailable where the host has no module', async () => {
      stubHost({ module: null });
      const store = await create();
      expect((await reject(store.restore())).code).toBe('unavailable');
    });
  });

  it('answers unavailable in the web preview, without calling a shell', async () => {
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    const store = await create();
    expect(calls).toEqual([]);
    expect((await reject(store.products(['x']))).code).toBe('unavailable');
  });
});
