import type { Routes } from '@angular/router';
import { POKEDEX_BENCH } from './data/bench';
import { BENCH_SCREEN } from './data/config';
import { FavoritesPage } from './pages/favorites';
import { Mount } from './pages/mount';
import { Pokedex } from './pages/pokedex';
import { Tabs } from './pages/tabs';

/**
 * The template's tabs, holding the reference's two. Every screen is imported here rather than
 * loaded lazily, so the launch fetches no extra script, as in the other ports.
 */
export const routes: Routes = [
  // A `pokedex` screen is the Pokédex itself, with the benchmark's row markers and busy slices
  // (data/bench.ts): the tabs, as on a plain launch.
  BENCH_SCREEN && !POKEDEX_BENCH
    ? // The first navigation is redirected before any route is activated, so the tabs, the list
      // and its requests never exist in this launch.
      { path: '', pathMatch: 'full', redirectTo: `/bench/${BENCH_SCREEN}` }
    : { path: '', pathMatch: 'full', redirectTo: '/tabs/pokedex' },
  {
    path: 'tabs',
    component: Tabs,
    children: [
      { path: 'pokedex', component: Pokedex },
      { path: 'favorites', component: FavoritesPage },
    ],
  },
  { path: 'bench/mount', component: Mount },
];
