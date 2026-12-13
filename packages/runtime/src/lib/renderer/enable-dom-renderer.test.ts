import '@angular/compiler';
import {
  createEnvironmentInjector,
  type EnvironmentInjector,
  Injector,
  NgZone,
  PLATFORM_ID,
  type Provider,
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
import {
  ɵenableDomRenderer,
  ɵprovideLynxDomRendererFactory2,
} from './enable-dom-renderer';
import { LynxRendererFactory2 } from './lynx-renderer-factory2';
import { provideRenderer } from './providers';

/** The classes ɵenableDomRenderer() gives a root `ɵprov`. */
const CLASSES = [ɵDomRendererFactory2, EventManager, ɵSharedStylesHost];

/**
 * An app's root injector, as bootstrapApplication() makes it.
 */
const createRoot = (...providers: Provider[]): EnvironmentInjector =>
  createEnvironmentInjector(
    [
      { provide: ɵINJECTOR_SCOPE, useValue: 'root' },
      { provide: NgZone, useValue: new ɵNoopNgZone() },
      provideRenderer(),
      ...providers,
    ],
    Injector.NULL as EnvironmentInjector,
  );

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
  // Each class's own `ɵprov`, put back after each test: they're Angular's
  // classes, which the other tests share.
  let originals: PropertyDescriptor[];

  beforeEach(() => {
    vi.stubGlobal('__MAIN_THREAD__', false);
    originals = CLASSES.map((type) =>
      Object.getOwnPropertyDescriptor(type, 'ɵprov')!,
    );
  });

  afterEach(() => {
    CLASSES.forEach((type, i) =>
      Object.defineProperty(type, 'ɵprov', originals[i]),
    );
    vi.unstubAllGlobals();
  });

  it('leaves them unprovided until it runs, as an app that never names them has them', () => {
    const root = createRoot();
    for (const type of CLASSES) expect(root.get(type, null)).toBeNull();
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

  it('gives EventManager the DOM and key event plugins, then the app’s own', () => {
    ɵenableDomRenderer();
    const root = createRoot({
      provide: EVENT_MANAGER_PLUGINS,
      useClass: AppPlugin,
      multi: true,
    });
    const manager = root.get(EventManager);
    // EventManager keeps the plugins in reverse, with the DOM events' last,
    // as for bootstrapApplication()'s.
    const plugins = (manager as unknown as { _plugins: EventManagerPlugin[] })
      ._plugins;
    expect(plugins.map((plugin) => plugin.constructor)).toEqual([
      AppPlugin,
      ɵKeyEventsPlugin,
      ɵDomEventsPlugin,
    ]);
    expect(plugins.every((plugin) => plugin.manager === manager)).toBe(true);
    expect(manager.getZone()).toBe(root.get(NgZone));
  });

  it('gives EventManager only its own plugins where the app has none', () => {
    ɵenableDomRenderer();
    const manager = createRoot().get(EventManager);
    const plugins = (manager as unknown as { _plugins: EventManagerPlugin[] })
      ._plugins;
    expect(plugins.map((plugin) => plugin.constructor)).toEqual([
      ɵKeyEventsPlugin,
      ɵDomEventsPlugin,
    ]);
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
