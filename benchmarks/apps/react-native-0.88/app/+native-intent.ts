import {
  launchBenchScreen,
  launchPokedexBench,
} from '@/modules/app-startup-module';

// A benchmark launch opens straight on one of its screens, e.g.
// "mount?kind=view&count=1500". The harnesses name it as they launch the app
// (BENCH_SCREEN in its environment on iOS, the debug.bench.screen system
// property on Android; the startup module hands either over), so one build
// opens on every screen; otherwise EXPO_PUBLIC_BENCH_SCREEN, inlined at build
// time, for a launch with nothing to say which, from the home screen.
// expo-router calls this with the root URL on a plain launch too, and resolves
// the result before it renders anything, so the tabs (and the list's fetch)
// never mount on such a launch.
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
