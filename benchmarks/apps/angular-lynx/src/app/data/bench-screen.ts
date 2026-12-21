/**
 * The benchmark screen to open on instead of the tabs, such as
 * `mount?kind=view&count=1500`, or empty for the Pokédex.
 *
 * The launch's comes first: the iOS harnesses launch the app with
 * BENCH_SCREEN in its environment, which the benchmark's probe hands to the
 * page as the `benchScreen` global prop (harness/probe/BenchProbe.m,
 * "Screen"), so one build opens on every screen. Without it, the build's
 * (BENCH_SCREEN in lynx.config.mts), for the Android harnesses, which
 * launch the app with nothing to say which screen.
 */
export const benchScreen = (): string => {
  const props =
    typeof lynx === 'undefined'
      ? undefined
      : (lynx.__globalProps as Record<string, unknown> | undefined);
  const launched = props?.['benchScreen'];
  return typeof launched === 'string' && launched ? launched : BENCH_SCREEN;
};
