import { Location, LocationStrategy, PlatformLocation } from '@angular/common';
import {
  type EnvironmentProviders,
  inject,
  Injector,
  makeEnvironmentProviders,
  provideEnvironmentInitializer,
} from '@angular/core';
import {
  provideRouter as ngProvideRouter,
  Router,
  RouterLinkActive,
  type RouterFeatures,
  type Routes,
  withRouterConfig,
} from '@angular/router';
import { CURRENT_PAGE } from '../accessibility/left-screens';
import { BACK_NAVIGATION, LynxBackButton } from '../back-button';
import { NOTIFICATION_NAVIGATE, NotificationTaps } from '../notifications';
import { LynxShortcuts, SHORTCUT_NAVIGATE } from '../shortcuts';
import { startDeepLinks } from './deep-links';
import { LynxLocationStrategy } from './lynx-location-strategy';
import { LynxPlatformLocation } from './lynx-platform-location';
import { ROUTER_LINK_ACTIVE_CHANGE } from './lynx-router-link-active';

/**
 * Provides Angular Router configured for the Lynx runtime.
 *
 * Uses `LynxLocationStrategy` (in-memory routing) instead of Angular's default
 * `PathLocationStrategy` which relies on browser History/Location APIs. This is
 * the Angular equivalent of React Router's `MemoryRouter` — Lynx is a native
 * mobile runtime with no browser URL or History API.
 */
export const provideRouter = (
  routes: Routes,
  ...features: RouterFeatures[]
): EnvironmentProviders => {
  return makeEnvironmentProviders([
    // In-memory routing — Lynx has no browser URL/history APIs.
    // Replaces the default BrowserPlatformLocation → PathLocationStrategy chain.
    // LynxPlatformLocation must be registered first: without it Angular falls back to
    // BrowserPlatformLocation, whose `this.location` is undefined in Lynx (no window.location),
    // so any access to `pathname`/`href` throws a TypeError that silently kills navigation.
    { provide: PlatformLocation, useClass: LynxPlatformLocation },
    { provide: LocationStrategy, useClass: LynxLocationStrategy },
    // No RouteReuseStrategy: leaving a route destroys it, as Angular does on
    // the web. This used to install LynxRouteReuseStrategy against a supposed
    // ~256-slot native element pool. Measured on Lynx 4.1 (iOS and Android,
    // October 2026), there's no such limit, and the strategy saved no
    // elements anyway: a re-attached route rebuilds them (#recreateSubtree in
    // lynx-element.ts). See lynx-route-reuse-strategy.ts.
    ngProvideRouter(
      routes,
      // Unhandled navigation promise rejections (e.g. from unmatched routes or
      // lazy chunk loading failures) left a blank screen with no errors. Resolving as false instead of rejecting prevents
      // this. Trade-off: lazy loading errors are silenced — navigation simply
      // doesn't happen rather than showing an error. Use Router.events with
      // NavigationError/NavigationCancel to detect these failures in app code.
      withRouterConfig({ resolveNavigationPromiseOnError: true }),
      ...features,
    ),
    // The Android back button goes back through this router's history, like
    // the browser's back button on the web, once nothing open on top takes
    // it (see back-button.ts). Only LynxLocationStrategy says whether there's
    // a screen to go back to, so an app with its own strategy keeps
    // Android's back, which leaves the app. Location.back() rather than the
    // strategy's, so the router navigates and runs guards and resolvers.
    {
      provide: BACK_NAVIGATION,
      useFactory: () => {
        const strategy = inject(LocationStrategy);
        if (!(strategy instanceof LynxLocationStrategy)) return null;
        const location = inject(Location);
        return { canGoBack: strategy.canGoBack, back: () => location.back() };
      },
    },
    provideEnvironmentInitializer(() => inject(LynxBackButton)),
    // A shortcut with a `route` in angular.json's `shortcuts` navigates
    // there when the person runs it, from Siri or the app icon's menu. The
    // service starts with the app so that needs no code in it, and it gets
    // the router through the token so that an app without routes, which can
    // still handle shortcuts, doesn't bundle one (see shortcuts.ts). The
    // router is looked up when a shortcut runs: by then it exists.
    {
      provide: SHORTCUT_NAVIGATE,
      useFactory: () => {
        const injector = inject(Injector);
        return (route: string) => injector.get(Router).navigateByUrl(route);
      },
    },
    provideEnvironmentInitializer(() => inject(LynxShortcuts)),
    // The same for a notification with a `route`, which the person taps
    // (LynxNotifications): the taps' service starts with the app, so the
    // tap that launched it navigates without code, and reaches the router
    // through the token for the same reason.
    {
      provide: NOTIFICATION_NAVIGATE,
      useFactory: () => {
        const injector = inject(Injector);
        return (route: string) => injector.get(Router).navigateByUrl(route);
      },
    },
    provideEnvironmentInitializer(() => inject(NotificationTaps)),
    // Tells a modal that closes whether the app has gone to another page
    // since it opened (see accessibility/return-focus.ts). The router keeps a page's route
    // while only its parameters change.
    {
      provide: CURRENT_PAGE,
      useFactory: () => {
        const injector = inject(Injector);
        return () => {
          let route = injector.get(Router).routerState.root;
          while (route.firstChild) route = route.firstChild;
          return route;
        };
      },
    },
    // A link with one of angular.json's deepLinkSchemes navigates to its
    // route, the one that starts the app and those that arrive while it's
    // open, like an address typed into a browser (see deep-links.ts). Before
    // the router's initial navigation, which this lets start at the link.
    provideEnvironmentInitializer(startDeepLinks),
    // Lets LYNX_ELEMENTS mark an active routerLinkActive element `selected`
    // for screen readers without importing the router itself (see
    // lynx-router-link-active.ts). Taps reach Angular's own RouterLink without
    // help: the renderer delivers a tap to its `click` listener.
    {
      provide: ROUTER_LINK_ACTIVE_CHANGE,
      useValue: () =>
        inject(RouterLinkActive, { self: true, optional: true })
          ?.isActiveChange ?? null,
    },
  ]);
};
