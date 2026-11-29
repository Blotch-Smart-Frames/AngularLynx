import {
  Component,
  ErrorHandler,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import {
  Router,
  RouterOutlet,
  type Routes,
  type UrlTree,
} from '@angular/router';
import {
  fireEvent,
  render,
  waitForUpdate,
} from '@blotch/angular-lynx-testing-library';
import {
  LYNX_ELEMENTS,
  LynxStackChrome,
  type StackBarMotion,
  provideRouter,
} from '@blotch/angular-lynx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireLynxEvent } from '@blotch/dolan/testing/fire-lynx-event';
import { type IconName, provideIcons } from '../icon/icons';
import { UiTabBar, UiTabBarItem } from './tab-bar';
import { homeIcon, inboxIcon, userIcon } from '../icon/icon-set';

// The icons these specs draw by name, registered as an app registers its own.
const TEST_ICONS = provideIcons({ homeIcon, inboxIcon, userIcon });

@Component({
  selector: 'home-page',
  imports: [LYNX_ELEMENTS],
  template: `<text>Home page</text>`,
})
class HomePage {}

@Component({
  selector: 'inbox-page',
  imports: [LYNX_ELEMENTS],
  template: `<text>Inbox page</text>`,
})
class InboxPage {}

@Component({
  selector: 'profile-page',
  imports: [LYNX_ELEMENTS],
  template: `<text>Profile page</text>`,
})
class ProfilePage {}

const routes: Routes = [
  { path: '', component: HomePage },
  { path: 'inbox', component: InboxPage },
  { path: 'inbox/:id', component: InboxPage },
  { path: 'profile', component: ProfilePage },
];

/**
 * Settles the navigation the inbox's guard holds, as the test says: a phone
 * holds a tab's navigation while it builds the tab's screen.
 */
let gate: {
  open: (result: boolean | UrlTree) => void;
  fail: (error: Error) => void;
} | null = null;

/**
 * The routes with the inbox's navigation held until the test settles it.
 */
const gatedRoutes: Routes = [
  { path: '', component: HomePage },
  {
    path: 'inbox',
    component: InboxPage,
    canActivate: [
      () =>
        new Promise<boolean | UrlTree>((open, fail) => {
          gate = { open, fail };
        }),
    ],
  },
  { path: 'profile', component: ProfilePage },
];

@Component({
  providers: [TEST_ICONS],
  imports: [LYNX_ELEMENTS, RouterOutlet, UiTabBar, UiTabBarItem],
  template: `
    <router-outlet />
    <ui-tab-bar>
      <ui-tab-bar-item
        route="/"
        icon="home"
        label="Home"
        [routerLinkActiveOptions]="{ exact: true }"
      />
      <ui-tab-bar-item
        route="/inbox"
        icon="inbox"
        label="Inbox"
        [badge]="inboxBadge()"
        [class]="inboxClass()"
      />
      <ui-tab-bar-item
        route="/profile"
        icon="user"
        label="Profile"
        [queryParams]="{ tab: 'posts' }"
      />
    </ui-tab-bar>
  `,
})
class TabBarHost {
  readonly inboxBadge = signal<string | number | null | undefined>(undefined);
  readonly inboxClass = signal('');
  readonly items = viewChildren(UiTabBarItem);
  readonly bar = viewChild.required(UiTabBar);
}

@Component({
  providers: [TEST_ICONS],
  imports: [UiTabBar, UiTabBarItem],
  template: `
    <ui-tab-bar class="mt-1">
      <ui-tab-bar-item route="/" icon="home" label="Home" class="pt-4" />
    </ui-tab-bar>
  `,
})
class StaticClassHost {}

/** A one-color mark, written as an app would: no namespace. */
const MARK =
  '<svg viewBox="0 0 16 16"><path fill="currentColor" d="M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0Z"/></svg>';

/** A multi-color mark, which already has the namespace. */
const TWO_COLOR_MARK =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 1"><path fill="#4285f4" d="M0 0h1v1H0z"/><path fill="#34a853" d="M1 0h1v1H1z"/></svg>';

/**
 * A bar whose tabs draw the app's own marks, as an app puts its logo on the
 * Home tab.
 */
@Component({
  providers: [TEST_ICONS],
  imports: [RouterOutlet, UiTabBar, UiTabBarItem],
  template: `
    <router-outlet />
    <ui-tab-bar>
      <ui-tab-bar-item
        route="/"
        [svg]="mark"
        label="Home"
        [routerLinkActiveOptions]="{ exact: true }"
      />
      <ui-tab-bar-item route="/inbox" [svg]="mark" label="Inbox" />
      <ui-tab-bar-item route="/profile" [svg]="twoColorMark" label="Profile" />
    </ui-tab-bar>
  `,
})
class SvgHost {
  readonly mark = MARK;
  readonly twoColorMark = TWO_COLOR_MARK;
}

/**
 * A tab whose icon and svg a test sets, to get them wrong.
 */
@Component({
  providers: [TEST_ICONS],
  imports: [UiTabBar, UiTabBarItem],
  template: `
    <ui-tab-bar>
      <ui-tab-bar-item route="/" [icon]="icon()" [svg]="svg()" label="Home" />
    </ui-tab-bar>
  `,
})
class IconOrSvgHost {
  readonly icon = signal<IconName | undefined>('home');
  readonly svg = signal<string | undefined>(undefined);
}

/** The theme's light colors, as icon-theme.ts resolves them for an SVG. */
const PRIMARY = 'rgba(24, 24, 27, 1)';
const MUTED_FOREGROUND = 'rgba(113, 113, 122, 1)';

/**
 * Runs change detection until `done` holds: a navigation takes a few ticks,
 * and RouterLinkActive reports the result in a microtask after it.
 */
const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 20 && !done(); i++) {
    await waitForUpdate();
  }
  expect(done()).toBe(true);
};

/**
 * The inbox's guard, once the router has run it: a navigation reaches its
 * guards a few microtasks after the tap.
 */
const heldInbox = async () => {
  await until(() => gate !== null);
  return gate!;
};

const renderTabBar = async (withRoutes: Routes = routes) => {
  const result = await render(TabBarHost, {
    providers: [provideRouter(withRoutes)],
  });
  const { container } = result;
  const host = result.componentRef.instance as TabBarHost;
  const router = result.componentRef.injector.get(Router);
  /**
   * An item's host is the accessibility element, named by its label.
   */
  const tab = (label: string) =>
    container.querySelector(`[accessibility-label^="${label}"]`)!;
  const isActive = (label: string) =>
    tab(label).getAttribute('accessibility-traits') === 'button,selected';
  await until(() => isActive('Home'));
  return {
    ...result,
    host,
    router,
    tab,
    isActive,
    item: (label: string) =>
      host.items().find((item) => item.label() === label)!,
    labelOf: (label: string) =>
      Array.from(tab(label).querySelectorAll('text')).find(
        (text) => text.textContent === label,
      )!,
    iconOf: (label: string) =>
      tab(label).querySelector('svg')!.getAttribute('content') ?? '',
    page: () =>
      Array.from(container.querySelectorAll('text'))
        .map((text) => text.textContent ?? '')
        .find((text) => text.endsWith(' page')),
  };
};

describe('UiTabBar', () => {
  // Item and page selectors aren't Lynx elements, so the renderer falls back
  // to a <view> for each and warns.
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('lays the bar out as a row above the bottom safe area', async () => {
    const { container, componentRef } = await render(UiTabBar);
    // Rendered on its own, the bar's host is the root the test renders into.
    const bar = container;
    // UIKit's tab bar trait is on the row of tabs, not on the bar around it:
    // VoiceOver takes each view directly in a tab bar for a tab, and read
    // the row as an unlabeled button over the whole bar.
    expect(bar.getAttribute('accessibility-traits')).toBeNull();
    expect(bar.firstElementChild?.getAttribute('accessibility-traits')).toBe(
      'tabbar',
    );
    expect(bar.classList).toContain('flex-row');
    expect(bar.classList).toContain('pb-safe');
    expect(bar.classList).toContain('border-t');

    componentRef.setInput('class', 'border-t-0');
    await waitForUpdate();
    expect(bar.classList).toContain('border-t-0');
    expect(bar.classList).not.toContain('border-t');
  });

  it('draws an icon and a label in each tab', async () => {
    const { tab, labelOf, iconOf } = await renderTabBar();
    for (const label of ['Home', 'Inbox', 'Profile']) {
      expect(labelOf(label)).toBeTruthy();
      expect(iconOf(label)).toContain('<svg');
      // Each tab is one button for a screen reader, and takes an equal share
      // of the row.
      expect(tab(label).getAttribute('accessibility-element')).toBe('true');
      expect(tab(label).classList).toContain('flex-1');
      // The label is in the tab's own, so it isn't read again after it
      // (Android doesn't take an element's children as part of it).
      expect(labelOf(label).getAttribute('accessibility-element')).toBe(
        'false',
      );
    }
  });

  it('marks the tab of the current route as selected, in the primary color', async () => {
    const { isActive, labelOf, iconOf } = await renderTabBar();
    expect(isActive('Home')).toBe(true);
    expect(labelOf('Home').classList).toContain('text-primary');
    expect(iconOf('Home')).toContain(PRIMARY);

    expect(isActive('Inbox')).toBe(false);
    expect(labelOf('Inbox').classList).toContain('text-muted-foreground');
    expect(iconOf('Inbox')).toContain(MUTED_FOREGROUND);
  });

  it('reads to a screen reader as a tab bar, the current tab selected', async () => {
    const { getByRole, queryByRole } = await renderTabBar();
    expect(getByRole('tablist')).toBeTruthy();
    expect(getByRole('button', { name: 'Home', selected: true })).toBeTruthy();
    expect(queryByRole('button', { name: 'Inbox', selected: true })).toBeNull();
  });

  it('navigates on a tap, and moves the selection to the tapped tab', async () => {
    const { tab, isActive, page, labelOf, item } = await renderTabBar();
    const pressed = vi.fn();
    item('Inbox').pressed.subscribe(pressed);
    expect(page()).toBe('Home page');

    fireEvent.tap(tab('Inbox'));

    await until(() => page() === 'Inbox page');
    expect(isActive('Inbox')).toBe(true);
    expect(labelOf('Inbox').classList).toContain('text-primary');
    // `exact` keeps "/" from matching every route.
    expect(isActive('Home')).toBe(false);
    expect(labelOf('Home').classList).toContain('text-muted-foreground');
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  it('keeps a tab selected on the routes under it', async () => {
    const { router, isActive, page } = await renderTabBar();
    await router.navigateByUrl('/inbox/7');
    await until(() => page() === 'Inbox page');
    expect(isActive('Inbox')).toBe(true);
    expect(isActive('Home')).toBe(false);
  });

  it("navigates with the item's RouterLink options", async () => {
    const { router, tab, isActive } = await renderTabBar();
    fireEvent.tap(tab('Profile'));
    await until(() => router.url === '/profile?tab=posts');
    expect(isActive('Profile')).toBe(true);
  });

  it('emits pressed for a tap on the selected tab too', async () => {
    const { router, tab, item } = await renderTabBar();
    const pressed = vi.fn();
    item('Home').pressed.subscribe(pressed);
    fireEvent.tap(tab('Home'));
    await waitForUpdate();
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(router.url).toBe('/');
  });

  it("shows a badge over the icon, and says it after the tab's name", async () => {
    const { host, tab } = await renderTabBar();
    const badge = () =>
      Array.from(tab('Inbox').querySelectorAll('text')).find(
        (text) => text.textContent !== 'Inbox',
      );
    expect(badge()).toBeUndefined();

    host.inboxBadge.set(3);
    await waitForUpdate();
    expect(badge()?.textContent).toBe('3');
    expect(badge()?.parentElement?.classList).toContain('bg-destructive');
    expect(tab('Inbox').getAttribute('accessibility-label')).toBe('Inbox, 3');
    expect(badge()?.getAttribute('accessibility-element')).toBe('false');

    host.inboxBadge.set('New');
    await waitForUpdate();
    expect(badge()?.textContent).toBe('New');

    // A count of 0 and an empty value show nothing, so a count binds as is.
    for (const empty of [0, '', null, undefined]) {
      host.inboxBadge.set(empty);
      await waitForUpdate();
      expect(badge()).toBeUndefined();
      expect(tab('Inbox').getAttribute('accessibility-label')).toBe('Inbox');
    }
  });

  it('shrinks a tab while it is pressed', async () => {
    const { tab } = await renderTabBar();
    const inbox = tab('Inbox') as HTMLElement;
    const scale = () => inbox.style.getPropertyValue('transform');

    fireEvent.touchstart(inbox);
    expect(scale()).toBe('scale(0.97)');
    fireEvent.touchend(inbox);
    expect(scale()).toBe('scale(1)');

    fireEvent.touchstart(inbox);
    // A scroll taking over cancels the touch.
    fireEvent.touchcancel(inbox);
    expect(scale()).toBe('scale(1)');

    // The web preview, in a browser, sends mouse events instead.
    fireEvent.mousedown(inbox);
    expect(scale()).toBe('scale(0.97)');
    fireEvent.mouseup(inbox);
    expect(scale()).toBe('scale(1)');
    fireEvent.mousedown(inbox);
    fireLynxEvent(inbox, 'mouseleave');
    expect(scale()).toBe('scale(1)');
  });

  it("merges an item's class with its own, the given class winning", async () => {
    const { host, tab } = await renderTabBar();
    expect(tab('Inbox').classList).toContain('pt-2');

    host.inboxClass.set('pt-3');
    await waitForUpdate();
    expect(tab('Inbox').classList).toContain('pt-3');
    expect(tab('Inbox').classList).not.toContain('pt-2');
  });

  // Angular gives a component's host every static attribute written on it,
  // so a bar or item that also styled a view inside its host applied the
  // class twice (issue #181).
  it('puts a class written on the bar or an item on that one element', async () => {
    const { container } = await render(StaticClassHost, {
      providers: [provideRouter(routes)],
    });
    expect([...container.querySelectorAll('.mt-1')]).toEqual([
      container.querySelector('[accessibility-traits="tabbar"]')!.parentElement,
    ]);
    expect([...container.querySelectorAll('.pt-4')]).toEqual([
      container.querySelector('[accessibility-label="Home"]'),
    ]);
  });
});

describe('UiTabBarItem tapped while its screen is built', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    gate = null;
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows selected from the tap, and stays selected as its screen comes', async () => {
    const { tab, isActive, labelOf, iconOf, page } =
      await renderTabBar(gatedRoutes);

    fireEvent.tap(tab('Inbox'));
    // Drawn by the tap itself, before the router goes on to build the
    // screen: no change detection has run since.
    expect(isActive('Inbox')).toBe(true);
    expect(labelOf('Inbox').classList).toContain('text-primary');
    expect(iconOf('Inbox')).toContain(PRIMARY);
    expect(isActive('Home')).toBe(false);
    expect(labelOf('Home').classList).toContain('text-muted-foreground');

    await waitForUpdate();
    expect(page()).toBe('Home page');
    expect(isActive('Inbox')).toBe(true);

    (await heldInbox()).open(true);
    await until(() => page() === 'Inbox page');
    expect(isActive('Inbox')).toBe(true);
    expect(isActive('Home')).toBe(false);
  });

  it('goes back to the tab the router shows when a guard turns the navigation down', async () => {
    const { tab, isActive, page } = await renderTabBar(gatedRoutes);

    fireEvent.tap(tab('Inbox'));
    expect(isActive('Inbox')).toBe(true);

    (await heldInbox()).open(false);
    await until(() => isActive('Home'));
    expect(isActive('Inbox')).toBe(false);
    expect(page()).toBe('Home page');
  });

  it("follows a guard's redirect to the tab it lands on", async () => {
    const { tab, isActive, page, router } = await renderTabBar(gatedRoutes);
    fireEvent.tap(tab('Inbox'));

    (await heldInbox()).open(router.parseUrl('/profile?tab=posts'));
    await until(() => page() === 'Profile page');
    await until(() => isActive('Profile'));
    expect(isActive('Inbox')).toBe(false);
  });

  it('goes back to the tab the router shows when the navigation fails', async () => {
    const { tab, isActive, page } = await renderTabBar(gatedRoutes);
    fireEvent.tap(tab('Inbox'));

    (await heldInbox()).fail(new Error('No inbox'));
    await until(() => isActive('Home'));
    expect(isActive('Inbox')).toBe(false);
    expect(page()).toBe('Home page');
  });

  it('shows the later of two taps, from its tap to its screen', async () => {
    const { tab, isActive, page } = await renderTabBar(gatedRoutes);
    fireEvent.tap(tab('Inbox'));
    fireEvent.tap(tab('Profile'));
    expect(isActive('Profile')).toBe(true);
    expect(isActive('Inbox')).toBe(false);

    // The inbox's navigation, canceled for the profile's, doesn't take the
    // mark back to Home on the way.
    for (let i = 0; i < 20 && page() !== 'Profile page'; i++) {
      await waitForUpdate();
      expect(isActive('Profile')).toBe(true);
      expect(isActive('Home')).toBe(false);
    }
    await until(() => page() === 'Profile page');
    expect(isActive('Profile')).toBe(true);
  });

  it('goes back to the tab the router shows for a tap on it', async () => {
    const { tab, isActive, page } = await renderTabBar(gatedRoutes);
    fireEvent.tap(tab('Inbox'));
    await heldInbox();
    // The router still shows Home, so it skips the tap's navigation, and
    // cancels the inbox's for it. Nothing is built: the next update shows
    // Home.
    fireEvent.tap(tab('Home'));
    await waitForUpdate();
    expect(isActive('Home')).toBe(true);
    expect(isActive('Inbox')).toBe(false);
    expect(page()).toBe('Home page');
  });

  it('shows the tab the router shows when markTapped finds no navigation under way', async () => {
    const { host, item, isActive } = await renderTabBar(gatedRoutes);
    host.bar().markTapped(item('Inbox'));
    expect(isActive('Inbox')).toBe(false);
    expect(isActive('Home')).toBe(true);
  });

  it('leaves the mark alone for a tap on the selected tab', async () => {
    const { tab, isActive, page } = await renderTabBar(gatedRoutes);
    fireEvent.tap(tab('Home'));
    expect(isActive('Home')).toBe(true);
    await waitForUpdate();
    expect(isActive('Home')).toBe(true);
    expect(page()).toBe('Home page');
  });
});

describe('UiTabBar in a stack', () => {
  /**
   * What a `<lynx-stack-outlet>` says through LynxStackChrome, as a test
   * sets it: a chrome of its own, which the bar's LynxStackBottomBar
   * follows. No page carries the bar here (no outlet does); a page that does
   * leaves it as it is at rest (see LynxStackBottomBar).
   */
  class TestChrome extends LynxStackChrome {
    override readonly bottomBarHidden = signal(false);
    override readonly bottomBarProgress = signal(0);
    override readonly bottomBarMotion = signal<StackBarMotion>({
      animation: 'ios',
      duration: 0,
      easing: 'linear',
      coveredX: -0.3,
    });
  }
  const chrome = new TestChrome();
  const IOS_PUSH: StackBarMotion = {
    animation: 'ios',
    duration: 350,
    easing: 'cubic-bezier(0.32, 0.68, 0.12, 1)',
    coveredX: -0.3,
  };
  const moveTo = async (
    progress: number,
    motion: Partial<StackBarMotion> = {},
    hidden = progress > 0,
  ) => {
    chrome.bottomBarHidden.set(hidden);
    chrome.bottomBarProgress.set(progress);
    chrome.bottomBarMotion.set({ ...IOS_PUSH, duration: 0, ...motion });
    await waitForUpdate();
  };
  const renderBar = async () => {
    const { container } = await render(UiTabBar, {
      providers: [{ provide: LynxStackChrome, useValue: chrome }],
    });
    // Rendered on its own, the bar's host is the root the test renders into.
    return {
      bar: container as HTMLElement,
      tabs: container.firstElementChild as HTMLElement,
    };
  };
  const style = (element: HTMLElement, name: string) =>
    element.style.getPropertyValue(name);

  afterEach(() => moveTo(0));

  it('stays under the outlet while nothing takes it away', async () => {
    const { bar, tabs } = await renderBar();
    expect(bar.classList).not.toContain('absolute');
    expect(style(bar, 'transform')).toBe('translateY(0%)');
    expect(tabs.getAttribute('user-interaction-enabled')).toBe('true');
  });

  it('lies over the bottom of the screen, and slides down off it where no page carries it', async () => {
    const { bar, tabs } = await renderBar();
    await moveTo(1, IOS_PUSH);
    expect(bar.classList).toContain('absolute');
    expect(bar.classList).toContain('bottom-0');
    expect(style(bar, 'transform')).toBe('translateY(100%)');
    expect(style(bar, 'transition')).toBe(
      'transform 350ms cubic-bezier(0.32, 0.68, 0.12, 1)',
    );
    expect(bar.getAttribute('accessibility-elements-hidden')).toBe('true');
    expect(tabs.getAttribute('user-interaction-enabled')).toBe('false');

    // Back under the outlet once it's back and still.
    await moveTo(0, IOS_PUSH);
    expect(bar.classList).toContain('absolute');
    await moveTo(0);
    expect(bar.classList).not.toContain('absolute');
  });

  it('slides down off the screen as Android pages move', async () => {
    const { bar } = await renderBar();
    await moveTo(0.4, { animation: 'material' }, true);
    expect(style(bar, 'transform')).toBe('translateY(40%)');
    expect(bar.classList).toContain('absolute');
    await moveTo(1, { animation: 'fade', duration: 250 });
    expect(style(bar, 'transition')).toBe('');
  });
});

describe("UiTabBarItem with an app's own svg", () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const renderSvg = async () => {
    const { container } = await render(SvgHost, {
      providers: [provideRouter(routes)],
    });
    const tab = (label: string) =>
      container.querySelector(`[accessibility-label="${label}"]`)!;
    const isActive = (label: string) =>
      tab(label).getAttribute('accessibility-traits') === 'button,selected';
    await until(() => isActive('Home'));
    return {
      tab,
      isActive,
      iconOf: (label: string) =>
        tab(label).querySelector('svg')!.getAttribute('content') ?? '',
    };
  };

  it("draws the mark in the tab's color for its state, as the set's icons are drawn", async () => {
    const { tab, isActive, iconOf } = await renderSvg();
    expect(iconOf('Home')).toContain('d="M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0Z"');
    expect(iconOf('Home')).toContain(`fill="${PRIMARY}"`);
    expect(iconOf('Home')).not.toContain('currentColor');
    expect(iconOf('Inbox')).toContain(`fill="${MUTED_FOREGROUND}"`);

    // The selection moves the color with it.
    fireEvent.tap(tab('Inbox'));
    await until(() => isActive('Inbox'));
    expect(iconOf('Inbox')).toContain(`fill="${PRIMARY}"`);
    expect(iconOf('Home')).toContain(`fill="${MUTED_FOREGROUND}"`);
  });

  // The web preview draws the markup as an image, which a browser leaves
  // blank without the namespace.
  it('adds the SVG namespace when the markup has none, and keeps colors written out', async () => {
    const { iconOf } = await renderSvg();
    expect(iconOf('Home')).toMatch(
      /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 16 16">/,
    );
    expect(iconOf('Profile')).toBe(TWO_COLOR_MARK);
  });
});

describe('UiTabBarItem without exactly one of icon and svg', () => {
  const NEITHER_OR_BOTH = new Error(
    '<ui-tab-bar-item> needs an icon or an svg, not both.',
  );

  /**
   * Renders the host, keeping the errors Angular reports: an error in change
   * detection goes to the app's ErrorHandler rather than out of render().
   */
  const renderIconOrSvg = async () => {
    const handleError = vi.fn();
    const result = await render(IconOrSvgHost, {
      providers: [
        provideRouter(routes),
        { provide: ErrorHandler, useValue: { handleError } },
      ],
    });
    return {
      host: result.componentRef.instance as IconOrSvgHost,
      handleError,
    };
  };

  it('reports an error with both', async () => {
    const { host, handleError } = await renderIconOrSvg();
    expect(handleError).not.toHaveBeenCalled();

    host.svg.set(MARK);
    await waitForUpdate();
    expect(handleError).toHaveBeenCalledWith(NEITHER_OR_BOTH);
  });

  it('reports an error with neither', async () => {
    const { host, handleError } = await renderIconOrSvg();
    host.icon.set(undefined);
    await waitForUpdate();
    expect(handleError).toHaveBeenCalledWith(NEITHER_OR_BOTH);
  });
});
