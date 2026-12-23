import {
  launchBenchScreen,
  launchPokedexBench,
} from '@/modules/app-startup-module';

// A benchmark launch opens straight on one of its screens, e.g.
// "mount?kind=view&count=1500". The iOS harnesses name it in the app's
// environment (BENCH_SCREEN, which the startup module hands over), so one
// build opens on every screen; otherwise EXPO_PUBLIC_BENCH_SCREEN, inlined at
// build time, for the harnesses that launch the app with nothing to say which
// (a launch from the home screen, Android). expo-router calls this with the root URL on a plain
// launch too, and resolves the result before it renders anything, so the tabs
// (and the list's fetch) never mount on such a launch.
const BENCH_SCREEN = process.env.EXPO_PUBLIC_BENCH_SCREEN;

export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}) {
  const screen = initial ? launchBenchScreen() || BENCH_SCREEN : '';
  // A `pokedex` screen is the Pokédex itself, with the benchmark's row
  // markers and busy slices (lib/bench.ts): the tabs, as on a plain launch.
  if (screen && !launchPokedexBench()) {
    return `/bench/${screen}`;
  }
  return path;
}
