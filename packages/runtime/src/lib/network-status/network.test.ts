// @vitest-environment jsdom
import '@angular/compiler';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { LynxGlobalData } from '../data-flow/global-data';
import { LynxNetwork } from './network';

/**
 * A page window whose connection a test can change, like a browser's: it
 * fires `online` or `offline` as `navigator.onLine` changes.
 */
const fakeWindow = (onLine: unknown) => {
  const listeners = new Map<string, Set<() => void>>();
  return {
    navigator: { onLine },
    addEventListener: vi.fn((type: string, fn: () => void) => {
      const forType = listeners.get(type) ?? new Set();
      forType.add(fn);
      listeners.set(type, forType);
    }),
    removeEventListener: vi.fn((type: string, fn: () => void) =>
      listeners.get(type)?.delete(fn),
    ),
    connect(next: boolean) {
      this.navigator.onLine = next;
      for (const fn of listeners.get(next ? 'online' : 'offline') ?? []) fn();
    },
  };
};

const stubWebPage = (window: object | undefined) => {
  vi.stubGlobal('__WEB__', true);
  vi.stubGlobal('__GetPageElement', () =>
    window ? { ownerDocument: { defaultView: window } } : undefined,
  );
};

/**
 * The service from an app's root injector, which afterNextRender() needs.
 */
const create = (globalData = signal<Record<string, unknown>>({})) => {
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxGlobalData, useValue: { globalData } },
    ],
  });
  return { network: TestBed.inject(LynxNetwork), globalData };
};

describe('LynxNetwork', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  describe('on native Lynx', () => {
    it('is online when the host sends nothing, as Lynx Explorer does', () => {
      vi.stubGlobal('__WEB__', false);
      const { network } = create();

      expect(network.online()).toBe(true);
    });

    it("starts from the host's global props", () => {
      vi.stubGlobal('__WEB__', false);
      const { network } = create(signal({ online: false }));

      expect(network.online()).toBe(false);
    });

    it('follows the connection as the host sends it again', () => {
      vi.stubGlobal('__WEB__', false);
      const { network, globalData } = create(signal({ online: true }));

      globalData.set({ online: false });
      expect(network.online()).toBe(false);

      globalData.set({ online: true });
      expect(network.online()).toBe(true);
    });

    it('ignores a value that is not a boolean', () => {
      vi.stubGlobal('__WEB__', false);
      const { network } = create(signal({ online: 0 }));

      expect(network.online()).toBe(true);
    });
  });

  describe('in the web preview', () => {
    it("follows the page's navigator.onLine", () => {
      const window = fakeWindow(true);
      stubWebPage(window);
      const { network } = create();

      expect(network.online()).toBe(true);

      window.connect(false);
      expect(network.online()).toBe(false);

      window.connect(true);
      expect(network.online()).toBe(true);
    });

    it('starts offline on an offline page', () => {
      stubWebPage(fakeWindow(false));
      const { network } = create();

      expect(network.online()).toBe(false);
    });

    it('lets what the host sends win over the page', () => {
      stubWebPage(fakeWindow(true));
      const { network } = create(signal({ online: false }));

      expect(network.online()).toBe(false);
    });

    it('stops listening when its injector is destroyed', () => {
      const window = fakeWindow(true);
      stubWebPage(window);
      create();

      TestBed.resetTestingModule();

      for (const [type, listener] of window.addEventListener.mock.calls) {
        expect(window.removeEventListener).toHaveBeenCalledWith(type, listener);
      }
      expect(window.removeEventListener).toHaveBeenCalledTimes(2);
    });

    it('is online when the page window has no navigator.onLine', () => {
      stubWebPage({ navigator: {} });
      const { network } = create();

      expect(network.online()).toBe(true);
    });

    it('is online when the page has no window to read', () => {
      stubWebPage(undefined);
      const { network } = create();
      // Still none after the first render.
      TestBed.tick();

      expect(network.online()).toBe(true);
    });

    it('is online when the page element is not there yet', () => {
      vi.stubGlobal('__WEB__', true);
      vi.stubGlobal('__GetPageElement', undefined);
      const { network } = create();

      expect(network.online()).toBe(true);
    });

    it('follows the page once the first render has created it', () => {
      // Injected before the root component, as an app initializer can.
      const window = fakeWindow(false);
      vi.stubGlobal('__WEB__', true);
      vi.stubGlobal('__GetPageElement', () => undefined);
      const { network } = create();
      expect(network.online()).toBe(true);

      stubWebPage(window);
      TestBed.tick();

      expect(network.online()).toBe(false);
      window.connect(true);
      expect(network.online()).toBe(true);
    });
  });
});
