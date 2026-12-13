import '@angular/compiler';
import {
  isPlatformBrowser,
  ɵgetDOM,
  ɵsetRootDomAdapter,
} from '@angular/common';
import {
  DOCUMENT,
  ErrorHandler,
  Injector,
  PLATFORM_ID,
  PLATFORM_INITIALIZER,
  ɵgetDocument,
  ɵINJECTOR_SCOPE,
  ɵsetDocument,
} from '@angular/core';
import { ɵBrowserDomAdapter } from '@angular/platform-browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LYNX_APP_PROVIDERS,
  LYNX_PLATFORM_PROVIDERS,
} from './bootstrap-providers';

describe('LYNX_PLATFORM_PROVIDERS', () => {
  const platform = () =>
    Injector.create({ providers: LYNX_PLATFORM_PROVIDERS });

  afterEach(() => {
    ɵsetRootDomAdapter(null as never);
    ɵsetDocument(undefined);
    vi.unstubAllGlobals();
  });

  it('makes the app a browser app, as in the web preview', () => {
    expect(isPlatformBrowser(platform().get(PLATFORM_ID))).toBe(true);
  });

  it("installs the browser's DOM adapter, which Meta reads", () => {
    for (const initialize of platform().get(PLATFORM_INITIALIZER)) {
      initialize();
    }
    expect(ɵgetDOM()).toBeInstanceOf(ɵBrowserDomAdapter);
  });

  it("gives the global document, and makes it Angular's own", () => {
    // The runtime's stand-in (global-events) on Lynx.
    const standIn = { nodeType: 9 };
    vi.stubGlobal('document', standIn);
    const document = platform().get(DOCUMENT);
    expect(document).toBe(standIn);
    expect(ɵgetDocument()).toBe(document);
  });
});

describe('LYNX_APP_PROVIDERS', () => {
  const app = () => Injector.create({ providers: LYNX_APP_PROVIDERS });

  it("makes the app's injector the root one", () => {
    expect(app().get(ɵINJECTOR_SCOPE)).toBe('root');
  });

  it("has Angular's error handler, which provideRenderer() replaces", () => {
    expect(app().get(ErrorHandler)).toBeInstanceOf(ErrorHandler);
  });
});
