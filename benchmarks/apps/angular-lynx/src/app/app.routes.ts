import { inject } from '@angular/core';
import { Router, type Routes } from '@angular/router';

import { benchScreen, pokedexBench } from './data/bench-screen';

/**
 * The tabs, the detail sheet over them, and the benchmark's screens (mount,
 * tap, update, busy and rows). Every screen is loaded lazily.
 */
export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    // A benchmark launch opens on its screen instead (data/bench-screen.ts):
    // the redirect happens before anything is loaded, so the tabs aren't
    // built and the list fetches nothing.
    // A `pokedex` screen is the Pokédex itself, with the benchmark's row
    // markers and busy slices (data/bench-screen.ts, pokedexBench).
    redirectTo: () => {
      const screen = benchScreen();
      return screen && !pokedexBench()
        ? inject(Router).parseUrl(`/bench/${screen}`)
        : 'pokedex';
    },
  },
  {
    path: 'bench/mount',
    loadComponent: () => import('./screens/mount').then((m) => m.Mount),
  },
  {
    path: 'bench/tap',
    loadComponent: () => import('./screens/tap').then((m) => m.Tap),
  },
  {
    path: 'bench/update',
    loadComponent: () => import('./screens/update').then((m) => m.Update),
  },
  {
    path: 'bench/busy',
    loadComponent: () => import('./screens/busy').then((m) => m.Busy),
  },
  {
    path: 'bench/rows',
    loadComponent: () => import('./screens/rows').then((m) => m.Rows),
  },
  {
    // Shown over whatever the primary outlet shows, as the original's form
    // sheet is over the tabs: `/pokedex(sheet:pokemon/25)`.
    path: 'pokemon/:id',
    outlet: 'sheet',
    loadComponent: () =>
      import('./screens/pokemon-sheet').then((m) => m.PokemonSheet),
  },
  {
    // The tabs: each route under it is one, which <lynx-tab-outlet> keeps.
    path: '',
    loadComponent: () => import('./screens/tabs').then((m) => m.Tabs),
    children: [
      {
        path: 'pokedex',
        loadComponent: () => import('./screens/pokedex').then((m) => m.Pokedex),
      },
      {
        path: 'favorites',
        loadComponent: () =>
          import('./screens/favorites').then((m) => m.FavoritesScreen),
      },
    ],
  },
];
