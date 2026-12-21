import '@angular/compiler';
import { APP_BASE_HREF, IMAGE_CONFIG } from '@angular/common';
import { ɵHTTP_ROOT_INTERCEPTOR_FNS } from '@angular/common/http';
import {
  createEnvironmentInjector,
  DOCUMENT,
  type EnvironmentInjector,
  ErrorHandler,
  inject,
  Injector,
  RendererFactory2,
  runInInjectionContext,
} from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LynxErrorHandler } from '../error-handler/lynx-error-handler';
import { listenForKeyboard, LynxKeyboard } from '../keyboard/keyboard';
import { globalEvents } from '../global-events';
import { LynxDocument } from '../lynx-document';
import { httpRelayInterceptor } from '../network/http-relay-hook';
import { ɵDomRendererFactory2 } from '@angular/platform-browser';
import { LynxRendererFactory2 } from './lynx-renderer-factory2';
import { provideRenderer } from './providers';
import { LYNX_DOCUMENT } from './token';

/**
 * An environment injector, as an app's is: provideRenderer() gives
 * EnvironmentProviders.
 */
const createInjector = () =>
  createEnvironmentInjector(
    [provideRenderer()],
    Injector.NULL as EnvironmentInjector,
  );

describe('provideRenderer', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("gives HttpClient the relay's interceptor (network/http-relay.ts)", () => {
    expect(createInjector().get(ɵHTTP_ROOT_INTERCEPTOR_FNS)).toEqual([
      httpRelayInterceptor,
    ]);
  });

  describe('LYNX_DOCUMENT', () => {
    it('provides LynxDocument', () => {
      const injector = createInjector();

      const doc = injector.get(LYNX_DOCUMENT);

      expect(doc).toBeInstanceOf(LynxDocument);
    });

    it("puts the keyboard's height back when the app is destroyed", () => {
      const injector = createInjector();
      injector.get(LYNX_DOCUMENT);
      let report: (event: { detail?: { height?: number } }) => void = () => {};
      listenForKeyboard({
        addEventListener: (_name, listener) => {
          report = listener;
        },
      });
      report({ detail: { height: 336 } });
      const keyboard = new LynxKeyboard();
      expect(keyboard.height()).toBe(336);

      (injector as unknown as { destroy(): void }).destroy();

      expect(keyboard.height()).toBe(0);
    });
  });

  describe('DOCUMENT', () => {
    it('provides the document every element is in', () => {
      vi.stubGlobal('__MAIN_THREAD__', false);
      const injector = createInjector();

      const doc = injector.get(DOCUMENT);

      // As in a browser, it's what an element's ownerDocument is, so code
      // that listens on it hears what document: listeners do.
      expect(doc).toBe(globalEvents().document);
      // TransferState's factory looks up Angular SSR's `<script id="ng-state">`
      // via getElementById; Lynx never has one, so it must exist and say so.
      expect(doc.getElementById('ng-state')).toBeNull();
      // The window, where code that measures elements (ngxtension's resize
      // directive, which angular-three sizes its canvas with) looks for
      // ResizeObserver.
      expect(doc.defaultView).toBe(globalThis);
    });
  });

  describe('APP_BASE_HREF', () => {
    it('provides "/" as APP_BASE_HREF', () => {
      vi.stubGlobal('__MAIN_THREAD__', false);
      const injector = createInjector();

      const baseHref = injector.get(APP_BASE_HREF);

      expect(baseHref).toBe('/');
    });
  });

  describe('IMAGE_CONFIG', () => {
    it('disables both image performance warnings so ImagePerformanceWarning.start() never reaches getDocument()', () => {
      vi.stubGlobal('__MAIN_THREAD__', false);
      const injector = createInjector();

      const config = injector.get(IMAGE_CONFIG);

      // Both must be true: ImagePerformanceWarning only early-returns when
      // disableImageSizeWarning AND disableImageLazyLoadWarning are set.
      expect(config.disableImageSizeWarning).toBe(true);
      expect(config.disableImageLazyLoadWarning).toBe(true);
    });
  });

  describe('ɵDomRendererFactory2', () => {
    it('leaves it out, for ɵenableDomRenderer() to give where a module names it', () => {
      // Providing it would keep Angular's DOM renderer in every app's
      // main-thread script, as the class is the token (issue #707).
      vi.stubGlobal('__MAIN_THREAD__', false);
      const injector = createInjector();
      expect(injector.get(ɵDomRendererFactory2, null)).toBeNull();
      expect(injector.get(LynxRendererFactory2)).toBeInstanceOf(
        LynxRendererFactory2,
      );
    });
  });

  describe('RendererFactory2', () => {
    it('provides LynxRendererFactory2 as RendererFactory2', () => {
      vi.stubGlobal('__MAIN_THREAD__', false);
      const injector = createInjector();

      const factory = injector.get(RendererFactory2);

      expect(factory).toBeInstanceOf(LynxRendererFactory2);
    });

    it('RendererFactory2 and LynxRendererFactory2 tokens resolve to the same instance', () => {
      vi.stubGlobal('__MAIN_THREAD__', false);
      const injector = createInjector();

      const viaToken = injector.get(RendererFactory2);
      const viaClass = runInInjectionContext(injector, () =>
        inject(LynxRendererFactory2),
      );

      expect(viaToken).toBe(viaClass);
    });
  });

  describe('ErrorHandler', () => {
    it('provides LynxErrorHandler as ErrorHandler', () => {
      vi.stubGlobal('__MAIN_THREAD__', false);
      const injector = createInjector();

      const handler = injector.get(ErrorHandler);

      expect(handler).toBeInstanceOf(LynxErrorHandler);
    });
  });
});
