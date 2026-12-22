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

/**
 * What a launch on a `pokedex` screen asks of the Pokédex
 * (benchmarks/SPEC.md, "Busy Pokédex"), or null for a plain launch:
 *
 * Every row draws the probe's row marker on such a launch, so the probe can
 * tell how much of the list is blank while it scrolls (`pokedex` alone does
 * only that), and:
 *
 * - `busy`: the length of each busy slice of the app's own thread, in ms (0
 *   for none). The thread spends that long busy, lets whatever's waiting run,
 *   then starts the next, until the process ends;
 * - `from`: when the slices start: `drawn`, once the Pokédex is fully drawn,
 *   while the scroll test swipes, or `launch`, before the app renders
 *   anything.
 *
 * Parsed by hand, as the other screens' queries are by the router.
 */
export const pokedexBench = (): {
  readonly busy: number;
  readonly from: 'drawn' | 'launch';
} | null => {
  const [name, query = ''] = benchScreen().split('?');
  if (name !== 'pokedex') return null;
  const params: Record<string, string> = {};
  for (const pair of query.split('&')) {
    const [key = '', value = ''] = pair.split('=');
    if (key) params[key] = value;
  }
  const busy = Number(params['busy'] ?? 0);
  return {
    busy: Number.isFinite(busy) && busy > 0 ? busy : 0,
    from: params['from'] === 'launch' ? 'launch' : 'drawn',
  };
};
