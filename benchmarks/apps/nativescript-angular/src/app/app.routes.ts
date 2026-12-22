import type { Routes } from '@angular/router';
import { BENCH_SCREEN, POKEDEX_BENCH } from './data/bench';
import { Mount } from './pages/mount';
import { Tabs } from './pages/tabs';

export const routes: Routes = [
  // A `pokedex` screen is the Pokédex itself, with the benchmark's row markers and busy slices
  // (data/bench.ts): the tabs, as on a plain launch.
  BENCH_SCREEN && !POKEDEX_BENCH
    ? // The first navigation is redirected before any route is activated, so the tabs, the list
      // and its requests never exist in this launch.
      { path: '', pathMatch: 'full', redirectTo: `/bench/${BENCH_SCREEN}` }
    : { path: '', component: Tabs },
  { path: 'bench/mount', component: Mount },
];
