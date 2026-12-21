import { DestroyRef, ErrorHandler, inject } from '@angular/core';
import type { Subscriber } from 'rxjs';

/**
 * Completes every subscriber of a service's event stream, as a component's
 * outputs complete when it's destroyed: subscriptions that didn't end with
 * their own DestroyRef end with the app.
 *
 * One whose teardown throws mustn't keep the others open, so the errors are
 * reported once every subscriber has completed: an ErrorHandler that throws
 * too then leaves none open. Completing runs each subscription's teardown,
 * which takes it out of `subscribers`, so this goes over a copy.
 */
export const completeSubscribers = <T>(
  subscribers: ReadonlySet<Subscriber<T>>,
  errorHandler: ErrorHandler,
): void => {
  const errors: unknown[] = [];
  for (const subscriber of Array.from(subscribers)) {
    try {
      subscriber.complete();
    } catch (error) {
      errors.push(error);
    }
  }
  for (const error of errors) errorHandler.handleError(error);
};

/**
 * What the service completes its subscriptions with when the app is
 * destroyed, or null when it's made outside an injection context, with
 * `new`. Angular has no public check for one, and `inject()` throws outside
 * it.
 */
export const currentTeardown = (): {
  readonly destroyRef: DestroyRef;
  readonly errorHandler: ErrorHandler;
} | null => {
  try {
    return {
      destroyRef: inject(DestroyRef),
      errorHandler: inject(ErrorHandler),
    };
  } catch {
    return null;
  }
};
