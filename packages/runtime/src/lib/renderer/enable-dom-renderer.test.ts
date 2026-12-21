import '@angular/compiler';
import {
  createEnvironmentInjector,
  type EnvironmentInjector,
  Injector,
  NgZone,
  PLATFORM_ID,
  type Provider,
  type ProviderToken,
  ɵINJECTOR_SCOPE,
  ɵNoopNgZone,
} from '@angular/core';
import {
  EVENT_MANAGER_PLUGINS,
  EventManager,
  EventManagerPlugin,
  ɵDomEventsPlugin,
  ɵDomRendererFactory2,
  ɵKeyEventsPlugin,
  ɵSharedStylesHost,
} from '@angular/platform-browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LYNX_ON_DEMAND_APP_PROVIDERS } from '../bootstrap-providers';
import {
  ɵenableDomRenderer,
  ɵprovideLynxDomRendererFactory2,
} from './enable-dom-renderer';
import { LynxRendererFactory2 } from './lynx-renderer-factory2';
import { provideRenderer } from './providers';

/** The classes and the token ɵenableDomRenderer() gives a root `ɵprov`. */
const TOKENS: ProviderToken<unknown>[] = [
  ɵDomRendererFactory2,
  EventManager,
  ɵSharedStylesHost,
  EVENT_MANAGER_PLUGINS,
];

/**
 * An app's root injector, as bootstrapApplication() makes it, with the
 * on-demand providers before the app's own.
 */
const createRoot = (...providers: Provider[]): EnvironmentInjector =>
  createEnvironmentInjector(
    [
      { provide: ɵINJECTOR_SCOPE, useValue: 'root' },
      { provide: NgZone, useValue: new ɵNoopNgZone() },
      provideRenderer(),
      ...LYNX_ON_DEMAND_APP_PROVIDERS,
      ...providers,
    ],
    Injector.NULL as EnvironmentInjector,
  );

/**
 * The classes of `plugins`, in order.
 */
const classesOf = (plugins: readonly EventManagerPlugin[]): unknown[] =>
  plugins.map((plugin) => plugin.constructor);

/**
 * A plugin of the app's own.
 */
class AppPlugin extends EventManagerPlugin {
  override supports(): boolean {
    return false;
  }
  override addEventListener(): () => void {
    return () => {};
  }
}

describe('ɵenableDomRenderer', () => {
  // Each one's own `ɵprov`, and the on-demand providers, put back after each
  // test: they're Angular's classes and token, which the other tests share.
  let originals: PropertyDescriptor[];

  beforeEach(() => {
    vi.stubGlobal('__MAIN_THREAD__', false);
    originals = TOKENS.map((token) =>
      Object.getOwnPropertyDescriptor(token, 'ɵprov')!,
    );
  });

  afterEach(() => {
    TOKENS.forEach((token, i) =>
      Object.defineProperty(token, 'ɵprov', originals[i]),
    );
    LYNX_ON_DEMAND_APP_PROVIDERS.length = 0;
    vi.unstubAllGlobals();
  });

  it('leaves them unprovided until it runs, as an app that never names them has them', () => {
    const root = createRoot();
    for (const token of TOKENS) expect(root.get(token, null)).toBeNull();
  });

  it("makes ɵDomRendererFactory2 Lynx's renderer factory, for a library that wraps the DOM renderer", () => {
    // angular-three's provideNgtRenderer() and provideAnimations() wrap
    // whatever this resolves to.
    ɵenableDomRenderer();
    const root = createRoot();
    expect(root.get(ɵDomRendererFactory2)).toBe(root.get(LynxRendererFactory2));
  });

  it("reaches a lazy route's injector, made after it ran", () => {
    ɵenableDomRenderer();
    const root = createRoot();
    const route = createEnvironmentInjector([], root);
    expect(route.get(ɵDomRendererFactory2)).toBe(
      root.get(LynxRendererFactory2),
    );
    expect(route.get(EventManager)).toBe(root.get(EventManager));
  });

  it('lists the DOM and key event plugins, then the app’s own, as EVENT_MANAGER_PLUGINS and in EventManager', () => {
    ɵenableDomRenderer();
    const root = createRoot({
      provide: EVENT_MANAGER_PLUGINS,
      useClass: AppPlugin,
      multi: true,
    });
    // As bootstrapApplication()'s providers list them on the web.
    expect(classesOf(root.get(EVENT_MANAGER_PLUGINS))).toEqual([
      ɵDomEventsPlugin,
      ɵKeyEventsPlugin,
      AppPlugin,
    ]);
    const manager = root.get(EventManager);
    // EventManager keeps the plugins in reverse, with the DOM events' last.
    const plugins = (manager as unknown as { _plugins: EventManagerPlugin[] })
      ._plugins;
    expect(classesOf(plugins)).toEqual([
      AppPlugin,
      ɵKeyEventsPlugin,
      ɵDomEventsPlugin,
    ]);
    expect(plugins.every((plugin) => plugin.manager === manager)).toBe(true);
    expect(manager.getZone()).toBe(root.get(NgZone));
  });

  it('lists only the DOM and key event plugins where the app has none', () => {
    ɵenableDomRenderer();
    const root = createRoot();
    expect(classesOf(root.get(EVENT_MANAGER_PLUGINS))).toEqual([
      ɵDomEventsPlugin,
      ɵKeyEventsPlugin,
    ]);
    const manager = root.get(EventManager);
    const plugins = (manager as unknown as { _plugins: EventManagerPlugin[] })
      ._plugins;
    expect(classesOf(plugins)).toEqual([ɵKeyEventsPlugin, ɵDomEventsPlugin]);
  });

  it('gives EVENT_MANAGER_PLUGINS the DOM and key event plugins where it runs after the app bootstrapped, as a lazy route’s module does', () => {
    const root = createRoot();
    ɵenableDomRenderer();
    const route = createEnvironmentInjector([], root);
    expect(classesOf(route.get(EVENT_MANAGER_PLUGINS))).toEqual([
      ɵDomEventsPlugin,
      ɵKeyEventsPlugin,
    ]);
    expect(route.get(EventManager)).toBe(root.get(EventManager));
  });

  it('makes ɵSharedStylesHost as Angular does', () => {
    ɵenableDomRenderer();
    // The platform's, in an app (bootstrap-providers.ts).
    const platformId = { provide: PLATFORM_ID, useValue: 'browser' };
    expect(createRoot(platformId).get(ɵSharedStylesHost)).toBeInstanceOf(
      ɵSharedStylesHost,
    );
  });

  it('leaves an app’s own provider in place', () => {
    ɵenableDomRenderer();
    const own = { createRenderer: vi.fn() };
    const root = createRoot({ provide: ɵDomRendererFactory2, useValue: own });
    expect(root.get(ɵDomRendererFactory2)).toBe(own);
  });

  it('changes nothing when it runs again', () => {
    ɵenableDomRenderer();
    ɵenableDomRenderer();
    const root = createRoot();
    expect(root.get(ɵDomRendererFactory2)).toBe(root.get(LynxRendererFactory2));
    expect(classesOf(root.get(EVENT_MANAGER_PLUGINS))).toEqual([
      ɵDomEventsPlugin,
      ɵKeyEventsPlugin,
    ]);
  });
});

describe('ɵprovideLynxDomRendererFactory2', () => {
  it("overrides Angular's own provider, as BrowserModule's in the testing library", () => {
    vi.stubGlobal('__MAIN_THREAD__', false);
    const root = createRoot(
      ɵDomRendererFactory2,
      ɵprovideLynxDomRendererFactory2(),
    );
    expect(root.get(ɵDomRendererFactory2)).toBe(root.get(LynxRendererFactory2));
    vi.unstubAllGlobals();
  });
});
