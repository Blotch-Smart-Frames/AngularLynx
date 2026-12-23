// First, so it runs before the runtime's modules: in a rows build it wraps
// Lynx's element functions to time Angular Native's benchmark (see
// screens/rows.ts), and does nothing in any other.
import './app/data/rows-instrument';
import { bootstrapApplication } from '@blotch/angular-lynx';
import { App } from './app/app';
import { appConfig } from './app/app.config';
import { startBusy } from './app/data/bench';
import { pokedexBench } from './app/data/bench-screen';

declare const __MAIN_THREAD__: boolean | undefined;

// The busy Pokédex from the launch on (benchmarks/SPEC.md, "Busy Pokédex"):
// its first slice runs before Angular bootstraps. On the main thread only:
// the background thread runs none of the app's code.
const bench =
  typeof __MAIN_THREAD__ !== 'undefined' && __MAIN_THREAD__
    ? pokedexBench()
    : null;
if (bench?.from === 'launch') startBusy(bench.busy, true);

bootstrapApplication(App, appConfig);
