import {
  type ComponentRef,
  type EnvironmentInjector,
  type ErrorDetails,
  type InjectOptions,
  type OnDestroy,
  type ProviderToken,
  type Type,
  ApplicationRef,
  ChangeDetectorRef,
  Component,
  ElementRef,
  ErrorHandler,
  Injector,
  Renderer2,
  ViewContainerRef,
  afterNextRender,
  effect,
  inject,
  input,
  isDevMode,
  untracked,
} from '@angular/core';
import {
  type ActivatedRouteSnapshot,
  type CanActivateFn,
  type Data,
  type Route,
  type RouterStateSnapshot,
  type UrlTree,
  ActivatedRoute,
  ChildrenOutletContexts,
  NavigationEnd,
  PRIMARY_OUTLET,
  ROUTER_OUTLET_DATA,
  RedirectCommand,
  Router,
  RouterOutlet,
} from '@angular/router';
import { type LiveRoute, liveRoute } from '../stack/live-route';
import type { StackNavigationInfo } from '../stack/stack-change';
import { LynxStackPage } from '../stack/stack-page';
import {
  type InputBinder,
  type OnError,
  ScreenContexts,
  afterRouterPass,
  binderOf,
  boundaryOf,
  catchOnScreen,
  createCaught,
  leaveRoutes,
  onHiddenPage,
  urlOf,
  warnOfMissingBoundary,
} from '../routed-outlet';
import {
  noteScreenLeft,
  noteScreenShown,
} from '../../accessibility/left-screens';
import { type RoutedAhead, routeAhead } from './route-ahead';
import { LynxTabPage, setTabActive } from './tab-page';
import { putInFrame } from '../routed-page';

/** A tab: its routed component, and the frame it's shown or hidden in. */
type Tab = {
  /**
   * The route the tab is for, which gives the tab its URL (see tabOf): each
   * route of the outlet is one tab.
   */
  readonly config: Route;
  /**
   * The routed component, or the route's error component in its place (see
   * `failed`).
   */
  ref: ComponentRef<unknown>;
  /**
   * Whether `ref` is the route's error component (`withErrorBoundaries()`),
   * which the router's error boundary put in place of the routed component
   * that threw (see LynxTabOutlet's #failOver).
   */
  failed: boolean;
  /** What the component injects as its ActivatedRoute (see live-route.ts). */
  readonly live: LiveRoute;
  /** The route the router activated it with last. */
  route: ActivatedRoute;
  /**
   * The injector the tab's component was created with, which an error
   * component in its place is created with too.
   */
  readonly environmentInjector: EnvironmentInjector;
  /** The view that holds the component's host, which hides the tab. */
  readonly frame: unknown;
  /**
   * The contexts the tab's own router outlets register in, which keep them
   * while the tab is hidden: the router forgets them when it leaves the
   * tab's route, and the outlets, which live on with the tab, never register
   * again (see ScreenContexts).
   */
  readonly contexts: ScreenContexts;
  /** What the tab's components inject to know about it. */
  readonly tabPage: LynxTabPage;
  /** The router's URL the last time the tab was shown (see #resume). */
  url: string;
  /**
   * Whether change detection has drawn the tab since it was built. A tab
   * the router builds isn't, until the app's next check: it shows then (see
   * #activate).
   */
  drawn: boolean;
};

/**
 * The injector a tab's component gets, as RouterOutlet's OutletInjector (not
 * exported) is: it gives the tab its route, its outlets' contexts and the
 * outlet's data, and leaves the rest to the outlet's own injector.
 */
class TabInjector {
  constructor(
    readonly route: ActivatedRoute,
    readonly childContexts: ScreenContexts,
    readonly parent: Injector,
    readonly outletData: unknown,
    readonly tabPage: LynxTabPage,
  ) {}

  get<T>(
    token: ProviderToken<T>,
    notFoundValue?: unknown,
    options?: InjectOptions,
  ): T {
    const key: unknown = token;
    if (key === ActivatedRoute) return this.route as T;
    if (key === ChildrenOutletContexts) return this.childContexts as T;
    if (key === ROUTER_OUTLET_DATA) return this.outletData as T;
    if (key === LynxTabPage) return this.tabPage as T;
    return this.parent.get(token, notFoundValue as T, options);
  }
}

/**
 * Works out where a navigation into a hidden tab goes (see #resume).
 * Assigned by the class's first constructor, inside the class where its
 * private fields can be reached.
 *
 * Not in a static block, which would make defining the class a side effect
 * and keep it in bundles that don't use it (see snapshotOf in
 * lynx-location-strategy.ts). It takes an outlet, so a constructor has always
 * run before it's called.
 */
let resumeOf: (
  outlet: LynxTabOutlet,
  route: ActivatedRouteSnapshot,
  state: RouterStateSnapshot,
) => true | RedirectCommand;

/**
 * A tab being built ahead (see `prebuild`) while its first check runs, and
 * the error that check threw, if it did (see LynxTabOutlet's #caught).
 */
type BuildingAhead = { readonly tab: Tab; failed: boolean; error?: unknown };

/** Whether an outlet's constructor has assigned resumeOf. */
let accessorsSet = false;

/**
 * The outlet a route goes in, from the outlets the app has now: out from the
 * root through the outlets of its ancestors that have a component (a route
 * without one shares its parent's outlets).
 */
const outletOf = (
  root: ChildrenOutletContexts,
  route: ActivatedRouteSnapshot,
): unknown => {
  let contexts = root;
  for (const ancestor of route.pathFromRoot.slice(1, -1)) {
    if (!ancestor.component) continue;
    const children = contexts.getContext(ancestor.outlet)?.children;
    // An ancestor the app isn't showing: it has no tabs yet.
    if (!children) return null;
    contexts = children;
  }
  return contexts.getContext(route.outlet)?.outlet ?? null;
};

/** A route in the router's tree, or in a snapshot of it. */
type RouteNode<T> = {
  readonly routeConfig: Route | null;
  readonly parent: T | null;
  readonly outlet: string;
};

/**
 * Whether a route has a component of its own, which the router shows in an
 * outlet: one without shares its parent's outlets.
 */
const hasComponent = (config: Route | null): boolean =>
  config?.component !== undefined || config?.loadComponent !== undefined;

/**
 * The route of the tab a route the outlet shows is for: the route itself, or,
 * for one on `''`, the route above it without a component that gives it its
 * URL, through routes on `''` without one. That's the tab of a route that
 * only loads its children, whose first route has the tab's component:
 *
 * ```ts
 * { path: 'pages', loadChildren: () => import('./pages/routes') },
 * // pages/routes.ts
 * export default [{ path: '', component: PagesStack, children: [...] }];
 * ```
 *
 * The tab there is `pages`, as its tab bar item and the app's `keep` and
 * `prebuild` name it, rather than the `''` route the router shows. A route on
 * `''` under routes on `''` without a component, as a guard groups the tabs
 * with, is its own tab: the routes above it are the other tabs' too.
 */
const tabOf = <T extends RouteNode<T>>(route: T): T => {
  let at = route;
  while (at.routeConfig?.path === '') {
    const parent = at.parent;
    // Not the route whose component has the outlet, nor the root, nor a
    // route of another outlet.
    if (
      !parent?.routeConfig ||
      hasComponent(parent.routeConfig) ||
      parent.outlet !== at.outlet
    ) {
      break;
    }
    if (parent.routeConfig.path !== '') return parent;
    at = parent;
  }
  return route;
};

/**
 * The guard a tab's route gets from its outlet, which takes a tab bar back to
 * where the tab was left (see #resume). It's the same function for every
 * tab, so a route has it once.
 */
const resumeTab: CanActivateFn = (route, state) => {
  const outlet = outletOf(inject(ChildrenOutletContexts), route);
  return outlet instanceof LynxTabOutlet
    ? resumeOf(outlet, route, state)
    : true;
};

/**
 * A router outlet for an app's tabs, which keeps each tab once it has been
 * shown, as a tab bar does on iOS (`UITabBarController`) and Android (the
 * navigation bar's saved back stacks): switching back to a tab finds it as it
 * was left, its screens, scroll positions and native views (a `<canvas>`'s
 * WebGL context, a `<webview>`'s page) and all, without building anything.
 *
 * Use it in place of `<router-outlet>` beside a tab bar or a dock; it's one,
 * with the same inputs and outputs, and each route under it is a tab:
 *
 * ```html
 * <lynx-tab-outlet />
 * <ui-dock>
 *   <ui-dock-item route="/home" icon="home" label="Home" />
 *   <ui-dock-item route="/pages" icon="file" label="Pages" />
 * </ui-dock>
 * ```
 *
 * A route that only lazy-loads its children is a tab too, under its own
 * path, when the routes it loads start with the tab's component on `''`:
 *
 * ```ts
 * { path: 'pages', loadChildren: () => import('./pages/routes') },
 * // pages/routes.ts
 * export default [{ path: '', component: PagesStack, children: [...] }];
 * ```
 *
 * `keep`, `prebuild` and the data that says to keep or build the tab ahead
 * go by that route (`pages`), as its tab bar item does.
 *
 * The first navigation into a tab builds it. Navigating to another tab hides
 * it (out of view, of screen readers and of taps) and keeps it, with the
 * `<lynx-stack-outlet>` in it and the screens on that. A hidden tab's
 * components keep running: `LynxTabPage`'s `active` says when the tab is
 * shown, for work that should stop while it isn't.
 *
 * A navigation to a hidden tab's own URL, as its tab bar item makes, goes to
 * where the tab was left: `/home` from the Pages tab shows Home at
 * `/home/notes/3` if that's where it was, as a tab bar shows a tab's stack as
 * it was. From the tab itself, it goes to `/home`, popping the stack to its
 * first screen as tapping the selected tab does. A navigation through the
 * history (Back) goes where the history says, and one whose `info` says
 * `{ stack: 'root' }` goes to the URL it names, starting the tab's stack
 * there.
 *
 * Every tab shown is kept, as a tab bar keeps them. To let one go when it's
 * hidden, say so in its route's data, `data: { keepAlive: false }`, or list
 * the paths of the tabs to keep in `keep`. Leaving the outlet's route, as
 * signing out does, destroys every tab in it.
 *
 * The first tap on a tab waits for it to be built. To have it as quick as a
 * return, list the tabs to build before they're first shown in `prebuild`,
 * or say so in a route's data, `data: { prebuild: true }`:
 *
 * ```html
 * <lynx-tab-outlet [prebuild]="['pages', 'schedule']" />
 * ```
 *
 * Once the first tab is drawn, the outlet builds them one at a time, each
 * between frames, hidden, as a tab another one replaced is: its component,
 * and the screens its URL leads to (a `<lynx-stack-outlet>`'s first screen),
 * with their guards and resolvers run, and `LynxTabPage`'s `active` false.
 * The router's URL, its history and the tab bar's selection stay as they
 * are. Tapping the tab then shows it as a return does.
 *
 * A plain `<router-outlet>` in a tab builds its screen again when the tab
 * comes back, as it does everywhere: the router leaves it as the tab hides.
 * Use `<lynx-stack-outlet>` (or another `<lynx-tab-outlet>`) for the screens
 * of a tab that should be kept with it.
 */
@Component({
  selector: 'lynx-tab-outlet',
  exportAs: 'outlet',
  template: '',
  host: {
    // The tabs fill the outlet, one over another, and a hidden one waits
    // outside it, clipped away.
    style: 'position: relative; overflow: hidden; flex: 1 1 0%;',
  },
})
export class LynxTabOutlet extends RouterOutlet implements OnDestroy {
  /**
   * The paths of the routes whose tabs are kept while hidden (`['home',
   * 'pages']`), for an app that can't afford to keep every tab: for a tab
   * whose route only loads its children, that route's path. Without it,
   * every tab is kept. A route's `data: { keepAlive: true | false }` says
   * for its own tab whatever the list says.
   */
  readonly keep = input<readonly string[] | undefined>(undefined);

  /**
   * The paths of the routes whose tabs are built before they're first shown
   * (`['pages', 'schedule']`), so the first tap on each is as quick as a
   * return to it. A route's `data: { prebuild: true | false }` says for its
   * own tab whatever the list says.
   *
   * It builds the tabs of the routes beside the shown tab's that have a path
   * of their own without a parameter, and a component (`component` or
   * `loadComponent`) or children (`children` or `loadChildren`) that start
   * with the tab's component on `''`. Not `item/:id`, which has no URL of its
   * own, nor a tab the outlet doesn't keep (see `keep`). In development, the
   * outlet warns of a tab it's asked for and can't build.
   *
   * The building starts once the first tab is drawn, and builds one tab at a
   * time, each in a task of its own after the screen is drawn, so that a tap
   * goes first. A tab tapped while it's being built is built once: the
   * router builds it, and the outlet lets go of the one it was building.
   *
   * The routes above the tab's run their guards and resolvers again, as a
   * navigation from another part of the app would.
   */
  readonly prebuild = input<readonly string[] | undefined>(undefined);

  /**
   * Whether the tab shown shows its route's error component
   * (`withErrorBoundaries()`) in place of the routed component, which threw,
   * as RouterOutlet's says of its own component. The router reads it: it
   * builds the route's component again rather than keep the error component,
   * and the input binder leaves the error component's `error` input to the
   * boundary.
   */
  isErrorComponentActive = false;

  readonly #renderer = inject(Renderer2);
  readonly #host = inject(ElementRef).nativeElement as unknown;
  readonly #tabs = inject(ViewContainerRef);
  readonly #contexts = inject(ChildrenOutletContexts);
  readonly #changes = inject(ChangeDetectorRef);
  readonly #router = inject(Router);
  readonly #root = inject(ApplicationRef).injector;
  readonly #injector = inject(Injector);
  readonly #errors = inject(ErrorHandler);
  /** The stack page the outlet is on, if it's in a `<lynx-stack-outlet>`. */
  readonly #outerPage = inject(LynxStackPage, { optional: true });
  /** The tab the outlet is in, if it's in another `<lynx-tab-outlet>`. */
  readonly #outerTab = inject(LynxTabPage, { optional: true });

  /** The tabs kept, each under its route. */
  readonly #kept = new Map<Route, Tab>();
  /** The tab the router has active, or null between routes. */
  #active: Tab | null = null;
  /**
   * A kept tab the router has left, on screen until the tab it leaves for
   * is in place (see deactivate).
   */
  #leaving: Tab | null = null;
  /**
   * Each detached component's tab, for a component the reuse strategy hands
   * back. It dies with the outlet.
   */
  readonly #detached = new WeakMap<
    ComponentRef<unknown>,
    Pick<Tab, 'live' | 'tabPage' | 'contexts'>
  >();
  /**
   * Set while the router has left the outlet on a page or tab that's hidden
   * (see onHiddenPage), which keeps the tabs for when it comes back.
   */
  #parked = false;
  #destroyed = false;
  /**
   * The routes of the tabs the outlet has tried to build ahead (see
   * `prebuild`), each once while it shows tabs: one whose guards say no
   * isn't tried again.
   */
  readonly #triedAhead = new Set<Route>();
  /** Whether a tab is being built ahead, or waiting its turn. */
  #buildingAhead = false;
  /** The warnings given of tabs it can't build ahead, each given once. */
  readonly #warned = new Set<string>();
  /** The tab being built ahead, while its first check runs. */
  #checkingAhead: BuildingAhead | null = null;

  /**
   * Keeps the URL of the tab shown, for where to go back to (see #resume),
   * lets go of parked tabs the router doesn't come back to, and builds the
   * tabs to build ahead once one is shown.
   */
  readonly #navigations = this.#router.events.subscribe((event) => {
    if (!(event instanceof NavigationEnd)) return;
    if (this.#active) {
      this.#active.url = this.#router.url;
      this.#scheduleAhead();
    }
    if (
      this.#parked &&
      !this.#active &&
      !onHiddenPage(this.#outerPage, this.#outerTab)
    ) {
      this.#parked = false;
      this.#clear();
    }
  });

  constructor() {
    super();
    if (!accessorsSet) {
      accessorsSet = true;
      resumeOf = (outlet, route, state) => outlet.#resume(route, state);
    }
    this.#ownView(this.#host);
    // Tabs the app stops keeping go once they're hidden.
    effect(() => {
      this.keep();
      untracked(() => {
        for (const tab of this.#kept.values()) {
          if (tab !== this.#active && !this.#keeps(tab)) this.#remove(tab);
        }
      });
    });
    // Tabs the app adds to `prebuild` are built once a tab is shown.
    effect(() => {
      this.prebuild();
      untracked(() => {
        if (this.#active) this.#scheduleAhead();
      });
    });
  }

  override ngOnDestroy(): void {
    this.#destroyed = true;
    // Its tabs go with it, and nothing's shown: a tab being built ahead
    // finds none, and isn't.
    this.#active = null;
    this.#navigations.unsubscribe();
    super.ngOnDestroy();
  }

  override get isActivated(): boolean {
    return this.#active !== null;
  }

  override get component(): object {
    return this.#activeTab().ref.instance as object;
  }

  override get activatedRoute(): ActivatedRoute {
    return this.#activeTab().route;
  }

  override get activatedRouteData(): Data {
    return this.#active?.route.snapshot.data ?? {};
  }

  get activatedComponentRef(): ComponentRef<unknown> | null {
    return this.#active?.ref ?? null;
  }

  override activateWith(
    route: ActivatedRoute,
    environmentInjector: EnvironmentInjector,
  ): void {
    if (this.#active) {
      throw new Error('Cannot activate an already activated outlet');
    }
    const component = route.snapshot.component;
    if (!component) throw new Error('The route has no component to show');
    warnOfMissingBoundary(this, route);
    this.#parked = false;
    const kept = this.#kept.get(tabOf(route).routeConfig!);
    // A tab showing its route's error component (it threw while hidden) is
    // built again, as RouterOutlet builds a route's component each time the
    // router activates the route, and never keeps an error component.
    if (kept?.failed) {
      this.#remove(kept);
    } else if (kept) {
      // Back to a tab it kept: it shows as it was, and its outlets register
      // again, for the router to come back to them.
      kept.route = route;
      kept.live.follow(route);
      kept.contexts.show();
      this.#activate(kept);
      return;
    }
    const tabPage = new LynxTabPage();
    const live = liveRoute(route);
    const contexts = this.#screenContexts();
    const injector = this.#tabInjector(live, contexts, tabPage);
    const built = this.#build(
      route,
      environmentInjector,
      injector,
      contexts,
      component,
    );
    // The router's error boundary only redirected (a RedirectCommand the
    // component threw): no tab, for where it goes.
    if (!built) return;
    const tab = this.#addTab(
      built.ref,
      route,
      live,
      tabPage,
      contexts,
      environmentInjector,
    );
    tab.failed = built.failed;
    // Its elements are made, but its bindings, `@if` and `@for` are only
    // drawn by the app's next check: a flush before then (the runtime's
    // settle flush, a microtask after the elements are made) drew the tab
    // empty over the page's background, and the screen flashed white
    // between the tab left and this one. Hidden until it's drawn, it
    // replaces the tab left in one frame (see #activate).
    tab.drawn = false;
    this.#hide(tab);
    this.#activate(tab);
  }

  override deactivate(): void {
    const tab = this.#active;
    if (!tab) return;
    this.#binder?.unsubscribeFromRouteData(this);
    // The router forgets the contexts of the tab's outlets as it leaves the
    // tab's route (it calls this right after). Keep them for when the tab
    // comes back.
    tab.contexts.hide();
    this.#active = null;
    this.isErrorComponentActive = false;
    setTabActive(tab.tabPage, false);
    noteScreenLeft(tab.frame as object);
    // Not a tab showing its route's error component, which the router
    // builds again as it comes back, as RouterOutlet does (route reuse
    // doesn't keep an error component either).
    if (this.#keeps(tab) && !tab.failed) {
      // It stays on screen while the router builds the next tab, in this
      // same pass, and hides once that tab is in place (see #putAway).
      // Hidden first, the screen showed neither tab, with nothing but the
      // background, whenever the UI thread drew the page while a slow tab
      // was being built: on iOS a Core Animation transition ending, such as
      // the dock's capsule sliding to the tab tapped, did.
      // A tab left before it was drawn was never on screen, and the tab
      // before it still is: that one stays until a tab replaces it.
      this.#leaving ??= tab;
    } else {
      this.#remove(tab);
    }
    // As RouterOutlet does, only for the component it said was activated:
    // not for the route's error component in its place.
    if (!tab.failed) this.deactivateEvents.emit(tab.ref.instance);
    // The router activates the next tab straight after, in the same pass.
    // If it doesn't, it left the outlet's route, and the tabs go, unless the
    // page or tab the outlet is on went out of view: then they stay for when
    // it comes back.
    afterRouterPass(this.#router, () => {
      // The tab the router went to hides the tab left as it shows (see
      // #activate), which may be after this, once it's drawn.
      if (!this.#active) this.#putAway();
      if (this.#active || this.#destroyed) return;
      if (onHiddenPage(this.#outerPage, this.#outerTab)) {
        this.#parked = true;
      } else {
        this.#clear();
      }
    });
  }

  override detach(): ComponentRef<unknown> {
    const tab = this.#activeTab();
    this.#binder?.unsubscribeFromRouteData(this);
    // The reuse strategy has the component now, and gives it back through
    // attach(). Its native views go, as a detached view's do (see
    // LynxRouteReuseStrategy).
    this.#tabs.detach(this.#tabs.indexOf(tab.ref.hostView));
    this.#kept.delete(tab.config);
    this.#renderer.removeChild(this.#host, tab.frame);
    // Only what the component holds already: the tab holds the component,
    // and an entry whose value leads back to its key never goes on Lynx's
    // main thread (see linksOf in stack-page.ts).
    // The router takes the contexts of the tab's outlets as it stores the
    // component, and gives them back before attach(): they stay with the
    // router meanwhile, as RouterOutlet's do.
    this.#detached.set(tab.ref, {
      live: tab.live,
      tabPage: tab.tabPage,
      contexts: tab.contexts,
    });
    this.#active = null;
    this.isErrorComponentActive = false;
    setTabActive(tab.tabPage, false);
    this.detachEvents.emit(tab.ref.instance);
    return tab.ref;
  }

  override attach(ref: ComponentRef<unknown>, route: ActivatedRoute): void {
    this.#tabs.insert(ref.hostView);
    const detached = this.#detached.get(ref);
    const live = detached?.live ?? liveRoute(route);
    live.follow(route);
    const tab = this.#addTab(
      ref,
      route,
      live,
      detached?.tabPage ?? new LynxTabPage(),
      detached?.contexts ?? this.#screenContexts(),
      // The injector the router would activate the route with, which an
      // error component in the component's place is created with.
      this.#contexts.getOrCreateContext(this.name).injector,
    );
    this.#activate(tab);
    this.attachEvents.emit(ref.instance);
  }

  /**
   * Where a navigation to `route`, one of this outlet's tabs, goes: to where
   * the tab was left, if it's hidden and the navigation goes to the tab's
   * own URL and nothing more (`/home` for the tab at `home`, without a query
   * or a deeper path), as a tab bar's item does. Anything else goes where it
   * says: a deeper URL in the tab, the tab with other params (`/item/3` for
   * a tab left at `/item/2`), a query, a navigation through the history, one
   * that says `{ stack: 'root' }`, and one from the tab itself, which pops
   * its stack to its first screen as tapping the selected tab does.
   */
  #resume(
    route: ActivatedRouteSnapshot,
    state: RouterStateSnapshot,
  ): true | RedirectCommand {
    const tab = this.#kept.get(tabOf(route).routeConfig!);
    if (!tab || tab === this.#active || tab.url === state.url) return true;
    const own = urlOf(route);
    if (state.url !== own || urlOf(tab.route) !== own) return true;
    const navigation = this.#router.currentNavigation();
    const info = navigation?.extras.info as StackNavigationInfo | undefined;
    if (navigation?.trigger === 'popstate' || info?.stack === 'root') {
      return true;
    }
    return new RedirectCommand(this.#router.parseUrl(tab.url));
  }

  /**
   * Puts a new tab's component in a frame of its own, and keeps the tab.
   */
  #addTab(
    ref: ComponentRef<unknown>,
    route: ActivatedRoute,
    live: LiveRoute,
    tabPage: LynxTabPage,
    contexts: ScreenContexts,
    environmentInjector: EnvironmentInjector,
  ): Tab {
    const frame = this.#renderer.createElement('view') as unknown;
    this.#ownView(frame);
    this.#setStyles(frame, {
      position: 'absolute',
      top: '0px',
      left: '0px',
      right: '0px',
      bottom: '0px',
      display: 'flex',
      'flex-direction': 'column',
    });
    this.#renderer.appendChild(this.#host, frame);
    // The view container puts the component's host beside the outlet; it
    // belongs in its frame.
    putInFrame(this.#renderer, frame, ref.location.nativeElement);
    const tab: Tab = {
      // Every route an outlet shows has one: only the root's doesn't.
      config: tabOf(route).routeConfig!,
      ref,
      failed: false,
      live,
      route,
      environmentInjector,
      frame,
      contexts,
      tabPage,
      url: this.#router.url,
      drawn: true,
    };
    this.#kept.set(tab.config, tab);
    // On the route shown rather than the tab's: the router runs it each time
    // it comes into the tab, which it doesn't for the tab's route when it
    // comes from another tab under it (`pages/detail` to `pages`).
    this.#guard(route.routeConfig!);
    return tab;
  }

  /**
   * Gives a tab's route the guard that takes a tab bar back to where the tab
   * was left (see #resume), once. Angular reads a route's guards as each
   * navigation checks them, and gives no other way to change where a
   * navigation goes before it gets there. The route is the router's own copy
   * of the app's (Angular copies each route it's given), so the app's route
   * objects stay as they are.
   */
  #guard(config: Route): void {
    const guards = config.canActivate ?? [];
    if (!guards.includes(resumeTab)) {
      // A new array: the route's may be shared with other routes.
      config.canActivate = [...guards, resumeTab];
    }
  }

  // --- Building ahead (see `prebuild`) ---------------------------------------

  /**
   * Builds the next tab to build ahead (see #nextAhead), if none is under
   * way: once what's on screen is drawn (after the next render), in a task
   * of its own, so that a tap waiting goes first. Each tab built schedules
   * the next.
   */
  #scheduleAhead(): void {
    const shown = this.#active;
    if (this.#buildingAhead || !shown) return;
    const config = this.#nextAhead(shown);
    if (!config) return;
    this.#buildingAhead = true;
    this.#triedAhead.add(config);
    const url = this.#urlAhead(shown, config);
    afterNextRender(
      () => {
        setTimeout(() => void this.#buildAhead(config, url));
      },
      { injector: this.#injector },
    );
  }

  /**
   * The route of the next tab to build ahead: those `prebuild` names, in its
   * order, then those whose data says to, in the routes' order. Not one the
   * outlet has, or has tried, or whose data says not to, nor one it can't
   * build (see #notAhead), which it warns of.
   */
  #nextAhead(shown: Tab): Route | null {
    const routes = this.#tabRoutes(shown);
    const named = (this.prebuild() ?? []).flatMap((path) => {
      const found = routes.filter((route) => route.path === path);
      if (found.length === 0) {
        this.#warn(
          `prebuild names "${path}", but no route beside the tab shown has that path, so no tab is built ahead for it.`,
        );
      }
      return found;
    });
    const flagged = routes.filter((route) => route.data?.['prebuild'] === true);
    for (const route of [...named, ...flagged]) {
      if (
        route.data?.['prebuild'] === false ||
        this.#kept.has(route) ||
        this.#triedAhead.has(route)
      ) {
        continue;
      }
      const why = this.#notAhead(route);
      if (why === null) return route;
      this.#warnAhead(route, why);
    }
    return null;
  }

  /**
   * Why the outlet can't build a route's tab ahead, or null if it can: it
   * needs a URL of its own, and a component, or children whose first route
   * has one on `''` (see tabOf), which it can only tell once they're loaded,
   * and the outlet must keep it, as its route's data says (`data`, the
   * route's own, or the inherited data of the route its URL shows).
   */
  #notAhead(config: Route, data = config.data): string | null {
    // A path of its own, without a parameter: a URL to build it at.
    if (!/^[^:*]+$/.test(config.path ?? '')) {
      return 'it has no URL of its own (its path is empty or has a parameter)';
    }
    if (!hasComponent(config) && !config.children && !config.loadChildren) {
      return 'its route has no component, children or loadChildren';
    }
    if (!this.#keepsAlive(data, config.path)) {
      return "the outlet doesn't keep it (see keep, and the route's data.keepAlive)";
    }
    return null;
  }

  /**
   * Warns of a tab `prebuild` or a route's data asks for that the outlet
   * can't build ahead.
   */
  #warnAhead(config: Route, why: string): void {
    const tab =
      config.path === undefined ? 'with a matcher' : `at "${config.path}"`;
    this.#warn(`the tab ${tab} isn't built ahead: ${why}.`);
  }

  /**
   * Warns in development, once: nothing else would say why the first tap on
   * a tab the app asked to build ahead waits.
   */
  #warn(message: string): void {
    if (!isDevMode() || this.#warned.has(message)) return;
    this.#warned.add(message);
    console.warn(`<lynx-tab-outlet>: ${message}`);
  }

  /**
   * The routes of this outlet's tabs: the routes beside the shown tab's (see
   * tabOf), which the router has from the app's (its copies, which the tabs
   * are kept under), or loaded for a route's `loadChildren`.
   */
  #tabRoutes(shown: Tab): readonly Route[] {
    const parent = tabOf(shown.route).parent?.routeConfig;
    const routes = parent
      ? // Where the router keeps the routes `loadChildren` loaded, for a
        // route without `children`: one of them has the shown tab.
        (parent.children ??
        (parent as { _loadedRoutes?: Route[] })._loadedRoutes!)
      : this.#router.config;
    return routes.filter(
      (route) => (route.outlet ?? PRIMARY_OUTLET) === this.name,
    );
  }

  /**
   * Builds a tab ahead, at `url`, its own URL (see #urlAhead), then
   * schedules the next.
   */
  async #buildAhead(config: Route, url: UrlTree): Promise<void> {
    try {
      const routed = await routeAhead(this.#router, url, config);
      // A navigation of the app's under way goes first: it may be to this
      // tab, which the router then builds itself, or away from the outlet.
      while (this.#router.currentNavigation()) {
        await new Promise<void>((settled) =>
          afterRouterPass(this.#router, settled),
        );
      }
      if (routed && this.#active && !this.#kept.has(config)) {
        // A route without a component of its own shows one under it, which
        // has to be the tab's, and the route shown can say not to keep it.
        const why =
          tabOf(routed.route).routeConfig === config
            ? this.#notAhead(config, routed.route.snapshot.data)
            : "its route has no component, and the route its URL leads to isn't a child of it on '' with one";
        if (why === null) {
          this.#addAhead(routed, this.#router.serializeUrl(url));
        } else {
          this.#warnAhead(config, why);
        }
      }
    } finally {
      this.#buildingAhead = false;
      this.#scheduleAhead();
    }
  }

  /**
   * The URL of a tab's own route, as its tab bar item has it: the route
   * above the shown tab's (see tabOf), then the tab's path.
   */
  #urlAhead(shown: Tab, config: Route): UrlTree {
    const path = [config.path!];
    return this.#router.createUrlTree(
      this.name === PRIMARY_OUTLET
        ? path
        : [{ outlets: { [this.name]: path } }],
      { relativeTo: tabOf(shown.route).parent },
    );
  }

  /**
   * Builds a tab from the routes worked out for it, hidden: as a tab another
   * one replaced is, so that the router's navigation to it shows it as it
   * shows one coming back.
   */
  #addAhead({ route, children, injector }: RoutedAhead, url: string): void {
    // The router set the component, loading it if it's lazy.
    const component = route.snapshot.component!;
    const tabPage = new LynxTabPage();
    const live = liveRoute(route);
    // Hidden from the start, with the routes for the tab's outlets, which
    // they find as they register.
    const contexts = this.#screenContexts(false);
    contexts.onOutletReAttached(children.onOutletDeactivated());
    // With the router's error boundary, which the tab has once it's built,
    // as a tab the router builds does (see #caught).
    const ref = createCaught(
      boundaryOf(this),
      (onError) =>
        this.#tabs.createComponent(component, {
          index: this.#tabs.length,
          injector: this.#tabInjector(live, contexts, tabPage),
          environmentInjector: injector,
          onError,
        }),
      (made, error, details) => this.#caught(made, error, details),
    );
    const tab = this.#addTab(ref, route, live, tabPage, contexts, injector);
    // Where the tab is: a tab bar's item goes there as it is (see #resume).
    tab.url = url;
    this.#hide(tab);
    const checking: BuildingAhead = { tab, failed: false };
    this.#checkingAhead = checking;
    try {
      this.#bindAhead(tab);
      // Now, rather than in the app's next check with whatever else it has:
      // the tab's components, and its outlets' screens, which they build as
      // they register.
      ref.changeDetectorRef.detectChanges();
    } catch (error) {
      checking.failed = true;
      checking.error = error;
    } finally {
      this.#checkingAhead = null;
    }
    if (checking.failed) {
      // As a tab the router fails to build: it isn't there, and the error
      // goes where the app's errors go.
      this.#remove(tab);
      this.#errors.handleError(checking.error);
      return;
    }
    // The router left the tab's outlets, as it leaves those of a tab another
    // one replaces, and activates them again as it shows the tab.
    leaveRoutes(contexts);
  }

  /**
   * Sets a tab's inputs from its route, as `withComponentInputBinding()`
   * does for the tab shown, before it's built: the binder binds an outlet's
   * active component, so it's handed one that has this tab's, and lets go
   * of it once it has set them (it sets them as it's called).
   */
  #bindAhead(tab: Tab): void {
    const binder = this.#binder;
    if (!binder) return;
    const outlet = {
      isActivated: true,
      activatedComponentRef: tab.ref,
      activatedRoute: tab.route,
    };
    binder.bindActivatedRouteToOutletComponent(outlet, this.#tabs.injector);
    binder.unsubscribeFromRouteData(outlet);
  }

  /**
   * Makes a tab the one the outlet shows and the router's active one, as
   * RouterOutlet does.
   */
  #activate(tab: Tab): void {
    this.#active = tab;
    // Before the input binder binds the tab, which leaves an error
    // component's `error` input alone.
    this.isErrorComponentActive = tab.failed;
    if (tab.drawn) {
      this.#show(tab);
    } else {
      // The check markForCheck asks for draws it.
      afterNextRender(
        () => {
          tab.drawn = true;
          if (this.#active === tab && !this.#destroyed) this.#show(tab);
        },
        { injector: this.#injector },
      );
    }
    setTabActive(tab.tabPage, true);
    noteScreenShown(tab.frame as object);
    this.#changes.markForCheck();
    this.#binder?.bindActivatedRouteToOutletComponent(
      this,
      this.#tabs.injector,
    );
    // As RouterOutlet does, not for the route's error component in the
    // place of a component that threw as it was made.
    if (!tab.failed) this.activateEvents.emit(tab.ref.instance);
  }

  /**
   * Whether a tab is kept while it's hidden: as its route's data says, or
   * else as `keep` does.
   */
  #keeps(tab: Tab): boolean {
    return this.#keepsAlive(tab.route.snapshot.data, tab.config.path);
  }

  /**
   * Whether the tab of a route with this data and path is kept while it's
   * hidden (see #keeps), for a tab or one to build ahead.
   */
  #keepsAlive(data: Data | undefined, path: string | undefined): boolean {
    const said: unknown = data?.['keepAlive'];
    if (typeof said === 'boolean') return said;
    const keep = this.keep();
    return keep === undefined || keep.includes(path ?? '');
  }

  /**
   * Shows the tab the router has active, in place of the tab it left.
   */
  #show(tab: Tab): void {
    this.#reveal(tab);
    this.#putAway();
  }

  /**
   * Hides the tab the router left (see deactivate), now that the next one
   * is in place, or the router's pass ended without one. The router may
   * have come back to it.
   */
  #putAway(): void {
    const tab = this.#leaving;
    this.#leaving = null;
    if (tab && tab !== this.#active) this.#hide(tab);
  }

  /**
   * Hides a tab: invisible, so out of screen readers' reach, and outside the
   * outlet, so a touch can't land on it and native views that draw through
   * a hidden ancestor (iOS's glass) are clipped away. Its layout stays, and
   * with it the scroll positions of its scroll views: `display: none`
   * resizes everything in it to 0×0 on Lynx.
   */
  #hide(tab: Tab): void {
    this.#setStyles(tab.frame, {
      visibility: 'hidden',
      transform: 'translateX(100%)',
    });
  }

  #reveal(tab: Tab): void {
    this.#renderer.removeStyle(tab.frame, 'visibility');
    this.#renderer.removeStyle(tab.frame, 'transform');
  }

  /**
   * Destroys a tab, which the outlet doesn't keep.
   */
  #remove(tab: Tab): void {
    this.#kept.delete(tab.config);
    tab.ref.destroy();
    this.#renderer.removeChild(this.#host, tab.frame);
  }

  /**
   * Destroys every tab: the router left this outlet empty.
   */
  #clear(): void {
    for (const tab of this.#kept.values()) this.#remove(tab);
    // When it shows tabs again, it's another time, and their guards may say
    // otherwise.
    this.#triedAhead.clear();
  }

  #activeTab(): Tab {
    if (!this.#active) throw new Error('Outlet is not activated');
    return this.#active;
  }

  /**
   * The contexts for a new tab's outlets, which stand in for the router's
   * contexts for this outlet's children: shown, or hidden for a tab built
   * ahead.
   */
  #screenContexts(shown = true): ScreenContexts {
    return new ScreenContexts(
      this.#contexts.getOrCreateContext(this.name).children,
      this.#root,
      shown,
    );
  }

  get #binder(): InputBinder | null {
    return binderOf(this);
  }

  /**
   * The injector a tab's components get (see TabInjector).
   */
  #tabInjector(
    live: LiveRoute,
    contexts: ScreenContexts,
    tabPage: LynxTabPage,
  ): Injector {
    return new TabInjector(
      live.route,
      contexts,
      this.#tabs.injector,
      this.routerOutletData,
      tabPage,
    ) as unknown as Injector;
  }

  // --- Error boundaries -------------------------------------------------------

  /**
   * Makes a tab's component. With the router's error boundary
   * (`withErrorBoundaries()`), as RouterOutlet does, the component is made
   * with what hands the errors it throws later to the boundary (see
   * #caught), and one it throws as it's made goes to the boundary now: the
   * tab shows the route's error component instead (`failed`), or there's no
   * tab (null) if the boundary only redirected.
   */
  #build(
    route: ActivatedRoute,
    environmentInjector: EnvironmentInjector,
    injector: Injector,
    contexts: ScreenContexts,
    component: Type<unknown>,
  ): { ref: ComponentRef<unknown>; failed: boolean } | null {
    const boundary = boundaryOf(this);
    const create = (
      type: Type<unknown>,
      onError: OnError | undefined,
    ): ComponentRef<unknown> =>
      this.#tabs.createComponent(type, {
        index: this.#tabs.length,
        injector,
        environmentInjector,
        onError,
      });
    try {
      const ref = createCaught(
        boundary,
        (onError) => create(component, onError),
        (made, error, details) => this.#caught(made, error, details),
      );
      return { ref, failed: false };
    } catch (error) {
      if (!boundary) throw error;
      const shown = catchOnScreen(boundary, error, undefined, {
        route,
        environmentInjector,
        contexts,
        // Nothing was made.
        destroy: () => {},
        create,
      });
      return shown && { ref: shown, failed: true };
    }
  }

  /**
   * A tab's component threw as it was checked: the router's error boundary
   * puts the route's error component in its place (see #failOver). A tab
   * being built ahead keeps it for #addAhead, which doesn't keep the tab, as
   * a tab built ahead isn't one the app went to. A component the outlet
   * doesn't have any more throws it on, to the next boundary out, as an
   * outlet without one does.
   */
  #caught(
    ref: ComponentRef<unknown> | null,
    error: Error,
    details: ErrorDetails,
  ): void {
    const tab = [...this.#kept.values()].find(
      (candidate) => candidate.ref === ref,
    );
    if (!tab) throw error;
    const checking = this.#checkingAhead;
    if (checking?.tab === tab) {
      checking.failed = true;
      checking.error = error;
      return;
    }
    this.#failOver(tab, error, details);
  }

  /**
   * Has the router's error boundary put the route's error component in the
   * place of a tab's component, which threw as it was checked, as it does in
   * RouterOutlet: in the tab's frame. A hidden tab, which is alive and
   * checked too, can throw: it's put right as it is, and the router, which
   * isn't on it, isn't told; it builds the tab again as it comes back to it.
   */
  #failOver(tab: Tab, error: Error, details: ErrorDetails): void {
    const active = tab === this.#active;
    /** Whether the tab's component went, and nothing is in its place yet. */
    let emptied = false;
    try {
      catchOnScreen(boundaryOf(this)!, error, details, {
        route: tab.route,
        environmentInjector: tab.environmentInjector,
        contexts: tab.contexts,
        destroy: () => {
          const failed = tab.ref;
          // The outlet isn't activated until the error component is made, as
          // RouterOutlet's destroyActivatedComponent() leaves it: one that
          // throws as it's made then leaves the outlet empty, not handing out
          // the component it destroyed.
          if (active) {
            this.#binder?.unsubscribeFromRouteData(this);
            this.#active = null;
            this.isErrorComponentActive = false;
          }
          emptied = true;
          failed.destroy();
          if (active) this.deactivateEvents.emit(failed.instance);
        },
        create: (component, onError) => {
          const ref = this.#tabs.createComponent(component, {
            index: this.#tabs.length,
            injector: this.#tabInjector(tab.live, tab.contexts, tab.tabPage),
            environmentInjector: tab.environmentInjector,
            onError,
          });
          putInFrame(this.#renderer, tab.frame, ref.location.nativeElement);
          tab.ref = ref;
          tab.failed = true;
          emptied = false;
          if (active) {
            // Only now it's made, as RouterOutlet's activateComponent().
            this.#active = tab;
            this.isErrorComponentActive = true;
            this.#binder?.bindActivatedRouteToOutletComponent(
              this,
              this.#tabs.injector,
            );
          }
          this.#changes.markForCheck();
          return ref;
        },
      });
    } catch (thrown) {
      // The error component threw as it was made: the tab has nothing to
      // show, and goes, as a tab the router fails to build does. Switching
      // back to it builds it again.
      if (emptied) {
        if (active) setTabActive(tab.tabPage, false);
        this.#remove(tab);
      }
      throw thrown;
    }
  }

  /**
   * Gives an element a native view of its own on Android, which otherwise
   * draws a plain view into its parent ("flattens" it), listeners or not: there a
   * `transform` doesn't move it, and `overflow: hidden` clips absolutely
   * placed children unreliably (see "`flatten` (Android)" in
   * investigations/lynx-vs-web-differences.md).
   */
  #ownView(element: unknown): void {
    this.#renderer.setAttribute(element, 'flatten', false as never);
  }

  #setStyles(element: unknown, styles: Record<string, string>): void {
    for (const [name, value] of Object.entries(styles)) {
      this.#renderer.setStyle(element, name, value);
    }
  }
}
