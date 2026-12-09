// @vitest-environment jsdom
import '@angular/compiler';
import {
  Component,
  createEnvironmentInjector,
  ElementRef,
  EnvironmentInjector,
  provideZonelessChangeDetection,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { LynxAccessibilitySettings } from '../accessibility';
import { LynxStickToEnd, STICK_TO_END_SLOP } from './stick-to-end';

/** The frames afterFrame was asked to wait for, run by `frame()`. */
const frames = vi.hoisted(() => ({
  pending: [] as { run: () => void; canceled: boolean }[],
}));

vi.mock('../animation/after-frame', () => ({
  afterFrame: (callback: () => void) => {
    const entry = { run: callback, canceled: false };
    frames.pending.push(entry);
    return () => {
      entry.canceled = true;
    };
  },
}));

/**
 * Runs the callbacks waiting for a frame, as the frame after a flush would.
 */
const frame = (): void => {
  const due = frames.pending.splice(0);
  for (const entry of due) if (!entry.canceled) entry.run();
};

/**
 * Sets a signal input's value through Angular's reactive node, as a
 * template binding would: JIT directives made with `new` have no binding.
 */
const setInput = (input: unknown, value: unknown): void => {
  const node = (input as Record<symbol, object>)[
    Object.getOwnPropertySymbols(input).find(
      (s) => s.toString() === 'Symbol(SIGNAL)',
    )!
  ] as { applyValueToInputSignal?: unknown };
  const proto = Object.getPrototypeOf(node) as {
    applyValueToInputSignal: (node: object, value: unknown) => void;
  };
  proto.applyValueToInputSignal(node, value);
};

/**
 * A `<scroll-view>` that records its listeners and its UI method calls.
 */
const scrollView = () => {
  const listeners = new Map<string, (event: { detail: object }) => void>();
  const removed: string[] = [];
  return {
    listeners,
    removed,
    invoke: vi.fn(),
    addEventListener: vi.fn(
      (name: string, cb: (event: { detail: object }) => void) => {
        listeners.set(name, cb);
        return () => removed.push(name);
      },
    ),
    fire(name: string, detail: object): void {
      listeners.get(name)!({ detail });
    },
  };
};

type ScrollView = ReturnType<typeof scrollView>;

/**
 * A scroll detail for content `scrollHeight` tall, scrolled to `scrollTop`.
 */
const scroll = (scrollHeight: number, scrollTop: number, deltaY: number) => ({
  scrollTop,
  scrollLeft: 0,
  scrollHeight,
  scrollWidth: 0,
  deltaX: 0,
  deltaY,
});

describe('LynxStickToEnd', () => {
  const reduceMotion = signal(false);
  let view: ScrollView;
  let injector: EnvironmentInjector;

  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    frames.pending.length = 0;
    reduceMotion.set(false);
    view = scrollView();
  });

  afterEach(() => {
    if (!injector.destroyed) injector.destroy();
    vi.unstubAllGlobals();
  });

  /**
   * Makes the directive on `view`, with the content there unless told.
   */
  const create = (arrived = true): LynxStickToEnd => {
    injector = createEnvironmentInjector(
      [
        { provide: ElementRef, useValue: new ElementRef(view) },
        { provide: LynxAccessibilitySettings, useValue: { reduceMotion } },
      ],
      TestBed.inject(EnvironmentInjector),
    );
    const directive = runInInjectionContext(
      injector,
      () => new LynxStickToEnd(),
    );
    setInput(directive.arrived, arrived);
    TestBed.tick();
    return directive;
  };

  /**
   * A 400px scroll view whose 1000px content has been laid out.
   */
  const laidOut = (arrived = true): LynxStickToEnd => {
    const directive = create(arrived);
    view.fire('bindlayoutchange', { height: 400 });
    view.fire('bindcontentsizechanged', scroll(1000, 0, 0));
    return directive;
  };

  it('jumps to the end when the content first arrives', () => {
    laidOut();

    expect(view.invoke).toHaveBeenCalledExactlyOnceWith('scrollTo', {
      offset: 600,
      smooth: false,
    });
  });

  it('glides to the new end as the content grows', () => {
    laidOut();
    view.invoke.mockClear();

    view.fire('bindcontentsizechanged', scroll(1100, 600, 0));

    expect(view.invoke).toHaveBeenCalledExactlyOnceWith('scrollTo', {
      offset: 700,
      smooth: true,
    });
  });

  it('goes to the new end at once under Reduce Motion', () => {
    laidOut();
    reduceMotion.set(true);
    view.invoke.mockClear();

    view.fire('bindcontentsizechanged', scroll(1100, 600, 0));

    expect(view.invoke).toHaveBeenCalledWith('scrollTo', {
      offset: 700,
      smooth: false,
    });
  });

  it('goes to the end of content that fits, at the top', () => {
    create();
    view.fire('bindlayoutchange', { height: 400 });
    view.fire('bindcontentsizechanged', scroll(300, 0, 0));

    expect(view.invoke).toHaveBeenCalledWith('scrollTo', {
      offset: 0,
      smooth: false,
    });
  });

  it('waits for the content to be measured before it scrolls', () => {
    create();
    view.fire('bindlayoutchange', { height: 400 });
    frame();

    expect(view.invoke).not.toHaveBeenCalled();
  });

  it('waits for the scroll view to be measured before it scrolls', () => {
    create();
    view.fire('bindcontentsizechanged', scroll(1000, 0, 0));

    expect(view.invoke).not.toHaveBeenCalled();
  });

  it('scrolls a frame after the scroll view changes size', () => {
    laidOut();
    view.invoke.mockClear();

    // The keyboard comes out: Android says so before the view has shrunk.
    view.fire('bindlayoutchange', { height: 300 });
    expect(view.invoke).not.toHaveBeenCalled();

    frame();
    expect(view.invoke).toHaveBeenCalledExactlyOnceWith('scrollTo', {
      offset: 700,
      smooth: true,
    });
  });

  it('scrolls once for sizes that change twice before a frame', () => {
    laidOut();
    view.invoke.mockClear();

    view.fire('bindlayoutchange', { height: 300 });
    view.fire('bindlayoutchange', { height: 200 });
    frame();

    expect(view.invoke).toHaveBeenCalledExactlyOnceWith('scrollTo', {
      offset: 800,
      smooth: true,
    });
  });

  it('is at its end until the person scrolls back', () => {
    const directive = laidOut();
    expect(directive.atEnd()).toBe(true);

    view.fire('bindscroll', scroll(1000, 600, 30));
    expect(directive.atEnd()).toBe(true);

    view.fire('bindscroll', scroll(1000, 500, -100));
    expect(directive.atEnd()).toBe(false);
  });

  it('counts a scroll within a few px of the end as at the end', () => {
    const directive = laidOut();

    view.fire('bindscroll', scroll(1000, 600 - STICK_TO_END_SLOP, -4));

    expect(directive.atEnd()).toBe(true);
  });

  it("doesn't take a downward scroll short of the end for leaving it", () => {
    const directive = laidOut();

    // One step of the directive's own glide toward a new end.
    view.fire('bindscroll', scroll(1200, 650, 50));

    expect(directive.atEnd()).toBe(true);
  });

  it('leaves a person who scrolled back where they are', () => {
    laidOut();
    view.fire('bindscroll', scroll(1000, 200, -400));
    view.invoke.mockClear();

    view.fire('bindcontentsizechanged', scroll(1100, 200, 0));
    view.fire('bindlayoutchange', { height: 300 });
    frame();

    expect(view.invoke).not.toHaveBeenCalled();
  });

  it('follows again once the person scrolls back to the end', () => {
    const directive = laidOut();
    view.fire('bindscroll', scroll(1000, 200, -400));

    view.fire('bindscroll', scroll(1000, 600, 400));
    expect(directive.atEnd()).toBe(true);

    view.invoke.mockClear();
    view.fire('bindcontentsizechanged', scroll(1100, 600, 0));
    expect(view.invoke).toHaveBeenCalledWith('scrollTo', {
      offset: 700,
      smooth: true,
    });
  });

  it("doesn't take scrolltolower for the end, which a lower-threshold sends early", () => {
    const directive = laidOut();
    view.fire('bindscroll', scroll(1000, 200, -400));

    // With lower-threshold="300", 100px above the end.
    view.listeners.get('bindscrolltolower')?.({
      detail: scroll(1000, 500, 300),
    });

    expect(directive.atEnd()).toBe(false);
  });

  it('goes back to the end when the app calls rejoin()', () => {
    const directive = laidOut();
    view.fire('bindscroll', scroll(1000, 200, -400));
    view.invoke.mockClear();

    directive.rejoin();

    expect(directive.atEnd()).toBe(true);
    expect(view.invoke).toHaveBeenCalledExactlyOnceWith('scrollTo', {
      offset: 600,
      smooth: true,
    });
  });

  it('stays with the end when iOS moves it there before saying the view grew', () => {
    const directive = laidOut();
    view.fire('bindlayoutchange', { height: 300 });
    frame();
    view.fire('bindscroll', scroll(1000, 700, 100));
    view.invoke.mockClear();

    // The view grows back to 400px while at its end: iOS moves it up to
    // its new end, and says so before it says the view's new height.
    view.fire('bindscroll', scroll(1000, 600, -100));
    view.fire('bindlayoutchange', { height: 400 });
    expect(directive.atEnd()).toBe(true);

    view.fire('bindcontentsizechanged', scroll(1100, 600, 0));
    expect(view.invoke).toHaveBeenCalledWith('scrollTo', {
      offset: 700,
      smooth: true,
    });
  });

  it('leaves the scroll view alone until the content arrives', () => {
    laidOut(false);
    frame();

    expect(view.invoke).not.toHaveBeenCalled();
  });

  it('jumps to the end when the content arrives', () => {
    const directive = laidOut(false);

    setInput(directive.arrived, true);
    TestBed.tick();

    expect(view.invoke).toHaveBeenCalledExactlyOnceWith('scrollTo', {
      offset: 600,
      smooth: false,
    });
  });

  it('jumps to the end and follows it again when content arrives again', () => {
    const directive = laidOut();
    view.fire('bindscroll', scroll(1000, 200, -400));
    setInput(directive.arrived, false);
    TestBed.tick();
    view.fire('bindcontentsizechanged', scroll(800, 0, 0));
    view.invoke.mockClear();

    setInput(directive.arrived, true);
    TestBed.tick();

    expect(directive.atEnd()).toBe(true);
    expect(view.invoke).toHaveBeenCalledExactlyOnceWith('scrollTo', {
      offset: 400,
      smooth: false,
    });
  });

  it('stops listening, and drops a scroll waiting for a frame, when destroyed', () => {
    laidOut();
    view.invoke.mockClear();
    view.fire('bindlayoutchange', { height: 300 });

    injector.destroy();
    frame();

    expect(view.removed.sort()).toEqual([
      'bindcontentsizechanged',
      'bindlayoutchange',
      'bindscroll',
    ]);
    expect(view.invoke).not.toHaveBeenCalled();
  });

  it('is destroyed cleanly with no scroll waiting', () => {
    laidOut();

    expect(() => injector.destroy()).not.toThrow();
  });

  describe('in the web preview', () => {
    beforeEach(() => {
      vi.stubGlobal('__WEB__', true);
    });

    it('goes past the end, where the browser stops it, a frame after each render', () => {
      // With no size from the scroll view, which says none on the web.
      const directive = create();
      frame();
      expect(view.invoke).toHaveBeenNthCalledWith(1, 'scrollTo', {
        offset: Number.MAX_SAFE_INTEGER,
        smooth: false,
      });
      view.invoke.mockClear();

      // A view whose template changes, as the scroll view's content would.
      const count = signal(0);
      @Component({ selector: 'app-messages', template: '{{ count() }}' })
      class Messages {
        readonly count = count;
      }
      TestBed.createComponent(Messages, { inferTagName: true });
      TestBed.tick();
      frames.pending.length = 0;
      count.set(1);
      TestBed.tick();
      frame();

      expect(directive.atEnd()).toBe(true);
      expect(view.invoke).toHaveBeenCalledExactlyOnceWith('scrollTo', {
        offset: Number.MAX_SAFE_INTEGER,
        smooth: true,
      });
    });

    it('follows again once the scroll view says it reached its end', () => {
      const directive = create();
      view.fire('bindscroll', scroll(1000, 200, -400));
      expect(directive.atEnd()).toBe(false);

      view.fire('bindscrolltolower', scroll(1000, 600, 400));
      expect(directive.atEnd()).toBe(true);

      injector.destroy();
      expect(view.removed).toContain('bindscrolltolower');
    });
  });
});
