/**
 * Route error boundaries (Angular 22.3's `withErrorBoundaries()` and a
 * route's `errorComponent`) and route resources (`withRouterResources()`)
 * through the Lynx renderer, in `<lynx-stack-outlet>` and `<lynx-tab-outlet>`
 * as in `<router-outlet>` (issue #1181). A routed component that throws as
 * it's created or checked is replaced by the error component, which gets the
 * error through its `error` input, `onError` hears of it, and a thrown
 * `RedirectCommand` redirects. Each spec runs against `<router-outlet>` too,
 * which is Angular's own: the Lynx outlets do as it does.
 *
 * These specs compile just in time under plain Vitest, where Angular doesn't
 * register `input()` as an input, so the components declare theirs in
 * `inputs` metadata (see render-inputs.test.ts).
 */

import { Location } from '@angular/common';
import {
  Component,
  ErrorHandler,
  Injectable,
  type Type,
  inject,
  resource,
  signal,
} from '@angular/core';
import {
  ChildrenOutletContexts,
  PRIMARY_OUTLET,
  RedirectCommand,
  Router,
  RouterOutlet,
  type RouterOutletContract,
  type Routes,
  withComponentInputBinding,
  withErrorBoundaries,
  withRouterResources,
} from '@angular/router';
import {
  LYNX_ELEMENTS,
  LynxStackOutlet,
  LynxTabOutlet,
  provideRouter,
} from '@blotch/angular-lynx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitForUpdate } from './index.js';

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // Component selectors are unknown to the Lynx document, which warns.
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  warnSpy.mockRestore();
});

/**
 * What makes the checked page throw, the app's own.
 */
@Injectable({ providedIn: 'root' })
class Failure {
  readonly checked = signal(false);
}

/**
 * The errors the app's ErrorHandler got: none, when a route's boundary takes
 * them, which doesn't call onViewError() either (only `@boundary` does).
 */
class RecordingErrorHandler extends ErrorHandler {
  readonly errors: unknown[] = [];

  override handleError(error: unknown): void {
    this.errors.push(error);
  }

  override onViewError(error: Error): void {
    this.errors.push(error);
  }
}

@Component({
  selector: 'test-home',
  imports: [LYNX_ELEMENTS],
  template: `<view><text>home</text></view>`,
})
class Home {}

@Component({
  selector: 'test-throws-on-create',
  imports: [LYNX_ELEMENTS],
  template: `<view><text>never shown</text></view>`,
})
class ThrowsOnCreate {
  constructor() {
    throw new Error('create failed');
  }
}

/** Every checked page made. */
const checkedPages: ThrowsOnCheck[] = [];

/**
 * A page that throws as it's checked while the app's Failure says so.
 */
@Component({
  selector: 'test-throws-on-check',
  imports: [LYNX_ELEMENTS],
  template: `<view><text>{{ label() }}</text></view>`,
})
class ThrowsOnCheck {
  readonly #failure = inject(Failure);
  destroyed = false;

  constructor() {
    checkedPages.push(this);
  }

  label(): string {
    if (this.#failure.checked()) throw new Error('check failed');
    return 'checked page';
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }
}

@Component({
  selector: 'test-redirects',
  imports: [LYNX_ELEMENTS],
  template: `<view><text>never shown</text></view>`,
})
class Redirects {
  constructor() {
    throw new RedirectCommand(inject(Router).parseUrl('/home'));
  }
}

@Component({
  selector: 'test-default-error',
  imports: [LYNX_ELEMENTS],
  inputs: ['error'],
  template: `<view><text>default error: {{ error?.message }}</text></view>`,
})
class DefaultError {
  error?: Error;
}

@Component({
  selector: 'test-route-error',
  imports: [LYNX_ELEMENTS],
  inputs: ['error', 'id'],
  template: `<view
    ><text>route error {{ id }}: {{ error?.message }}</text></view
  >`,
})
class RouteError {
  error?: Error;
  id?: string;
}

/**
 * A page whose input the router binds from its route's resource.
 */
@Component({
  selector: 'test-user',
  imports: [LYNX_ELEMENTS],
  inputs: ['user'],
  template: `<view><text>{{ user }}</text></view>`,
})
class User {
  user?: string;
}

const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'home' },
  { path: 'home', component: Home },
  { path: 'home/create', component: ThrowsOnCreate },
  { path: 'home/check', component: ThrowsOnCheck },
  // Deeper than the checked page: the stack pushes it over that page.
  { path: 'home/check/more', component: Home },
  {
    path: 'home/own/:id',
    component: ThrowsOnCreate,
    errorComponent: RouteError,
  },
  { path: 'home/redirect', component: Redirects },
  {
    path: 'home/user/:id',
    component: User,
    resources: ({ params }) => ({
      user: resource({
        params: () => params()['id'] as string,
        loader: async ({ params: id }) => `user ${id}`,
      }),
    }),
  },
  { path: 'home/user/:id/more', component: Home },
];

@Component({
  selector: 'test-stack-root',
  imports: [LynxStackOutlet],
  template: `<lynx-stack-outlet />`,
})
class StackRoot {}

@Component({
  selector: 'test-tab-root',
  imports: [LynxTabOutlet],
  template: `<lynx-tab-outlet />`,
})
class TabRoot {}

@Component({
  selector: 'test-router-root',
  imports: [RouterOutlet],
  template: `<router-outlet />`,
})
class RouterRoot {}

const outlets: [string, Type<unknown>][] = [
  ['<router-outlet>', RouterRoot],
  ['<lynx-stack-outlet>', StackRoot],
  ['<lynx-tab-outlet>', TabRoot],
];

/**
 * Whether an element is hidden by an ancestor: a page or tab kept under the
 * one shown.
 */
const hiddenByAncestor = (element: Element): boolean => {
  for (let at: Element | null = element; at; at = at.parentElement) {
    if ((at as HTMLElement).style.visibility === 'hidden') return true;
  }
  return false;
};

/**
 * The texts on screen, without those hidden away.
 */
const shownTexts = () =>
  screen
    .queryAllByText(/./)
    .filter((text) => !hiddenByAncestor(text))
    .map((text) => text.textContent?.trim());

/**
 * Waits until the screen shows `texts`: the stack moves its pages for a
 * while before it takes one away.
 */
const shows = (...texts: string[]) =>
  vi.waitFor(() => expect(shownTexts()).toEqual(texts));

describe.each(outlets)('route error boundaries in %s', (_name, Root) => {
  beforeEach(() => {
    checkedPages.length = 0;
  });

  const setup = async (
    boundaries: Parameters<typeof withErrorBoundaries>[0] = {
      defaultErrorComponent: DefaultError,
    },
  ) => {
    const onError = vi.fn();
    const errors = new RecordingErrorHandler();
    const result = await render(Root, {
      providers: [
        provideRouter(
          routes,
          withComponentInputBinding(),
          withErrorBoundaries({ onError, ...boundaries }),
        ),
        { provide: ErrorHandler, useValue: errors },
      ],
    });
    const injector = result.componentRef.injector;
    const router = injector.get(Router);
    const failure = injector.get(Failure);
    const go = async (url: string) => {
      await router.navigateByUrl(url);
      await waitForUpdate();
    };
    const back = async () => {
      const url = router.url;
      injector.get(Location).back();
      await vi.waitFor(() => expect(router.url).not.toBe(url));
      await waitForUpdate();
    };
    await go('/home');
    const outlet = injector
      .get(ChildrenOutletContexts)
      .getContext(PRIMARY_OUTLET)!.outlet as RouterOutletContract &
      RouterOutlet;
    /** What the outlet's outputs said, in order. */
    const events: string[] = [];
    const name = (instance: unknown) =>
      (instance as object).constructor.name.replace(/^_/, '');
    outlet.activateEvents.subscribe((c) => events.push(`activate ${name(c)}`));
    outlet.deactivateEvents.subscribe((c) =>
      events.push(`deactivate ${name(c)}`),
    );
    return {
      ...result,
      router,
      failure,
      outlet,
      events,
      go,
      back,
      onError,
      errors,
    };
  };

  it('shows the default error component for a page that throws as it is made', async () => {
    const { go, onError, errors, outlet, events } = await setup();
    await go('/home/create');
    await shows('default error: create failed');
    expect(outlet.isErrorComponentActive).toBe(true);
    expect(outlet.component).toBeInstanceOf(DefaultError);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![0]).toEqual(
      expect.objectContaining({ message: 'create failed' }),
    );
    expect(errors.errors).toEqual([]);
    // Nothing activated: the page never was, and the error component
    // isn't the route's.
    expect(events).toEqual(['deactivate Home']);
  });

  it("shows a route's own error component, whose other inputs the router binds", async () => {
    const { go, onError } = await setup();
    await go('/home/own/7');
    await shows('route error 7: create failed');
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('shows the error component for a page that throws as it is checked later', async () => {
    const { go, onError, errors, failure, outlet, events } = await setup();
    await go('/home/check');
    await shows('checked page');
    expect(outlet.isErrorComponentActive).toBe(false);
    failure.checked.set(true);
    await waitForUpdate();
    await shows('default error: check failed');
    expect(checkedPages[0]!.destroyed).toBe(true);
    expect(outlet.isErrorComponentActive).toBe(true);
    expect(outlet.component).toBeInstanceOf(DefaultError);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(errors.errors).toEqual([]);
    expect(events).toEqual([
      'deactivate Home',
      'activate ThrowsOnCheck',
      'deactivate ThrowsOnCheck',
    ]);
    // Leaving the error component says nothing: it was never activated.
    await go('/home');
    await shows('home');
    expect(outlet.isErrorComponentActive).toBe(false);
    expect(events.at(-1)).toBe('activate Home');
    expect(events.at(-2)).toBe('deactivate ThrowsOnCheck');
  });

  it('redirects for a RedirectCommand a page throws as it is made', async () => {
    const { go, router, onError, errors } = await setup({});
    await go('/home/redirect');
    await vi.waitFor(() => expect(router.url).toBe('/home'));
    await shows('home');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(errors.errors).toEqual([]);
  });

  it('shows the error component while it redirects, with one', async () => {
    const { go, router } = await setup();
    await go('/home/redirect');
    await vi.waitFor(() => expect(router.url).toBe('/home'));
    await shows('home');
  });

  it("leaves an error it has no error component for to the app's ErrorHandler", async () => {
    const { go, failure, onError, errors, outlet } = await setup({});
    await go('/home/check');
    failure.checked.set(true);
    await waitForUpdate();
    expect(errors.errors).toEqual([
      expect.objectContaining({ message: 'check failed' }),
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(outlet.isErrorComponentActive).toBe(false);
  });

  it('fails the navigation to a page that throws as it is made, without an error component', async () => {
    const { go, router, onError, outlet } = await setup({});
    const failed = vi.fn();
    router.events.subscribe((event) => {
      if (event.constructor.name === 'NavigationError') failed(event);
    });
    await go('/home/create');
    expect(failed).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(outlet.isErrorComponentActive).toBe(false);
    expect(shownTexts()).not.toContain('never shown');
  });

  it('builds the page again when the app comes back to its route', async () => {
    const { go, failure } = await setup();
    failure.checked.set(true);
    await go('/home/check');
    await shows('default error: check failed');
    failure.checked.set(false);
    await go('/home');
    await shows('home');
    await go('/home/check');
    await shows('checked page');
  });

  it('builds the page again when the app goes on from it and back', async () => {
    const { go, back, failure, outlet } = await setup();
    await go('/home/check');
    failure.checked.set(true);
    await waitForUpdate();
    await shows('default error: check failed');
    await go('/home/check/more');
    await shows('home');
    failure.checked.set(false);
    await back();
    await shows('checked page');
    expect(outlet.isErrorComponentActive).toBe(false);
  });

  it('builds the page again for a navigation that stays on its route', async () => {
    const { go, failure, router } = await setup();
    failure.checked.set(true);
    await go('/home/check');
    await shows('default error: check failed');
    failure.checked.set(false);
    // The router reuses the route, and builds its component again because
    // the outlet shows the error component.
    await go('/home/check?again=1');
    expect(router.url).toBe('/home/check?again=1');
    await shows('checked page');
  });
});

/**
 * Each outlet's own setup, with the boundary's `onError` and the outlet.
 */
const setupOutlet = async (Root: Type<unknown>) => {
  const onError = vi.fn();
  const result = await render(Root, {
    providers: [
      provideRouter(
        routes,
        withErrorBoundaries({ defaultErrorComponent: DefaultError, onError }),
      ),
    ],
  });
  const injector = result.componentRef.injector;
  const router = injector.get(Router);
  const go = async (url: string) => {
    await router.navigateByUrl(url);
    await waitForUpdate();
  };
  await go('/home');
  const outlet = injector
    .get(ChildrenOutletContexts)
    .getContext(PRIMARY_OUTLET)!.outlet as RouterOutletContract;
  return { router, go, onError, outlet, failure: injector.get(Failure) };
};

describe('route error boundaries in <lynx-stack-outlet>', () => {
  it('puts the error component in a page under the top one that throws as it is checked', async () => {
    const { go, router, onError, outlet, failure } =
      await setupOutlet(StackRoot);
    await go('/home/check');
    await go('/home/check/more');
    await shows('home');
    // The covered page is alive, and checked: it throws.
    failure.checked.set(true);
    await waitForUpdate();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(checkedPages.at(-1)!.destroyed).toBe(true);
    // In its place, under the page shown, which stays as it is.
    expect(screen.getByText('default error: check failed')).toBeTruthy();
    await shows('home');
    expect(router.url).toBe('/home/check/more');
    expect(outlet.isErrorComponentActive).toBe(false);
    // Back to it, the page is built again.
    failure.checked.set(false);
    await go('/home/check');
    await shows('checked page');
    expect(screen.queryByText('default error: check failed')).toBeNull();
  });
});

describe('route error boundaries in <lynx-tab-outlet>', () => {
  it("doesn't keep a tab showing its error component", async () => {
    const { go } = await setupOutlet(TabRoot);
    await go('/home/create');
    await shows('default error: create failed');
    await go('/home');
    await shows('home');
    expect(screen.queryByText('default error: create failed')).toBeNull();
  });

  it('puts the error component in a hidden tab that throws as it is checked', async () => {
    const { go, router, onError, outlet, failure } = await setupOutlet(TabRoot);
    await go('/home/check');
    await go('/home');
    await shows('home');
    // The hidden tab is alive, and checked: it throws.
    failure.checked.set(true);
    await waitForUpdate();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(checkedPages.at(-1)!.destroyed).toBe(true);
    expect(screen.getByText('default error: check failed')).toBeTruthy();
    await shows('home');
    expect(router.url).toBe('/home');
    expect(outlet.isErrorComponentActive).toBe(false);
    // Back to it, the tab is built again.
    failure.checked.set(false);
    await go('/home/check');
    await shows('checked page');
    expect(screen.queryByText('default error: check failed')).toBeNull();
  });
});

describe.each(outlets)('route resources in %s', (_name, Root) => {
  const setup = async () => {
    const result = await render(Root, {
      providers: [
        provideRouter(
          routes,
          withComponentInputBinding(),
          withRouterResources(),
        ),
      ],
    });
    const injector = result.componentRef.injector;
    const router = injector.get(Router);
    const go = async (url: string) => {
      await router.navigateByUrl(url);
      await waitForUpdate();
    };
    const back = async () => {
      const url = router.url;
      injector.get(Location).back();
      await vi.waitFor(() => expect(router.url).not.toBe(url));
      await waitForUpdate();
    };
    await go('/home');
    return { ...result, router, go, back };
  };

  it("binds a route's resource to the page's input, and follows it", async () => {
    const { go } = await setup();
    await go('/home/user/1');
    await shows('user 1');
    // The same route with other params: the resource loads again.
    await go('/home/user/2');
    await shows('user 2');
  });

  it('binds it again as the app comes back to the page', async () => {
    const { go, back } = await setup();
    await go('/home/user/1');
    await shows('user 1');
    await go('/home/user/1/more');
    await shows('home');
    await back();
    await shows('user 1');
  });
});
