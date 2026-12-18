import { Component, afterNextRender, signal } from '@angular/core';
import { LYNX_ELEMENTS, reportFullyDrawn } from '@blotch/angular-lynx';

import { STEPS, STEP_MS, initial, styles } from '../data/rows';
import { beginPhase, rowsReport, rowsSummary } from '../data/rows-instrument';

/** The shell's module as main-thread code calls it (`lynx.module(name)`). */
type MainThreadModule = { invoke(method: string, ...args: unknown[]): unknown };

/**
 * Hands the shell's markEvent a name: `MountStart`, which the harness reads
 * as the mount screens' (see mount.ts), or `Report <json>`, the steps' times,
 * which the benchmark's probe keeps in its report for the harness
 * (harness/probe/BenchProbe.m, "Timing"). Lynx Explorer has no shell: there
 * it marks nothing.
 */
const markEvent = (name: string): void => {
  try {
    const lynxGlobal = (
      globalThis as { lynx?: { module?: (name: string) => unknown } }
    ).lynx;
    const module = lynxGlobal?.module?.('AngularLynxShell') as
      | Partial<MainThreadModule>
      | undefined;
    module?.invoke?.('markEvent', name);
  } catch {
    // Nothing to mark with.
  }
};

/**
 * Angular Native's renderer benchmark (benchmarks/SPEC.md, "Rows"): its
 * screen (`examples/canary/src/bench/angular-bench.ts` in
 * https://github.com/ng-native/ng-native, MIT) on AngularLynx, with its
 * template, its signals and its steps unchanged but for Lynx's elements.
 * 1,000 rows of a view and a text, then js-framework-benchmark's steps on a
 * timer (data/rows.ts), each timed from its start to the flush that hands
 * Lynx its changes (data/rows-instrument.ts). A build with
 * BENCH_SCREEN=rows opens on it at launch (see app.routes.ts).
 */
@Component({
  selector: 'app-rows',
  imports: [LYNX_ELEMENTS],
  template: `
    <view [style]="styles.page">
      <text [style]="styles.head">{{ summary() }}</text>
      @for (row of rows(); track row.id) {
        <view [style]="row.id === selected() ? styles.selected : row.style"
          ><text [style]="styles.label">{{ row.label }}</text></view
        >
      }
    </view>
  `,
  // A host style, as the Angular Native page has, rather than a styles
  // block: a component with styles keeps Emulated encapsulation, which gives
  // every element the template makes a scope class, a __SetClasses call each
  // that the original's screen, with no styles, doesn't make.
  host: { style: 'display: flex; flex: 1' },
})
export class Rows {
  protected readonly styles = styles;
  /**
   * Two signals, as the original has: a row reads the selection and its own
   * item, so it refreshes when one of those changes and not otherwise.
   */
  protected readonly rows = signal(initial().rows);
  protected readonly selected = signal(-1);
  protected readonly summary = signal('angular-lynx: measuring...');

  constructor() {
    // The harness's marks, before the first phase opens, so neither is in
    // it: MountStart as the mount screens mark it, and fully drawn once the
    // first render is flushed (reportFullyDrawn() waits for the flush), so
    // the harness times the launch as it times a mount screen's.
    markEvent('MountStart');
    afterNextRender(() => reportFullyDrawn());

    // The original's constructor from here on.
    beginPhase('mount');
    STEPS.slice(1).forEach((step, i) => {
      setTimeout(
        () => {
          beginPhase(step.name);
          const next = step.apply({
            rows: this.rows(),
            selected: this.selected(),
          });
          this.rows.set(next.rows);
          this.selected.set(next.selected);
        },
        (i + 1) * STEP_MS,
      );
    });
    setTimeout(() => this.#show(), STEPS.length * STEP_MS);
  }

  #show(): void {
    const report = rowsReport();
    markEvent(`Report ${JSON.stringify({ app: 'angular-lynx', ...report })}`);
    this.summary.set(`angular-lynx\n${rowsSummary(report)}`);
  }
}
