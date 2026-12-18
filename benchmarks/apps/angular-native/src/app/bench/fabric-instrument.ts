// Angular Native's `examples/canary/src/bench/fabric-instrument.ts` in
// https://github.com/ng-native/ng-native (MIT, Copyright (c) 2026 Coralogix Ltd.), at 8f07bba.
// Its saveReport(), which wrote the report to a file with expo-file-system, gives way to
// phases(): the screen hands them to the benchmark's probe instead (pages/rows.ts), as the
// AngularLynx app does, so the harness reads both apps' the same way.

/**
 * The typed way into the instrument, which is a Metro polyfill: see `instrument.js` for why
 * it has to be one, and `metro.config.js` for where it is added.
 */
interface Instrument {
  fabric: never;
  restore(): void;
  begin(name: string): void;
  report(): string;
  phases(): unknown;
}

function instrument(): Instrument | undefined {
  return (globalThis as { __bench?: Instrument }).__bench;
}

/** The instrumented Fabric, to hand a renderer that takes one. */
export function wrappedFabric(): never {
  return instrument()!.fabric;
}

/** Put the real host object back on the global, now React's renderer has captured what it needs. */
export function restoreFabric(): void {
  instrument()?.restore();
}

export function beginPhase(name: string): void {
  instrument()?.begin(name);
}

export function report(): string {
  return instrument()?.report() ?? 'no instrument';
}

/** The phases as data, for the benchmark's harness, or null without the instrument. */
export function phases(): unknown {
  return instrument()?.phases() ?? null;
}
