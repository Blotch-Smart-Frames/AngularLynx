import {
  type ComponentRef,
  type EnvironmentInjector,
  type ErrorDetails,
  type Injector,
  type Signal,
  type Type,
  isDevMode,
} from '@angular/core';
import {
  type ActivatedRoute,
  type ActivatedRouteSnapshot,
  type OutletContext,
  type Router,
  type RouterOutlet,
  type RouterOutletContract,
  ChildrenOutletContexts,
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationSkipped,
} from '@angular/router';

/** The router's input binder (`withComponentInputBinding()`), as RouterOutlet keeps it. */
export type InputBinder = {
  bindActivatedRouteToOutletComponent(
    outlet: unknown,
    injector: Injector,
  ): void;
  unsubscribeFromRouteData(outlet: unknown): void;
};

/**
 * An outlet's input binder, or null without `withComponentInputBinding()`.
 * RouterOutlet keeps it in a field of its own, and the token it injects it
 * by isn't exported, so the outlets that extend it read it there.
 */
export const binderOf = (outlet: RouterOutlet): InputBinder | null =>
  (outlet as unknown as { inputBinder: InputBinder | null }).inputBinder;

/**
 * What a routed component is created with to have its errors caught (see
 * {@link ErrorBoundary}): `createComponent()`'s `onError`.
 */
export type OnError = (error: Error, details: ErrorDetails) => void;

/**
 * What the router's error boundary (`withErrorBoundaries()`) calls on an
 * outlet to put a route's error component in place of the component that
 * threw: RouterOutlet's own methods for it, which aren't public API. An
 * outlet that keeps its screens hands the boundary one of these for the
 * screen whose component threw (see {@link catchOnScreen}).
 */
type BoundaryOutlet = {
  destroyActivatedComponent(): void;
  isErrorComponentActive: boolean;
  activateComponent(
    component: Type<unknown>,
    route: ActivatedRoute,
    environmentInjector: EnvironmentInjector,
    childContexts: ChildrenOutletContexts,
    onError: OnError,
  ): ComponentRef<unknown>;
};

/**
 * The router's error boundary (`withErrorBoundaries()`), as RouterOutlet
 * keeps it. Its `handleError` decides what an error a routed component threw
 * does: it follows a `RedirectCommand`, calls the app's `onError`, and puts
 * the route's `errorComponent` (or the default one) in the outlet in place of
 * the component, which gets the error through its `error` input. Without
 * either, it throws the error on, to the next boundary out.
 */
export type ErrorBoundary = {
  handleError(
    error: unknown,
    details: ErrorDetails | undefined,
    outlet: BoundaryOutlet,
    route: ActivatedRoute,
    environmentInjector: EnvironmentInjector,
    childContexts: ChildrenOutletContexts,
  ): void;
};

/**
 * An outlet's error boundary, or null without `withErrorBoundaries()`.
 * RouterOutlet keeps it in a field of its own, as it does the input binder,
 * and the token it injects it by isn't public API, so the outlets that
 * extend it read it there: going through Angular's own handler keeps what an
 * error does (which error component, `onError`, a redirect) as Angular has it.
 */
export const boundaryOf = (outlet: RouterOutlet): ErrorBoundary | null =>
  (outlet as unknown as { errorBoundaryHandler: ErrorBoundary | null })
    .errorBoundaryHandler;

/**
 * Makes a screen's routed component with `create`, which it gives, with the
 * router's error boundary, the `onError` that hands what the component throws
 * once it's made (as it's checked) to `caught`, with the component: the
 * outlet finds the screen by it, which also finds a component the reuse
 * strategy hands back to another screen.
 */
export const createCaught = (
  boundary: ErrorBoundary | null,
  create: (onError: OnError | undefined) => ComponentRef<unknown>,
  caught: (
    ref: ComponentRef<unknown> | null,
    error: Error,
    details: ErrorDetails,
  ) => void,
): ComponentRef<unknown> => {
  // Set before the component can be checked, so before it can throw.
  let made: ComponentRef<unknown> | null = null;
  made = create(
    boundary ? (error, details) => caught(made, error, details) : undefined,
  );
  return made;
};

/**
 * One screen of an outlet that keeps its screens (a stack page, a tab), as
 * the error boundary sees it (see {@link catchOnScreen}).
 */
export type BoundaryScreen = {
  /** The route the screen shows. */
  readonly route: ActivatedRoute;
  /** The injector its route's components are created with. */
  readonly environmentInjector: EnvironmentInjector;
  /** The contexts its own outlets register in. */
  readonly contexts: ChildrenOutletContexts;
  /** Destroys the component that threw, if it was made. */
  destroy(): void;
  /** Puts the error component on the screen, in place of that one. */
  create(component: Type<unknown>, onError: OnError): ComponentRef<unknown>;
};

/**
 * Hands an error that a screen's component threw, as it was created or
 * later as it was checked, to the router's error boundary, as RouterOutlet
 * does for its one screen. Returns the error component the boundary put on
 * the screen, or null if it only redirected; an error the boundary has no
 * error component or redirect for, it throws on.
 *
 * RouterOutlet hands the boundary itself, and the boundary destroys and
 * creates the outlet's active component. An outlet that keeps its screens
 * hands it the screen instead: a screen under the one shown is alive, and
 * can throw too.
 */
export const catchOnScreen = (
  boundary: ErrorBoundary,
  error: unknown,
  details: ErrorDetails | undefined,
  screen: BoundaryScreen,
): ComponentRef<unknown> | null => {
  let shown: ComponentRef<unknown> | null = null;
  boundary.handleError(
    error,
    details,
    {
      destroyActivatedComponent: () => screen.destroy(),
      // The boundary marks the outlet as showing the error component; the
      // outlet says so for its active screen itself.
      isErrorComponentActive: false,
      activateComponent: (component, _route, _injector, _contexts, onError) =>
        (shown = screen.create(component, onError)),
    },
    screen.route,
    screen.environmentInjector,
    screen.contexts,
  );
  return shown;
};

/**
 * Whether the app was told that a route's `errorComponent` needs
 * `withErrorBoundaries()`, once, as RouterOutlet tells it.
 */
let warnedOfMissingBoundaries = false;

/**
 * Warns in development of a route with an `errorComponent` an outlet
 * activates without `withErrorBoundaries()`, which the component needs, as
 * RouterOutlet warns: nothing else says why it never shows.
 */
export const warnOfMissingBoundary = (
  outlet: RouterOutlet,
  route: ActivatedRoute,
): void => {
  const config = route.snapshot.routeConfig;
  if (
    warnedOfMissingBoundaries ||
    !isDevMode() ||
    !config?.errorComponent ||
    boundaryOf(outlet)
  ) {
    return;
  }
  warnedOfMissingBoundaries = true;
  console.warn(
    `The route '${config.path ?? ''}' defines an 'errorComponent', but router ` +
      `error boundaries are not enabled. Add 'withErrorBoundaries()' to ` +
      `'provideRouter' for it to take effect.`,
  );
};

/**
 * The URL of a route's page: its path from the root, matrix parameters and
 * all, without the query, which every page shares.
 */
export const urlOf = (route: ActivatedRoute | ActivatedRouteSnapshot): string =>
  `/${('snapshot' in route ? route.snapshot : route).pathFromRoot
    .flatMap((snapshot) => snapshot.url.map(String))
    .join('/')}`;

/**
 * The path of a URL the router serialized, without its query and fragment,
 * as {@link urlOf} has it.
 */
export const pathOf = (url: string): string => url.split(/[?#]/, 1)[0]!;

/**
 * The contexts that the router outlets in one screen of an outlet that keeps
 * its screens (a tab, a stack page) register in, in place of the router's
 * contexts for the outlet's children, which the screens would otherwise share
 * as RouterOutlet's screen does.
 *
 * The router's contexts hold the contexts of the screen shown, and the outlet
 * swaps them as it hides one screen and shows another. Sharing them is right
 * for RouterOutlet, which shows one screen and destroys it as it leaves. A
 * kept screen's outlets live on while it's hidden, though, and one of them
 * can register then: a screen the router left before change detection first
 * reached it (two navigations in a row, as a guard's redirect or a shortcut
 * makes) registers its outlets only once it's checked, hidden by then, and an
 * `@if` can add an outlet to a hidden screen. An outlet registering in the
 * shared contexts takes the context of the shown screen's outlet of the same
 * name, and activates with its route: it builds the shown screen's child in
 * the hidden screen, and the router's later navigations of that outlet go to
 * it (issue #413).
 *
 * So each screen has its own, and its outlets' calls go to the router's
 * contexts while the screen is shown, and to the screen's own while it's
 * hidden. {@link hide} takes the screen's contexts from the router as it
 * leaves the screen, and {@link show} gives them back as it returns. While
 * it's hidden, ChildrenOutletContexts' own methods, which call one another
 * (getOrCreateContext calls getContext) through the ones here, keep to this
 * object's own contexts.
 */
export class ScreenContexts extends ChildrenOutletContexts {
  /** The router's contexts for the outlet's children. */
  readonly #router: ChildrenOutletContexts;
  /** Whether the router's contexts are the screen's (it's shown). */
  #shown: boolean;

  /**
   * A screen's contexts, shown as it's built, as the router activates its
   * outlets right after, or hidden, for a screen built before it's shown
   * (see LynxTabOutlet's `prebuild`).
   */
  constructor(
    router: ChildrenOutletContexts,
    root: EnvironmentInjector,
    shown = true,
  ) {
    super(root);
    this.#router = router;
    this.#shown = shown;
  }

  /**
   * Keeps the screen's contexts, which the router is about to forget as it
   * leaves the screen's route, in this object's own.
   */
  hide(): void {
    if (!this.#shown) return;
    super.onOutletReAttached(this.#router.onOutletDeactivated());
    this.#shown = false;
  }

  /**
   * Gives the router the screen's contexts back, for it to activate the
   * screen's outlets again.
   */
  show(): void {
    if (this.#shown) return;
    this.#router.onOutletReAttached(super.onOutletDeactivated());
    this.#shown = true;
  }

  override onChildOutletCreated(
    childName: string,
    outlet: RouterOutletContract,
  ): void {
    if (this.#shown) {
      this.#router.onChildOutletCreated(childName, outlet);
    } else {
      super.onChildOutletCreated(childName, outlet);
    }
  }

  override onChildOutletDestroyed(childName: string): void {
    if (this.#shown) {
      this.#router.onChildOutletDestroyed(childName);
    } else {
      super.onChildOutletDestroyed(childName);
    }
  }

  override onOutletDeactivated(): Map<string, OutletContext> {
    return this.#shown
      ? this.#router.onOutletDeactivated()
      : super.onOutletDeactivated();
  }

  override onOutletReAttached(contexts: Map<string, OutletContext>): void {
    if (this.#shown) {
      this.#router.onOutletReAttached(contexts);
    } else {
      super.onOutletReAttached(contexts);
    }
  }

  override getOrCreateContext(childName: string): OutletContext {
    return this.#shown
      ? this.#router.getOrCreateContext(childName)
      : super.getOrCreateContext(childName);
  }

  override getContext(childName: string): OutletContext | null {
    return this.#shown
      ? this.#router.getContext(childName)
      : super.getContext(childName);
  }
}

/**
 * Leaves the routes the outlets in `contexts` show, the innermost first, as
 * the router leaves a screen's (ActivateRoutes' deactivateRouteAndOutlet):
 * each outlet deactivates, and its context forgets its route. An outlet
 * that keeps its screens keeps them, as it does when the router leaves it,
 * for when the router comes back.
 *
 * For a screen built before it's shown (see LynxTabOutlet's `prebuild`): the
 * router never activated its outlets, and won't leave them, but activates
 * them again as it shows the screen, as it does those of a screen it left.
 */
export const leaveRoutes = (contexts: ChildrenOutletContexts): void => {
  // The contexts by name, which ChildrenOutletContexts has no other way of
  // giving.
  const named = contexts.onOutletDeactivated();
  contexts.onOutletReAttached(named);
  for (const context of named.values()) {
    if (!context.route) continue;
    leaveRoutes(context.children);
    if (context.outlet) {
      context.outlet.deactivate();
      context.children.onOutletDeactivated();
    }
    context.attachRef = null;
    context.route = null;
  }
};

/** A page or a tab, as far as whether it's shown goes. */
type Shown = { readonly active: Signal<boolean> } | null;

/**
 * Whether the stack page or the tab an outlet is on is hidden: covered by
 * another page, or a tab another one replaced.
 *
 * The router leaves every outlet on such a page as it leaves the page, the
 * innermost first, and only then hides the page. An outlet that keeps its
 * pages asks once the router is done, in a microtask, and keeps them for when
 * the router comes back to the page, where an outlet whose route the router
 * left for good shows nothing.
 */
export const onHiddenPage = (page: Shown, tab: Shown): boolean =>
  (page !== null && !page.active()) || (tab !== null && !tab.active());

/**
 * Runs `run` once the router's pass that's under way is over: in a
 * microtask, as an outlet the router leaves waits to see whether the router
 * activates it again in the same pass.
 *
 * On a device, a microtask can run in the middle of the pass: a synchronous
 * UI method, such as the `boundingClientRect` a new screen's
 * `getBoundingClientRect()` asks for, runs the pending microtasks inside the
 * call. An outlet that decided then would find itself empty while the router
 * was still activating it, and destroy the screens it was about to show. So
 * if a navigation is still under way when the microtask runs, `run` waits
 * for it to end.
 */
export const afterRouterPass = (router: Router, run: () => void): void => {
  queueMicrotask(() => {
    if (!router.currentNavigation()) {
      run();
      return;
    }
    const settled = router.events.subscribe((event) => {
      if (
        event instanceof NavigationEnd ||
        event instanceof NavigationCancel ||
        event instanceof NavigationError ||
        event instanceof NavigationSkipped
      ) {
        settled.unsubscribe();
        run();
      }
    });
  });
};
