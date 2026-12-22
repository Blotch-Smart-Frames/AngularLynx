import { launchBenchScreen } from '../startup/app-startup.ts';

/**
 * The row marker: a 1px strip down each row of the Pokédex on a `pokedex` launch, which the
 * benchmark's probe (benchmarks/harness/probe) looks for to tell a drawn row from a blank one
 * (benchmarks/SPEC.md, "Blank"). Near enough to white not to show.
 */
export const SENTINEL_ROW = '#fefefd';

/** What a `pokedex` screen asks of the Pokédex: see `pokedexBench`. */
export type PokedexBench = {
  readonly busy: number;
  readonly from: 'drawn' | 'launch';
};

/**
 * What a `pokedex` screen, such as `pokedex?busy=100&from=launch`, asks of the Pokédex
 * (benchmarks/SPEC.md, "Busy Pokédex"), or null for any other screen. Every row draws the row
 * marker on such a launch (`pokedex` alone does only that), and `busy` is the length of each busy
 * slice of the JavaScript thread, in ms (0 for none), from `from`: `drawn`, once the Pokédex is
 * fully drawn, or `launch`, before Angular Native mounts the app.
 */
export const parsePokedexBench = (screen: string): PokedexBench | null => {
  const [name, query = ''] = screen.replace(/^\/+/, '').split('?');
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

let launched: PokedexBench | null | undefined;

/**
 * The busy Pokédex this launch asked for, or null: the launch's screen (BENCH_SCREEN, which the
 * startup module hands over) or else the build's (EXPO_PUBLIC_BENCH_SCREEN), as the routes read
 * them. Read once, the first time it's asked.
 */
export const pokedexBench = (): PokedexBench | null => {
  if (launched === undefined) {
    launched = parsePokedexBench(
      launchBenchScreen() || (process.env.EXPO_PUBLIC_BENCH_SCREEN ?? ''),
    );
  }
  return launched;
};

let busySlices = false;

/**
 * The busy Pokédex's load: from now until the process ends, slices of `ms` milliseconds of the
 * thread doing nothing else, each started by a timer, so whatever was waiting runs between two (a
 * row the list asks for, a response, an event). Here that's React Native's JavaScript thread,
 * where Angular Native runs the whole app, Angular and its renderer both. Once per process. `now`
 * runs the first slice before returning, for a launch busy from the start; otherwise it waits for
 * the thread's next turn.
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
