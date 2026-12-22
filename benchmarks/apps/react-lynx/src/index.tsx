import { root } from '@lynx-js/react';

import { App } from './App';
import { pokedexBench, startBusy } from './lib/bench';

// The busy Pokédex from the launch on (benchmarks/SPEC.md, "Busy Pokédex"):
// the background thread's first slice runs before it renders anything. The
// main thread draws the first screen on its own meanwhile.
if (__BACKGROUND__) {
  const bench = pokedexBench();
  if (bench?.from === 'launch') startBusy(bench.busy, true);
}

root.render(<App />);
