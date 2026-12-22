import { Platform } from 'react-native';
import { pokedexBench } from '../../lib/bench';
import AppStartupModule from './src/AppStartupModule';

export function reportInitiallyDrawn() {
  if (Platform.OS === 'ios') {
    return AppStartupModule.reportInitiallyDrawn();
  }
}

export function reportFullyDrawn() {
  if (Platform.OS === 'android' || Platform.OS === 'ios') {
    return AppStartupModule.reportFullyDrawn();
  }
}

// The mount benchmark only reads signposts, so Android has nothing to call.
export function reportMountStart() {
  if (Platform.OS === 'ios') {
    return AppStartupModule.reportMountStart();
  }
}

export function reportMountEnd() {
  if (Platform.OS === 'ios') {
    return AppStartupModule.reportMountEnd();
  }
}

// The benchmark screen the launch asked for (BENCH_SCREEN in the app's
// environment, which ios_session.py sets), or '' for none. Android's module
// has no such constant: its harness builds a variant per screen.
export function launchBenchScreen(): string {
  return Platform.OS === 'ios' ? (AppStartupModule.benchScreen ?? '') : '';
}

// The busy Pokédex a `pokedex` launch asks for (lib/bench.ts), or null:
// read once, the first time it's asked.
let launchPokedex: ReturnType<typeof pokedexBench> | undefined;
export function launchPokedexBench() {
  if (launchPokedex === undefined) {
    launchPokedex = pokedexBench(
      launchBenchScreen() || (process.env.EXPO_PUBLIC_BENCH_SCREEN ?? ''),
    );
  }
  return launchPokedex;
}
