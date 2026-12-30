import { inject } from '@angular/core';
import { Router, type Routes } from '@angular/router';
import { pokedexBench } from './bench/busy-pokedex.ts';
import { FavoritesPage } from './pages/favorites.ts';
import { Mount } from './pages/mount.ts';
import { Pokedex } from './pages/pokedex.ts';
import { PokemonSheet } from './pages/pokemon-sheet.ts';
import { Rows } from './pages/rows.ts';
import { Tabs } from './pages/tabs.ts';
import { launchBenchScreen } from './startup/app-startup.ts';

/**
 * A screen of bench/ to launch straight into, such as `mount?kind=view&count=1500`. The launch's
 * comes first: the harnesses name it as they launch the app (BENCH_SCREEN in its environment on
 * iOS, the debug.bench.screen system property on Android), so one build opens on every screen
 * (startup/app-startup.ts). Without it, the one fixed when Metro bundles
 * (EXPO_PUBLIC_BENCH_SCREEN), for a launch with nothing to say which, from the home screen.
 * Neither, and the app starts on the tabs as the reference does.
 */
const BENCH_SCREEN =
  launchBenchScreen() || process.env.EXPO_PUBLIC_BENCH_SCREEN;

/**
 * A `pokedex` screen is the Pokédex itself, with the benchmark's row markers and busy slices
 * (bench/busy-pokedex.ts): the tabs, as on a plain launch.
 */
const REDIRECT = BENCH_SCREEN && !pokedexBench() ? BENCH_SCREEN : '';

export const routes: Routes = [
  REDIRECT
    ? {
        // The first navigation is redirected before any route is activated, so the tabs, the
        // list and its requests never exist in this launch.
        path: '',
        pathMatch: 'full',
        redirectTo: () =>
          inject(Router).parseUrl(`/bench/${REDIRECT.replace(/^\/+/, '')}`),
      }
    : {
        path: '',
        component: Tabs,
        children: [
          { path: '', component: Pokedex },
          { path: 'favorites', component: FavoritesPage },
        ],
      },
  { path: 'pokemon/:id', component: PokemonSheet },
  { path: 'bench/mount', component: Mount },
  { path: 'bench/rows', component: Rows },
];
