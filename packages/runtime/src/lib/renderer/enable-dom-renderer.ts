import {
  DOCUMENT,
  inject,
  NgZone,
  type Provider,
  type Type,
  ɵɵdefineInjectable,
} from '@angular/core';
import {
  EVENT_MANAGER_PLUGINS,
  EventManager,
  ɵDomEventsPlugin,
  ɵDomRendererFactory2,
  ɵKeyEventsPlugin,
  ɵSharedStylesHost,
} from '@angular/platform-browser';
import { LynxRendererFactory2 } from './lynx-renderer-factory2';

/**
 * Makes `token` a root service, made by `factory`, where the app provides it
 * no other way. Angular looks a class's `ɵprov` up when no injector has a
 * provider for it, so this reaches every injector, a lazy route's too, at
 * whatever time the module that asks for it loads: a provider list given at
 * bootstrap would miss a library a lazy route brings.
 */
const provideInRoot = <T>(token: Type<T>, factory: () => T): void => {
  (token as unknown as { ɵprov: unknown }).ɵprov = ɵɵdefineInjectable({
    token,
    providedIn: 'root',
    factory,
  });
};

/**
 * Gives an app `@angular/platform-browser`'s DOM renderer services, which
 * `bootstrapApplication()` no longer provides on Lynx (see
 * LYNX_APP_PROVIDERS): `ɵDomRendererFactory2`, `EventManager` and
 * `ɵSharedStylesHost`. The build calls it in each main-thread module that
 * names one of them or an event plugin (`EVENT_MANAGER_PLUGINS`), so an app
 * that never does leaves them out of its main-thread script. Calling it
 * again changes nothing.
 *
 * - `ɵDomRendererFactory2` is Lynx's renderer factory, as it was before: a
 *   library that wraps Angular's DOM renderer injects it to delegate to,
 *   as angular-three's `provideNgtRenderer()` does, and on Lynx the renderer
 *   to wrap is Lynx's, so its three.js elements sit among Lynx's. So is it
 *   for `provideAnimations()`, which wraps it the same way.
 * - `EventManager` has the plugins `bootstrapApplication()` gave it (DOM
 *   events and key events), then the app's own `EVENT_MANAGER_PLUGINS`.
 *   Lynx's renderer listens without it, so only code that injects it uses it.
 * - `ɵSharedStylesHost` is made as Angular makes it.
 */
export const ɵenableDomRenderer = (): void => {
  provideInRoot(
    ɵDomRendererFactory2,
    () => inject(LynxRendererFactory2) as unknown as ɵDomRendererFactory2,
  );
  provideInRoot(EventManager, () => {
    const document = inject(DOCUMENT);
    return new EventManager(
      [
        new ɵDomEventsPlugin(document),
        new ɵKeyEventsPlugin(document),
        ...(inject(EVENT_MANAGER_PLUGINS, { optional: true }) ?? []),
      ],
      inject(NgZone),
    );
  });
  provideInRoot(ɵSharedStylesHost, () =>
    (ɵSharedStylesHost as unknown as { ɵfac: () => ɵSharedStylesHost }).ɵfac(),
  );
};

/**
 * `ɵDomRendererFactory2` as Lynx's renderer factory, for an app made with
 * `@angular/platform-browser`'s `createApplication()`, whose
 * `BrowserModule` providers include Angular's own DOM renderer factory, which
 * a root service can't override: the testing library's `render()`. A spec
 * then wraps the renderer the device's app wraps (see ɵenableDomRenderer).
 */
export const ɵprovideLynxDomRendererFactory2 = (): Provider => ({
  provide: ɵDomRendererFactory2,
  useExisting: LynxRendererFactory2,
});
