import { Component, afterNextRender, inject, signal } from '@angular/core';
import { Text, View } from '@ng-native/components';
import { NativeHeader } from '@ng-native/router';
import { beginPhase, phases, report } from '../bench/fabric-instrument.ts';
import { STEPS, STEP_MS, initial, styles } from '../bench/rows.ts';
import { AppStartup } from '../startup/app-startup.ts';

/**
 * Angular Native's renderer benchmark (benchmarks/SPEC.md, "Rows"): its screen,
 * `examples/canary/src/bench/angular-bench.ts` in https://github.com/ng-native/ng-native (MIT,
 * Copyright (c) 2026 Coralogix Ltd.) at 8f07bba, as a route of this app, the way the mount screen
 * is one. The template, the signals and the steps are the original's; it adds the harness's marks
 * and hands the phases to the probe instead of writing them to a file. A build with
 * EXPO_PUBLIC_BENCH_SCREEN=rows opens on it, with the instrument (src/main.ts,
 * metro.config.js).
 *
 * The script in `bench/rows.ts`, on a timer so no tap is needed. The mount phase opens in the
 * constructor - the moment this component starts rendering.
 */
@Component({
  selector: 'app-rows',
  imports: [NativeHeader, Text, View],
  host: { style: 'flex: 1' },
  template: `
    <native-header [hidden]="true" />
    <view [style]="styles.page">
      <text [style]="styles.head">{{ summary() }}</text>
      @for (row of rows(); track row.id) {
        <view [style]="row.id === selected() ? styles.selected : row.style"
          ><text [style]="styles.label">{{ row.label }}</text></view
        >
      }
    </view>
  `,
})
export class Rows {
  protected readonly styles = styles;
  /**
   * Two signals where React has one state, because that is how each is written: a row reads the
   * selection and its own item, so it refreshes when one of those changes and not otherwise.
   */
  protected readonly rows = signal(initial().rows);
  protected readonly selected = signal(-1);
  protected readonly summary = signal('angular: measuring...');

  readonly #startup = inject(AppStartup);

  constructor() {
    // The harness's marks, before the first phase opens, so neither is in it: MountStart, and
    // TTFD a frame after the first commit, as the mount screen makes them.
    this.#startup.reportMountStart();
    afterNextRender(() =>
      requestAnimationFrame(() => {
        this.#startup.reportMountEnd();
        this.#startup.reportFullyDrawn();
      }),
    );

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
    const text = report();
    this.#startup.reportBench(
      JSON.stringify({ app: 'angular-native', ...(phases() as object | null) }),
    );
    this.summary.set(`angular\n${text}`);
  }
}
