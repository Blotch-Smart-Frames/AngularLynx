import { resolveTiming } from './animation-timing';
import { setAnimationTimingResolver } from './optional-animation-timing';

/**
 * @internal Brings in the resolver of animation and transition timings that
 * hold a `var()` (see optional-animation-timing.ts). The build calls it at
 * the top of every main-thread module with an `animate.enter` or an
 * `animate.leave`, or that names `getComputedStyle`. Calling it again
 * changes nothing.
 */
export const ɵenableAnimationTiming = (): void => {
  setAnimationTimingResolver(resolveTiming);
};
