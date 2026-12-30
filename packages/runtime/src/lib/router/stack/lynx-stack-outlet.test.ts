// @vitest-environment jsdom
import '@angular/compiler';
import { Location, LocationStrategy } from '@angular/common';
import { MockLocationStrategy } from '@angular/common/testing';
import {
  Component,
  EnvironmentInjector,
  type OnDestroy,
  type EnvironmentProviders,
  type Provider,
  type Type,
  createComponent,
  inject,
  provideZonelessChangeDetection,
  type DebugElement,
  signal,
} from '@angular/core';
import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import {
  type ActivatedRouteSnapshot,
  ActivatedRoute,
  BaseRouteReuseStrategy,
  type DetachedRouteHandle,
  NavigationError,
  type Params,
  ROUTER_OUTLET_DATA,
  RedirectCommand,
  RouteReuseStrategy,
  Router,
  RouterOutlet,
  type Routes,
  provideRouter as provideAngularRouter,
  withComponentInputBinding,
  withErrorBoundaries,
} from '@angular/router';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from 'vitest';
import { LynxAccessibilitySettings } from '../../accessibility/accessibility-settings';
import { LynxElement } from '../../lynx-element/lynx-element';
import { provideRouter } from '../lynx-router';
import type { LynxLocationStrategy } from '../lynx-location-strategy';
import {
  type StartedTransition,
  spyOnTransitions,
} from '../../testing/transition-spy';
import {
  keepsRightwardSlides,
  LynxStackOutlet,
  SETTLED_TRANSFORM,
} from './lynx-stack-outlet';
import { LynxStackBottomBar } from './stack-bottom-bar';
import { LynxStackChrome, STILL } from './stack-chrome';
import { LynxStackPage } from './stack-page';
import { isLeftScreen } from '../../accessibility/left-screens';
import { BackGestures } from '../../back-button/back-gesture';

/** Every page made, so a test can find a page's instance and its fate. */
const made: Page[] = [];

@Component({ selector: 'test-page', template: 'page' })
class Page implements OnDestroy {
  readonly route = inject(ActivatedRoute);
  readonly outletData = inject(ROUTER_OUTLET_DATA);
  readonly stackPage = inject(LynxStackPage);
  /** The chrome for a bar on the page. */
  readonly chrome = inject(LynxStackChrome);
  destroyed = false;
  readonly params: Params[] = [];
  readonly queryParams: Params[] = [];

  constructor() {
    made.push(this);
    this.route.params.subscribe((params) => this.params.push(params));
    this.route.queryParams.subscribe((params) => this.queryParams.push(params));
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }
}

/**
 * A page with an input, which withComponentInputBinding() sets.
 */
@Component({
  selector: 'test-input-page',
  template: '{{ id }}',
  inputs: ['id'],
})
class InputPage {
  id?: string;
}

/**
 * How the flaky pages behave: fine, throwing as they're made, or throwing
 * as they're checked.
 */
const flakiness = signal<'fine' | 'made' | 'checked'>('fine');

/** Every flaky page made. */
const flaky: Flaky[] = [];

/**
 * A page that throws as it's made or checked, as `flakiness` says.
 */
@Component({ selector: 'test-flaky', template: '{{ label() }}' })
class Flaky implements OnDestroy {
  destroyed = false;

  constructor() {
    if (flakiness() === 'made') throw new Error('made');
    flaky.push(this);
  }

  label(): string {
    if (flakiness() === 'checked') throw new Error('checked');
    return 'flaky';
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }
}

/**
 * A page that redirects as it's made.
 */
@Component({ selector: 'test-redirects', template: 'never' })
class Redirects {
  constructor() {
    throw new RedirectCommand(inject(Router).parseUrl('/notes'));
  }
}

/** Every error page made. */
const errorPages: ErrorPage[] = [];

/** Whether the error page throws as it's made, as the page did. */
const errorPageFails = signal(false);

/**
 * The error component, in the place of a page that threw.
 */
@Component({
  selector: 'test-error-page',
  template: 'error {{ id }}: {{ error?.message }}',
  inputs: ['error', 'id'],
})
class ErrorPage implements OnDestroy {
  error?: Error;
  id?: string;
  destroyed = false;

  constructor() {
    if (errorPageFails()) throw new Error('error page');
    errorPages.push(this);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }
}

/** The routes of the specs of error boundaries. */
const BOUNDARY_ROUTES: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'notes' },
  { path: 'notes', component: Page },
  { path: 'notes/:id', component: Page },
  // Its own error component: the default one, as some specs have none.
  { path: 'notes/:id/flaky', component: Flaky, errorComponent: ErrorPage },
  { path: 'notes/:id/flaky/more', component: Page },
  { path: 'notes/:id/redirects', component: Redirects },
];

/**
 * A page with an outlet of its own, for child routes.
 */
@Component({
  selector: 'test-parent-page',
  template: '<router-outlet />',
  imports: [RouterOutlet],
})
class ParentPage {}

/**
 * A page with a stack of its own, inside the outer one.
 */
@Component({
  selector: 'test-nest-page',
  template: '<lynx-stack-outlet />',
  imports: [LynxStackOutlet],
})
class NestPage {
  readonly chrome = inject(LynxStackChrome);

  constructor() {
    nests.push(this);
  }
}

/** Every page with a stack of its own made. */
const nests: NestPage[] = [];

/** Every bottom bar made, so a test can see where it is. */
const bars: Bar[] = [];

/**
 * A bottom bar, which a page can carry.
 */
@Component({
  selector: 'test-bar',
  template: 'bar',
  hostDirectives: [LynxStackBottomBar],
})
class Bar {
  readonly bar = inject(LynxStackBottomBar);

  constructor() {
    bars.push(this);
  }
}

/**
 * A page with a stack of its own and a bar of its own, beside it.
 */
@Component({
  selector: 'test-bar-nest-page',
  template: '<lynx-stack-outlet /><test-bar />',
  imports: [LynxStackOutlet, Bar],
})
class BarNestPage {}

/**
 * The stack with the app's bottom bar beside it, as a tab bar or a dock is.
 */
@Component({
  selector: 'test-bar-host',
  template: `
    <lynx-stack-outlet />
    @if (barShown()) {
      <test-bar />
    }
    <lynx-stack-outlet name="side" />
  `,
  imports: [LynxStackOutlet, Bar],
})
class BarHost {
  readonly barShown = signal(true);
}

@Component({
  selector: 'test-host',
  template: `
    <lynx-stack-outlet [routerOutletData]="data()" />
    <lynx-stack-outlet name="side" />
  `,
  imports: [LynxStackOutlet],
})
class Host {
  readonly data = signal('outlet data');
}

/**
 * The stack in an `@if`, which takes it away without the router.
 */
@Component({
  selector: 'test-if-host',
  template: `
    @if (shown()) {
      <lynx-stack-outlet />
    }
  `,
  imports: [LynxStackOutlet],
})
class IfHost {
  readonly shown = signal(true);
}

/** Whether the next navigation can leave the guarded page. */
let canLeave = true;

const ROUTES: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'notes' },
  { path: 'notes', component: Page },
  { path: 'notes/:id', component: Page },
  { path: 'notes/:id/edit', component: Page },
  // A page that keeps the bottom bar, pushed as it is.
  {
    path: 'notes/:id/share',
    component: Page,
    data: { bottomBar: 'visible' },
  },
  // A stack inside a page of the outer one.
  {
    path: 'notes/:id/nest',
    component: NestPage,
    children: [
      { path: '', component: Page },
      { path: 'kept', component: Page, data: { bottomBar: 'visible' } },
      // A third stack, inside the second.
      {
        path: 'deeper',
        component: NestPage,
        children: [{ path: '', component: Page }],
      },
      { path: ':item', component: Page },
    ],
  },
  // Deeper than the page with the stack inside it: the outer stack pushes it.
  { path: 'notes/:id/nest/:item/info', component: Page },
  { path: 'settings', component: Page },
  // A first page without the bottom bar.
  { path: 'player', component: Page, data: { bottomBar: 'hidden' } },
  { path: 'input/:id', component: InputPage },
  {
    path: 'guarded/:id',
    component: Page,
    canDeactivate: [() => canLeave],
  },
  {
    path: 'parent',
    component: ParentPage,
    children: [
      { path: '', component: Page },
      { path: 'child', component: Page },
    ],
  },
  { path: 'aside', component: Page, outlet: 'side' },
  // A stack inside a page, with a bar of the page's own.
  {
    path: 'bars',
    component: BarNestPage,
    children: [
      { path: '', component: Page },
      { path: ':item', component: Page },
    ],
  },
];

/** iOS's push and pop's timing function. */
const IOS_EASING = 'cubic-bezier(0.32, 0.68, 0.12, 1)';

/**
 * A push or a pop's `transition` of transform and opacity.
 */
const transitionOf = (ms: number, easing = IOS_EASING) =>
  `transform ${ms}ms ${easing}, opacity ${ms}ms ${easing}`;

/**
 * Past the next frame, after which a navigation's slide starts (see
 * afterFrame): the fake clock draws one every 16ms from its start, so one is
 * at most that far away.
 */
const nextFrame = () => vi.advanceTimersByTimeAsync(20);

/**
 * SETTLED_TRANSFORM as a style reads it back (jsdom shortens
 * `translate(0px, 0px)` to `translate(0px)`).
 */
const settledTransform = (() => {
  const element = document.createElement('div');
  element.style.transform = SETTLED_TRANSFORM;
  return element.style.transform;
})();

/**
 * The routed component's host in a page's frame: the frame's last child, as
 * the bar a page carries may come before it.
 */
const pageHost = (frame: Element): Element => frame.lastElementChild!;

describe('LynxStackOutlet', () => {
  /** The transitions started since the test began, or since cleared. */
  let started: StartedTransition[];
  let restoreTransitions: () => void;
  /**
   * Each element given a transition, and where it's going: the values its
   * style has now.
   */
  const moves = () =>
    started.map(({ style, transition }) => ({
      transition,
      transform: style.transform,
      opacity: style.opacity,
    }));

  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  beforeEach(() => {
    made.length = 0;
    nests.length = 0;
    bars.length = 0;
    flaky.length = 0;
    errorPages.length = 0;
    flakiness.set('fine');
    errorPageFails.set(false);
    canLeave = true;
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'Date',
        'requestAnimationFrame',
        'cancelAnimationFrame',
      ],
    });
    ({ started, restore: restoreTransitions } = spyOnTransitions());
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    restoreTransitions();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const setup = async (
    providers: Provider[] = [],
    url = '/notes',
    router:
      | (Provider | EnvironmentProviders)[]
      | EnvironmentProviders = provideRouter(
      ROUTES,
      withComponentInputBinding(),
    ),
    root: Type<unknown> = Host,
  ) => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), router, ...providers],
    });
    const fixture = TestBed.createComponent(root);
    fixture.detectChanges();
    const routerService = TestBed.inject(Router);
    const location = TestBed.inject(Location);
    // What bootstrapping does: the router starts following the history, so
    // Location.back() navigates.
    routerService.initialNavigation();
    const host = fixture.nativeElement.querySelector(
      'lynx-stack-outlet',
    ) as HTMLElement;
    const settle = async () => {
      await vi.advanceTimersByTimeAsync(1000);
      fixture.detectChanges();
    };
    const go = async (path: string, extras = {}) => {
      await routerService.navigateByUrl(path, extras);
      fixture.detectChanges();
    };
    await go(url);
    await settle();
    /**
     * The outlet's page frames, the bottom one first.
     */
    const frames = () =>
      Array.from(host.children).filter(
        (child) => child.children.length > 0,
      ) as HTMLElement[];
    const shown = () =>
      frames().filter((frame) => frame.style.visibility !== 'hidden');
    return {
      fixture,
      router: routerService,
      location,
      host,
      settle,
      go,
      frames,
      shown,
    };
  };

  /**
   * Two pages, the outlet laid out 400 wide.
   */
  const pushed = async (providers: Provider[] = []) => {
    const harness = await setup(providers);
    layOut(harness.host);
    await harness.go('/notes/1');
    await harness.settle();
    started.length = 0;
    return harness;
  };

  const touch = (
    target: Element,
    type: string,
    x: number,
    y = 300,
    identifier = 0,
  ) => {
    const event = new Event(`bind${type}`, { bubbles: true });
    const point = { identifier, pageX: x, pageY: y };
    Object.assign(event, {
      touches: type === 'touchend' || type === 'touchcancel' ? [] : [point],
      changedTouches: [point],
    });
    target.dispatchEvent(event);
  };

  /**
   * A drag from `from` to `to`, `ms` apart per 10px.
   */
  const drag = async (target: Element, from: number, to: number, ms = 16) => {
    touch(target, 'touchstart', from);
    const step = to > from ? 10 : -10;
    for (let x = from + step; step > 0 ? x <= to : x >= to; x += step) {
      await vi.advanceTimersByTimeAsync(ms);
      touch(target, 'touchmove', x);
    }
  };

  describe('the stack', () => {
    it('shows the first page in a frame filling the outlet', async () => {
      const { frames, fixture } = await setup();
      expect(frames()).toHaveLength(1);
      const frame = frames()[0]!;
      expect(frame.style.position).toBe('absolute');
      expect(frame.style.backgroundColor).toBe('var(--background, #ffffff)');
      expect(frame.textContent).toBe('page');
      // The page's host fills the frame (see routed-page.ts).
      expect(pageHost(frame).classList).toContain('angular-lynx-page');
      expect(started).toEqual([]);
      const outlet = outletOf(fixture);
      expect(outlet.isActivated).toBe(true);
      expect(outlet.component).toBe(made[0]);
      expect(outlet.activatedComponentRef?.instance).toBe(made[0]);
      expect(outlet.activatedRoute.snapshot.url.join('/')).toBe('notes');
      expect(outlet.activatedRouteData).toEqual({});
    });

    it('pushes a deeper page over the last one, which stays alive', async () => {
      const { go, frames, shown, settle, host } = await setup();
      layOut(host);
      await go('/notes/1');
      expect(frames()).toHaveLength(2);
      // The new page starts off to the right, then slides in once the
      // screen has drawn it there.
      expect(frames()[1]!.style.transform).toBe('translateX(400px)');
      await vi.advanceTimersByTimeAsync(0);
      expect(started).toEqual([]);
      await nextFrame();
      expect(moves()).toContainEqual({
        transition: transitionOf(350),
        transform: 'translateX(0px)',
        opacity: '1',
      });
      // Rounded and shadowed while it moves.
      expect(frames()[1]!.style.borderRadius).toBe('62px');
      await settle();
      expect(shown()).toEqual([frames()[1]]);
      expect(frames()[1]!.style.borderRadius).toBe('');
      expect(made[0]!.destroyed).toBe(false);
    });

    // Lynx's Android animator leaves the view with the transform from before
    // the slide, and puts it back on the next layout (the keyboard opening):
    // an at-rest page gets a transform it hasn't had, which replaces it.
    it('leaves a page at rest with a transform Lynx sees as new', async () => {
      const { go, frames, settle, host, location } = await setup();
      layOut(host);
      await go('/notes/1');
      await settle();
      const top = frames()[1]!;
      expect(top.style.transform).toBe(settledTransform);
      expect(top.style.transition).toBe('');
      location.back();
      await settle();
      expect(frames()[0]!.style.transform).toBe(settledTransform);
      expect(frames()[0]!.style.transition).toBe('');
    });

    it('pops back to a page in the stack, which keeps its state', async () => {
      const { go, location, frames, shown, settle } = await setup();
      await go('/notes/1');
      await settle();
      started.length = 0;
      location.back();
      // Angular follows the history a turn later, then the slide starts.
      await vi.advanceTimersByTimeAsync(0);
      // The page under slides back in from a third of the way left.
      expect(frames()[0]!.style.transform).toBe('translateX(-30%)');
      await nextFrame();
      expect(moves()).toEqual([
        {
          transition: transitionOf(350),
          transform: 'translateX(100%)',
          opacity: '1',
        },
        {
          transition: transitionOf(350),
          transform: 'translateX(0%)',
          opacity: '1',
        },
        {
          transition: `opacity 350ms ${IOS_EASING}`,
          transform: '',
          opacity: '0',
        },
      ]);
      await settle();
      expect(frames()).toHaveLength(1);
      expect(shown()).toEqual(frames());
      expect(made[1]!.destroyed).toBe(true);
      expect(made[0]!.destroyed).toBe(false);
      expect(made).toHaveLength(2);
    });

    it('pops back to a page by a link to it', async () => {
      const { go, frames, settle } = await setup();
      await go('/notes/1');
      await go('/notes/1/edit');
      await settle();
      expect(frames()).toHaveLength(3);
      await go('/notes');
      await settle();
      expect(frames()).toHaveLength(1);
      expect(made.map((page) => page.destroyed)).toEqual([false, true, true]);
    });

    it('goes back in the history to a page a link pops back to', async () => {
      const { go, router, location, frames, settle } = await setup();
      await go('/notes/1');
      await go('/notes/1/edit');
      await settle();
      // A back button made of a link to the page under: the stack pops, and
      // the history goes back with it rather than gaining an entry, so Back
      // goes on to the page under that one, not to the page that went.
      await go('/notes/1');
      await settle();
      location.back();
      await settle();
      expect(router.url).toBe('/notes');
      expect(frames()).toHaveLength(1);
    });

    it('starts the history over with a navigation that says root', async () => {
      const { go, router, frames, settle } = await setup();
      const strategy = TestBed.inject(LocationStrategy) as LynxLocationStrategy;
      // Where the stack began: the entry of its first page.
      const start = strategy.historyIndex;
      await go('/notes/1');
      await settle();
      // Signing in: the page that leads to it goes with the stack, and the
      // history goes back to where the stack began, so Back goes to what was
      // before it (leaves the app, when the stack began the history).
      await go('/settings', { replaceUrl: true, info: { stack: 'root' } });
      await settle();
      expect(frames()).toHaveLength(1);
      expect(strategy.historyIndex).toBe(start);
      expect(router.url).toBe('/settings');
      // Without replaceUrl too: the new page's entry moves back.
      await go('/notes/1');
      await go('/notes', { info: { stack: 'root' } });
      await settle();
      expect(strategy.historyIndex).toBe(start);
      expect(router.url).toBe('/notes');
    });

    it('keeps the history for a root navigation that skips the location change', async () => {
      const { go, settle } = await setup();
      const strategy = TestBed.inject(LocationStrategy) as LynxLocationStrategy;
      await go('/notes/1');
      await settle();
      const index = strategy.historyIndex;
      await go('/settings', {
        skipLocationChange: true,
        info: { stack: 'root' },
      });
      await settle();
      expect(strategy.historyIndex).toBe(index);
      expect(strategy.canGoBack()).toBe(true);
    });

    it("leaves a browser's history to the browser when a navigation says root", async () => {
      const { go, router, location, settle } = await setup([], '/notes', [
        provideAngularRouter(ROUTES),
        { provide: LocationStrategy, useClass: MockLocationStrategy },
      ]);
      await go('/notes/1');
      await go('/settings', { info: { stack: 'root' } });
      await settle();
      location.back();
      await settle();
      expect(router.url).toBe('/notes/1');
    });

    it("leaves a browser's history to the browser when a link pops back", async () => {
      const { go, router, location, frames, settle } = await setup(
        [],
        '/notes',
        [
          provideAngularRouter(ROUTES),
          { provide: LocationStrategy, useClass: MockLocationStrategy },
        ],
      );
      await go('/notes/1');
      await go('/notes/1/edit');
      await settle();
      await go('/notes/1');
      await settle();
      expect(frames()).toHaveLength(2);
      // Back goes through the entries the link left, as a web app's does.
      location.back();
      await settle();
      expect(router.url).toBe('/notes/1/edit');
    });

    it('starts a new stack at once for a page at the same depth', async () => {
      const { go, frames, settle } = await setup();
      await go('/notes/1');
      await settle();
      started.length = 0;
      await go('/settings');
      expect(frames()).toHaveLength(1);
      expect(made.map((page) => page.destroyed)).toEqual([true, true, false]);
      await settle();
      expect(started).toEqual([]);
    });

    it('slides in a page that the top one is under from behind', async () => {
      const { go, frames, settle } = await setup([], '/notes/1');
      await go('/notes');
      // The new page goes under the old one, which slides away.
      expect(frames()).toHaveLength(2);
      expect(frames()[0]!.textContent).toBe('page');
      await nextFrame();
      expect(started).not.toEqual([]);
      await settle();
      expect(frames()).toHaveLength(1);
      expect(made.map((page) => page.destroyed)).toEqual([true, false]);
    });

    it('slides the top page away over a new stack, dropping the rest at once', async () => {
      const { go, frames, settle } = await setup();
      await go('/notes/1');
      await go('/notes/1/edit');
      await settle();
      await go('/settings', { info: { stack: 'pop' } });
      expect(frames()).toHaveLength(2);
      await settle();
      expect(frames()).toHaveLength(1);
      expect(made.map((page) => page.destroyed)).toEqual([
        true,
        true,
        true,
        false,
      ]);
    });

    it("tells each page whether it's on top", async () => {
      const { go, location, settle } = await setup();
      await go('/notes/1');
      await settle();
      expect(made.map((page) => page.stackPage.active())).toEqual([
        false,
        true,
      ]);
      location.back();
      await settle();
      expect(made[0]!.stackPage.active()).toBe(true);
    });

    it('says which pages it left, before their animation ends', async () => {
      const { go, frames, location, settle } = await setup();
      const [notes] = frames();
      await go('/notes/1');
      // Still on the screen, sliding: a modal that closes now mustn't send
      // a screen reader back to it (see return-focus.ts).
      expect(frames().map(isLeftScreen)).toEqual([true, false]);
      await settle();
      location.back();
      await settle();
      expect(frames()).toEqual([notes]);
      expect(isLeftScreen(notes!)).toBe(false);
    });

    it('hands pages to a reuse strategy and takes them back', async () => {
      const stored = new Map<string, DetachedRouteHandle>();
      class KeepNotes extends BaseRouteReuseStrategy {
        override shouldDetach(route: ActivatedRouteSnapshot): boolean {
          return route.routeConfig?.path === 'notes/:id';
        }
        override store(
          route: ActivatedRouteSnapshot,
          handle: DetachedRouteHandle | null,
        ): void {
          if (handle) stored.set(route.url.join('/'), handle);
        }
        override shouldAttach(route: ActivatedRouteSnapshot): boolean {
          return stored.has(route.url.join('/'));
        }
        override retrieve(
          route: ActivatedRouteSnapshot,
        ): DetachedRouteHandle | null {
          return stored.get(route.url.join('/')) ?? null;
        }
      }
      const { go, frames, fixture, settle } = await setup([
        { provide: RouteReuseStrategy, useClass: KeepNotes },
      ]);
      const outlet = outletOf(fixture);
      const detached = vi.fn();
      const attached = vi.fn();
      outlet.detachEvents.subscribe(detached);
      outlet.attachEvents.subscribe(attached);
      await go('/notes/1');
      await settle();
      const note = made[1]!;
      // Leaving the note for a page at the same depth hands it to the strategy.
      await go('/settings');
      await settle();
      expect(detached).toHaveBeenCalledWith(note);
      expect(note.destroyed).toBe(false);
      expect(frames()).toHaveLength(1);
      // Going to it again takes it back, and its route follows.
      await go('/notes/1?again=1');
      await settle();
      expect(attached).toHaveBeenCalledWith(note);
      expect(outlet.component).toBe(note);
      expect(note.queryParams.at(-1)).toEqual({ again: '1' });
    });

    it('swaps the top page at once when the URL is replaced', async () => {
      const { go, frames, settle } = await setup();
      await go('/notes/1');
      await settle();
      started.length = 0;
      await go('/settings', { replaceUrl: true });
      await settle();
      // The page under the replaced one stays.
      expect(frames()).toHaveLength(2);
      expect(made.map((page) => page.destroyed)).toEqual([false, true, false]);
      expect(started).toEqual([]);
      await go('/notes/1/edit', { info: { stack: 'root' } });
      expect(frames()).toHaveLength(1);
    });

    it("follows the navigation's info", async () => {
      const { go, frames, settle } = await setup();
      await go('/settings', { info: { stack: 'push' } });
      await settle();
      expect(frames()).toHaveLength(2);
    });

    it('finishes a transition at once when another navigation comes', async () => {
      const { go, frames, shown, settle } = await setup();
      await go('/notes/1');
      await go('/notes/1/edit');
      expect(frames()).toHaveLength(3);
      // The first push finished when the second came: its page is hidden.
      expect(shown()).toHaveLength(2);
      await settle();
      expect(shown()).toHaveLength(1);
    });

    it('pushes and pops back again in one turn', async () => {
      const { go, location, frames, settle } = await setup();
      await go('/notes/1');
      location.back();
      await settle();
      expect(frames()).toHaveLength(1);
    });

    it('goes forward through the history with a push', async () => {
      const { go, location, frames, settle } = await setup();
      await go('/notes/1');
      await settle();
      location.back();
      await settle();
      location.forward();
      await settle();
      expect(frames()).toHaveLength(2);
    });

    it('leaves a named outlet empty when the router clears it', async () => {
      const { go, host, settle } = await setup();
      const side = host.nextElementSibling as HTMLElement;
      await go('/notes(side:aside)');
      await settle();
      expect(side.children).toHaveLength(1);
      await go('/notes');
      await settle();
      expect(side.children).toHaveLength(0);
    });

    it('throws when activated twice, or read while empty, as RouterOutlet does', async () => {
      const { fixture } = await setup();
      const outlet = outletOf(fixture);
      expect(() =>
        outlet.activateWith(
          outlet.activatedRoute,
          TestBed.inject(Router)['injector' as never],
        ),
      ).toThrow('Cannot activate an already activated outlet');
      outlet.deactivate();
      expect(outlet.isActivated).toBe(false);
      expect(() => outlet.component).toThrow('Outlet is not activated');
      expect(outlet.activatedRouteData).toEqual({});
      expect(outlet.activatedComponentRef).toBeNull();
      // Deactivating again does nothing.
      outlet.deactivate();
    });

    it('throws for a route without a component', async () => {
      const { fixture } = await setup();
      const outlet = outletOf(fixture);
      const route = outlet.activatedRoute;
      outlet.deactivate();
      const empty = Object.create(route, {
        snapshot: { value: { ...route.snapshot, component: null } },
      });
      expect(() => outlet.activateWith(empty, undefined as never)).toThrow(
        'The route has no component to show',
      );
    });
  });

  describe('pages', () => {
    it('give each page its route, and the outlet data', async () => {
      const { go, settle } = await setup();
      await go('/notes/1');
      await settle();
      expect(made[1]!.route.snapshot.paramMap.get('id')).toBe('1');
      expect(made[1]!.outletData()).toBe('outlet data');
    });

    it('keeps a page’s route live when the app comes back to it', async () => {
      const { go, settle } = await setup();
      await go('/notes?q=a');
      await go('/notes/1');
      await settle();
      await go('/notes?q=b');
      await settle();
      const page = made[0]!;
      expect(page.queryParams).toEqual([{}, { q: 'a' }, { q: 'b' }]);
      expect(page.params).toEqual([{}]);
    });

    it('binds route params to inputs, again when the page comes back', async () => {
      const { go, fixture, settle } = await setup([], '/input/1');
      const outlet = outletOf(fixture);
      expect((outlet.component as InputPage).id).toBe('1');
      await go('/input/1/../../input/1?id=2', { info: { stack: 'push' } });
      await settle();
      expect((outlet.component as InputPage).id).toBe('1');
    });

    it("brings back the outlets of a page's own when the app comes back to it", async () => {
      const { go, frames, settle } = await setup([], '/parent/child');
      expect(made).toHaveLength(1);
      await go('/notes/1/edit');
      await settle();
      await go('/parent/child', { info: { stack: 'pop' } });
      await settle();
      // The parent page came back, and its outlet shows its child again.
      expect(frames()).toHaveLength(1);
      expect(frames()[0]!.textContent).toBe('page');
      expect(made).toHaveLength(3);
    });

    it('brings back the outlets of a page covered before they were checked', async () => {
      const { go, router, frames, settle } = await setup();
      // Two navigations with no change detection between them: the page's
      // stack registers only once its view is checked, under the page
      // pushed over it.
      await router.navigateByUrl('/notes/1/nest');
      await router.navigateByUrl('/notes/1/nest/a/info');
      await settle();
      expect(nests).toHaveLength(1);
      // Nothing of the covered page's shows on the top one.
      expect(frames().at(-1)!.textContent).toBe('page');
      expect(made.filter((page) => !page.destroyed)).toHaveLength(2);
      await go('/notes/1/nest');
      await settle();
      // Back to the page, whose stack shows its first page.
      expect(router.url).toBe('/notes/1/nest');
      expect(frames()).toHaveLength(2);
      expect(frames()[1]!.textContent).toBe('page');
    });

    it('draws pages on its classes instead of the theme background', async () => {
      const { fixture, frames } = await setup();
      const outlet = outletOf(fixture);
      setInput(outlet, 'pageClass', 'bg-card');
      TestBed.tick();
      expect(frames()[0]!.className).toBe('bg-card');
      expect(frames()[0]!.style.backgroundColor).toBe('');
      setInput(outlet, 'pageClass', '');
      TestBed.tick();
      expect(frames()[0]!.style.backgroundColor).toBe(
        'var(--background, #ffffff)',
      );
    });
  });

  describe('motion', () => {
    it('cross-fades while Reduce Motion is on', async () => {
      const { go, frames } = await setup([
        {
          provide: LynxAccessibilitySettings,
          useValue: { reduceMotion: () => true },
        },
      ]);
      await go('/notes/1');
      expect(frames()[1]!.style.opacity).toBe('0');
      await nextFrame();
      expect(moves()).toContainEqual({
        transition: transitionOf(250, 'ease-in-out'),
        transform: 'translateX(0%)',
        opacity: '1',
      });
    });

    it('slides and fades as Android does on Android', async () => {
      vi.stubGlobal('SystemInfo', { platform: 'Android' });
      const { go, frames } = await setup();
      await go('/notes/1');
      expect(frames()[1]!.style.transform).toBe('translateX(10%)');
      expect(frames()[1]!.style.opacity).toBe('0');
      await nextFrame();
      expect(moves()).toContainEqual({
        transition: transitionOf(450, 'cubic-bezier(0.2, 0, 0, 1)'),
        transform: 'translateX(0%)',
        opacity: '1',
      });
    });

    it("moves nothing with animation 'none'", async () => {
      const { go, fixture, frames, location, settle } = await setup();
      setInput(outletOf(fixture), 'animation', 'none');
      await go('/notes/1');
      await settle();
      location.back();
      await settle();
      expect(started).toEqual([]);
      expect(frames()).toHaveLength(1);
    });

    it('rounds only the corners in a corner of the screen', async () => {
      const { go, frames, host } = await setup();
      // Under an app bar: the top corners meet the bar, the bottom ones are
      // the screen's.
      layOut(host, { left: 0, top: 100, width: 400, height: 700 });
      await go('/notes/1');
      expect(frames()[1]!.style.borderRadius).toBe('0px 0px 62px 62px');
    });

    it('moves pages with square corners in no corner of the screen', async () => {
      const { go, frames, host } = await setup();
      layOut(host, { left: 0, top: 100, width: 400, height: 600 });
      await go('/notes/1');
      expect(frames()[1]!.style.borderRadius).toBe('');
      expect(frames()[1]!.style.boxShadow).not.toBe('');
    });

    it('moves pages with square corners before the outlet is laid out', async () => {
      const { go, frames } = await setup();
      await go('/notes/1');
      expect(frames()[1]!.style.transform).toBe('translateX(100%)');
      expect(frames()[1]!.style.borderRadius).toBe('');
    });

    it('moves pages with square corners on a screen of no known size', async () => {
      const { go, frames, host } = await setup();
      layOut(host);
      vi.stubGlobal('innerWidth', undefined);
      vi.stubGlobal('innerHeight', undefined);
      await go('/notes/1');
      expect(frames()[1]!.style.borderRadius).toBe('');
    });

    it('measures the outlet in px once it has been laid out', async () => {
      const { go, host, frames } = await setup();
      layOut(host);
      await go('/notes/1');
      expect(frames()[0]!.style.transform).toBe('translateX(0px)');
      await nextFrame();
      expect(frames()[0]!.style.transform).toBe('translateX(-120px)');
    });

    it('abandons a transition when it is destroyed', async () => {
      const { go, fixture, frames } = await setup();
      await go('/notes/1');
      await nextFrame();
      const moving = frames();
      expect(moving[1]!.style.transition).not.toBe('');
      fixture.destroy();
      for (const page of moving) expect(page.style.transition).toBe('');
    });

    it('starts on the next turn where there are no frames to wait for', async () => {
      vi.stubGlobal('requestAnimationFrame', undefined);
      const { go, frames } = await setup();
      await go('/notes/1');
      await vi.advanceTimersByTimeAsync(0);
      expect(frames()[1]!.style.transform).toBe('translateX(0%)');
    });

    it('waits for a frame with nothing else after it, a few at most', async () => {
      const { go, frames } = await setup();
      await go('/notes/1');
      // Each turn starts well after the last: the thread is never idle.
      const now = Date.now.bind(Date);
      let late = 0;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => {
        late += 10;
        return now() + late;
      });
      await nextFrame();
      expect(frames()[1]!.style.transition).toBe('');
      // It starts anyway after the fourth.
      await vi.advanceTimersByTimeAsync(16 * 4);
      expect(frames()[1]!.style.transition).toBe(transitionOf(350));
      clock.mockRestore();
    });

    it('jumps a transition to its end when another navigation comes', async () => {
      const { go, frames, settle } = await setup();
      await go('/notes/1');
      await nextFrame();
      const pushed = frames()[1]!;
      await go('/notes/1/edit');
      // The first push ends where it was going, at once.
      expect(pushed.style.transition).toBe('');
      expect(pushed.style.transform).toBe('translateX(0%)');
      // The second ends before it starts: only the pop moves the page, off
      // to the right.
      const edit = frames()[2]!;
      started.length = 0;
      await go('/notes/1');
      await nextFrame();
      expect(started.filter(({ style }) => style === edit.style)).toHaveLength(
        1,
      );
      expect(edit.style.transform).toBe('translateX(100%)');
      await settle();
      expect(frames()).toHaveLength(2);
    });
  });

  describe('swipe back', () => {
    it('drags the top page with the finger over the page under it', async () => {
      const { frames, shown } = await pushed();
      const [under, top] = frames();
      await drag(top!.firstElementChild!, 100, 300, 50);
      expect(top!.style.transform).toBe('translateX(200px)');
      expect(top!.style.borderRadius).toBe('62px');
      expect(under!.style.transform).toBe('translateX(-60px)');
      expect(shown()).toHaveLength(2);
    });

    it('goes back when let go past the middle', async () => {
      const { frames, location, settle } = await pushed();
      const back = vi.spyOn(location, 'historyGo');
      const top = frames()[1]!;
      await drag(top.firstElementChild!, 100, 320, 100);
      touch(top.firstElementChild!, 'touchend', 320);
      await settle();
      expect(back).toHaveBeenCalledWith(-1);
      expect(frames()).toHaveLength(1);
      expect(made[1]!.destroyed).toBe(true);
    });

    it('brings the page back when let go short of the middle', async () => {
      const { frames, shown, settle } = await pushed();
      const top = frames()[1]!;
      await drag(top.firstElementChild!, 100, 160, 100);
      touch(top.firstElementChild!, 'touchend', 160);
      await settle();
      expect(frames()).toHaveLength(2);
      expect(shown()).toEqual([top]);
      expect(top.style.transform).toBe(settledTransform);
    });

    it('brings the page back when the touch is canceled', async () => {
      const { frames, shown, settle } = await pushed();
      const top = frames()[1]!;
      await drag(top.firstElementChild!, 100, 320, 100);
      touch(top.firstElementChild!, 'touchcancel', 320);
      await settle();
      expect(shown()).toEqual([top]);
    });

    it('brings the page back when a guard keeps the app on it', async () => {
      const harness = await setup();
      layOut(harness.host);
      await harness.go('/guarded/1');
      await harness.settle();
      canLeave = false;
      const top = harness.frames()[1]!;
      await drag(top.firstElementChild!, 100, 320, 100);
      touch(top.firstElementChild!, 'touchend', 320);
      await harness.settle();
      expect(harness.frames()).toHaveLength(2);
      expect(harness.shown()).toEqual([top]);
      expect(top.style.transform).toBe(settledTransform);
    });

    it('leaves a touch that moves left or up to the page', async () => {
      const { frames, settle } = await pushed();
      const top = frames()[1]!;
      await drag(top.firstElementChild!, 200, 100);
      touch(top.firstElementChild!, 'touchend', 100);
      await settle();
      expect(top.style.transform).toBe(settledTransform);
      expect(started).toEqual([]);
    });

    it('leaves a touch that never moved far enough to the page', async () => {
      const { frames, settle } = await pushed();
      const top = frames()[1]!;
      touch(top.firstElementChild!, 'touchstart', 100);
      touch(top.firstElementChild!, 'touchmove', 105);
      touch(top.firstElementChild!, 'touchend', 105);
      await settle();
      expect(started).toEqual([]);
    });

    it('follows only the finger that started it', async () => {
      const { frames } = await pushed();
      const top = frames()[1]!;
      await drag(top.firstElementChild!, 100, 200);
      const before = top.style.transform;
      touch(top.firstElementChild!, 'touchmove', 380, 300, 1);
      expect(top.style.transform).toBe(before);
      // Another finger lifting leaves this one dragging.
      touch(top.firstElementChild!, 'touchend', 380, 300, 1);
      touch(top.firstElementChild!, 'touchmove', 220);
      expect(top.style.transform).toBe('translateX(120px)');
      // A second touch can't start another swipe meanwhile.
      touch(top.firstElementChild!, 'touchstart', 50, 300, 1);
    });

    it('swipes from the edge in something that scrolls sideways, and not elsewhere in it', async () => {
      const { frames, settle } = await pushed();
      const top = frames()[1]!;
      const scroller = document.createElement('scroll-view');
      scroller.setAttribute('scroll-orientation', 'horizontal');
      top.firstElementChild!.appendChild(scroller);
      await drag(scroller, 100, 300);
      expect(top.style.transform).toBe(settledTransform);
      touch(scroller, 'touchend', 300);

      const swiper = document.createElement('viewpager');
      top.firstElementChild!.appendChild(swiper);
      await drag(swiper, 100, 300);
      expect(top.style.transform).toBe(settledTransform);
      touch(swiper, 'touchend', 300);

      await drag(scroller, 10, 210);
      expect(top.style.transform).toBe('translateX(200px)');
      touch(scroller, 'touchend', 210);
      await settle();
    });

    it('swipes only from the edge on a map, unless a finger moves nothing on it', async () => {
      const { frames, settle } = await pushed();
      const top = frames()[1]!;
      const map = document.createElement('map-view');
      top.firstElementChild!.appendChild(map);
      await drag(map, 100, 300);
      expect(top.style.transform).toBe(settledTransform);
      touch(map, 'touchend', 300);

      map.setAttribute('enable-gestures', 'false');
      await drag(map, 100, 200);
      expect(top.style.transform).toBe('translateX(100px)');
      touch(map, 'touchend', 200);
      await settle();
    });

    it('swipes only from the edge on something that keeps rightward slides', async () => {
      const { frames, settle } = await pushed();
      const top = frames()[1]!;
      // A zoomed-in picture that pans: its slides are its own, but upward
      // ones aren't, so they still go back from anywhere.
      const picture = document.createElement('view');
      picture.setAttribute('consume-slide-event', '[[-180,180]]');
      const inner = document.createElement('image');
      picture.appendChild(inner);
      top.firstElementChild!.appendChild(picture);
      await drag(inner, 100, 300);
      expect(top.style.transform).toBe(settledTransform);
      touch(inner, 'touchend', 300);

      const upward = document.createElement('view');
      upward.setAttribute('consume-slide-event', '[[60,120]]');
      top.firstElementChild!.appendChild(upward);
      await drag(upward, 100, 200);
      expect(top.style.transform).toBe('translateX(100px)');
      touch(upward, 'touchend', 200);
      await settle();
    });

    it("reads a Lynx touch's target by its unique id", async () => {
      const { frames, host } = await pushed();
      const top = frames()[1]!;
      const event = new Event('bindtouchstart');
      Object.assign(event, {
        touches: [{ identifier: 0, pageX: 100, pageY: 300 }],
      });
      Object.defineProperty(event, 'target', { value: { uid: 12345 } });
      host.dispatchEvent(event);
      await drag(top.firstElementChild!, 100, 200);
      // The touch that started it was already the swipe's.
      expect(top.style.transform).toBe('translateX(100px)');
    });

    it("doesn't swipe with swipeBack off, one page, or mid-transition", async () => {
      const { fixture, frames, go } = await pushed();
      const outlet = outletOf(fixture);
      setInput(outlet, 'swipeBack', false);
      const top = frames()[1]!;
      await drag(top.firstElementChild!, 10, 210);
      expect(top.style.transform).toBe(settledTransform);
      touch(top.firstElementChild!, 'touchend', 210);
      setInput(outlet, 'swipeBack', true);

      await go('/notes/1/edit');
      const newTop = frames()[2]!;
      await drag(newTop.firstElementChild!, 10, 210);
      // Where its slide takes it, not where the finger is.
      expect(newTop.style.transform).toBe('translateX(0px)');
      touch(newTop.firstElementChild!, 'touchend', 210);
    });

    it("doesn't swipe before the outlet is laid out", async () => {
      const { frames, go, settle, host } = await setup();
      await go('/notes/1');
      await settle();
      const top = frames()[1]!;
      expect(host.getBoundingClientRect().width).toBe(0);
      await drag(top.firstElementChild!, 10, 210);
      expect(top.style.transform).toBe(settledTransform);
    });

    it('lets go of a drag when a navigation comes', async () => {
      const { frames, shown, go, settle } = await pushed();
      const top = frames()[1]!;
      await drag(top.firstElementChild!, 100, 300);
      await go('/notes/1/edit');
      await settle();
      expect(shown()).toEqual([frames()[2]]);
      expect(top.style.borderRadius).toBe('');
    });

    it('goes back with Location.back() without the Lynx history', async () => {
      const harness = await setup([], '/notes', [
        provideAngularRouter(ROUTES),
        { provide: LocationStrategy, useClass: MockLocationStrategy },
      ]);
      layOut(harness.host);
      await harness.go('/notes/1');
      await harness.settle();
      const back = vi.spyOn(harness.location, 'back');
      const top = harness.frames()[1]!;
      await drag(top.firstElementChild!, 100, 320, 100);
      touch(top.firstElementChild!, 'touchend', 320);
      await harness.settle();
      expect(back).toHaveBeenCalled();
      expect(harness.frames()).toHaveLength(1);
    });

    it('swipes back twice after a link popped the stack, to the first page', async () => {
      const { go, router, frames, settle } = await pushed();
      await go('/notes/1/edit');
      await settle();
      // Back to the page under by a link, then on to another page from it.
      await go('/notes/1');
      await settle();
      await go('/notes/1/share');
      await settle();
      for (const url of ['/notes/1', '/notes']) {
        const top = frames().at(-1)!;
        await drag(top.firstElementChild!, 100, 320, 100);
        touch(top.firstElementChild!, 'touchend', 320);
        await settle();
        expect(router.url).toBe(url);
      }
      expect(frames()).toHaveLength(1);
    });

    it('swipes back over a stack of three, leaving the bottom page hidden', async () => {
      const { go, frames, shown, settle } = await pushed();
      await go('/notes/1/edit');
      await settle();
      const top = frames()[2]!;
      await drag(top.firstElementChild!, 100, 320, 100);
      touch(top.firstElementChild!, 'touchend', 320);
      await settle();
      expect(frames()).toHaveLength(2);
      expect(shown()).toEqual([frames()[1]]);
    });

    it('drags with the mouse in the web preview', async () => {
      vi.stubGlobal('__WEB__', true);
      const { frames, settle } = await pushed();
      const top = frames()[1]!;
      const target = top.firstElementChild!;
      const mouse = (type: string, x: number, buttons = 1) => {
        const event = new Event(`bind${type}`, { bubbles: true });
        Object.assign(event, { x, y: 300, buttons });
        target.dispatchEvent(event);
      };
      mouse('mousedown', 100);
      // Moves without a position, or before a press, do nothing.
      const blank = new Event('bindmousemove', { bubbles: true });
      target.dispatchEvent(blank);
      for (let x = 110; x <= 320; x += 10) {
        await vi.advanceTimersByTimeAsync(100);
        mouse('mousemove', x);
      }
      expect(top.style.transform).toBe('translateX(220px)');
      mouse('mouseup', 320);
      await settle();
      expect(frames()).toHaveLength(1);

      // A press without a position doesn't start one.
      const press = new Event('bindmousedown', { bubbles: true });
      frames()[0]!.dispatchEvent(press);
      // A move without the button held is a release the outlet missed.
      mouse('mousemove', 100, 0);
    });

    it('drags with a finger in the web preview, from where the touch is in the view', async () => {
      vi.stubGlobal('__WEB__', true);
      const { frames, settle } = await pushed();
      const top = frames()[1]!;
      const target = top.firstElementChild!;
      /**
       * A touch event at `x`. Lynx for Web's x is from the <lynx-view>'s top
       * left, in its own pixels. Its pageX is the browser's: here from a
       * document the view sits 900px into, drawn at half size, as a docs
       * preview draws it.
       */
      const finger = (type: string, x: number) => {
        const event = new Event(`bind${type}`, { bubbles: true });
        const point = {
          identifier: 0,
          x,
          y: 300,
          pageX: 900 + x / 2,
          pageY: 600,
        };
        Object.assign(event, {
          touches: type === 'touchend' ? [] : [point],
          changedTouches: [point],
        });
        target.dispatchEvent(event);
      };
      finger('touchstart', 10);
      for (let x = 20; x <= 230; x += 10) {
        await vi.advanceTimersByTimeAsync(16);
        finger('touchmove', x);
      }
      // The page is under the finger, which moved 220 of the view's pixels.
      expect(top.style.transform).toBe('translateX(220px)');
      finger('touchend', 230);
      await settle();
      expect(frames()).toHaveLength(1);
    });

    it('lets a mouse drag go when the button came up outside the view', async () => {
      vi.stubGlobal('__WEB__', true);
      const { frames, settle } = await pushed();
      const top = frames()[1]!;
      const target = top.firstElementChild!;
      const mouse = (type: string, x: number, buttons = 1) => {
        const event = new Event(`bind${type}`, { bubbles: true });
        Object.assign(event, { x, y: 300, buttons });
        target.dispatchEvent(event);
      };
      mouse('mousedown', 100);
      for (let x = 110; x <= 150; x += 10) mouse('mousemove', x);
      mouse('mousemove', 150, 0);
      await settle();
      expect(top.style.transform).toBe(settledTransform);
      // Touches don't drive a mouse drag, nor the mouse a touch's.
      touch(target, 'touchstart', 100);
      mouse('mousemove', 300);
    });

    it("reads Lynx's elements and odd targets", async () => {
      const { frames, host } = await pushed();
      const top = frames()[1]!;
      const startAt = (target: unknown) => {
        const event = new Event('bindtouchstart');
        Object.assign(event, {
          touches: [{ identifier: 0, pageX: 100, pageY: 300 }],
          changedTouches: [],
        });
        Object.defineProperty(event, 'target', { value: target });
        host.dispatchEvent(event);
        touch(top, 'touchend', 100);
      };
      // No target, a target Lynx knows by id, and one out of the tree.
      startAt(null);
      const lynxParent = {
        tagName: 'view',
        getAttribute: () => null,
        parentNode: () => null,
      };
      vi.spyOn(LynxElement, 'byUniqueId').mockReturnValue({
        tagName: 'list',
        getAttribute: (name: string) =>
          name === 'scroll-orientation' ? 'vertical' : null,
        parentNode: () => lynxParent,
      } as never);
      startAt({ uid: 7 });
      startAt(document.createElement('view'));
      // A scroll-view across with scroll-x swipes only from the edge.
      const scroller = document.createElement('scroll-view');
      scroller.setAttribute('scroll-x', 'true');
      top.firstElementChild!.appendChild(scroller);
      await drag(scroller, 100, 300);
      expect(top.style.transform).toBe(settledTransform);
    });

    it('shrinks the page as Android’s predictive back does on Android', async () => {
      vi.stubGlobal('SystemInfo', { platform: 'Android' });
      const { frames } = await pushed();
      const top = frames()[1]!;
      await drag(top.firstElementChild!, 100, 300);
      expect(top.style.transform).toBe('translateX(10px) scale(0.95)');
      expect(top.style.borderRadius).toBe('28px');
    });

    it('rounds the square corners as the page shrinks on Android', async () => {
      vi.stubGlobal('SystemInfo', { platform: 'Android' });
      const harness = await setup();
      layOut(harness.host, { left: 0, top: 100, width: 400, height: 700 });
      await harness.go('/notes/1');
      await harness.settle();
      const top = harness.frames()[1]!;
      // Square under the app bar as the drag starts, and halfway to 28px
      // halfway across.
      await drag(top.firstElementChild!, 100, 300);
      expect(top.style.borderRadius).toBe('14px 14px 28px 28px');
      // Lynx can't animate the radius: the page keeps it as it goes.
      touch(top.firstElementChild!, 'touchend', 300);
      await vi.advanceTimersByTimeAsync(0);
      expect(top.style.borderRadius).toBe('14px 14px 28px 28px');
    });

    it('keeps the corners of a page that doesn’t shrink as it drags', async () => {
      const harness = await setup();
      layOut(harness.host, { left: 0, top: 100, width: 400, height: 700 });
      await harness.go('/notes/1');
      await harness.settle();
      const top = harness.frames()[1]!;
      await drag(top.firstElementChild!, 100, 300);
      expect(top.style.borderRadius).toBe('0px 0px 62px 62px');
    });
  });

  describe("Android's back gesture", () => {
    /**
     * Starts the gesture as Android does, from `edge`.
     */
    const backGesture = (edge: 'left' | 'right' = 'left') =>
      TestBed.inject(BackGestures).start(edge);

    it('moves the top page with the gesture, as predictive back does', async () => {
      vi.stubGlobal('SystemInfo', { platform: 'Android' });
      const { frames, shown } = await pushed();
      const [under, top] = frames();
      const follower = backGesture()!;
      expect(top!.style.borderRadius).toBe('28px');
      follower.progress(0.5);
      expect(top!.style.transform).toBe('translateX(10px) scale(0.95)');
      expect(under!.style.transform).toBe('translateX(-20px)');
      expect(shown()).toHaveLength(2);
      // Android's progress stays within 0 to 1, and so does the page.
      follower.progress(2);
      expect(top!.style.transform).toBe('translateX(20px) scale(0.9)');
    });

    it('edges the page left for a gesture from the right edge', async () => {
      vi.stubGlobal('SystemInfo', { platform: 'Android' });
      const { frames, settle } = await pushed();
      const top = frames()[1]!;
      const follower = backGesture('right')!;
      follower.progress(0.5);
      expect(top.style.transform).toBe('translateX(-10px) scale(0.95)');
      follower.commit();
      await vi.advanceTimersByTimeAsync(0);
      expect(top.style.transform).toBe('translateX(-40px) scale(0.9)');
      await settle();
    });

    it('finishes going back from where the gesture left the page as it ends in back', async () => {
      vi.stubGlobal('SystemInfo', { platform: 'Android' });
      const { frames, location, settle } = await pushed();
      const back = vi.spyOn(location, 'historyGo');
      const top = frames()[1]!;
      const follower = backGesture()!;
      follower.progress(0.5);
      expect(follower.commit()).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      // Half the way left takes half a transition.
      expect(top.style.transition).toBe(transitionOf(175));
      expect(top.style.opacity).toBe('0');
      await settle();
      expect(back).toHaveBeenCalledWith(-1);
      expect(frames()).toHaveLength(1);
      expect(made[1]!.destroyed).toBe(true);
    });

    it('brings the page back when the gesture is canceled', async () => {
      const { frames, shown, settle } = await pushed();
      const top = frames()[1]!;
      const follower = backGesture()!;
      follower.progress(0.02);
      follower.cancel();
      await vi.advanceTimersByTimeAsync(0);
      // Android eased the progress back already: the rest is quick.
      expect(top.style.transition).toBe(transitionOf(150));
      await settle();
      expect(frames()).toHaveLength(2);
      expect(shown()).toEqual([top]);
      expect(top.style.transform).toBe(settledTransform);
      // Over: the follower moves nothing more.
      follower.progress(0.5);
      follower.cancel();
      expect(follower.commit()).toBe(false);
      expect(top.style.transform).toBe(settledTransform);
    });

    it('follows with swipeBack off, which only turns off the finger in the app', async () => {
      const { fixture } = await pushed();
      setInput(outletOf(fixture), 'swipeBack', false);
      expect(backGesture()).not.toBeNull();
    });

    it("doesn't follow with one page, animation 'none', mid-transition, or before layout", async () => {
      const harness = await setup();
      expect(backGesture()).toBeNull();
      await harness.go('/notes/1');
      await harness.settle();
      // Not laid out yet.
      expect(backGesture()).toBeNull();
      layOut(harness.host);
      await harness.go('/notes/1/edit');
      expect(backGesture()).toBeNull();
      await harness.settle();
      setInput(outletOf(harness.fixture), 'animation', 'none');
      expect(backGesture()).toBeNull();
    });

    it("doesn't follow while a finger drags the page, nor take the finger while it follows", async () => {
      const { frames, settle } = await pushed();
      const top = frames()[1]!;
      await drag(top.firstElementChild!, 100, 160, 100);
      expect(backGesture()).toBeNull();
      touch(top.firstElementChild!, 'touchend', 160);
      await settle();

      const follower = backGesture()!;
      follower.progress(0.25);
      await drag(top.firstElementChild!, 100, 300);
      touch(top.firstElementChild!, 'touchend', 300);
      touch(top.firstElementChild!, 'touchcancel', 300);
      expect(top.style.transform).toBe('translateX(100px)');
      follower.cancel();
      await settle();
    });

    it("doesn't take the mouse while it follows, in the web preview", async () => {
      vi.stubGlobal('__WEB__', true);
      const { frames, settle } = await pushed();
      const top = frames()[1]!;
      const follower = backGesture()!;
      follower.progress(0.25);
      const event = new Event('bindmouseup', { bubbles: true });
      top.firstElementChild!.dispatchEvent(event);
      expect(top.style.transform).toBe('translateX(100px)');
      expect(follower.commit()).toBe(true);
      await settle();
      expect(frames()).toHaveLength(1);
    });

    it('lets go of the gesture when a navigation comes, and leaves back to the button', async () => {
      const { frames, shown, go, settle } = await pushed();
      const top = frames()[1]!;
      const follower = backGesture()!;
      follower.progress(0.5);
      await go('/notes/1/edit');
      await settle();
      expect(shown()).toEqual([frames()[2]]);
      expect(follower.commit()).toBe(false);
      expect(top.style.borderRadius).toBe('');
    });

    it('leaves the gesture to the stack back goes back in, inside the top page', async () => {
      const harness = await setup();
      layOut(harness.host);
      await harness.go('/notes/1/nest');
      await harness.settle();
      // Back goes to the outer stack's first page: the outer stack follows.
      const outer = backGesture()!;
      outer.cancel();
      await harness.settle();

      await harness.go('/notes/1/nest/item');
      await harness.settle();
      const inner = harness.host.querySelector(
        'lynx-stack-outlet',
      ) as HTMLElement;
      layOut(inner);
      const innerFrames = Array.from(inner.children).filter(
        (child) => child.children.length > 0,
      ) as HTMLElement[];
      const follower = backGesture()!;
      follower.progress(0.5);
      expect(innerFrames[1]!.style.transform).toBe('translateX(200px)');
      expect(harness.frames()[1]!.style.transform).toBe(settledTransform);
      follower.commit();
      await harness.settle();
      expect(harness.router.url).toBe('/notes/1/nest');
    });

    it("doesn't follow without the Lynx history, which can't say where back goes", async () => {
      const harness = await setup([], '/notes', [
        provideAngularRouter(ROUTES),
        { provide: LocationStrategy, useClass: MockLocationStrategy },
      ]);
      layOut(harness.host);
      await harness.go('/notes/1');
      await harness.settle();
      expect(backGesture()).toBeNull();
    });

    it('stops following once destroyed', async () => {
      const { fixture } = await pushed();
      fixture.destroy();
      expect(backGesture()).toBeNull();
    });

    it('lets go of a gesture it follows as it is destroyed', async () => {
      const harness = await setup([], '/notes', provideRouter(ROUTES), IfHost);
      layOut(harness.host);
      await harness.go('/notes/1');
      await harness.settle();
      const follower = backGesture()!;
      follower.progress(0.5);
      // An @if takes the outlet away, which the router never hears of.
      (harness.fixture.componentInstance as IfHost).shown.set(false);
      harness.fixture.detectChanges();
      const back = vi.spyOn(harness.location, 'historyGo');
      follower.progress(0.8);
      // Back then goes as a press does, not to the page under.
      expect(follower.commit()).toBe(false);
      await harness.settle();
      expect(back).not.toHaveBeenCalled();
    });
  });

  describe('bottom bar', () => {
    const chrome = () => TestBed.inject(LynxStackChrome);
    /**
     * What the chrome says, all at once.
     */
    const bar = () => ({
      hidden: chrome().bottomBarHidden(),
      progress: chrome().bottomBarProgress(),
      motion: chrome().bottomBarMotion(),
    });
    const resting = (animation = 'ios') =>
      expect.objectContaining({ animation, duration: 0 });

    it('takes the bar away as a page is pushed, and brings it back as it goes', async () => {
      const { go, host, location, settle } = await setup();
      layOut(host);
      expect(bar()).toEqual({
        hidden: false,
        progress: 0,
        motion: resting(),
      });
      await go('/notes/1');
      // Where the bar ends up, as long as the pages take to get there.
      expect(bar()).toEqual({
        hidden: true,
        progress: 1,
        motion: {
          animation: 'ios',
          duration: 350,
          easing: 'cubic-bezier(0.32, 0.68, 0.12, 1)',
          coveredX: -0.3,
        },
      });
      expect(made.map((page) => page.stackPage.bottomBarHidden())).toEqual([
        false,
        true,
      ]);
      await settle();
      expect(bar().motion).toEqual(resting());
      location.back();
      await vi.advanceTimersByTimeAsync(20);
      expect(bar()).toEqual({
        hidden: false,
        progress: 0,
        motion: expect.objectContaining({ duration: 350 }),
      });
      await settle();
      expect(bar().motion).toEqual(resting());
    });

    it('follows what a route says', async () => {
      const { go, settle } = await setup();
      await go('/notes/1/share');
      expect(bar().hidden).toBe(false);
      await go('/player');
      await settle();
      // A first page that hides it.
      expect(bar()).toEqual({
        hidden: true,
        progress: 1,
        motion: resting(),
      });
    });

    it("keeps the bar on pushed pages with hideBottomBar 'never'", async () => {
      const { fixture, go, settle } = await setup();
      setInput(outletOf(fixture), 'hideBottomBar', 'never');
      await go('/notes/1');
      await settle();
      expect(bar().hidden).toBe(false);
      expect(made[1]!.stackPage.bottomBarHidden()).toBe(false);
    });

    it('moves the bar with a finger dragging a page back', async () => {
      const { frames, settle } = await pushed();
      const top = frames()[1]!.firstElementChild!;
      await drag(top, 100, 300, 50);
      // Half way across: the bar is half way back, but still away until the
      // router goes back.
      expect(bar()).toEqual({
        hidden: true,
        progress: 0.5,
        motion: resting(),
      });
      touch(top, 'touchend', 300);
      expect(bar()).toEqual({
        hidden: true,
        progress: 0,
        motion: expect.objectContaining({ animation: 'ios', duration: 350 }),
      });
      await settle();
      expect(bar()).toEqual({
        hidden: false,
        progress: 0,
        motion: resting(),
      });
    });

    it('puts the bar back away when a drag comes back', async () => {
      const { frames, settle, go } = await pushed();
      const top = frames()[1]!.firstElementChild!;
      await drag(top, 100, 160, 100);
      touch(top, 'touchcancel', 160);
      expect(bar().progress).toBe(1);
      expect(bar().motion.duration).toBeGreaterThan(0);
      await settle();
      expect(bar().motion).toEqual(resting());
      // And when a navigation comes mid-drag.
      await drag(top, 100, 200);
      expect(bar().progress).toBe(0.75);
      await go('/notes/1/edit');
      await settle();
      expect(bar().progress).toBe(1);
    });

    it('brings the bar back away when a guard keeps the app on the page', async () => {
      const { go, host, settle, frames } = await setup();
      layOut(host);
      await go('/guarded/1');
      await settle();
      canLeave = false;
      const top = frames()[1]!.firstElementChild!;
      await drag(top, 100, 320, 100);
      touch(top, 'touchend', 320);
      expect(bar().progress).toBe(0);
      // The router stays: the page slides back in, and the bar away.
      await vi.advanceTimersByTimeAsync(400);
      expect(bar()).toEqual({
        hidden: true,
        progress: 1,
        motion: expect.objectContaining({ duration: 350 }),
      });
      await settle();
      expect(bar().motion).toEqual(resting());
    });

    it('moves the bar as the pages move on Android, under Reduce Motion, or not at all', async () => {
      vi.stubGlobal('SystemInfo', { platform: 'Android' });
      const android = await setup();
      await android.go('/notes/1');
      expect(bar().motion).toEqual(
        expect.objectContaining({ animation: 'material', duration: 450 }),
      );
      await android.settle();
      expect(bar().motion).toEqual(resting('material'));
      TestBed.resetTestingModule();
      vi.unstubAllGlobals();

      const reduced = await setup([
        {
          provide: LynxAccessibilitySettings,
          useValue: { reduceMotion: () => true },
        },
      ]);
      await reduced.go('/notes/1');
      expect(bar().motion).toEqual(
        expect.objectContaining({
          animation: 'fade',
          duration: 250,
          coveredX: 0,
        }),
      );
      TestBed.resetTestingModule();

      const still = await setup();
      setInput(outletOf(still.fixture), 'animation', 'none');
      await still.go('/notes/1');
      expect(bar()).toEqual({
        hidden: true,
        progress: 1,
        motion: resting('none'),
      });
    });

    it('counts only an outlet with a page', async () => {
      const { go, settle, fixture } = await setup();
      // The side outlet's page says nothing; leaving it empty leaves the
      // main one to say.
      await go('/notes/1(side:aside)');
      await settle();
      expect(bar().hidden).toBe(true);
      await go('/notes/1');
      await settle();
      expect(bar().hidden).toBe(true);
      // Gone with its host.
      fixture.destroy();
      expect(bar()).toEqual({ hidden: false, progress: 0, motion: STILL });
    });

    it("doesn't count a page a reuse strategy took", async () => {
      class KeepNotes extends BaseRouteReuseStrategy {
        handle: DetachedRouteHandle | null = null;
        override shouldDetach(route: ActivatedRouteSnapshot): boolean {
          return route.routeConfig?.path === 'notes/:id';
        }
        override store(
          _route: ActivatedRouteSnapshot,
          handle: DetachedRouteHandle | null,
        ): void {
          this.handle = handle;
        }
      }
      const { go, settle } = await setup([
        { provide: RouteReuseStrategy, useClass: KeepNotes },
      ]);
      await go('/notes/1');
      await settle();
      expect(bar().hidden).toBe(true);
      await go('/settings');
      await settle();
      expect(bar().hidden).toBe(false);
    });

    it('lets a stack inside a page decide, on what the outer page says', async () => {
      const { go, settle } = await setup();
      await go('/notes/1/nest');
      await settle();
      const nest = nests.at(-1)!;
      // The outer stack pushed the page, and the inner stack's first page
      // says nothing, so the bar stays away.
      expect(bar().hidden).toBe(true);
      expect(made.at(-1)!.stackPage.bottomBarHidden()).toBe(true);
      // A bar on the page itself moves with it, and follows only the inner
      // stack.
      expect(nest.chrome.bottomBarHidden()).toBe(false);
      await go('/notes/1/nest/2');
      expect(bar()).toEqual({
        hidden: true,
        progress: 1,
        motion: expect.objectContaining({ duration: 350 }),
      });
      expect(nest.chrome.bottomBarHidden()).toBe(true);
      await settle();
      // The inner stack's page keeps the bar.
      await go('/notes/1/nest/kept');
      await settle();
      expect(bar().hidden).toBe(false);
      // Covered by a page the outer stack pushes, the inner stack doesn't
      // count any more.
      await go('/notes/1/nest/kept/info');
      expect(bar().hidden).toBe(true);
      expect(nest.chrome.bottomBarHidden()).toBe(false);
    });

    it('gives a bar on a page the chrome of the outlets on it', async () => {
      const { go, settle } = await setup();
      await go('/notes/1');
      await settle();
      // The outer stack moves the page, and a bar on it with it.
      expect(chrome().bottomBarHidden()).toBe(true);
      expect(made[1]!.chrome.bottomBarHidden()).toBe(false);
      expect(made[1]!.chrome).not.toBe(chrome());
    });
  });

  describe('a bar a page carries', () => {
    /**
     * The stack with the app's bar beside it, laid out 400 wide.
     */
    const carrying = async (providers: Provider[] = [], url = '/notes') => {
      const harness = await setup(
        providers,
        url,
        provideRouter(ROUTES, withComponentInputBinding()),
        BarHost,
      );
      layOut(harness.host);
      const app = harness.fixture.nativeElement as HTMLElement;
      const element = app.querySelector(':scope > test-bar') as HTMLElement;
      const comments = () =>
        Array.from(app.childNodes).filter(
          (node) => node.nodeType === Node.COMMENT_NODE,
        );
      return { ...harness, app, element, bar: bars[0]!.bar, comments };
    };

    /**
     * Whether the bar is in its own place: between the stack and the side
     * outlet, with nothing of the page's style.
     */
    const atHome = (app: HTMLElement, element: HTMLElement): void => {
      expect(Array.from(app.children).map((child) => child.tagName)).toEqual([
        'LYNX-STACK-OUTLET',
        'TEST-BAR',
        'LYNX-STACK-OUTLET',
      ]);
      expect(app.children[1]).toBe(element);
      expect(element.style.position).toBe('');
      expect(element.style.bottom).toBe('');
    };

    it('has the page under a pushed one carry the bar, under the pushed page', async () => {
      const { app, element, bar, comments, frames, go, settle, location } =
        await carrying();
      const before = comments().length;
      atHome(app, element);
      expect(bar.carried()).toBe(false);

      await go('/notes/1');
      // Over the first page, along its bottom: the page sliding in covers it.
      const under = frames()[0]!;
      expect(element.parentElement).toBe(under);
      expect(under.lastElementChild).toBe(element);
      expect(element.style.position).toBe('absolute');
      expect(element.style.left).toBe('0px');
      expect(element.style.right).toBe('0px');
      expect(element.style.bottom).toBe('0px');
      // A comment keeps its place.
      expect(comments()).toHaveLength(before + 1);
      // At rest in the page, which moves it.
      expect(bar.carried()).toBe(true);
      expect(bar.hidden()).toBe(true);
      expect(bar.progress()).toBe(0);
      expect(bar.motion()).toEqual(
        expect.objectContaining({ animation: 'ios', duration: 0 }),
      );

      await settle();
      // Covered, the page keeps it for when it comes back.
      expect(element.parentElement).toBe(under);

      location.back();
      await vi.advanceTimersByTimeAsync(20);
      // The page carries it back in.
      expect(element.parentElement).toBe(under);
      expect(bar.hidden()).toBe(false);
      await settle();
      atHome(app, element);
      expect(comments()).toHaveLength(before);
      expect(bar.carried()).toBe(false);
    });

    it('rounds a pushed page down to a bar it takes out of the layout under the stack', async () => {
      const { element, frames, go, host, settle } = await carrying();
      // A tab bar under the stack, at the bottom of the screen.
      layOut(host, { left: 0, top: 0, width: 400, height: 740 });
      element.getBoundingClientRect = () =>
        ({ left: 0, top: 740, width: 400, height: 60 }) as DOMRect;
      await go('/notes/1');
      // The stack runs to the screen's bottom once the bar is out of it.
      expect(frames()[1]!.style.borderRadius).toBe('62px');
      await settle();
      TestBed.resetTestingModule();
      bars.length = 0;

      // A bar that floats over the stack leaves it as it is.
      const floating = await carrying();
      layOut(floating.host, { left: 0, top: 0, width: 400, height: 740 });
      floating.element.getBoundingClientRect = () =>
        ({ left: 0, top: 680, width: 400, height: 60 }) as DOMRect;
      await floating.go('/notes/1');
      expect(floating.frames()[1]!.style.borderRadius).toBe(
        '62px 62px 0px 0px',
      );
    });

    it('carries the bar in the page under one a finger drags', async () => {
      const { element, bar, frames, fixture, go, settle } = await carrying();
      // Pushed at once, so the bar is still in its place.
      setInput(outletOf(fixture), 'animation', 'none');
      await go('/notes/1');
      await settle();
      expect(bar.carried()).toBe(false);
      expect(bar.progress()).toBe(1);
      setInput(outletOf(fixture), 'animation', 'ios');

      const top = frames()[1]!.firstElementChild!;
      await drag(top, 100, 160, 100);
      expect(element.parentElement).toBe(frames()[0]);
      expect(bar.progress()).toBe(0);
      // Let go short: the page comes back over it, and keeps it.
      touch(top, 'touchcancel', 160);
      await settle();
      expect(element.parentElement).toBe(frames()[0]);

      // Dragged the whole way: back in its place once the router is back.
      await drag(top, 100, 320, 100);
      touch(top, 'touchend', 320);
      await settle();
      expect(frames()).toHaveLength(1);
      expect(bar.carried()).toBe(false);
      expect(bar.hidden()).toBe(false);
    });

    it('leaves the bar with the page carrying it while pages that both hide it move', async () => {
      const { element, frames, go, settle, location } = await carrying();
      await go('/notes/1');
      await settle();
      await go('/notes/1/edit');
      expect(element.parentElement).toBe(frames()[0]);
      await settle();
      location.back();
      await vi.advanceTimersByTimeAsync(20);
      expect(element.parentElement).toBe(frames()[0]);
      await settle();
      expect(element.parentElement).toBe(frames()[0]);
    });

    it('lets a pushed page that keeps the bar bring it in, and a popped one leave it', async () => {
      const { app, element, bar, frames, go, settle, location } =
        await carrying();
      await go('/notes/1');
      await settle();
      await go('/notes/1/share');
      // The page sliding in keeps the bar, so it brings it in.
      expect(element.parentElement).toBe(frames()[2]);
      expect(bar.hidden()).toBe(false);
      await settle();
      atHome(app, element);

      location.back();
      await vi.advanceTimersByTimeAsync(20);
      // The page that has it goes, so it slides away on its own.
      atHome(app, element);
      expect(bar.progress()).toBe(1);
      expect(bar.motion().duration).toBe(350);
      await settle();
      atHome(app, element);

      // Back to the first page: it carries the bar in.
      location.back();
      await vi.advanceTimersByTimeAsync(20);
      expect(element.parentElement).toBe(frames()[0]);
      await settle();
      atHome(app, element);
    });

    it('keeps the bar when the page carrying it goes', async () => {
      const { app, element, frames, go, settle } = await carrying();
      await go('/notes/1');
      await settle();
      const first = made[0]!;
      // A page that isn't in the stack, coming in from behind.
      await go('/settings', { info: { stack: 'pop' } });
      // The first page is gone, and the page coming in carries the bar.
      expect(first.destroyed).toBe(true);
      expect(element.parentElement).toBe(frames()[0]);
      expect(element.isConnected).toBe(true);
      await settle();
      atHome(app, element);
    });

    it('leaves the bar alone on Android and under Reduce Motion', async () => {
      vi.stubGlobal('SystemInfo', { platform: 'Android' });
      const android = await carrying();
      await android.go('/notes/1');
      atHome(android.app, android.element);
      expect(android.bar.progress()).toBe(1);
      expect(android.bar.motion().duration).toBe(450);
      TestBed.resetTestingModule();
      vi.unstubAllGlobals();
      bars.length = 0;

      const reduced = await carrying([
        {
          provide: LynxAccessibilitySettings,
          useValue: { reduceMotion: () => true },
        },
      ]);
      await reduced.go('/notes/1');
      atHome(reduced.app, reduced.element);
      expect(reduced.bar.motion().animation).toBe('fade');
    });

    it('gives the bar back when the router leaves the stack', async () => {
      const { app, element, frames, go, settle } = await carrying([], '/bars');
      const own = bars[1]!;
      const ownElement = app.querySelector(
        'test-bar-nest-page test-bar',
      ) as HTMLElement;
      const ownHome = ownElement.parentElement;
      await go('/bars/1');
      // The inner stack pushed: its first page carries the app's bar, and
      // the bar beside it on its page.
      const inner = ownHome!.querySelector('lynx-stack-outlet')!;
      const first = inner.children[0]!;
      expect(element.parentElement).toBe(first);
      expect(ownElement.parentElement).toBe(first);
      expect(own.bar.carried()).toBe(true);
      await settle();

      // Coming in from behind, so the page with the stack slides away.
      await go('/settings', { info: { stack: 'pop' } });
      // The router left the inner stack: both bars are back in their places,
      // and the outer stack moves the page's own with the page.
      atHome(app, element);
      expect(ownElement.parentElement).toBe(ownHome);
      expect(own.bar.carried()).toBe(false);
      await settle();
      expect(frames()).toHaveLength(1);
      atHome(app, element);
    });

    it('carries the bar with stacks inside the page a finger drags', async () => {
      const { element, frames, go, settle } = await carrying();
      await go('/notes/1/nest/deeper');
      await settle();
      expect(nests).toHaveLength(2);
      expect(element.parentElement).toBe(frames()[0]);
      const top = frames()[1]!.firstElementChild!;
      // The stacks inside the dragged page don't say what the page under
      // has.
      await drag(top, 100, 200, 100);
      expect(element.parentElement).toBe(frames()[0]);
      touch(top, 'touchcancel', 200);
      await settle();
      expect(element.parentElement).toBe(frames()[0]);
    });

    it('lets go of a bar destroyed while a page carries it', async () => {
      const { app, element, fixture, comments, go, settle, location } =
        await carrying();
      const before = comments().length;
      await go('/notes/1');
      await settle();
      (fixture.componentInstance as BarHost).barShown.set(false);
      fixture.detectChanges();
      expect(element.isConnected).toBe(false);
      expect(comments()).toHaveLength(before);
      location.back();
      await settle();
      expect(app.querySelector('test-bar')).toBeNull();
    });

    it('takes the bar off the page when its place is gone', async () => {
      const { app, element, comments, go, settle, location } = await carrying();
      const before = comments();
      await go('/notes/1');
      await settle();
      const place = comments().find((node) => !before.includes(node))!;
      place.remove();
      location.back();
      await settle();
      expect(element.isConnected).toBe(false);
      expect(app.querySelector('test-bar')).toBeNull();
    });

    it("doesn't carry a bar that's out of the tree", async () => {
      const { go, settle } = await carrying();
      const loose = createComponent(Bar, {
        environmentInjector: TestBed.inject(EnvironmentInjector),
      });
      await go('/notes/1');
      expect(loose.instance.bar.carried()).toBe(false);
      expect(loose.location.nativeElement.parentNode).toBeNull();
      await settle();
      loose.destroy();
    });
  });

  describe('error boundaries', () => {
    /** The app's `onError`, which the boundary calls. */
    let onError: Mock<(error: Error) => void>;

    beforeEach(() => {
      onError = vi.fn();
    });

    /**
     * The router with error boundaries, the error page their default.
     */
    const boundaries = (
      options: Parameters<typeof withErrorBoundaries>[0] = {
        defaultErrorComponent: ErrorPage,
      },
      binding = true,
    ) =>
      provideRouter(
        BOUNDARY_ROUTES,
        withErrorBoundaries({ onError, ...options }),
        ...(binding ? [withComponentInputBinding()] : []),
      );

    /**
     * The stack at /notes/1, laid out, and what its outlet says.
     */
    const atNote = async (router = boundaries()) => {
      const harness = await setup([], '/notes/1', router);
      layOut(harness.host);
      const outlet = outletOf(harness.fixture);
      const events: string[] = [];
      const name = (component: unknown) =>
        (component as object).constructor.name.replace(/^_/, '');
      outlet.activateEvents.subscribe((c) => events.push(`+${name(c)}`));
      outlet.deactivateEvents.subscribe((c) => events.push(`-${name(c)}`));
      /**
       * Back through the history, as far as the router's navigation.
       */
      const back = async () => {
        harness.location.back();
        await vi.advanceTimersByTimeAsync(0);
        harness.fixture.detectChanges();
      };
      started.length = 0;
      return { ...harness, outlet, events, back };
    };

    it('pushes the error component for a page that throws as it is made, as it would have pushed the page', async () => {
      flakiness.set('made');
      const { go, frames, shown, settle, outlet, events } = await atNote();
      await go('/notes/1/flaky');
      await nextFrame();
      // It slides in, as the page would have.
      expect(moves()).toContainEqual({
        transition: transitionOf(350),
        transform: 'translateX(0px)',
        opacity: '1',
      });
      await settle();
      expect(frames()).toHaveLength(2);
      expect(shown()).toEqual([frames()[1]]);
      // The route's params bound to its inputs, and the error to `error`.
      expect(frames()[1]!.textContent).toBe('error 1: made');
      expect(outlet.isErrorComponentActive).toBe(true);
      expect(outlet.component).toBe(errorPages[0]);
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'made' }),
        undefined,
      );
      // The error component isn't the route's: it isn't activated, nor
      // deactivated as the app leaves it.
      expect(events).toEqual(['-Page']);
      await go('/notes/1');
      await settle();
      expect(events).toEqual(['-Page', '+Page']);
      expect(errorPages[0]!.destroyed).toBe(true);
      expect(outlet.isErrorComponentActive).toBe(false);
    });

    it('puts the error component in the place of the top page that throws as it is checked', async () => {
      const { go, frames, settle, outlet, events } = await atNote();
      await go('/notes/1/flaky');
      await settle();
      const frame = frames()[1]!;
      expect(frame.textContent).toBe('flaky');
      flakiness.set('checked');
      await settle();
      await settle();
      // In the page's frame, which keeps its place.
      expect(frames()).toEqual([frames()[0], frame]);
      expect(frame.textContent).toBe('error 1: checked');
      expect(flaky[0]!.destroyed).toBe(true);
      expect(outlet.isErrorComponentActive).toBe(true);
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'checked' }),
        expect.objectContaining({ declarationType: Flaky }),
      );
      expect(events).toEqual(['-Page', '+Flaky', '-Flaky']);
    });

    it('puts it right without the input binder', async () => {
      const { go, frames, settle, outlet } = await atNote(
        boundaries(undefined, false),
      );
      await go('/notes/1/flaky');
      await settle();
      flakiness.set('checked');
      await settle();
      await settle();
      expect(frames()[1]!.textContent).toBe('error : checked');
      expect(outlet.isErrorComponentActive).toBe(true);
    });

    it('puts the error component in a covered page that throws, and builds the page again when the app comes back to it', async () => {
      const { go, back, frames, shown, settle, outlet, router, events } =
        await atNote();
      await go('/notes/1/flaky');
      await go('/notes/1/flaky/more');
      await settle();
      events.length = 0;
      // The covered page is alive, and checked.
      flakiness.set('checked');
      await settle();
      await settle();
      // Only with the error: the router binds the inputs of the page it's
      // on, and builds this one again before it shows it.
      expect(frames()[1]!.textContent).toBe('error : checked');
      expect(pageHost(frames()[1]!).classList).toContain('angular-lynx-page');
      expect(flaky[0]!.destroyed).toBe(true);
      // The page on top stays as it is, and the router isn't told.
      expect(shown()).toEqual([frames()[2]]);
      expect(router.url).toBe('/notes/1/flaky/more');
      expect(outlet.isErrorComponentActive).toBe(false);
      expect(events).toEqual([]);
      flakiness.set('fine');
      await back();
      await settle();
      expect(frames()).toHaveLength(2);
      expect(frames()[1]!.textContent).toBe('flaky');
      expect(pageHost(frames()[1]!).classList).toContain('angular-lynx-page');
      expect(errorPages[0]!.destroyed).toBe(true);
      expect(outlet.isErrorComponentActive).toBe(false);
      expect(events).toEqual(['-Page', '+Flaky']);
      expect(outlet.component).toBe(flaky[1]);
    });

    it('shows the error component again for a page that throws again as it is built again', async () => {
      const { go, back, frames, settle, outlet } = await atNote();
      await go('/notes/1/flaky');
      await go('/notes/1/flaky/more');
      await settle();
      flakiness.set('checked');
      await settle();
      await settle();
      flakiness.set('made');
      await back();
      await settle();
      expect(frames()).toHaveLength(2);
      expect(frames()[1]!.textContent).toBe('error 1: made');
      expect(errorPages.map((page) => page.destroyed)).toEqual([true, false]);
      expect(outlet.isErrorComponentActive).toBe(true);
    });

    it('builds the page again for a navigation that stays on its route', async () => {
      flakiness.set('made');
      const { go, frames, settle, outlet } = await atNote();
      await go('/notes/1/flaky');
      await settle();
      flakiness.set('fine');
      await go('/notes/1/flaky?again=1');
      await settle();
      expect(frames()).toHaveLength(2);
      expect(frames()[1]!.textContent).toBe('flaky');
      expect(pageHost(frames()[1]!).classList).toContain('angular-lynx-page');
      expect(outlet.isErrorComponentActive).toBe(false);
    });

    it('builds the only page again for a navigation that stays on its route', async () => {
      flakiness.set('made');
      const { go, frames, settle, outlet } = await atNote();
      await go('/notes/1/flaky', { info: { stack: 'root' } });
      await settle();
      expect(frames()).toHaveLength(1);
      flakiness.set('fine');
      await go('/notes/1/flaky?again=1');
      await settle();
      expect(frames()).toHaveLength(1);
      expect(frames()[0]!.textContent).toBe('flaky');
      expect(outlet.isErrorComponentActive).toBe(false);
    });

    it('goes back from an error page with a swipe', async () => {
      flakiness.set('made');
      const { go, frames, settle, outlet } = await atNote();
      await go('/notes/1/flaky');
      await settle();
      const top = frames()[1]!;
      await drag(top.firstElementChild!, 100, 320, 100);
      touch(top.firstElementChild!, 'touchend', 320);
      await settle();
      expect(frames()).toHaveLength(1);
      expect(errorPages[0]!.destroyed).toBe(true);
      expect(outlet.isErrorComponentActive).toBe(false);
    });

    it('builds the page under again as a swipe goes back to it', async () => {
      const { go, frames, settle, outlet } = await atNote();
      await go('/notes/1/flaky');
      await go('/notes/1/flaky/more');
      await settle();
      flakiness.set('checked');
      await settle();
      await settle();
      flakiness.set('fine');
      const [, under, top] = frames();
      await drag(top!.firstElementChild!, 100, 320, 100);
      // The finger shows the page under as it is.
      expect(under!.style.visibility).toBe('');
      expect(under!.textContent).toBe('error : checked');
      touch(top!.firstElementChild!, 'touchend', 320);
      await settle();
      expect(frames()).toEqual([frames()[0], under]);
      expect(under!.textContent).toBe('flaky');
      expect(outlet.isErrorComponentActive).toBe(false);
    });

    it('keeps the error component of a page whose route has none any more, and goes where its component redirects', async () => {
      const { go, back, frames, settle, router } = await atNote(boundaries({}));
      await go('/notes/1/flaky');
      await go('/notes/1/flaky/more');
      await settle();
      flakiness.set('checked');
      await settle();
      await settle();
      // The app's routes change: the page's component now redirects, and
      // the boundary has no error component for it.
      router.resetConfig(
        BOUNDARY_ROUTES.map((route) =>
          route.path === 'notes/:id/flaky'
            ? { ...route, component: Redirects, errorComponent: undefined }
            : route,
        ),
      );
      await back();
      // The error component stays, the page's now, until the router goes on.
      expect(frames()[1]!.textContent).toBe('error 1: checked');
      expect(errorPages[0]!.destroyed).toBe(false);
      await settle();
      expect(router.url).toBe('/notes');
      expect(frames()).toHaveLength(1);
    });

    it('leaves the stack as it is for where a page that throws a RedirectCommand goes', async () => {
      const { go, frames, settle, router, outlet } = await atNote(
        boundaries({}),
      );
      await go('/notes/1/redirects');
      await settle();
      expect(router.url).toBe('/notes');
      expect(frames()).toHaveLength(1);
      expect(frames()[0]!.textContent).toBe('page');
      expect(outlet.isErrorComponentActive).toBe(false);
      expect(onError).toHaveBeenCalledTimes(1);
    });

    it("fails the navigation to a page that throws as it's made, without error boundaries", async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      flakiness.set('made');
      const { go, frames, settle, router } = await atNote(
        provideRouter(BOUNDARY_ROUTES),
      );
      const failed = vi.fn();
      router.events.subscribe((event) => {
        if (event instanceof NavigationError) failed(event.error);
      });
      await go('/notes/1/flaky');
      await settle();
      expect(failed).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'made' }),
      );
      // Nothing, as in a <router-outlet>, which left its page for the one
      // that failed.
      expect(frames()).toHaveLength(0);
      // The route's error component needs the boundaries, as RouterOutlet
      // warns.
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(
          "The route 'notes/:id/flaky' defines an 'errorComponent'",
        ),
      );
      warn.mockRestore();
    });

    it('leaves the outlet empty, as RouterOutlet does, when the error component throws as it is made', async () => {
      const { go, frames, fixture, settle, outlet, events } = await atNote();
      await go('/notes/1/flaky');
      await settle();
      events.length = 0;
      flakiness.set('checked');
      errorPageFails.set(true);
      expect(() => fixture.detectChanges()).toThrow('error page');
      // Not the component it destroyed.
      expect(flaky[0]!.destroyed).toBe(true);
      expect(outlet.isActivated).toBe(false);
      expect(outlet.activatedComponentRef).toBeNull();
      expect(outlet.isErrorComponentActive).toBe(false);
      expect(() => outlet.component).toThrow('Outlet is not activated');
      expect(events).toEqual(['-Flaky']);
      flakiness.set('fine');
      errorPageFails.set(false);
      await go('/notes/1');
      await settle();
      expect(frames()).toHaveLength(1);
      expect(frames()[0]!.textContent).toBe('page');
      expect(outlet.isActivated).toBe(true);
    });

    it('takes the pages above away when a page it goes back to throws as it is built again, and so does its error component', async () => {
      const { go, back, frames, settle } = await atNote();
      await go('/notes/1/flaky');
      await go('/notes/1/flaky/more');
      await settle();
      flakiness.set('checked');
      await settle();
      await settle();
      expect(frames()).toHaveLength(3);
      const top = made.at(-1)!;
      flakiness.set('made');
      errorPageFails.set(true);
      await back();
      await settle();
      // The navigation failed, and left the outlet empty, every page with it:
      // the top one isn't left on the screen.
      expect(frames()).toHaveLength(0);
      expect(top.destroyed).toBe(true);
    });

    it('throws on what a page on its way off the screen throws', async () => {
      const { go, back, frames, fixture, settle } = await atNote();
      await go('/notes/1/flaky');
      await settle();
      await back();
      // The page slides away, alive until it's off the screen.
      expect(frames()).toHaveLength(2);
      flakiness.set('checked');
      expect(() => fixture.detectChanges()).toThrow('checked');
      flakiness.set('fine');
      await settle();
      expect(frames()).toHaveLength(1);
      expect(onError).not.toHaveBeenCalled();
    });
  });
});

/**
 * The primary outlet in the host.
 */
const outletOf = (fixture: { debugElement: DebugElement }): LynxStackOutlet =>
  fixture.debugElement.query(By.directive(LynxStackOutlet))
    .componentInstance as LynxStackOutlet;

/**
 * Gives an element a box, as Lynx would once it's laid out, on a 400×800
 * screen (the LynxView): the whole screen unless told otherwise.
 */
const layOut = (
  element: HTMLElement,
  box = { left: 0, top: 0, width: 400, height: 800 },
): void => {
  element.getBoundingClientRect = () => box as DOMRect;
  vi.stubGlobal('innerWidth', 400);
  vi.stubGlobal('innerHeight', 800);
};

/**
 * Sets a signal input: JIT-compiled tests don't wire signal inputs up to
 * template bindings or setInput().
 */
const setInput = (component: object, name: string, value: unknown): void => {
  const input = (component as Record<string, unknown>)[name] as object;
  const symbol = Object.getOwnPropertySymbols(input).find(
    (s) => s.toString() === 'Symbol(SIGNAL)',
  )!;
  const node = (input as Record<symbol, object>)[symbol]!;
  (
    Object.getPrototypeOf(node) as {
      applyValueToInputSignal(node: object, value: unknown): void;
    }
  ).applyValueToInputSignal(node, value);
};

describe('keepsRightwardSlides', () => {
  it('reads the ranges as bound, or as a DOM attribute has them', () => {
    expect(keepsRightwardSlides([[-35, 35]])).toBe(true);
    expect(
      keepsRightwardSlides([
        [145, 180],
        [-180, -145],
      ]),
    ).toBe(false);
    expect(keepsRightwardSlides('[[-45,45],[135,180]]')).toBe(true);
    expect(keepsRightwardSlides('10,-10')).toBe(true);
    expect(keepsRightwardSlides('[[60,120]]')).toBe(false);
    expect(keepsRightwardSlides('')).toBe(false);
    expect(keepsRightwardSlides(null)).toBe(false);
    // Native Lynx gives the attribute back as its own array type, which
    // isn't an Array but writes itself as one.
    const nativeArray = { toJSON: () => [[-180, 180]] };
    expect(keepsRightwardSlides(nativeArray)).toBe(true);
    expect(keepsRightwardSlides({ toJSON: () => [[60, 120]] })).toBe(false);
    // An object that writes itself as nothing holds no angles.
    expect(keepsRightwardSlides({ toJSON: () => undefined })).toBe(false);
  });
});
