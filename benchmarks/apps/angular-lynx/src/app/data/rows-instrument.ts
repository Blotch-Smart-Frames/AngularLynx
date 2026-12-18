/**
 * The rows screen's instrument (screens/rows.ts): Angular Native's
 * `examples/canary/src/bench/instrument.js`
 * (https://github.com/ng-native/ng-native, MIT) for Lynx's main thread.
 *
 * The original wraps the Fabric methods React Native's renderer calls to
 * create, clone, append and commit native nodes, and times each step from
 * its start to the commit that hands native the finished tree
 * (`completeRoot`), split into the time inside those calls ("fabric") and
 * the rest ("renderer"). Here the same span ends at `__FlushElementTree()`,
 * the call that hands Lynx the step's changes to lay out and draw, and the
 * time inside the calls is the time inside Lynx's element functions (every
 * `__Create*`, `__AppendElement`, `__SetAttribute`, `__AddInlineStyle`, the
 * flush itself and the rest of the `__*` functions the main thread has).
 *
 * It's installed by the first module main.ts imports, before the runtime's
 * modules run, as the original is a Metro polyfill that runs before React
 * Native's: a module that kept one of the functions as it loaded keeps the
 * wrapped one. Only in a rows build (BENCH_SCREEN), so nothing else pays
 * for it.
 */

/** One step, as the original's phases. */
interface Phase {
  name: string;
  span: number;
  inside: number;
  calls: Record<string, number>;
  startedAt: number;
}

/** A step's numbers, as the harness reads them (benchmarks/SPEC.md, "Rows"). */
export interface PhaseResult {
  name: string;
  ms: number;
  renderer_ms: number;
  native_ms: number;
  created: number;
  native_calls: number;
}

export interface RowsReport {
  boot_ms: number | null;
  phases: PhaseResult[];
}

/**
 * The clock: PrimJS's `__date_clock()`, in microseconds (the runtime's
 * `performance.now()` is built on it, but isn't installed yet when this
 * runs), or `Date.now()` in whole milliseconds where there's no such thing.
 */
const dateClock = (globalThis as { __date_clock?: () => number }).__date_clock;
const clock = (): number =>
  typeof dateClock === 'function' ? Number(dateClock()) / 1000 : Date.now();

const done: Phase[] = [];
let open: Phase | null = null;
let bootStart = 0;
let bootMs: number | null = null;

/**
 * Wraps every element function on the main thread's global (the ones whose
 * names start with `__` and a capital letter: Lynx's element API).
 */
export const installRowsInstrument = (): void => {
  bootStart = clock();
  const global = globalThis as unknown as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(global)) {
    if (!/^__[A-Z]/.test(name)) continue;
    const original = global[name];
    if (typeof original !== 'function') continue;
    const wrapped = function (this: unknown, ...args: unknown[]): unknown {
      const started = clock();
      const result = (original as (...a: unknown[]) => unknown).apply(
        this,
        args,
      );
      if (open) {
        const now = clock();
        open.inside += now - started;
        open.calls[name] = (open.calls[name] ?? 0) + 1;
        // The flush closes the phase: Lynx has the finished tree.
        if (name === '__FlushElementTree') {
          open.span = now - open.startedAt;
          done.push(open);
          open = null;
        }
      }
      return result;
    };
    try {
      global[name] = wrapped;
    } catch {
      // Read-only on this engine: its time counts as the renderer's.
    }
  }
};

/** Start measuring a step. The next flush ends it. */
export const beginPhase = (name: string): void => {
  // The first phase opens as the screen starts to render: everything before
  // it is the bundle evaluating and the framework booting.
  if (bootMs === null) bootMs = clock() - bootStart;
  open = { name, span: 0, inside: 0, calls: {}, startedAt: clock() };
};

/** The phases so far, for the harness. */
export const rowsReport = (): RowsReport => ({
  boot_ms: bootMs === null ? null : round(bootMs),
  phases: done.map((phase) => {
    const total = (prefix: string) =>
      Object.entries(phase.calls)
        .filter(([name]) => name.startsWith(prefix))
        .reduce((sum, [, count]) => sum + count, 0);
    return {
      name: phase.name,
      ms: round(phase.span),
      renderer_ms: round(phase.span - phase.inside),
      native_ms: round(phase.inside),
      created: total('__Create'),
      native_calls: total('__'),
    };
  }),
});

/** The same, one line per phase, as the original's report() shows it. */
export const rowsSummary = (report: RowsReport): string =>
  [
    `boot: ${report.boot_ms ?? '?'}ms until the screen renders`,
    ...report.phases.map(
      (p) =>
        `${p.name}: ${p.ms.toFixed(1)}ms (renderer ${p.renderer_ms.toFixed(1)}, ` +
        `lynx ${p.native_ms.toFixed(1)}), ${p.created} created, ${p.native_calls} calls`,
    ),
  ].join('\n');

const round = (ms: number): number => Math.round(ms * 1000) / 1000;

declare const __MAIN_THREAD__: boolean | undefined;

// On the main thread only, where the element functions are: the background
// thread runs this module too (an AngularLynx app's modules load on both),
// and has none of them to wrap.
if (
  BENCH_SCREEN.startsWith('rows') &&
  typeof __MAIN_THREAD__ !== 'undefined' &&
  __MAIN_THREAD__
) {
  installRowsInstrument();
}
