# Debugging

## The Problem

Lynx apps run on-device (iPhone/Android via Lynx Explorer). `console.log()` works, but there's no console panel on the phone: `console.*` output goes to Lynx's log, which Lynx DevTool's console shows for Lynx Explorer and `adb logcat` (tag `lynx`) shows on Android. A `--platform` build has no DevTool. The main thread's `console` has `log`, `info`, `warn`, `error`, `debug`, `time`, `timeEnd`, `group`, `groupEnd`, `table` and `count`, but no `trace`, `assert` or `dir`, and Lynx reports each `console.error()` to the host app as an error (`AngularLynxShell: Lynx error` in logcat). To see logs while `ng serve` runs, use `LynxLogger`.

## LynxLogger

Remote logger that sends logs from the device to the dev server, which writes them to `.dev-logs` in the folder `ng serve` runs from (`tail -f .dev-logs`).

```typescript
import { inject } from '@angular/core';
import { LynxLogger } from '@blotch/angular-lynx';

export class MyComponent {
  #logger = inject(LynxLogger);

  onTap() {
    this.#logger.log('tap event fired');
    this.#logger.warn('something suspicious');
    this.#logger.error('something broke', someObject);
  }
}
```

### How It Works

- **Main thread** (where Angular runs): no network access of its own. Relays logs to the background thread via IPC (`lynx.getJSContext().dispatchEvent`), which posts them to the dev server the bundle came from
- **Arguments**: objects and arrays print as indented JSON, an `Error` with its stack, anything else as `String()` makes it
- **Production**: all methods are no-ops (dead-code eliminated via `__DEV__` guard)

### Methods

- `log(...args)` — general logging
- `warn(...args)` — warnings
- `error(...args)` — errors
- `info(...args)` — informational
- `debug(...args)` — debug-level

## On-Screen Error Display

For errors that occur before logging is set up, or when you need to see errors visually:

```typescript
@Component({
  template: `
    @if (lastError()) {
      <view style="background-color: red; padding: 8px; margin: 8px;">
        <text style="color: white; font-size: 12px; word-break: break-all;">
          {{ lastError() }}
        </text>
      </view>
    }
    <!-- rest of template -->
  `,
})
export class AppComponent {
  lastError = signal('');

  constructor() {
    // Check for errors captured by the global handler
    const err = (globalThis as any).__lynxLastError;
    if (err) {
      this.lastError.set(err);
      (globalThis as any).__lynxLastError = '';
    }
  }
}
```

## Global Error Capture

`LynxErrorHandler`, which `provideRenderer()` makes the `ErrorHandler`, saves each error it gets in `globalThis.__lynxLastError` (`name: message\nstack`) and reports it to Lynx, unless Lynx has already reported it itself. With `provideBrowserGlobalErrorListeners()` in the app config (as `ng add` writes it), that includes what a `setTimeout`, `setInterval` or `requestAnimationFrame` callback or an RxJS subscriber throws, and an `Error` that escapes a main-thread script, an `addEventListener()` listener, a gesture, a native module's callback or a `<list recycle>` row: the runtime dispatches an `ErrorEvent` at the window for it, as a browser does, since Lynx's main thread fires none. An error no listener takes is still saved and reported.

An unhandled promise rejection reaches `ErrorHandler` the same way, through the window's `unhandledrejection` event. Unlike in a browser, `preventDefault()` doesn't stop Lynx's own report (its error screen in Lynx Explorer) of a rejection with an `Error`, nor of an `Error` that escaped a call other than a timer's. When the `reason` is an `Error`, the rejection event's `promise` is a stand-in rejected with the same `reason`, so don't compare it with a promise you hold; otherwise it's the rejected promise itself.

Read `globalThis.__lynxLastError` at any point to see the last uncaught error.

## Debugging Strategies

1. **Render state on screen** — add `<text>{{ debugSignal() }}</text>` to see values in real-time
2. **Use LynxLogger** — logs go to `.dev-logs` while `ng serve` runs; follow them with `tail -f .dev-logs`
3. **Check `__lynxLastError`** — after operations that might fail (navigation, data loading)
4. **Wrap in try/catch** — catch errors in event handlers and display them

## Common Issues

| Symptom                   | Likely Cause                                                   |
| ------------------------- | -------------------------------------------------------------- |
| Blank screen              | Crash during bootstrap — check `__lynxLastError`               |
| Element disappears        | Element pool exhausted (~256 slots)                            |
| Navigation silently fails | Missing default route (empty path redirect)                    |
| Styles not applying       | CSS inheritance assumption (only `font-size` inherits in Lynx) |
