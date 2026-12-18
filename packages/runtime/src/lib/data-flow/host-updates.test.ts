import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyGlobalDataUpdate,
  applyInitDataUpdate,
  globalDataUpdates,
  initDataUpdates,
} from './host-updates';

describe('host updates', () => {
  let host: Record<string, unknown>;

  beforeEach(() => {
    host = {};
    (globalThis as any).lynx = host;
  });

  afterEach(() => {
    delete (globalThis as any).lynx;
  });

  describe('applyInitDataUpdate()', () => {
    it('merges the update into lynx.__initData', () => {
      host['__initData'] = { userId: 'abc', theme: 'light' };

      applyInitDataUpdate({ theme: 'dark' }, false);

      expect(host['__initData']).toEqual({ userId: 'abc', theme: 'dark' });
    });

    it('starts from an empty object when resetting', () => {
      host['__initData'] = { userId: 'abc' };

      applyInitDataUpdate({ theme: 'dark' }, true);

      expect(host['__initData']).toEqual({ theme: 'dark' });
    });

    it('starts from an empty object when there is no InitData yet', () => {
      applyInitDataUpdate({ theme: 'dark' }, false);

      expect(host['__initData']).toEqual({ theme: 'dark' });
    });

    it('treats data that is not an object as no change', () => {
      host['__initData'] = { userId: 'abc' };

      applyInitDataUpdate(undefined, false);
      applyInitDataUpdate('text', false);

      expect(host['__initData']).toEqual({ userId: 'abc' });
    });

    it('stores a new object, so signals holding the old one see a change', () => {
      const before = { userId: 'abc' };
      host['__initData'] = before;

      applyInitDataUpdate({}, false);

      expect(host['__initData']).not.toBe(before);
    });

    it('publishes and returns the merged data', () => {
      host['__initData'] = { userId: 'abc' };
      const published: unknown[] = [];
      const subscription = initDataUpdates.subscribe((d) => published.push(d));

      const result = applyInitDataUpdate({ theme: 'dark' }, false);
      subscription.unsubscribe();

      expect(published).toEqual([{ userId: 'abc', theme: 'dark' }]);
      expect(result).toBe(published[0]);
    });
  });

  describe('applyGlobalDataUpdate()', () => {
    it('merges the update into lynx.__globalProps', () => {
      host['__globalProps'] = { theme: 'Light', appLocale: 'en-US' };

      applyGlobalDataUpdate({ theme: 'Dark' });

      expect(host['__globalProps']).toEqual({
        theme: 'Dark',
        appLocale: 'en-US',
      });
    });

    it('starts from an empty object when there are no global props yet', () => {
      applyGlobalDataUpdate({ theme: 'Dark' });

      expect(host['__globalProps']).toEqual({ theme: 'Dark' });
    });

    it('publishes and returns the merged data', () => {
      const published: unknown[] = [];
      const subscription = globalDataUpdates.subscribe((d) =>
        published.push(d),
      );

      const result = applyGlobalDataUpdate({ theme: 'Dark' });
      subscription.unsubscribe();

      expect(published).toEqual([{ theme: 'Dark' }]);
      expect(result).toBe(published[0]);
    });
  });

  // How a published update reaches its subscribers. LynxInitData,
  // LynxGlobalData and the page's safe-area insets and dark class rely on
  // each of these: an update lands before the engine's callback returns, a
  // subscriber that throws can't take the update from the others or fail the
  // engine's callback, and nothing is replayed to a subscriber that comes
  // later (it reads lynx.__globalProps instead).
  describe('delivery', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('reaches every subscriber before the update returns, in the order they subscribed', () => {
      const calls: string[] = [];
      const first = globalDataUpdates.subscribe(() => calls.push('first'));
      const second = globalDataUpdates.subscribe(() => calls.push('second'));

      applyGlobalDataUpdate({ theme: 'Dark' });
      calls.push('returned');
      first.unsubscribe();
      second.unsubscribe();

      expect(calls).toEqual(['first', 'second', 'returned']);
    });

    it("doesn't replay an earlier update to a later subscriber", () => {
      applyInitDataUpdate({ userId: 'abc' }, false);
      const published: unknown[] = [];

      const subscription = initDataUpdates.subscribe((d) => published.push(d));
      subscription.unsubscribe();

      expect(published).toEqual([]);
    });

    it('stops reaching a subscriber once it unsubscribes, and unsubscribing again is harmless', () => {
      const listener = vi.fn();
      const subscription = globalDataUpdates.subscribe(listener);

      applyGlobalDataUpdate({ theme: 'Dark' });
      subscription.unsubscribe();
      subscription.unsubscribe();
      applyGlobalDataUpdate({ theme: 'Light' });

      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('calls a function subscribed twice twice, and once after one of them unsubscribes', () => {
      const listener = vi.fn();
      const first = globalDataUpdates.subscribe(listener);
      const second = globalDataUpdates.subscribe(listener);

      applyGlobalDataUpdate({ theme: 'Dark' });
      first.unsubscribe();
      applyGlobalDataUpdate({ theme: 'Light' });
      second.unsubscribe();

      expect(listener).toHaveBeenCalledTimes(3);
    });

    it('reaches a subscriber added during an update only from the next one', () => {
      const late = vi.fn();
      let lateSubscription: { unsubscribe(): void } | undefined;
      const first = globalDataUpdates.subscribe(() => {
        lateSubscription ??= globalDataUpdates.subscribe(late);
      });

      applyGlobalDataUpdate({ theme: 'Dark' });
      expect(late).not.toHaveBeenCalled();
      applyGlobalDataUpdate({ theme: 'Light' });
      first.unsubscribe();
      lateSubscription?.unsubscribe();

      expect(late).toHaveBeenCalledExactlyOnceWith({ theme: 'Light' });
    });

    it('skips a subscriber that an earlier one unsubscribes during the same update', () => {
      const second = vi.fn();
      let secondSubscription: { unsubscribe(): void } | undefined;
      const first = globalDataUpdates.subscribe(() =>
        secondSubscription?.unsubscribe(),
      );
      secondSubscription = globalDataUpdates.subscribe(second);

      applyGlobalDataUpdate({ theme: 'Dark' });
      first.unsubscribe();

      expect(second).not.toHaveBeenCalled();
    });

    it('lets the others and the update go on when a subscriber throws, keeps that subscriber, and throws its error from a timer', () => {
      vi.useFakeTimers();
      const error = new Error('subscriber failed');
      const failing = vi.fn(() => {
        throw error;
      });
      const other = vi.fn();
      const first = globalDataUpdates.subscribe(failing);
      const second = globalDataUpdates.subscribe(other);

      const result = applyGlobalDataUpdate({ theme: 'Dark' });

      expect(result).toEqual({ theme: 'Dark' });
      expect(other).toHaveBeenCalledTimes(1);
      expect(() => vi.runAllTimers()).toThrow(error);

      applyGlobalDataUpdate({ theme: 'Light' });
      first.unsubscribe();
      second.unsubscribe();
      expect(failing).toHaveBeenCalledTimes(2);
      expect(() => vi.runAllTimers()).toThrow(error);
    });
  });
});
