import type { resolveTiming } from './animation-timing';

/**
 * Resolves an animation or transition timing that holds a `var()`
 * (animation-timing.ts), which only `getComputedStyle()` asks for: Angular
 * reads how long an `animate.enter` or `animate.leave` runs with it.
 *
 * `ɵenableAnimationTiming()` sets it (enable-animation-timing.ts), and the
 * build calls that at the top of every main-thread module with an
 * `animate.enter` or an `animate.leave`, or that names `getComputedStyle`.
 * Until then it's null, so it isn't in the main-thread script of an app with
 * neither: PrimJS reads that script whole as it loads it (#707).
 */
let resolver: typeof resolveTiming | null = null;

export const setAnimationTimingResolver = (
  newResolver: typeof resolveTiming | null,
): void => {
  resolver = newResolver;
};

/**
 * The resolver, or null in an app that never asks for a timing. Code that
 * reaches `getComputedStyle()` by a name built at runtime gets there without
 * it, and is told no animation, as for any timing the runtime can't tell.
 */
export const animationTimingResolver = (): typeof resolveTiming | null =>
  resolver;
