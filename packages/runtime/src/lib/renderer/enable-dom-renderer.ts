import {
  DOCUMENT,
  inject,
  type InjectionToken,
  NgZone,
  type Provider,
  type StaticProvider,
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
import { LYNX_ON_DEMAND_APP_PROVIDERS } from '../bootstrap-providers';
import { LynxRendererFactory2 } from './lynx-renderer-factory2';

/**
 * Makes `token` a root service, made by `factory`, where the app provides it
 * no other way. Angular looks a class's or a token's `ɵprov` up when no
 * injector has a provider for it, so this reaches every injector, a lazy
 * route's too, at whatever time the module that asks for it loads: a
 * provider list given at bootstrap would miss a library a lazy route brings.
 */
const provideInRoot = <T>(
  token: Type<T> | InjectionToken<T>,
  factory: () => T,
): void => {
  (token as unknown as { ɵprov: unknown }).ɵprov = ɵɵdefineInjectable({
    token,
    providedIn: 'root',
    factory,
  });
};

/** `bootstrapApplication()`'s DOM event plugin provider. */
const DOM_EVENTS_PLUGIN: StaticProvider = {
  provide: EVENT_MANAGER_PLUGINS,
  useClass: ɵDomEventsPlugin,
  deps: [DOCUMENT],
  multi: true,
};

/** `bootstrapApplication()`'s key event plugin provider. */
const KEY_EVENTS_PLUGIN: StaticProvider = {
  provide: EVENT_MANAGER_PLUGINS,
  useClass: ɵKeyEventsPlugin,
  deps: [DOCUMENT],
  multi: true,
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
 * - `EVENT_MANAGER_PLUGINS` lists the DOM and key event plugins, then the
 *   app's own, as `bootstrapApplication()`'s providers do on the web: this
 *   adds the two to the next bootstrap's providers, ahead of the app's
 *   (LYNX_ON_DEMAND_APP_PROVIDERS). Where it runs after the app bootstraps,
 *   in a module a lazy route loads, the token's root default lists the two,
 *   so injecting it doesn't throw there either. An app that provides
 *   plugins at its root by a name the build can't see, and names the token
 *   only in a lazy route, calls this itself before it bootstraps: providers
 *   can't join an injector after it's made.
 * - `EventManager` has those plugins. Lynx's renderer listens without it, so
 *   only code that injects it uses it.
 * - `ɵSharedStylesHost` is made as Angular makes it.
 */
export const ɵenableDomRenderer = (): void => {
  provideInRoot(
    ɵDomRendererFactory2,
    () => inject(LynxRendererFactory2) as unknown as ɵDomRendererFactory2,
  );
  if (!LYNX_ON_DEMAND_APP_PROVIDERS.includes(DOM_EVENTS_PLUGIN)) {
    LYNX_ON_DEMAND_APP_PROVIDERS.push(DOM_EVENTS_PLUGIN, KEY_EVENTS_PLUGIN);
  }
  provideInRoot(EVENT_MANAGER_PLUGINS, () => {
    const document = inject(DOCUMENT);
    return [new ɵDomEventsPlugin(document), new ɵKeyEventsPlugin(document)];
  });
  provideInRoot(
    EventManager,
    () => new EventManager(inject(EVENT_MANAGER_PLUGINS), inject(NgZone)),
  );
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
