import type { Routes } from '@angular/router';
import { isIOS } from '@nativescript/core';
import { Mount } from './pages/mount';
import { Tabs } from './pages/tabs';

/**
 * The screen the launch asked for: ios_session.py launches the app with BENCH_SCREEN in its
 * environment, so one build opens on every screen. NativeScript reads it from the process's
 * environment directly, before the router's first navigation.
 */
const launched = isIOS
  ? ((NSProcessInfo.processInfo.environment.objectForKey('BENCH_SCREEN') as
      | string
      | null) ?? '')
  : '';

/**
 * A screen of bench/ to launch straight into, such as `mount?kind=view&count=1500`: the launch's,
 * or else the one fixed when webpack bundles (BENCH_SCREEN), for the harnesses that launch the app
 * with nothing to say which (a launch from the home screen, Android). Neither, and the app starts on the tabs as the
 * reference does.
 */
const BENCH_SCREEN = (launched || __BENCH_SCREEN__).replace(/^\/+/, '');

export const routes: Routes = [
  BENCH_SCREEN
    ? // The first navigation is redirected before any route is activated, so the tabs, the list
      // and its requests never exist in this launch.
      { path: '', pathMatch: 'full', redirectTo: `/bench/${BENCH_SCREEN}` }
    : { path: '', component: Tabs },
  { path: 'bench/mount', component: Mount },
];
