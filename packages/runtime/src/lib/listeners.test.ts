import { afterEach, describe, expect, it, vi } from 'vitest';
import { listeners } from './listeners';

// How host updates reach their subscribers through it is pinned in
// data-flow/host-updates.test.ts; these cover the set on its own.
describe('listeners()', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('calls each subscriber with the value, in the order they subscribed', () => {
    const set = listeners<number>();
    const calls: string[] = [];
    set.subscribe((value) => calls.push(`a${value}`));
    set.subscribe((value) => calls.push(`b${value}`));

    set.emit(1);

    expect(calls).toEqual(['a1', 'b1']);
  });

  it('emits nothing to a set with no subscribers', () => {
    expect(() => listeners<void>().emit()).not.toThrow();
  });

  it('skips a subscriber unsubscribed during the emit, and waits for the next emit to call one subscribed during it', () => {
    const set = listeners<number>();
    const later = vi.fn();
    const removed = vi.fn();
    let removedSubscription: { unsubscribe(): void } | undefined;
    set.subscribe(() => {
      removedSubscription?.unsubscribe();
      set.subscribe(later);
    });
    removedSubscription = set.subscribe(removed);

    set.emit(1);
    expect(removed).not.toHaveBeenCalled();
    expect(later).not.toHaveBeenCalled();

    set.emit(2);
    expect(later).toHaveBeenCalledWith(2);
  });

  it('throws a subscriber’s error from a timer and goes on to the next', () => {
    vi.useFakeTimers();
    const set = listeners<void>();
    const error = new Error('listener failed');
    const next = vi.fn();
    set.subscribe(() => {
      throw error;
    });
    set.subscribe(next);

    set.emit();

    expect(next).toHaveBeenCalledTimes(1);
    expect(() => vi.runAllTimers()).toThrow(error);
  });
});
