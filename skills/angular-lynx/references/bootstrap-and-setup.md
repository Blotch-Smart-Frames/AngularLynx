# Bootstrap & Project Setup

## Creating the App

`npm create angular-lynx my-app` runs `ng new`, `ng add @blotch/angular-lynx` and `npm install` in a project of its own. To put the app in an existing monorepo, run the steps from the workspace root: `npx @angular/cli@22 new mobile --directory apps/mobile --skip-git --skip-install --style css --ssr false`, then install from the root (its `workspaces` must include the folder), then `npx ng add @blotch/angular-lynx` in the app's folder. With Bun, pass `--package-manager bun` and use `bunx` and `bun install`; Bun's isolated installs build and test as usual. In a pnpm monorepo, `ng add` prints the `allowBuilds` entries for the root's `pnpm-workspace.yaml` rather than giving the app a file of its own.

## Minimal App

Three files are needed to bootstrap an AngularLynx app:

### `main.ts`

```typescript
import { bootstrapApplication } from '@blotch/angular-lynx';
import { AppComponent } from './app/app.component';
import { appConfig } from './app/app.config';

bootstrapApplication(AppComponent, appConfig).catch((err) =>
  console.error(err),
);
```

This is what `ng add` writes. `await bootstrapApplication(AppComponent, appConfig);` works too, if a lint rule asks for top-level `await`. Either way, put a background function `main.ts` defines, and a `MainThreadRef` it creates, above the `bootstrapApplication()` call: on the background thread its promise never settles, so code below an awaited call never runs there, and a call to a function defined there fails after 10 seconds, saying so. Below a call that isn't awaited it still works after another top-level `await`: a call that arrives before it's defined waits for it, but only until `main.ts` finishes loading or for 10 seconds, so an `await` that takes longer still makes it fail. A call passed a `MainThreadRef` that `main.ts` creates waits for the ref in the same way, and if it never comes, the call rejects with `MainThreadRef not found on the background thread: <id>` rather than running without it. Don't import `main.ts` from a file that defines a background function or a `MainThreadRef`: when `main.ts` awaits its bootstrap, that file never finishes loading on the background thread either, since it waits for `main.ts`, so a call to its function fails after 10 seconds, saying the file may import the app's entry. Calls to other files' functions don't wait for it. Move what it needs from `main.ts` into a file of its own. An error from an `APP_INITIALIZER` or from creating the root component goes to the app's `ErrorHandler`, which `provideRenderer()`'s reports to Lynx, before the promise rejects; one thrown before that, such as by a `provideEnvironmentInitializer()` callback, only rejects it, so keep the `.catch()`.

### `app.config.ts`

```typescript
import {
  type ApplicationConfig,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRenderer, provideRouter } from '@blotch/angular-lynx';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(), // Uncaught errors (timers, RxJS subscribers, promises) go to ErrorHandler
    provideRenderer(), // Required — sets up Renderer2 → Lynx bridge
    provideRouter(routes), // Required — in-memory routing (no browser History API)
  ],
};
```

### `app.routes.ts`

```typescript
import type { Routes } from '@angular/router';
import { HomeComponent } from './home/home.component';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'home' }, // Always set a default — empty path causes NavigationError
  { path: 'home', component: HomeComponent },
  {
    path: 'detail',
    loadComponent: () =>
      import('./detail/detail.component').then((m) => m.DetailComponent),
  },
];
```

## Build Configuration

### `angular.json`

`ng build`, `ng serve` and `ng test` run the `@blotch/angular-lynx-build` builders, which `ng add` sets up. They take the entry point from the build target's `browser` option and add `pluginAngularLynx()`, which does the Angular compilation and Lynx entry splitting. A `lynx.config.ts` is optional: add one only for RSpeedy settings or plugin options, importing `defineConfig` and `pluginAngularLynx` from `@blotch/angular-lynx-build`. See [build-configuration.md](build-configuration.md).

### Running

```bash
ng serve  # Start dev server — scan QR code with Lynx Explorer app
ng build  # Production build
ng test   # Unit tests
ng generate component my-feature  # A component with Lynx elements
```

## What the Providers Do

- **No change detection provider** — Without Zone.js, Angular uses its zoneless scheduler by default, so `provideZonelessChangeDetection()` isn't needed. Zone.js is incompatible with Lynx's runtime (no browser globals it depends on): don't add it or `provideZoneChangeDetection()`.

- **`provideRenderer()`** — Replaces Angular's default DOM `RendererFactory2` with `LynxRendererFactory2`. Provides `LynxDocument`, which calls `__CreateElement`, `__SetAttribute`, etc. Also provides `DOCUMENT` mock and `APP_BASE_HREF`.

- **`provideBrowserGlobalErrorListeners()`** — Angular's own, kept by `ng add` where `ng new` writes it (`ng update` adds it to older apps). Hands `ErrorHandler` what a `setTimeout`, `setInterval` or `requestAnimationFrame` callback throws, including an RxJS subscriber's error, which RxJS throws again from a `setTimeout`. Lynx's main thread fires no `error` event itself; the runtime reports its timers' errors to the window as a browser does, and any `Error` that escapes another call from Lynx: a main-thread script, a native module's callback, a `<list recycle>` row. Throw an `Error` there, not a string: only Lynx's own report has a string. An unhandled promise rejection reaches `ErrorHandler` too, an `async` function's included.

- **`provideRouter(routes)`** — Replaces browser routing with in-memory routing (`LynxLocationStrategy`). Adds `withRouterConfig({ resolveNavigationPromiseOnError: true })` so an unhandled navigation error can't leave a blank screen.

- **`bootstrapApplication()`** — On main thread: waits for Lynx's `renderPage` callback before bootstrapping Angular, and settles once Angular has bootstrapped the app and created its root component (Lynx draws the first screen after), so `main.ts` can await it at top level. The background thread doesn't load `main.ts`: it starts from an entry the build generates, with the runtime and the files that define `backgroundFn()`s or `MainThreadRef`s. If one of those files bootstraps, the call returns a promise that never settles there. Also installs polyfills for `AbortController`, `queueMicrotask`, `setTimeout`/`setInterval` (from `lynx` global, taking a delay as a browser does: missing, not a number or negative is 0, and a fraction is dropped, since Lynx's own fire at once for `750.5`), and `document`/`window` mocks. It provides what `@angular/platform-browser`'s does except the DOM renderer: `EventManager` (with `EVENT_MANAGER_PLUGINS`), `ɵDomRendererFactory2` and `ɵSharedStylesHost` come only where a module of the app or its libraries names one of them (or `HammerModule`), as root services, and then `EVENT_MANAGER_PLUGINS` lists the DOM and key event plugins before the app's own, as Angular's does, and `ɵDomRendererFactory2` is Lynx's renderer factory, which angular-three's `provideNgtRenderer()` and `provideAnimations()` wrap. Code that injects or provides one by a name built at runtime calls `ɵenableDomRenderer()` before `bootstrapApplication()`, so the bootstrap lists the DOM and key event plugins. The testing library's `render()` keeps `BrowserModule`'s, with `ɵDomRendererFactory2` as Lynx's.

## Root Component Pattern

```typescript
import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, LYNX_ELEMENTS],
  template: `
    <scroll-view class="app-container" scroll-orientation="vertical">
      <view class="app">
        <router-outlet />
      </view>
    </scroll-view>
  `,
  styles: [
    `
      .app-container {
        height: 100vh;
        width: 100vw;
      }
    `,
  ],
})
export class AppComponent {}
```
