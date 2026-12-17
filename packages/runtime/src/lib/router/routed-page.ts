import type { Renderer2 } from '@angular/core';

/**
 * The class a stack or tab outlet gives each routed component's host. The
 * build's `routed-page.css` (in `@blotch/angular-lynx-build`'s rsbuild plugin)
 * gives it `flex: 1`, so the page fills its frame, a flex column, and a
 * screen's `h-full` or `height: 100%` has a height to resolve against. A
 * class rule, which the build adds before the app's stylesheets: any `flex`
 * the app gives the host (a class, `:host`, or inline) wins.
 */
export const ROUTED_PAGE_CLASS = 'angular-lynx-page';

/**
 * Puts a routed component's host in its page's frame, with
 * {@link ROUTED_PAGE_CLASS}.
 */
export const putInFrame = (
  renderer: Renderer2,
  frame: unknown,
  host: unknown,
): void => {
  renderer.addClass(host, ROUTED_PAGE_CLASS);
  renderer.appendChild(frame, host);
};
