/**
 * The pages that describe something npm's latest version doesn't have yet,
 * since the website deploys with every merge and npm only with a release.
 * Each gets a note at its top: `all` for a page that's new as a whole,
 * `android` for one whose Android part is.
 *
 * Add a page here in the change that adds the feature. A release empties the
 * list, which takes the note off every page: `UNRELEASED = {}`.
 */
export const UNRELEASED: Readonly<Record<string, 'all' | 'android'>> = {
  '/api/angular-lynx/accounts/games': 'all',
  '/api/angular-lynx/accounts/pay': 'all',
  '/api/angular-lynx/accounts/wallet-passes': 'all',
  '/api/angular-lynx/device/live-activities': 'all',
  '/api/angular-lynx/device/watch-app': 'all',
  '/api/angular-lynx/device/weather': 'all',
  '/api/angular-lynx/device/widgets': 'all',
  '/api/angular-lynx/media/now-playing': 'all',
  '/api/angular-lynx/synced-storage': 'all',
  '/api/elements/add-to-wallet-button': 'all',
  '/api/elements/map-view': 'all',
  '/api/elements/pay-button': 'all',
  '/api/testing-library/fakes/games': 'all',
  '/guide/native-apps/watch-app': 'all',
  '/api/angular-lynx/media/health': 'android',
  '/api/angular-lynx/media/photo-albums': 'android',
  '/api/angular-lynx/media/reminders': 'android',
};
