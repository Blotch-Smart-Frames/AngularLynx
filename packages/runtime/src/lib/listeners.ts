/**
 * One subscriber's place in a Listeners set, which it gives up with
 * `unsubscribe()`. Shaped like Angular's OutputRefSubscription.
 */
export type ListenerSubscription = {
  unsubscribe(): void;
};

/**
 * The runtime's own events between modules, such as a host update or a color
 * scheme change. These fire outside Angular, often before any app exists, so
 * no signal effect could hear them in time, and an RxJS `Subject` would hold
 * RxJS in every app's bundle for plumbing no app sees.
 */
export type Listeners<T> = {
  /** Calls `listener` with each value emitted from now until it unsubscribes. */
  subscribe(listener: (value: T) => void): ListenerSubscription;
  /** Calls every subscriber with `value`. */
  emit(value: T): void;
};

/**
 * Makes a Listeners set. It delivers as the `Subject` it replaced did, which
 * is what its readers rely on:
 *
 * - each subscriber is called before `emit()` returns, in the order they
 *   subscribed, and nothing is replayed to a later one;
 * - one subscribed during an emit hears only the next one, and one
 *   unsubscribed during an emit isn't called for it;
 * - a function subscribed twice is called twice;
 * - a subscriber that throws keeps its place and doesn't stop the others or
 *   the emit. Its error is thrown again from a timer, as RxJS does, which is
 *   how it reaches the window's `error` event and so the app's ErrorHandler
 *   (see uncaught-errors.ts).
 *
 * A function rather than a class, so a module can make its set at the top
 * level with a `#__PURE__` call: the bundler then drops a set nothing reads,
 * where it would keep a `new` (see side-effects.test.ts).
 */
export const listeners = <T>(): Listeners<T> => {
  // An entry per subscription rather than the function itself, so the same
  // function subscribed twice is two entries, each ended on its own.
  const entries = new Set<{ readonly listener: (value: T) => void }>();
  return {
    subscribe: (listener) => {
      const entry = { listener };
      entries.add(entry);
      return { unsubscribe: () => void entries.delete(entry) };
    },
    emit: (value) => {
      // A copy, so a subscriber added by another during this emit waits for
      // the next one; the `has()` check skips one removed during it.
      for (const entry of Array.from(entries)) {
        if (!entries.has(entry)) continue;
        try {
          entry.listener(value);
        } catch (error) {
          setTimeout(() => {
            throw error;
          });
        }
      }
    },
  };
};
