import { InjectionToken } from '@angular/core';
/**
 * The frames of the stack pages and tabs the router has left, which stay in
 * the element tree: a covered page or another tab, kept for when the user
 * comes back, and a page on its way out. The outlet hides one only once its
 * transition ends, so until then nothing about its elements says it's going.
 */
const left = new WeakSet<object>();

/** @internal Notes that the router left the screen in `frame`. */
export const noteScreenLeft = (frame: object): void => void left.add(frame);

/** @internal Notes that the router shows the screen in `frame` again. */
export const noteScreenShown = (frame: object): void => void left.delete(frame);

/** @internal Whether `element` is the frame of a screen the router left. */
export const isLeftScreen = (element: object): boolean => left.has(element);

/**
 * @internal What tells the router's page now from any other. `provideRouter()`
 * provides it, so an app without routes doesn't bundle a router for it.
 */
export const CURRENT_PAGE = new InjectionToken<() => unknown>('CURRENT_PAGE');
