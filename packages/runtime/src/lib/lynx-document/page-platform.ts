import type { LynxElement } from '../lynx-element';

/** What every platform class starts with: `platform-ios`, `platform-web`. */
export const PLATFORM_CLASS_PREFIX = 'platform-';

/**
 * The page's class for a platform as Lynx reports it (LynxSystemInfo's
 * `platform`): `platform-` and the name in lower case, so `'iOS'` is
 * `platform-ios` and `'macOS'` `platform-macos`. Any name Lynx reports gets
 * one, a platform a later Lynx adds included, with anything a class name
 * can't hold turned into `-`. Undefined when Lynx reports none.
 */
export const platformClassOf = (
  platform: string | undefined,
): string | undefined => {
  const name = platform
    ?.toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-|-$/g, '');
  return name ? PLATFORM_CLASS_PREFIX + name : undefined;
};

/**
 * The platform Lynx reports. On the native main thread there is only
 * `lynx.SystemInfo`; Lynx for Web has the global (see LynxSystemInfo).
 */
const reportedPlatform = (): string | undefined => {
  const info =
    (typeof lynx !== 'undefined'
      ? (lynx as { SystemInfo?: { platform?: string } } | undefined)?.SystemInfo
      : undefined) ??
    (typeof SystemInfo !== 'undefined'
      ? (SystemInfo as { platform?: string } | undefined)
      : undefined);
  return info?.platform;
};

/**
 * Gives `page` its platform's class (platformClassOf), beside `dark`
 * (followColorScheme), so one bundle styles each platform its own way:
 *
 * ```css
 * page { --radius: 8px; }
 * page.platform-ios { --radius: 12px; }
 * ```
 *
 * The platform is known only at run time, as one bundle serves them all, and
 * Angular has no template for `page`, so nothing an app writes could put the
 * class there. A class on the app's root view instead would miss what's
 * appended to `page` beside it, such as an overlay.
 *
 * The platform never changes, so it's set once, before the app renders.
 */
export const markPlatform = (page: LynxElement): void => {
  const name = platformClassOf(reportedPlatform());
  if (name) page.setRuntimeClass(name, true);
};
