import { iosWatchApp } from './ios/watch-app.ts';
import { resolveWatchApp } from './options.ts';

/**
 * Checks angular.json's `watchApp` and the folder it names, with no native
 * project to build.
 */
export const readWatchApp = (value: unknown, projectRoot: string): void => {
  iosWatchApp({ watchApp: resolveWatchApp(value) }, projectRoot);
};
