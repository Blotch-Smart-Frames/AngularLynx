import type { ErrorHandler } from '@angular/core';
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
