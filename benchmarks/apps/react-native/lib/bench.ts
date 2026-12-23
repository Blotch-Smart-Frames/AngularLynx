// The colors the benchmark's probe watches for (benchmarks/harness/probe):
// a native view's background set to one of them is a change the harness
// times. Nothing else in the app uses them.
export const SENTINEL_A = '#fe0102';
export const SENTINEL_B = '#0201fe';

/** The busy screen's moving box, which the probe follows frame by frame. */
export const SENTINEL_MOVER = '#01fe02';

/**
 * The row marker: a 1px strip down each row of the Pokédex on a `pokedex`
 * launch, which the probe looks for to tell a drawn row from a blank one
 * (benchmarks/SPEC.md, "Blank"). Near enough to white not to show.
 */
export const SENTINEL_ROW = '#fefefd';

/**
 * What a launch on a `pokedex` screen asks of the Pokédex
 * (benchmarks/SPEC.md, "Busy Pokédex"), or null for a plain launch. Every
 * row draws the row marker on such a launch (`pokedex` alone does only
 * that), and `busy` is the length of each busy slice of the JavaScript
 * thread, in ms (0 for none), from `from`: `drawn`, once the Pokédex is
 * fully drawn, or `launch`, before anything renders.
 */
export const pokedexBench = (
  screen: string,
): { busy: number; from: 'drawn' | 'launch' } | null => {
  const [name, query = ''] = screen.split('?');
  if (name !== 'pokedex') return null;
  const params: Record<string, string> = {};
  for (const pair of query.split('&')) {
    const [key = '', value = ''] = pair.split('=');
    if (key) params[key] = value;
  }
  const busy = Number(params.busy ?? 0);
  return {
    busy: Number.isFinite(busy) && busy > 0 ? busy : 0,
    from: params.from === 'launch' ? 'launch' : 'drawn',
  };
};

let busySlices = false;

/**
 * The busy Pokédex's load: from now until the process ends, slices of `ms`
 * milliseconds of the JavaScript thread doing nothing else, each started by
 * a timer, so whatever was waiting runs between two (a render, a response,
 * a scroll event). Once per process. `now` runs the first slice before
 * returning.
 */
export const startBusy = (ms: number, now = false): void => {
  if (busySlices || ms <= 0) return;
  busySlices = true;
  const slice = (): void => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // Busy on purpose.
    }
    setTimeout(slice, 0);
  };
  if (now) slice();
  else setTimeout(slice, 0);
};
