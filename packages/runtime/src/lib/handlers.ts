import { currentTeardown } from './complete-subscribers';

/** The functions an app gave a service to call. */
export type Handlers<Handler> = Set<{ readonly handler: Handler }>;

/**
 * Adds `handler` until the function this returns is called, or until the
 * component or service that's being made is destroyed.
 */
export const addHandler = <Handler>(
  handlers: Handlers<Handler>,
  handler: Handler,
): (() => void) => {
  // One of its own for each call, so the same function given twice is called
  // twice, until both are removed.
  const entry = { handler };
  handlers.add(entry);
  const drop = () => void handlers.delete(entry);
  const unregister = currentTeardown()?.destroyRef.onDestroy(drop);
  return () => {
    unregister?.();
    drop();
  };
};
