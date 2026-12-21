import { Injectable, InjectionToken, inject } from '@angular/core';

/** What modules/app-startup-module declares natively, written out for TypeScript. */
export interface NativeAppStartup {
  reportInitiallyDrawn(): void;
  reportFullyDrawn(): void;
  reportMountStart(): void;
  reportMountEnd(): void;
  reportBench(report: string): void;
  /** iOS only: the screen the launch asked for (BENCH_SCREEN in its environment), or ''. */
  readonly benchScreen?: string;
}

/**
 * The native module, or null where it is not in the build (a test in Node). Required lazily, as
 * Angular Native's guide to Expo modules does: a static import of 'expo' pulls in react-native,
 * which a test in Node cannot load.
 */
const nativeAppStartup = (): NativeAppStartup | null =>
  typeof require === 'function'
    ? (
        require('expo') as typeof import('expo')
      ).requireOptionalNativeModule<NativeAppStartup>('AppStartupModule')
    : null;

/**
 * The benchmark screen the launch asked for, such as `mount?kind=view&count=1500`, or '' for none:
 * ios_session.py launches the app with BENCH_SCREEN in its environment, which the native module
 * hands over as a constant, so it is there before the router's first navigation. Android's module
 * has no such constant: its harness builds a variant per screen.
 */
export const launchBenchScreen = (): string =>
  nativeAppStartup()?.benchScreen ?? '';

/**
 * The benchmark's marks, emitted by the local Expo module as os_signpost events on iOS (and
 * `Activity.reportFullyDrawn()` on Android), as the reference app's module does.
 */
@Injectable({ providedIn: 'root' })
export class AppStartup {
  /** The native module, or null where it is not in the build (a test in Node). */
  static readonly NATIVE = new InjectionToken<NativeAppStartup | null>(
    'AppStartup.native',
    { factory: nativeAppStartup },
  );

  readonly #native = inject(AppStartup.NATIVE);

  reportInitiallyDrawn(): void {
    this.#native?.reportInitiallyDrawn();
  }

  reportFullyDrawn(): void {
    this.#native?.reportFullyDrawn();
  }

  reportMountStart(): void {
    this.#native?.reportMountStart();
  }

  reportMountEnd(): void {
    this.#native?.reportMountEnd();
  }

  /** The rows screen's steps, as JSON, for the benchmark's harness. */
  reportBench(report: string): void {
    this.#native?.reportBench(report);
  }
}
