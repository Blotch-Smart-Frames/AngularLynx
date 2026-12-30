/**
 * The pages that describe something npm's latest version doesn't have yet,
 * since the website deploys with every merge and npm only with a release.
 * Each gets a note at its top: `all` for a page that's new as a whole,
 * `android` for one whose Android part is.
 *
 * Add a page here in the change that adds the feature. A release empties the
 * list, which takes the note off every page: `UNRELEASED = {}`.
 */
export const UNRELEASED: Readonly<Record<string, 'all' | 'android'>> = {};
