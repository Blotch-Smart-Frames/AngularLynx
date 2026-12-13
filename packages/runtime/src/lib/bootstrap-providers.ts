import { ɵPLATFORM_BROWSER_ID } from '@angular/common';
import {
  DOCUMENT,
  ErrorHandler,
  PLATFORM_ID,
  PLATFORM_INITIALIZER,
  type StaticProvider,
  ɵINJECTOR_SCOPE,
  ɵsetDocument,
} from '@angular/core';
import { ɵBrowserDomAdapter } from '@angular/platform-browser';

/**
 * The platform's providers: those of `@angular/platform-browser`'s
 * `bootstrapApplication()` (its `INTERNAL_BROWSER_PLATFORM_PROVIDERS`, which
 * it doesn't export). An app on Lynx is a browser app to Angular, as it is in
 * the web preview: `isPlatformBrowser()` is true, and `getDOM()` (which
 * `Meta` reads) has the browser's adapter.
 */
export const LYNX_PLATFORM_PROVIDERS: StaticProvider[] = [
  { provide: PLATFORM_ID, useValue: ɵPLATFORM_BROWSER_ID },
  {
    provide: PLATFORM_INITIALIZER,
    useValue: () => ɵBrowserDomAdapter.makeCurrent(),
    multi: true,
  },
  {
    provide: DOCUMENT,
    useFactory: () => {
      // The `document` stand-in the runtime installs (global-events), which
      // Angular's own getDocument() returns from here on.
      ɵsetDocument(document);
      return document;
    },
  },
];

/**
 * The providers `@angular/platform-browser`'s `bootstrapApplication()` puts
 * before the app's own (its `BROWSER_MODULE_PROVIDERS`), less its DOM
 * renderer: `DomRendererFactory2` with its `SharedStylesHost`, and the
 * `EventManager` with its plugins, which only that renderer reads.
 * `provideRenderer()` replaces the renderer with Lynx's, so on Lynx nothing
 * ran them, yet they cost every app about 11 kB of its main-thread script,
 * which PrimJS reads whole as it loads it (issue #707). An app that names one
 * of them gets them back as root services (`ɵenableDomRenderer()`, which the
 * build calls in the module that names it). The `ErrorHandler` is Angular's
 * own until `provideRenderer()`'s replaces it, as there.
 */
export const LYNX_APP_PROVIDERS: StaticProvider[] = [
  { provide: ɵINJECTOR_SCOPE, useValue: 'root' },
  { provide: ErrorHandler, useFactory: () => new ErrorHandler() },
];

/**
 * Providers that an on-demand part of the runtime adds to the next
 * bootstrap's, between LYNX_APP_PROVIDERS and the app's own, where
 * `bootstrapApplication()` has them on the web: `ɵenableDomRenderer()`'s
 * DOM and key event plugins, which it adds where a module names one of the
 * DOM renderer's names, so an app that never does doesn't load them. The
 * build calls it at the top of that module, which runs before the app
 * bootstraps when `main.ts` imports it.
 */
export const LYNX_ON_DEMAND_APP_PROVIDERS: StaticProvider[] = [];
