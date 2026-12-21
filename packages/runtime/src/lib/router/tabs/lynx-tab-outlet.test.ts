// @vitest-environment jsdom
import '@angular/compiler';
import { Location, LocationStrategy } from '@angular/common';
import { MockLocationStrategy } from '@angular/common/testing';
import {
  Component,
  EnvironmentInjector,
  ErrorHandler,
  type OnDestroy,
  type EnvironmentProviders,
  type Provider,
  createComponent,
  inject,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import {
  type ActivatedRouteSnapshot,
  type DetachedRouteHandle,
  type Params,
  type Route,
  type UrlSegment,
  ActivatedRoute,
  BaseRouteReuseStrategy,
  NavigationError,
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
  type MockInstance,
  vi,
} from 'vitest';
import type { LynxLocationStrategy } from '../lynx-location-strategy';
import { provideRouter } from '../lynx-router';
import { LynxStackOutlet } from '../stack/lynx-stack-outlet';
import { LynxStackPage } from '../stack/stack-page';
import {
  type StartedTransition,
  spyOnTransitions,
} from '../../testing/transition-spy';
import { LynxTabOutlet } from './lynx-tab-outlet';
import { LynxTabPage } from './tab-page';
import { isLeftScreen } from '../../accessibility/left-screens';

/** Every screen made, so a test can find one and its fate. */
const made: Page[] = [];
/** Runs as each screen is made, for a test to look around meanwhile. */
let onMade: (() => void) | null = null;

@Component({ selector: 'test-page', template: 'page' })
class Page implements OnDestroy {
  readonly route = inject(ActivatedRoute);
  readonly outletData = inject(ROUTER_OUTLET_DATA);
  readonly tab = inject(LynxTabPage, { optional: true });
  readonly stackPage = inject(LynxStackPage, { optional: true });
  destroyed = false;
  readonly params: Params[] = [];

  constructor() {
    made.push(this);
    onMade?.();
    this.route.params.subscribe((params) => this.params.push(params));
  }

  /**
   * Where the screen is, as its route has it.
   */
  get path(): string {
    return this.route.snapshot.pathFromRoot
      .flatMap((route) => route.url.map(String))
      .join('/');
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }
}

/**
 * Microtasks held back while a test says, to run when a screen is built, as
 * a device runs the pending ones inside a synchronous UI method call (the
 * `boundingClientRect` a `getBoundingClientRect()` asks for).
 */
let held: (() => void)[] | null = null;

/**
 * A screen that measures itself as it's built, running held microtasks.
 */
@Component({ selector: 'test-measured', template: 'measured' })
class Measured {
  constructor() {
    for (const task of held?.splice(0) ?? []) task();
  }
}

/**
 * A tab whose screens are a stack.
 */
@Component({
  selector: 'test-stack-tab',
  template: '<lynx-stack-outlet />',
  imports: [LynxStackOutlet],
})
class StackTab {}

/**
 * A tab with a stack and a named stack beside it.
 */
@Component({
  selector: 'test-two-stacks-tab',
  template: '<lynx-stack-outlet /><lynx-stack-outlet name="side" />',
  imports: [LynxStackOutlet],
})
class TwoStacksTab {}

/**
 * A tab whose screens are in a plain router outlet.
 */
@Component({
  selector: 'test-plain-tab',
  template: '<router-outlet />',
  imports: [RouterOutlet],
})
class PlainTab {}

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
 * A tab whose stack shows once the tab says, as one behind data it loads.
 */
@Component({
  selector: 'test-later-stack-tab',
  template: '@if (ready()) { <lynx-stack-outlet /> }',
  imports: [LynxStackOutlet],
})
class LaterStackTab {
  /** The last one made. */
  static made: LaterStackTab | null = null;
  readonly ready = signal(false);

  constructor() {
    LaterStackTab.made = this;
  }
}

/**
 * A screen whose template fails as it's checked.
 */
@Component({ selector: 'test-broken', template: '{{ boom() }}' })
class Broken {
  boom(): string {
    throw new Error('boom');
  }
}

/**
 * How the flaky tabs behave: fine, throwing as they're made, or throwing as
 * they're checked.
 */
const flakiness = signal<'fine' | 'made' | 'checked'>('fine');

/** Every flaky tab made. */
const flaky: Flaky[] = [];

/**
 * A tab that throws as it's made or checked, as `flakiness` says.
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
 * A tab that redirects as it's made.
 */
@Component({ selector: 'test-redirects', template: 'never' })
class Redirects {
  constructor() {
    throw new RedirectCommand(inject(Router).parseUrl('/home'));
  }
}

/** Every error tab made. */
const errorTabs: ErrorTab[] = [];

/** Whether the error tab throws as it's made, as the tab did. */
const errorTabFails = signal(false);

/**
 * The error component, in the place of a tab that threw.
 */
@Component({
  selector: 'test-error-tab',
  template: 'error {{ id }}: {{ error?.message }}',
  inputs: ['error', 'id'],
})
class ErrorTab implements OnDestroy {
  error?: Error;
  id?: string;
  destroyed = false;

  constructor() {
    if (errorTabFails()) throw new Error('error tab');
    errorTabs.push(this);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }
}

/**
 * The app's shell: the tabs, as beside a tab bar.
 */
@Component({
  selector: 'test-shell',
  template: '<lynx-tab-outlet /><lynx-tab-outlet name="side" />',
  imports: [LynxTabOutlet],
})
class Shell {}

/**
 * A stack, whose pages can hold tabs.
 */
@Component({
  selector: 'test-stack-host',
  template: '<lynx-stack-outlet />',
  imports: [LynxStackOutlet],
})
class StackHost {}

@Component({
  selector: 'test-root',
  template: '<router-outlet />',
  imports: [RouterOutlet],
})
class Root {}

/** A tab route matched without a path. */
const MATCHED: Route = {
  matcher: (segments: UrlSegment[]) =>
    segments[0]?.path === 'matched' ? { consumed: segments.slice(0, 1) } : null,
  component: Page,
};

/**
 * The routes a lazy tab's `loadChildren` loads: its stack, on `''`, and the
 * stack's screens, as an app's lazy tabs often are.
 */
const stackRoutes = (): Routes => [
  {
    path: '',
    component: StackTab,
    children: [
      { path: '', component: Page },
      { path: 'notes/:id', component: Page },
    ],
  },
];

const ROUTES: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'home' },
  { path: 'login', component: Page },
  // Tabs in a route without a component of its own.
  {
    path: 'group',
    children: [
      {
        path: 'tabs',
        component: Shell,
        children: [
          { path: 'a', component: Page },
          { path: 'b', component: Page },
        ],
      },
    ],
  },
  {
    path: 'stacked',
    component: StackHost,
    children: [
      {
        path: 'tabs',
        component: Shell,
        children: [
          { path: 'a', component: Page },
          { path: 'b', component: Page },
          { path: 'aside', component: Page, outlet: 'side' },
        ],
      },
      // Deeper than the tabs: the stack pushes it over them.
      { path: 'tabs/a/more', component: Page },
    ],
  },
  {
    path: '',
    component: Shell,
    children: [
      {
        path: 'home',
        component: StackTab,
        children: [
          { path: '', component: Page },
          { path: 'notes/:id', component: Page },
          { path: 'measured', component: Measured },
        ],
      },
      { path: 'pages', component: Page },
      { path: 'measured', component: Measured },
      { path: 'profile', component: Page, data: { keepAlive: false } },
      { path: 'kept', component: Page, data: { keepAlive: true } },
      {
        path: 'item/:id',
        component: InputPage,
        runGuardsAndResolvers: 'always',
      },
      {
        path: 'nested',
        component: PlainTab,
        children: [
          { path: '', component: Page },
          { path: 'child', component: Page },
        ],
      },
      {
        path: 'two',
        component: TwoStacksTab,
        children: [
          { path: '', component: Page },
          { path: 'aux', component: Page, outlet: 'side' },
        ],
      },
      // Tabs whose routes only load their children, the tab's component on
      // '' (issue #426).
      { path: 'loaded', loadChildren: async () => stackRoutes() },
      {
        path: 'dropped',
        data: { keepAlive: false },
        loadChildren: async () => stackRoutes(),
      },
      MATCHED,
    ],
  },
];

describe('LynxTabOutlet', () => {
  /** The transitions started since the test began, or since cleared. */
  let started: StartedTransition[];
  let restoreTransitions: () => void;

  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  beforeEach(() => {
    made.length = 0;
    flaky.length = 0;
    errorTabs.length = 0;
    flakiness.set('fine');
    errorTabFails.set(false);
    onMade = null;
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
    held = null;
    TestBed.resetTestingModule();
    restoreTransitions();
    vi.useRealTimers();
  });

  const setup = async (
    url = '/home',
    providers: Provider[] = [],
    router:
      | (Provider | EnvironmentProviders)[]
      | EnvironmentProviders = provideRouter(
      ROUTES,
      withComponentInputBinding(),
    ),
  ) => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), router, ...providers],
    });
    const fixture = TestBed.createComponent(Root);
    fixture.detectChanges();
    const routerService = TestBed.inject(Router);
    const location = TestBed.inject(Location);
    routerService.initialNavigation();
    const settle = async () => {
      await vi.advanceTimersByTimeAsync(1000);
      fixture.detectChanges();
    };
    const go = async (path: string, extras = {}) => {
      const done = await routerService.navigateByUrl(path, extras);
      await settle();
      return done;
    };
    const back = async () => {
      location.back();
      await settle();
    };
    await go(url);
    const outlet = () =>
      fixture.debugElement.query(By.directive(LynxTabOutlet))
        .componentInstance as LynxTabOutlet;
    const host = () =>
      fixture.nativeElement.querySelector('lynx-tab-outlet') as HTMLElement;
    /**
     * The tabs' frames, the first made first.
     */
    const frames = () => Array.from(host().children) as HTMLElement[];
    /**
     * The frame of the tab shown.
     */
    const shown = () =>
      frames().filter((frame) => frame.style.visibility !== 'hidden');
    /**
     * The screens alive, by where they are.
     */
    const alive = () =>
      made.filter((page) => !page.destroyed).map((page) => page.path);
    return {
      fixture,
      router: routerService,
      location,
      go,
      back,
      settle,
      outlet,
      host,
      frames,
      shown,
      alive,
    };
  };

  /**
   * The live screen at `path`, of those made.
   */
  const at = (path: string): Page =>
    made.findLast((page) => !page.destroyed && page.path === path)!;

  describe('tabs', () => {
    it('shows the first tab in a frame filling the outlet', async () => {
      const { frames, shown, host } = await setup('/pages');
      expect(frames()).toHaveLength(1);
      expect(shown()).toEqual(frames());
      expect(frames()[0]!.style.position).toBe('absolute');
      expect(frames()[0]!.textContent).toBe('page');
      // The tab's host fills the frame (see routed-page.ts).
      expect(frames()[0]!.firstElementChild!.classList).toContain(
        'angular-lynx-page',
      );
      expect(host().getAttribute('flatten')).toBe('false');
    });

    it('keeps a tab another one replaces, hidden, and shows it again as it was', async () => {
      const { go, frames, shown, alive } = await setup('/pages');
      const pages = at('pages');
      await go('/profile');
      expect(pages.destroyed).toBe(false);
      expect(frames()).toHaveLength(2);
      expect(shown()).toEqual([frames()[1]]);
      expect(frames()[0]!.style.visibility).toBe('hidden');
      expect(frames()[0]!.style.transform).toBe('translateX(100%)');
      await go('/pages');
      // The same screen, nothing built again.
      expect(at('pages')).toBe(pages);
      expect(shown()).toEqual([frames()[0]]);
      expect(frames()[0]!.style.transform).toBe('');
      expect(made.filter((page) => page.path === 'pages')).toHaveLength(1);
      expect(alive()).toEqual(['pages']);
    });

    it('shows the tab it leaves until the next tab is built', async () => {
      const { go, frames, shown } = await setup('/pages');
      const shownWhileBuilt: HTMLElement[][] = [];
      onMade = () => shownWhileBuilt.push(shown());
      await go('/profile');
      // While the profile was being built, the pages tab was still on
      // screen, so a frame drawn meanwhile shows it rather than nothing.
      expect(shownWhileBuilt).toEqual([[frames()[0]]]);
      expect(shown()).toEqual([frames()[1]]);
    });

    it('shows a tab it builds once change detection has drawn it, the tab left staying until then', async () => {
      const { router, frames, shown, settle } = await setup('/pages');
      await router.navigateByUrl('/kept');
      // The router is done, and the app hasn't checked the new tab since:
      // its bindings, `@if` and `@for` aren't drawn yet.
      expect(frames()).toHaveLength(2);
      expect(shown()).toEqual([frames()[0]]);
      expect(frames()[1]!.style.visibility).toBe('hidden');
      await settle();
      expect(shown()).toEqual([frames()[1]]);
      expect(frames()[0]!.style.visibility).toBe('hidden');
    });

    it('keeps the tab on screen through one left before it was drawn', async () => {
      const { router, go, frames, shown, settle } = await setup('/pages');
      await go('/kept');
      await go('/pages');
      await router.navigateByUrl('/measured');
      expect(shown()).toEqual([frames()[0]]);
      // On to a tab drawn before, while the measured one waits to be drawn.
      await router.navigateByUrl('/kept');
      expect(shown()).toEqual([frames()[1]]);
      await settle();
      expect(frames()).toHaveLength(3);
      expect(shown()).toEqual([frames()[1]]);
    });

    it("tells each tab's components whether it's shown", async () => {
      const { go } = await setup('/pages');
      const tab = at('pages').tab!;
      expect(tab.active()).toBe(true);
      await go('/kept');
      expect(tab.active()).toBe(false);
      expect(at('kept').tab!.active()).toBe(true);
      await go('/pages');
      expect(tab.active()).toBe(true);
    });

    it('says which tabs it left, where no reader goes back to', async () => {
      const { go, frames } = await setup('/pages');
      await go('/kept');
      expect(frames().map(isLeftScreen)).toEqual([true, false]);
      await go('/pages');
      expect(frames().map(isLeftScreen)).toEqual([false, true]);
    });

    it('gives each tab its route, kept live, and the outlet data', async () => {
      const { go, outlet } = await setup('/pages');
      const pages = at('pages');
      expect(pages.outletData).toBe(outlet().routerOutletData);
      expect(outlet().activatedRoute.snapshot.url.join('/')).toBe('pages');
      expect(outlet().activatedRouteData).toEqual({});
      await go('/kept');
      expect(outlet().activatedRouteData).toEqual({ keepAlive: true });
      await go('/pages?again=1');
      // The router made a new route for the tab, which its old one follows.
      expect(pages.route.snapshot.queryParams).toEqual({ again: '1' });
    });

    it('binds route params to inputs, again when the tab comes back', async () => {
      const { go, outlet } = await setup('/item/1');
      const item = outlet().component as InputPage;
      expect(item.id).toBe('1');
      // The guards run again for the shown tab, which goes where it says.
      await go('/item/2');
      expect(item.id).toBe('2');
      await go('/pages');
      await go('/item/3');
      expect(outlet().component).toBe(item);
      expect(item.id).toBe('3');
    });

    it('destroys a tab whose route says not to keep it', async () => {
      const { go, frames } = await setup('/profile');
      const profile = at('profile');
      await go('/pages');
      expect(profile.destroyed).toBe(true);
      expect(frames()).toHaveLength(1);
      await go('/profile');
      expect(at('profile')).not.toBe(profile);
    });

    it('keeps only the tabs `keep` names, and lets go of others as it changes', async () => {
      const { go, outlet, fixture } = await setup('/pages');
      setInput(outlet(), 'keep', ['pages', 'kept']);
      fixture.detectChanges();
      const pages = at('pages');
      await go('/nested');
      const nested = at('nested');
      await go('/matched');
      expect(nested.destroyed).toBe(true);
      expect(pages.destroyed).toBe(false);
      // A route's own word wins, and a tab without a path isn't named.
      await go('/kept');
      const matched = made.find((page) => page.path === 'matched')!;
      expect(matched.destroyed).toBe(true);
      setInput(outlet(), 'keep', ['kept']);
      fixture.detectChanges();
      expect(pages.destroyed).toBe(true);
      expect(at('kept').destroyed).toBe(false);
    });

    // Issue #426.
    it("keeps a tab whose route only loads its children, under the route's path", async () => {
      const { go, outlet, fixture, router } = await setup('/loaded');
      setInput(outlet(), 'keep', ['loaded']);
      fixture.detectChanges();
      const loaded = at('loaded');
      await go('/loaded/notes/1');
      await go('/pages');
      const pages = at('pages');
      await go('/loaded');
      // Kept, as `keep` names it, and back where it was left, as a tab bar
      // item takes it.
      expect(pages.destroyed).toBe(true);
      expect(at('loaded')).toBe(loaded);
      expect(router.url).toBe('/loaded/notes/1');
      // The data of the route that loads it says for it too.
      setInput(outlet(), 'keep', undefined);
      fixture.detectChanges();
      await go('/dropped');
      const dropped = at('dropped');
      await go('/loaded');
      expect(dropped.destroyed).toBe(true);
      expect(loaded.destroyed).toBe(false);
    });

    it('destroys every tab when the router leaves the outlet', async () => {
      const { go } = await setup('/pages');
      await go('/home');
      const pages = at('pages');
      const home = at('home');
      await go('/login');
      expect(pages.destroyed).toBe(true);
      expect(home.destroyed).toBe(true);
    });

    it('leaves a named outlet empty when the router clears it', async () => {
      const { go, fixture } = await setup('/stacked/tabs/(a//side:aside)');
      const aside = at('stacked/tabs/aside');
      await go('/stacked/tabs/a');
      expect(aside.destroyed).toBe(true);
      expect(
        fixture.nativeElement.querySelectorAll('lynx-tab-outlet')[1].children,
      ).toHaveLength(0);
    });

    it('throws when activated twice, or read while empty, as RouterOutlet does', async () => {
      const { outlet } = await setup('/pages');
      const tabs = outlet();
      const route = tabs.activatedRoute;
      const injector = TestBed.inject(EnvironmentInjector);
      expect(() => tabs.activateWith(route, injector)).toThrow(
        'Cannot activate an already activated outlet',
      );
      tabs.deactivate();
      expect(tabs.isActivated).toBe(false);
      expect(tabs.activatedComponentRef).toBeNull();
      expect(tabs.activatedRouteData).toEqual({});
      expect(() => tabs.component).toThrow('Outlet is not activated');
      expect(() => tabs.activatedRoute).toThrow('Outlet is not activated');
      // Nothing to leave.
      tabs.deactivate();
      // A route without a component has nothing to show.
      const empty = { snapshot: {} } as ActivatedRoute;
      expect(() => tabs.activateWith(empty, injector)).toThrow(
        'The route has no component to show',
      );
    });
  });

  describe('a stack in a tab', () => {
    it('keeps the stack and its screens while another tab is shown', async () => {
      const { go, router } = await setup('/home');
      await go('/home/notes/1');
      const home = at('home');
      const note = at('home/notes/1');
      expect(note.stackPage!.active()).toBe(true);
      await go('/pages');
      expect(note.destroyed).toBe(false);
      expect(home.destroyed).toBe(false);
      // Covered by the other tab, the stack's top page isn't on top.
      expect(note.stackPage!.active()).toBe(false);
      expect(note.tab!.active()).toBe(false);
      started.length = 0;

      // The tab's own URL, as its tab bar item has it, goes where the tab
      // was left, without building or moving anything.
      expect(await go('/home')).toBe(true);
      expect(router.url).toBe('/home/notes/1');
      expect(at('home/notes/1')).toBe(note);
      expect(at('home')).toBe(home);
      expect(note.stackPage!.active()).toBe(true);
      expect(started).toEqual([]);
    });

    it('pops the stack from the tab itself, as tapping the selected tab does', async () => {
      const { go, router } = await setup('/home');
      await go('/home/notes/1');
      const note = at('home/notes/1');
      await go('/home');
      expect(router.url).toBe('/home');
      expect(note.destroyed).toBe(true);
    });

    it('goes back through the stack, and then to the other tab', async () => {
      const { go, back, router, location } = await setup('/home');
      await go('/home/notes/1');
      const home = at('home');
      await go('/pages');
      await go('/home');
      expect(router.url).toBe('/home/notes/1');
      // The history leads back through the stack before the other tab.
      await back();
      expect(router.url).toBe('/home');
      expect(at('home')).toBe(home);
      await back();
      expect(router.url).toBe('/pages');
      const strategy = TestBed.inject(LocationStrategy) as LynxLocationStrategy;
      const index = strategy.historyIndex;
      await back();
      expect(router.url).toBe('/home/notes/1');
      // Back where the history has the stack already: nothing more goes in,
      // and Back goes on through it.
      expect(strategy.historyIndex).toBe(index - 1);
      expect(location.path()).toBe('/home/notes/1');
      await back();
      expect(router.url).toBe('/home');
      expect(strategy.historyIndex).toBe(index - 2);
    });

    it('goes where the history says, and where a navigation says root', async () => {
      const { go, settle, router, location } = await setup('/home');
      await go('/pages');
      await go('/home/notes/2');
      await go('/pages');
      // Back to /home, past the tab left at /home/notes/2: the history says
      // where, and the stack pops there.
      location.historyGo(-2);
      await settle();
      expect(router.url).toBe('/home');
      expect(at('home/notes/2')).toBeUndefined();
      await go('/home/notes/3');
      await go('/pages');
      await go('/home', { info: { stack: 'root' } });
      expect(router.url).toBe('/home');
    });

    it('goes to the tab with a query, or with other params, as it says', async () => {
      const { go, router } = await setup('/home');
      await go('/home/notes/1');
      await go('/pages');
      await go('/home?from=pages');
      expect(router.url).toBe('/home?from=pages');
      await go('/item/1');
      await go('/pages');
      await go('/item/2');
      expect(router.url).toBe('/item/2');
    });

    it('goes to a deeper URL in a hidden tab as it says', async () => {
      const { go, router } = await setup('/home');
      await go('/home/notes/1');
      await go('/pages');
      await go('/home/notes/2');
      expect(router.url).toBe('/home/notes/2');
      expect(at('home/notes/1')).toBeUndefined();
    });

    it("puts back a page whose history entry is gone, under the one it's left at", async () => {
      const { go, back, router } = await setup('/home');
      // To the history's first entry, which redirects to /home in its place.
      await back();
      expect(router.url).toBe('/home');
      // The pushed page takes the first page's entry, the first there is.
      await go('/home/notes/1', { replaceUrl: true, info: { stack: 'push' } });
      await go('/pages');
      await back();
      expect(router.url).toBe('/home/notes/1');
      await back();
      expect(router.url).toBe('/home');
    });

    it('lets go of a stack in a tab the router comes back to without it', async () => {
      const { go } = await setup('/two/(side:aux)');
      const aux = at('two/aux');
      await go('/pages');
      expect(aux.destroyed).toBe(false);
      await go('/two', { info: { stack: 'root' } });
      expect(aux.destroyed).toBe(true);
    });

    it('shows the tab it kept after a tab not shown yet and straight back', async () => {
      const { router, settle, frames, shown, alive } = await setup('/home');
      const home = at('home');
      // Two navigations with no change detection between them: the second
      // tab's stack registers only once its view is checked, after the
      // first tab is back.
      await router.navigateByUrl('/two');
      await router.navigateByUrl('/home');
      await settle();
      expect(router.url).toBe('/home');
      expect(at('home')).toBe(home);
      expect(alive().filter((path) => path === 'home')).toHaveLength(1);
      expect(frames()).toHaveLength(2);
      expect(shown()).toHaveLength(1);
    });

    it('keeps the stack without the Lynx history', async () => {
      const { go, router } = await setup(
        '/home',
        [],
        [
          provideAngularRouter(ROUTES),
          { provide: LocationStrategy, useClass: MockLocationStrategy },
        ],
      );
      await go('/home/notes/1');
      const note = at('home/notes/1');
      await go('/pages');
      await go('/home');
      expect(router.url).toBe('/home/notes/1');
      expect(at('home/notes/1')).toBe(note);
    });
  });

  describe('microtasks a device runs while a screen is built', () => {
    /**
     * Holds the microtasks queued from now on, until a Measured screen is
     * built or the test lets them go.
     */
    const hold = () => {
      const queue = globalThis.queueMicrotask;
      held = [];
      vi.stubGlobal('queueMicrotask', (task: () => void) =>
        held ? held.push(task) : queue(task),
      );
      return () => {
        const rest = held?.splice(0) ?? [];
        held = null;
        vi.unstubAllGlobals();
        for (const task of rest) task();
      };
    };

    it('keeps the tab it leaves for one built mid-navigation', async () => {
      const { go, router, settle } = await setup('/pages');
      const pages = at('pages');
      const release = hold();
      await router.navigateByUrl('/measured');
      release();
      await settle();
      expect(pages.destroyed).toBe(false);
      await go('/pages');
      expect(at('pages')).toBe(pages);
    });

    it('keeps the stack it pushes onto when the pushed screen is built mid-navigation', async () => {
      const { go, router, settle } = await setup('/home');
      const home = at('home');
      const release = hold();
      await router.navigateByUrl('/home/measured');
      release();
      await settle();
      expect(home.destroyed).toBe(false);
      await go('/home');
      expect(at('home')).toBe(home);
    });
  });

  describe('a plain router outlet in a tab', () => {
    it('keeps the tab, and builds the screen in it again', async () => {
      const { go, router } = await setup('/nested/child');
      const child = at('nested/child');
      await go('/pages');
      expect(child.destroyed).toBe(true);
      await go('/nested');
      expect(router.url).toBe('/nested/child');
      expect(at('nested/child')).not.toBe(child);
    });
  });

  describe('in a stack', () => {
    it('keeps its tabs while a page covers it, and lets them go when the router leaves', async () => {
      const { go, fixture } = await setup('/stacked/tabs/(a//side:aside)');
      const a = at('stacked/tabs/a');
      const aside = at('stacked/tabs/aside');
      await go('/stacked/tabs/a/more');
      expect(a.destroyed).toBe(false);
      expect(aside.destroyed).toBe(false);
      // Back without the side tab: the main one shows again as it was, and
      // the side outlet, which the router didn't come back to, empties.
      await go('/stacked/tabs/a');
      expect(at('stacked/tabs/a')).toBe(a);
      expect(aside.destroyed).toBe(true);
      expect(fixture.nativeElement.textContent).toContain('page');
    });
  });

  describe('the guard', () => {
    it('finds the tabs through routes without a component', async () => {
      const { go, router } = await setup('/group/tabs/a');
      await go('/group/tabs/a?q=1');
      await go('/group/tabs/b');
      await go('/group/tabs/a');
      expect(router.url).toBe('/group/tabs/a?q=1');
    });

    it('leaves a navigation from outside the tabs alone', async () => {
      const { go, router } = await setup('/stacked/tabs/a');
      await go('/stacked/tabs/a?q=1');
      // The tabs go with the stack, and a navigation into them from outside
      // finds no tabs to go back to.
      await go('/login');
      await go('/stacked/tabs/a');
      expect(router.url).toBe('/stacked/tabs/a');
    });

    it('gives a route the guard once, beside its own', async () => {
      const own = () => true;
      const routes: Routes = [
        {
          path: '',
          component: Shell,
          children: [
            { path: 'a', component: Page, canActivate: [own] },
            { path: 'b', component: Page },
          ],
        },
      ];
      const { go, router } = await setup('/a', [], provideRouter(routes));
      await go('/b');
      await go('/a');
      // The router's copy of the route has it; the app's is as it was.
      const guards = router.config[0]!.children![0]!.canActivate!;
      expect(guards).toHaveLength(2);
      expect(guards[0]).toBe(own);
      expect(routes[0]!.children![0]!.canActivate).toEqual([own]);
    });
  });

  describe('a reuse strategy', () => {
    it('hands tabs to it and takes them back', async () => {
      const stored = new Map<string, DetachedRouteHandle>();
      class KeepPages extends BaseRouteReuseStrategy {
        override shouldDetach(route: ActivatedRouteSnapshot): boolean {
          return route.routeConfig?.path === 'pages';
        }
        override store(
          route: ActivatedRouteSnapshot,
          handle: DetachedRouteHandle | null,
        ): void {
          if (handle) stored.set(route.url.join('/'), handle);
          else stored.delete(route.url.join('/'));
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
      const { go, outlet, frames } = await setup('/pages', [
        { provide: RouteReuseStrategy, useClass: KeepPages },
      ]);
      const tabs = outlet();
      const detached = vi.fn();
      const attached = vi.fn();
      tabs.detachEvents.subscribe(detached);
      tabs.attachEvents.subscribe(attached);
      const pages = at('pages');
      await go('/kept');
      expect(detached).toHaveBeenCalledWith(pages);
      expect(pages.destroyed).toBe(false);
      expect(frames()).toHaveLength(1);
      await go('/pages');
      expect(attached).toHaveBeenCalledWith(pages);
      expect(tabs.component).toBe(pages);
      expect(pages.tab!.active()).toBe(true);
      expect(frames()).toHaveLength(2);
    });

    it('takes a component it never had, with a route of its own', async () => {
      const { outlet, router } = await setup('/pages');
      const tabs = outlet();
      const route = tabs.activatedRoute;
      tabs.deactivate();
      const ref = createComponent(InputPage, {
        environmentInjector: TestBed.inject(EnvironmentInjector),
      });
      tabs.attach(ref, route);
      expect(tabs.component).toBe(ref.instance);
      expect(router.url).toBe('/pages');
    });
  });

  describe('error boundaries', () => {
    /** The app's `onError`, which the boundary calls. */
    let onError: Mock<(error: Error) => void>;

    beforeEach(() => {
      onError = vi.fn();
    });

    const BOUNDARY_ROUTES: Routes = [
      { path: '', pathMatch: 'full', redirectTo: 'home' },
      {
        path: '',
        component: Shell,
        children: [
          { path: 'home', component: Page },
          { path: 'flaky/:id', component: Flaky },
          { path: 'redirects', component: Redirects },
        ],
      },
    ];

    /**
     * The router with error boundaries, the error tab their default.
     */
    const boundaries = (
      options: Parameters<typeof withErrorBoundaries>[0] = {
        defaultErrorComponent: ErrorTab,
      },
      binding = true,
    ) =>
      provideRouter(
        BOUNDARY_ROUTES,
        withErrorBoundaries({ onError, ...options }),
        ...(binding ? [withComponentInputBinding()] : []),
      );

    /**
     * The Home tab, and what its outlet says.
     */
    const atHome = async (router = boundaries()) => {
      const harness = await setup('/home', [], router);
      const tabs = harness.outlet();
      const events: string[] = [];
      const name = (component: unknown) =>
        (component as object).constructor.name.replace(/^_/, '');
      tabs.activateEvents.subscribe((c) => events.push(`+${name(c)}`));
      tabs.deactivateEvents.subscribe((c) => events.push(`-${name(c)}`));
      return { ...harness, tabs, events };
    };

    it("shows the error component for a tab that throws as it's made, and doesn't keep it", async () => {
      flakiness.set('made');
      const { go, frames, shown, tabs, events } = await atHome();
      await go('/flaky/1');
      expect(frames()).toHaveLength(2);
      expect(shown()).toEqual([frames()[1]]);
      // The route's params bound to its inputs, and the error to `error`.
      expect(frames()[1]!.textContent).toBe('error 1: made');
      expect(tabs.isErrorComponentActive).toBe(true);
      expect(tabs.component).toBe(errorTabs[0]);
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'made' }),
        undefined,
      );
      // The error component isn't the route's: it isn't activated, nor
      // deactivated as the app leaves it.
      expect(events).toEqual(['-Page']);
      await go('/home');
      expect(events).toEqual(['-Page', '+Page']);
      expect(frames()).toHaveLength(1);
      expect(errorTabs[0]!.destroyed).toBe(true);
      expect(tabs.isErrorComponentActive).toBe(false);
    });

    it("puts the error component in the place of the tab shown that throws as it's checked", async () => {
      const { go, frames, settle, tabs, events } = await atHome();
      await go('/flaky/1');
      const frame = frames()[1]!;
      expect(frame.textContent).toBe('flaky');
      flakiness.set('checked');
      await settle();
      await settle();
      expect(frames()[1]).toBe(frame);
      expect(frame.textContent).toBe('error 1: checked');
      // The error component fills the frame, as the tab did.
      expect(frame.lastElementChild!.classList).toContain('angular-lynx-page');
      expect(flaky[0]!.destroyed).toBe(true);
      expect(tabs.isErrorComponentActive).toBe(true);
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'checked' }),
        expect.objectContaining({ declarationType: Flaky }),
      );
      expect(events).toEqual(['-Page', '+Flaky', '-Flaky']);
    });

    it('leaves the outlet empty, as RouterOutlet does, when the error component throws as it is made', async () => {
      const { go, frames, shown, fixture, tabs, events } = await atHome();
      await go('/flaky/1');
      events.length = 0;
      flakiness.set('checked');
      errorTabFails.set(true);
      expect(() => fixture.detectChanges()).toThrow('error tab');
      // Not the component it destroyed, and the tab goes: it has nothing
      // to show.
      expect(flaky[0]!.destroyed).toBe(true);
      expect(tabs.isActivated).toBe(false);
      expect(tabs.activatedComponentRef).toBeNull();
      expect(tabs.isErrorComponentActive).toBe(false);
      expect(() => tabs.component).toThrow('Outlet is not activated');
      expect(events).toEqual(['-Flaky']);
      expect(frames()).toHaveLength(1);
      expect(shown()).toEqual([]);
      flakiness.set('fine');
      errorTabFails.set(false);
      // Switching back to it builds it again.
      await go('/home');
      await go('/flaky/1');
      expect(frames()).toHaveLength(2);
      expect(shown()[0]!.textContent).toBe('flaky');
      expect(tabs.component).toBe(flaky[1]);
    });

    it('takes a hidden tab away when the error component in its place throws as it is made', async () => {
      const { go, frames, shown, fixture, tabs } = await atHome();
      await go('/flaky/1');
      await go('/home');
      flakiness.set('checked');
      errorTabFails.set(true);
      expect(() => fixture.detectChanges()).toThrow('error tab');
      // The tab shown stays as it is.
      expect(frames()).toHaveLength(1);
      expect(shown()).toEqual(frames());
      expect(tabs.isActivated).toBe(true);
      flakiness.set('fine');
      errorTabFails.set(false);
      await go('/flaky/1');
      expect(shown()[0]!.textContent).toBe('flaky');
    });

    it('leaves a tab as it is for an error the boundary throws on', async () => {
      const { go, frames, fixture, tabs } = await atHome(boundaries({}));
      await go('/flaky/1');
      flakiness.set('checked');
      expect(() => fixture.detectChanges()).toThrow('checked');
      expect(frames()).toHaveLength(2);
      expect(tabs.component).toBe(flaky[0]);
      flakiness.set('fine');
    });

    it('puts it right without the input binder', async () => {
      const { go, frames, settle, tabs } = await atHome(
        boundaries(undefined, false),
      );
      await go('/flaky/1');
      flakiness.set('checked');
      await settle();
      await settle();
      expect(frames()[1]!.textContent).toBe('error : checked');
      expect(tabs.isErrorComponentActive).toBe(true);
    });

    it('puts the error component in a hidden tab that throws, and builds the tab again when the app comes back to it', async () => {
      const { go, frames, shown, settle, tabs, router, events } =
        await atHome();
      await go('/flaky/1');
      await go('/home');
      events.length = 0;
      const [home, hidden] = frames();
      // The hidden tab is alive, and checked.
      flakiness.set('checked');
      await settle();
      await settle();
      expect(hidden!.textContent).toBe('error : checked');
      expect(flaky[0]!.destroyed).toBe(true);
      expect(shown()).toEqual([home]);
      expect(router.url).toBe('/home');
      expect(tabs.isErrorComponentActive).toBe(false);
      expect(events).toEqual([]);
      flakiness.set('fine');
      await go('/flaky/1');
      expect(frames()).toHaveLength(2);
      expect(frames()[0]).toBe(home);
      expect(frames()[1]).not.toBe(hidden);
      expect(frames()[1]!.textContent).toBe('flaky');
      expect(errorTabs[0]!.destroyed).toBe(true);
      expect(events).toEqual(['-Page', '+Flaky']);
    });

    it('shows no tab for one that throws a RedirectCommand, and goes where it says', async () => {
      const { go, frames, router, tabs } = await atHome(boundaries({}));
      await go('/redirects');
      expect(router.url).toBe('/home');
      expect(frames()).toHaveLength(1);
      expect(frames()[0]!.textContent).toBe('page');
      expect(tabs.isErrorComponentActive).toBe(false);
      expect(onError).toHaveBeenCalledTimes(1);
    });

    it("fails the navigation to a tab that throws as it's made, without error boundaries", async () => {
      flakiness.set('made');
      const { go, router } = await atHome(provideRouter(BOUNDARY_ROUTES));
      const failed = vi.fn();
      router.events.subscribe((event) => {
        if (event instanceof NavigationError) failed(event.error);
      });
      await go('/flaky/1');
      expect(failed).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'made' }),
      );
    });

    it("throws on what a tab it doesn't have any more throws", async () => {
      const { go, tabs } = await atHome();
      await go('/flaky/1');
      // Taken from the outlet, as a reuse strategy takes it, and checked
      // on its own.
      const ref = tabs.detach();
      flakiness.set('checked');
      expect(() => ref.changeDetectorRef.detectChanges()).toThrow('checked');
      expect(onError).not.toHaveBeenCalled();
      ref.destroy();
    });
  });

  describe('building tabs ahead', () => {
    /** How many times the Home screen's resolver ran. */
    let resolved: number;
    /**
     * Holds the Home screen's resolver until released, while a test says.
     */
    let gate: Promise<void> | null;
    /**
     * The outlet's warnings of the tabs it can't build ahead, which the
     * routes below ask for.
     */
    let warn: MockInstance<typeof console.warn>;

    beforeEach(() => {
      resolved = 0;
      gate = null;
      warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
      warn.mockRestore();
      vi.unstubAllGlobals();
    });

    /** Holds the Slow tab's guard until released, while a test says. */
    let slow: Promise<boolean> = Promise.resolve(true);

    const AHEAD: Routes = [
      { path: 'login', component: Page },
      // Tabs in a route without a component of its own.
      {
        path: 'group',
        children: [
          {
            path: 'tabs',
            component: Shell,
            children: [
              { path: 'a', component: Page },
              { path: 'b', component: Page, data: { prebuild: true } },
            ],
          },
        ],
      },
      // Tabs whose routes are loaded.
      {
        path: 'later',
        component: Shell,
        loadChildren: async () => [
          { path: 'a', component: Page },
          { path: 'b', component: Page, data: { prebuild: true } },
        ],
      },
      {
        path: '',
        component: Shell,
        children: [
          {
            path: 'home',
            component: StackTab,
            data: { prebuild: true },
            children: [
              {
                path: '',
                component: Page,
                resolve: {
                  note: async () => {
                    resolved++;
                    await gate;
                    return `note ${resolved}`;
                  },
                },
              },
              { path: 'notes/:id', component: Page },
            ],
          },
          { path: 'pages', component: Page },
          { path: 'bound', component: InputPage, resolve: { id: () => 'r1' } },
          { path: 'kept', component: Page, data: { keepAlive: true } },
          { path: 'lazy', loadComponent: async () => Page },
          { path: 'broken', component: Broken },
          { path: 'flaky', component: Flaky },
          { path: 'slow', component: Page, canActivate: [() => slow] },
          {
            path: 'waiting',
            component: LaterStackTab,
            children: [{ path: '', component: Page }],
          },
          // A stack beside one with nothing to show.
          {
            path: 'two',
            component: TwoStacksTab,
            children: [
              { path: '', component: Page },
              { path: 'aux', component: Page, outlet: 'side' },
            ],
          },
          // Routes without a component, whose first child on '' has the
          // tab's (issue #426).
          { path: 'loaded', loadChildren: async () => stackRoutes() },
          { path: 'grouped', children: [{ path: '', component: Page }] },
          // Routes without a component that lead to no tab of their own.
          {
            path: 'redirected',
            children: [
              { path: '', pathMatch: 'full', redirectTo: 'list' },
              { path: 'list', component: Page },
            ],
          },
          { path: 'nothing', redirectTo: 'pages' },
          // Not kept, with no URL or component of its own, or turned away:
          // never built ahead.
          {
            path: 'profile',
            component: Page,
            data: { prebuild: true, keepAlive: false },
          },
          { path: 'item/:id', component: Page, data: { prebuild: true } },
          {
            path: 'closed',
            component: Page,
            data: { prebuild: true },
            canActivate: [() => false],
          },
          {
            path: 'moved',
            component: Page,
            data: { prebuild: true },
            canActivate: [() => inject(Router).createUrlTree(['/pages'])],
          },
          { path: 'off', component: Page, data: { prebuild: false } },
          { ...MATCHED, data: { prebuild: true } },
          { path: 'aside', component: Page, outlet: 'side' },
          {
            path: 'note',
            component: Page,
            outlet: 'side',
            data: { prebuild: true },
          },
          { path: '**', component: Page, data: { prebuild: true } },
        ],
      },
    ];

    const setupAhead = async (
      url = '/pages',
      providers: Provider[] = [],
      router:
        | (Provider | EnvironmentProviders)[]
        | EnvironmentProviders = provideRouter(
        AHEAD,
        withComponentInputBinding(),
      ),
    ) => {
      const navigations: string[] = [];
      const context = await setup(url, providers, router);
      context.router.events.subscribe((event) => {
        navigations.push(event.constructor.name);
      });
      return { ...context, navigations };
    };

    it('builds the tabs whose routes say so once one is shown, hidden, without navigating', async () => {
      const { router, location, frames, shown, navigations, settle } =
        await setupAhead();
      await settle();
      const home = at('home');
      // The tab, with its stack's first screen, its resolver run.
      expect(home.route.snapshot.data['note']).toBe('note 1');
      expect(home.tab!.active()).toBe(false);
      expect(home.stackPage!.active()).toBe(false);
      expect(frames()).toHaveLength(2);
      expect(shown()).toEqual([frames()[0]]);
      expect(frames()[1]!.style.visibility).toBe('hidden');
      // Not one the routes say no to, or can't be.
      expect(made.map((page) => page.path)).toEqual(['pages', 'home']);
      // The app's router never moved.
      expect(router.url).toBe('/pages');
      expect(location.path()).toBe('/pages');
      expect(navigations).toEqual([]);
    });

    it('shows a tab built ahead as a tab coming back, with nothing to build', async () => {
      const { go, router, shown, frames, alive, settle } = await setupAhead();
      await settle();
      const home = at('home');
      await go('/home');
      expect(at('home')).toBe(home);
      expect(made.filter((page) => page.path === 'home')).toHaveLength(1);
      expect(shown()).toEqual([frames()[1]]);
      expect(home.tab!.active()).toBe(true);
      expect(home.stackPage!.active()).toBe(true);
      // The router went through its guards and resolvers, and the screen
      // follows its route.
      expect(home.route.snapshot.data['note']).toBe('note 2');
      expect(router.url).toBe('/home');
      // Deeper in the tab, and back.
      await go('/home/notes/1');
      expect(alive()).toEqual(['pages', 'home', 'home/notes/1']);
      await go('/pages');
      await go('/home');
      expect(at('home/notes/1')).toBeDefined();
    });

    it('builds a tab tapped while it was being built once, as the router builds it', async () => {
      let release!: () => void;
      gate = new Promise((open) => (release = open));
      const { go, router, settle, shown, frames } = await setupAhead();
      await settle();
      // The outlet waits for the Home screen's resolver: the person taps.
      const tapped = router.navigateByUrl('/home');
      await settle();
      release();
      await tapped;
      await settle();
      await go('/pages');
      await go('/home');
      expect(made.filter((page) => page.path === 'home')).toHaveLength(1);
      expect(frames()).toHaveLength(2);
      expect(shown()).toEqual([frames()[1]]);
    });

    it('builds the tabs `prebuild` names, its own word losing to a route’s', async () => {
      const { outlet, fixture, settle, frames } = await setupAhead();
      setInput(outlet(), 'keep', ['pages', 'home', 'bound', 'lazy']);
      setInput(outlet(), 'prebuild', [
        'bound',
        'off',
        'lazy',
        'kept',
        'profile',
        'nowhere',
      ]);
      fixture.detectChanges();
      await settle();
      await settle();
      // Home, which its route names, built as the app started, then Bound,
      // its inputs bound, Lazy, its component loaded, and Kept, which its
      // route keeps.
      expect(frames().map((frame) => frame.textContent)).toEqual([
        'page',
        'page',
        'r1',
        'page',
        'page',
      ]);
      expect(made.map((page) => page.path)).toEqual([
        'pages',
        'home',
        'lazy',
        'kept',
      ]);
    });

    it("builds a tab's stacks, those with nothing to show waiting for the router", async () => {
      const { outlet, fixture, go, settle, alive } = await setupAhead();
      setInput(outlet(), 'prebuild', ['two']);
      fixture.detectChanges();
      await settle();
      await settle();
      const two = at('two');
      expect(two.stackPage!.active()).toBe(false);
      await go('/two/(side:aux)');
      expect(at('two')).toBe(two);
      expect(alive()).toEqual(['pages', 'home', 'two', 'two/aux']);
    });

    it('builds the tabs of a named outlet, at its URL', async () => {
      const { go, router, settle } = await setupAhead('/pages(side:aside)');
      await settle();
      const note = at('note');
      expect(note.tab!.active()).toBe(false);
      expect(router.url).toBe('/pages(side:aside)');
      await go('/pages(side:note)');
      expect(at('note')).toBe(note);
      expect(note.tab!.active()).toBe(true);
    });

    it('builds the tabs of an outlet in a route without a component', async () => {
      const { settle } = await setupAhead('/group/tabs/a');
      await settle();
      expect(at('group/tabs/b').tab!.active()).toBe(false);
    });

    it("leaves a tab's outlet that comes later to the router", async () => {
      const { outlet, fixture, go, settle } = await setupAhead();
      setInput(outlet(), 'prebuild', ['waiting']);
      fixture.detectChanges();
      await settle();
      await settle();
      const later = LaterStackTab.made!;
      expect(made.map((page) => page.path)).toEqual(['pages', 'home']);
      await go('/waiting');
      later.ready.set(true);
      await settle();
      expect(at('waiting').stackPage!.active()).toBe(true);
    });

    it('builds the tabs of routes loaded with loadChildren', async () => {
      const { settle } = await setupAhead('/later/a');
      await settle();
      expect(at('later/b').tab!.active()).toBe(false);
    });

    // Issue #426.
    it('builds a tab whose route only loads its children, as `prebuild` names it', async () => {
      const { outlet, fixture, go, settle, router, alive } = await setupAhead();
      setInput(outlet(), 'prebuild', ['loaded', 'grouped']);
      fixture.detectChanges();
      await settle();
      await settle();
      const loaded = at('loaded');
      expect(loaded.tab!.active()).toBe(false);
      expect(loaded.stackPage!.active()).toBe(false);
      expect(at('grouped').tab!.active()).toBe(false);
      expect(router.url).toBe('/pages');
      // Shown as a tab coming back, its stack and all.
      await go('/loaded');
      expect(at('loaded')).toBe(loaded);
      expect(loaded.tab!.active()).toBe(true);
      expect(loaded.stackPage!.active()).toBe(true);
      await go('/loaded/notes/1');
      expect(alive()).toEqual([
        'pages',
        'home',
        'loaded',
        'grouped',
        'loaded/notes/1',
      ]);
    });

    it('builds a tab whose route only loads its children, as its data says', async () => {
      const routes: Routes = [
        {
          path: '',
          component: Shell,
          children: [
            { path: 'pages', component: Page },
            {
              path: 'later',
              data: { prebuild: true },
              loadChildren: async () => stackRoutes(),
            },
          ],
        },
      ];
      const { settle } = await setupAhead('/pages', [], provideRouter(routes));
      await settle();
      expect(at('later').tab!.active()).toBe(false);
    });

    it("builds the tabs beside one on '' in a group without a component", async () => {
      const routes: Routes = [
        {
          path: '',
          component: Shell,
          children: [
            {
              path: '',
              canActivate: [() => true],
              children: [
                { path: '', component: Page },
                { path: 'b', component: Page, data: { prebuild: true } },
              ],
            },
          ],
        },
      ];
      const { settle } = await setupAhead('/', [], provideRouter(routes));
      await settle();
      expect(at('b').tab!.active()).toBe(false);
    });

    it("warns in development of the tabs it's asked for and can't build ahead", async () => {
      const { outlet, fixture, settle } = await setupAhead();
      setInput(outlet(), 'prebuild', [
        'nowhere',
        'nothing',
        'redirected',
        'profile',
      ]);
      fixture.detectChanges();
      await settle();
      await settle();
      const warned = (why: string) => `<lynx-tab-outlet>: ${why}`;
      const noUrl =
        "isn't built ahead: it has no URL of its own (its path is empty or has a parameter).";
      const expected = [
        warned(
          'prebuild names "nowhere", but no route beside the tab shown has that path, so no tab is built ahead for it.',
        ),
        warned(
          'the tab at "nothing" isn\'t built ahead: its route has no component, children or loadChildren.',
        ),
        warned(
          "the tab at \"redirected\" isn't built ahead: its route has no component, and the route its URL leads to isn't a child of it on '' with one.",
        ),
        warned(
          "the tab at \"profile\" isn't built ahead: the outlet doesn't keep it (see keep, and the route's data.keepAlive).",
        ),
        warned(`the tab at "item/:id" ${noUrl}`),
        warned(`the tab with a matcher ${noUrl}`),
        warned(`the tab at "**" ${noUrl}`),
      ];
      const warnings = warn.mock.calls.map(([message]) => message as string);
      // Each once, however often the outlet looks.
      expect(warnings).toHaveLength(expected.length);
      expect(warnings).toEqual(expect.arrayContaining(expected));
      expect(made.map((page) => page.path)).toEqual(['pages', 'home']);
    });

    it('warns of nothing in production', async () => {
      vi.stubGlobal('ngDevMode', false);
      const { outlet, fixture, settle } = await setupAhead();
      setInput(outlet(), 'prebuild', ['nowhere']);
      fixture.detectChanges();
      await settle();
      expect(warn).not.toHaveBeenCalled();
    });

    it("doesn't build a tab the route its URL shows says not to keep", async () => {
      const routes: Routes = [
        {
          path: '',
          component: Shell,
          children: [
            { path: 'pages', component: Page },
            {
              path: 'later',
              data: { prebuild: true },
              loadChildren: async () => [
                { path: '', component: Page, data: { keepAlive: false } },
              ],
            },
          ],
        },
      ];
      const { settle } = await setupAhead('/pages', [], provideRouter(routes));
      await settle();
      expect(made.map((page) => page.path)).toEqual(['pages']);
      expect(warn).toHaveBeenCalledWith(
        "<lynx-tab-outlet>: the tab at \"later\" isn't built ahead: the outlet doesn't keep it (see keep, and the route's data.keepAlive).",
      );
    });

    it('waits for a navigation under way to end before it builds a tab', async () => {
      let release!: () => void;
      gate = new Promise((open) => (release = open));
      let pass!: (go: boolean) => void;
      slow = new Promise((open) => (pass = open));
      const { router, settle } = await setupAhead();
      await settle();
      const going = router.navigateByUrl('/slow');
      release();
      await settle();
      // Home's routes are worked out, and wait for the navigation.
      expect(made.map((page) => page.path)).toEqual(['pages']);
      pass(true);
      await going;
      await settle();
      expect(made.map((page) => page.path)).toEqual(['pages', 'slow', 'home']);
      expect(router.url).toBe('/slow');
    });

    it('builds nothing once the app leaves the outlet', async () => {
      let release!: () => void;
      gate = new Promise((open) => (release = open));
      const { go, settle } = await setupAhead();
      await settle();
      await go('/login');
      release();
      await settle();
      expect(made.map((page) => page.path)).toEqual(['pages', 'login']);
    });

    it('builds nothing once the outlet is destroyed', async () => {
      let release!: () => void;
      gate = new Promise((open) => (release = open));
      const { fixture, settle } = await setupAhead();
      await settle();
      fixture.destroy();
      release();
      await vi.advanceTimersByTimeAsync(1000);
      expect(made.map((page) => page.path)).toEqual(['pages']);
    });

    it("leaves a tab that fails as it's built ahead to the app's error handler, with error boundaries", async () => {
      const handleError = vi.fn();
      const onError = vi.fn();
      const { outlet, fixture, settle, frames } = await setupAhead(
        '/pages',
        [{ provide: ErrorHandler, useValue: { handleError } }],
        provideRouter(
          AHEAD,
          withComponentInputBinding(),
          withErrorBoundaries({ onError }),
        ),
      );
      setInput(outlet(), 'prebuild', ['broken']);
      fixture.detectChanges();
      await settle();
      await settle();
      // Not the boundary's: the app didn't go to the tab.
      expect(onError).not.toHaveBeenCalled();
      expect(handleError).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'boom' }),
      );
      expect(frames()).toHaveLength(2);
    });

    it('catches what a tab built ahead throws once it is built', async () => {
      const onError = vi.fn();
      const { outlet, fixture, settle, frames, go } = await setupAhead(
        '/pages',
        [],
        provideRouter(
          AHEAD,
          withComponentInputBinding(),
          withErrorBoundaries({ defaultErrorComponent: ErrorTab, onError }),
        ),
      );
      setInput(outlet(), 'prebuild', ['flaky']);
      fixture.detectChanges();
      await settle();
      await settle();
      const built = frames().at(-1)!;
      expect(built.textContent).toBe('flaky');
      flakiness.set('checked');
      await settle();
      await settle();
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'checked' }),
        expect.objectContaining({ declarationType: Flaky }),
      );
      expect(built.textContent).toBe('error : checked');
      flakiness.set('fine');
      await go('/flaky');
      // Built again as the app goes to it.
      expect(frames()).not.toContain(built);
      expect(frames().at(-1)!.textContent).toBe('flaky');
    });

    it("hands the app's error handler a tab that fails as it's built, and leaves it out", async () => {
      const handleError = vi.fn();
      const { outlet, fixture, settle, frames } = await setupAhead('/pages', [
        { provide: ErrorHandler, useValue: { handleError } },
      ]);
      setInput(outlet(), 'prebuild', ['broken']);
      fixture.detectChanges();
      await settle();
      await settle();
      expect(handleError).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'boom' }),
      );
      expect(frames()).toHaveLength(2);
    });

    it('builds the tabs of an outlet at the root, without input binding', async () => {
      TestBed.configureTestingModule({
        providers: [
          provideZonelessChangeDetection(),
          provideRouter([
            { path: 'pages', component: Page },
            {
              path: 'bound',
              component: InputPage,
              resolve: { id: () => 'r2' },
              data: { prebuild: true },
            },
          ]),
        ],
      });
      const fixture = TestBed.createComponent(Shell);
      fixture.detectChanges();
      const router = TestBed.inject(Router);
      router.initialNavigation();
      await router.navigateByUrl('/pages');
      for (let turn = 0; turn < 3; turn++) {
        await vi.advanceTimersByTimeAsync(1000);
        fixture.detectChanges();
      }
      const frames = Array.from(
        (fixture.nativeElement as HTMLElement).querySelector('lynx-tab-outlet')!
          .children,
      );
      // Bound, without its input: the app binds none.
      expect(frames.map((frame) => frame.textContent)).toEqual(['page', '']);
    });

    it('leaves a tab out when its routes fail with a router that rejects', async () => {
      gate = Promise.reject(new Error('offline'));
      gate.catch(() => {});
      const { settle, frames } = await setupAhead(
        '/pages',
        [],
        [
          provideAngularRouter(AHEAD),
          { provide: LocationStrategy, useClass: MockLocationStrategy },
        ],
      );
      await settle();
      expect(frames()).toHaveLength(1);
    });

    it('lets the tabs built ahead go with the outlet', async () => {
      const { go, settle } = await setupAhead();
      await settle();
      const home = at('home');
      await go('/login');
      expect(home.destroyed).toBe(true);
      // Back in the tabs, they're built again.
      await go('/pages');
      await settle();
      expect(at('home')).not.toBe(home);
    });

    it("leaves a tab out when its route doesn't come out of the navigation", async () => {
      gate = Promise.reject(new Error('offline'));
      gate.catch(() => {});
      const { settle, frames, router } = await setupAhead();
      await settle();
      expect(frames()).toHaveLength(1);
      expect(router.url).toBe('/pages');
    });
  });
});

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
