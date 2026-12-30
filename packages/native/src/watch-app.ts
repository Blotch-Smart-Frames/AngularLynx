import { androidWatchApp } from './android/watch-app.ts';
import { iosWatchApp } from './ios/watch-app.ts';
import { resolveWatchApp } from './options.ts';

/**
 * Checks angular.json's `watchApp` and the folder it names, with no native
 * project to build.
 *
 * @param buildNumber - The phone app's, which the Wear OS app's is made from.
 */
export const readWatchApp = (
  value: unknown,
  projectRoot: string,
  buildNumber = 1,
): void => {
  const watchApp = resolveWatchApp(value);
  iosWatchApp({ watchApp }, projectRoot);
  androidWatchApp({ watchApp, buildNumber }, projectRoot);
};
