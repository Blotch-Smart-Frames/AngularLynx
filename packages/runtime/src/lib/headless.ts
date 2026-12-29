/**
 * Whether the shell started the app for a background refresh, with no screen,
 * which its `headless` prop says from the app's first line. No component is
 * made then, and the person may open the app, in a page of its own, before
 * this one ends. So it leaves what waits in the shell for the app, such as
 * the notification the person tapped, to the one they see.
 */
export const isHeadless = (): boolean =>
  typeof lynx !== 'undefined' &&
  (lynx.__globalProps as { headless?: unknown } | undefined)?.headless === true;
