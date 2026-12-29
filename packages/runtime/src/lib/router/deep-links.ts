import { LocationStrategy } from '@angular/common';
import {
  type EnvironmentProviders,
  ErrorHandler,
  inject,
  InjectionToken,
  Injector,
  makeEnvironmentProviders,
} from '@angular/core';
import {
  NavigationEnd,
  NavigationError,
  NavigationStart,
  Router,
} from '@angular/router';
import { LynxLinking, routeOfLink } from '../linking';
import { LynxLocationStrategy, startHistoryAt } from './lynx-location-strategy';

/**
 * The global prop holding the route of the widget that started the app
 * (LynxWidgets). The shells send it with the others before the bundle runs.
 * It isn't a link: the app declared no address for it, so neither LynxLinking
 * nor {@link provideDeepLinkRoute} hears of it.
 */
const INITIAL_ROUTE_PROP = 'initialRoute';

const initialRoute = (): string | null => {
  const props =
    typeof lynx !== 'undefined'
      ? (lynx.__globalProps as Record<string, unknown> | undefined)
      : undefined;
  const route = props?.[INITIAL_ROUTE_PROP];
  return typeof route === 'string' && route !== '' ? route : null;
};

/** A link that opened the app, as a {@link DeepLinkRoute} is handed it. */
export type DeepLink = {
  /** The whole URL, such as `myapp://orders/42?tab=items`. */
  readonly url: string;
  /**
   * Where the router goes for it unless the function says otherwise: the
   * URL's path, with its query and fragment, such as `/orders/42?tab=items`.
   * For the app's own scheme, the host is part of the path, as Expo Router
   * reads a link: `myapp://orders/42` leads to `/orders/42`.
   */
  readonly route: string;
  /**
   * Whether the link started the app. If so, the route is the app's first
   * screen. Otherwise the router navigates to it from wherever the app was.
   */
  readonly initial: boolean;
};

/**
 * Decides where the router goes for a link that opens the app: a route to
 * navigate to, or `null` to leave the router where it is (at launch, that's
 * `/`). See {@link provideDeepLinkRoute}.
 */
export type DeepLinkRoute = (link: DeepLink) => string | null;

const DEEP_LINK_ROUTE = new InjectionToken<DeepLinkRoute>('deep-link-route');

/**
 * Changes where the router goes for a link that opens the app, as Expo
 * Router's `redirectSystemPath` does. Without it, the router goes to the
 * link's {@link DeepLink.route}.
 *
 * Return another route to send a link somewhere else, such as an old path
 * the app has renamed, or `null` for a link the app handles itself with
 * `LynxLinking.urls`, such as a sign-in's callback.
 *
 * @usageNotes
 * ```typescript
 * bootstrapApplication(App, {
 *   providers: [
 *     provideRouter(routes),
 *     provideDeepLinkRoute(({ url, route }) =>
 *       url.startsWith('myapp://auth') ? null : route,
 *     ),
 *   ],
 * });
 * ```
 */
export const provideDeepLinkRoute = (
  route: DeepLinkRoute,
): EnvironmentProviders =>
  makeEnvironmentProviders([{ provide: DEEP_LINK_ROUTE, useValue: route }]);

/**
 * Where the router goes for `url`, or null for nowhere. An error in the
 * app's {@link DeepLinkRoute} goes to its ErrorHandler, and the link
 * nowhere: it mustn't keep the app from starting.
 */
const routeFor = (
  injector: Injector,
  url: string,
  initial: boolean,
): string | null => {
  const route = routeOfLink(url);
  const decide = injector.get(DEEP_LINK_ROUTE, null);
  if (!decide) return route;
  try {
    return decide({ url, route, initial });
  } catch (error) {
    injector.get(ErrorHandler).handleError(error);
    return null;
  }
};

/**
 * Takes the app back to `/` if the router can't go to the route the link or
 * widget that started it leads to, such as a path no route matches. The router's
 * first screen would otherwise be blank: `provideRouter()` makes a failed
 * navigation resolve rather than throw, and there's no screen before it to
 * stay on. A later navigation that ends first, such as one a guard redirects
 * to or a link that arrives meanwhile, settles it.
 */
const fallBackUnlessRouted = (
  router: Router,
  opener: { readonly name: string; readonly fix: string },
): void => {
  let first: number | undefined;
  const subscription = router.events.subscribe((event) => {
    if (event instanceof NavigationStart) {
      first ??= event.id;
    } else if (event instanceof NavigationEnd) {
      subscription.unsubscribe();
    } else if (event instanceof NavigationError && event.id === first) {
      subscription.unsubscribe();
      // In production too: a link that leads nowhere comes from outside the
      // app, such as an old email, and the log is the only trace of it.
      console.warn(
        `[angular-lynx] The app was opened with ${opener.name}, but the router couldn't go to its route ${event.url}, so the app started at / instead. ${opener.fix}`,
      );
      void router.navigateByUrl('/', { replaceUrl: true });
    }
  });
};

/**
 * Makes the route the history's first entry, so the router's initial
 * navigation goes straight to it, unless the app has a LocationStrategy or a
 * history of its own.
 */
const startAt = (
  route: string,
  opener: { readonly name: string; readonly fix: string },
): void => {
  if (route === '/') return;
  const strategy = inject(LocationStrategy);
  if (
    strategy instanceof LynxLocationStrategy &&
    startHistoryAt(strategy, route)
  ) {
    fallBackUnlessRouted(inject(Router), opener);
  }
};

/**
 * Makes a link that opens the app navigate the router to its route, as Expo
 * Router does, which needs no code in the app. `provideRouter()` runs it as
 * the app starts:
 *
 * - The link that started the app sets the history's first entry, so the
 *   router's initial navigation goes straight to its route: the app's first
 *   screen is the link's, with nothing under it, as a page opened at an
 *   address in a browser starts there.
 * - A link that arrives while the app is open navigates there, on top of
 *   what's on screen, as `routerLink` does.
 *
 * A tap on a widget with a `route` starts the app there in the same way. One
 * while the app is open comes as a shortcut's route does (LynxShortcuts).
 */
export const startDeepLinks = (): void => {
  const injector = inject(Injector);
  const linking = inject(LynxLinking);

  const widgetRoute = initialRoute();
  const initialURL = linking.getInitialURL();
  if (widgetRoute !== null) {
    startAt(widgetRoute, {
      name: 'a widget',
      fix: 'Add a route for it, or give the widget another.',
    });
  } else if (initialURL !== null) {
    const route = routeFor(injector, initialURL, true);
    if (route !== null) {
      startAt(route, {
        name: initialURL,
        fix: 'Add a route for it, or send it elsewhere with provideDeepLinkRoute().',
      });
    }
  }

  // Ends with the app: LynxLinking completes its subscribers when the root
  // injector, which this runs in, is destroyed.
  linking.urls.subscribe((url) => {
    const route = routeFor(injector, url, false);
    if (route !== null) void injector.get(Router).navigateByUrl(route);
  });
};
