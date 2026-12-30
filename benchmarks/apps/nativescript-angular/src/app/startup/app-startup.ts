import { Injectable } from '@angular/core';
import { isAndroid, isIOS } from '@nativescript/core';

/**
 * The benchmark's marks, emitted as os_signpost events by the app's own Swift class
 * (App_Resources/iOS/src/AppStartup.swift), as the reference app's native module does, and
 * as lines in logcat on Android (with `Activity.reportFullyDrawn()`), by the benchmark's probe
 * (benchmarks/harness/probe/BenchProbe.java). NativeScript calls native code from
 * JavaScript directly, so each is a method call, not a bridge.
 */
@Injectable({ providedIn: 'root' })
export class Startup {
  reportFullyDrawn(): void {
    if (isIOS) AppStartup.reportFullyDrawn();
    if (isAndroid) com.angularlynx.bench.BenchProbe.fullyDrawn();
  }

  reportMountStart(): void {
    if (isIOS) AppStartup.reportMountStart();
    if (isAndroid) com.angularlynx.bench.BenchProbe.mark('MountStart');
  }

  reportMountEnd(): void {
    if (isIOS) AppStartup.reportMountEnd();
    if (isAndroid) com.angularlynx.bench.BenchProbe.mark('MountEnd');
  }
}
