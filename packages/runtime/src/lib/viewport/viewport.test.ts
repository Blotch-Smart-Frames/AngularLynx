import {
  type DestroyableInjector,
  DOCUMENT,
  Injector,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LynxGlobalData } from '../data-flow/global-data';
import { LynxViewport } from './viewport';

/**
 * A window whose size a test can change, firing `resize` as the runtime's
 * window does once Lynx has laid the page out at its new size.
 */
const fakeWindow = (innerWidth: number, innerHeight: number) => {
  const listeners = new Set<() => void>();
  return {
    innerWidth,
    innerHeight,
    addEventListener: vi.fn((type: string, fn: () => void) => {
      if (type === 'resize') listeners.add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: () => void) => {
      if (type === 'resize') listeners.delete(fn);
    }),
    resize(width: number, height: number) {
      this.innerWidth = width;
      this.innerHeight = height;
      for (const fn of listeners) fn();
    },
    get listening() {
      return listeners.size;
    },
  };
};

const create = (
  globalData = signal<Record<string, unknown>>({}),
  window: object | null = fakeWindow(412, 915),
) => {
  const injector = Injector.create({
    providers: [
      { provide: LynxGlobalData, useValue: { globalData } },
      { provide: DOCUMENT, useValue: { defaultView: window } },
    ],
  }) as DestroyableInjector;
  const viewport = runInInjectionContext(injector, () => new LynxViewport());
  return { viewport, globalData, injector };
};

// The Pixel 9 Pro Fold emulator's inner screen, in dp, as the Android shell
// sent it.
const UNFOLDED = {
  screenWidth: 851.7,
  screenHeight: 882.9,
  viewportWidth: 851.7,
  viewportHeight: 882.9,
};

describe('LynxViewport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("from the host's global props", () => {
    it('reads the page and the window sizes', () => {
      const { viewport } = create(signal({ ...UNFOLDED }));

      expect(viewport.width()).toBe(851.7);
      expect(viewport.height()).toBe(882.9);
      expect(viewport.screenWidth()).toBe(851.7);
      expect(viewport.screenHeight()).toBe(882.9);
    });

    // The shells send the sizes again when the phone folds or unfolds, the
    // phone rotates, or split screen resizes the window.
    it('follows them as the phone folds', () => {
      const { viewport, globalData } = create(signal({ ...UNFOLDED }));

      // Its outer screen.
      globalData.set({
        screenWidth: 443.1,
        screenHeight: 994.5,
        viewportWidth: 443.1,
        viewportHeight: 994.5,
      });

      expect(viewport.width()).toBe(443.1);
      expect(viewport.height()).toBe(994.5);
      expect(viewport.screenWidth()).toBe(443.1);
      expect(viewport.screenHeight()).toBe(994.5);
    });

    // A LynxView inside the safe area ("edgeToEdge": false) is smaller than
    // the window, and so is one in a dialog or a card.
    it('keeps the page and the window apart', () => {
      const { viewport } = create(
        signal({
          screenWidth: 402,
          screenHeight: 874,
          viewportWidth: 402,
          viewportHeight: 778,
        }),
      );

      expect(viewport.height()).toBe(778);
      expect(viewport.screenHeight()).toBe(874);
    });

    it('prefers them to the window it measures', () => {
      const window = fakeWindow(100, 100);
      const { viewport } = create(signal({ ...UNFOLDED }), window);

      window.resize(200, 300);

      expect(viewport.width()).toBe(851.7);
      expect(viewport.height()).toBe(882.9);
    });

    it("takes a number's text, as Lynx Explorer passes a bundle URL's query parameters", () => {
      const { viewport } = create(
        signal({ viewportWidth: '600', viewportHeight: '960' }),
      );

      expect(viewport.width()).toBe(600);
      expect(viewport.height()).toBe(960);
    });

    it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, '', 'wide', true])(
      'ignores %s, which is no size',
      (viewportWidth) => {
        const { viewport } = create(signal({ viewportWidth }));

        expect(viewport.width()).toBe(412);
      },
    );
  });

  describe('without them', () => {
    it("reads the page's size from its window", () => {
      const { viewport } = create();

      expect(viewport.width()).toBe(412);
      expect(viewport.height()).toBe(915);
    });

    it("follows the window's resize event, and stops listening when destroyed", () => {
      const window = fakeWindow(412, 915);
      const { viewport, injector } = create(signal({}), window);

      window.resize(851.7, 882.9);

      expect(viewport.width()).toBe(851.7);
      expect(viewport.height()).toBe(882.9);
      expect(window.listening).toBe(1);

      injector.destroy();

      expect(window.listening).toBe(0);
    });

    // Lynx sets SystemInfo once, when the page starts.
    it("takes the window's size from SystemInfo", () => {
      vi.stubGlobal('SystemInfo', {
        pixelWidth: 1080,
        pixelHeight: 2424,
        pixelRatio: 2.625,
      });
      const { viewport } = create();

      expect(viewport.screenWidth()).toBeCloseTo(411.43);
      expect(viewport.screenHeight()).toBeCloseTo(923.43);
    });

    it("takes the page's size for the window's where there's no SystemInfo", () => {
      const { viewport } = create();

      expect(viewport.screenWidth()).toBe(412);
      expect(viewport.screenHeight()).toBe(915);
    });

    it("reads the screen's size where there's no document", () => {
      vi.stubGlobal('SystemInfo', {
        pixelWidth: 1206,
        pixelHeight: 2622,
        pixelRatio: 3,
      });
      const injector = Injector.create({
        providers: [
          { provide: LynxGlobalData, useValue: { globalData: signal({}) } },
        ],
      });
      const viewport = runInInjectionContext(
        injector,
        () => new LynxViewport(),
      );

      expect(viewport.width()).toBe(402);
      expect(viewport.height()).toBe(874);
    });

    it("reads the screen's size where there's no window", () => {
      vi.stubGlobal('SystemInfo', {
        pixelWidth: 1206,
        pixelHeight: 2622,
        pixelRatio: 3,
      });
      const { viewport } = create(signal({}), null);

      expect(viewport.width()).toBe(402);
      expect(viewport.height()).toBe(874);
    });
  });

  describe('orientation', () => {
    it.each([
      [412, 915, 'portrait'],
      [915, 412, 'landscape'],
      // As @media (orientation: portrait) has it.
      [884, 884, 'portrait'],
      // The Pixel 9 Pro Fold emulator unfolded, turned on its side.
      [882.9, 851.7, 'landscape'],
    ] as const)('is %s by %s: %s', (width, height, orientation) => {
      const { viewport } = create(
        signal({ viewportWidth: width, viewportHeight: height }),
      );

      expect(viewport.orientation()).toBe(orientation);
    });

    it('follows the page as it changes shape', () => {
      const { viewport, globalData } = create(
        signal({ viewportWidth: 412, viewportHeight: 915 }),
      );
      expect(viewport.orientation()).toBe('portrait');

      globalData.set({ viewportWidth: 915, viewportHeight: 412 });

      expect(viewport.orientation()).toBe('landscape');
    });
  });
});
