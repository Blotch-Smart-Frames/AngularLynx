import path from 'node:path';

import { removeMarkedLines, removeTemplateFiles } from '../features.ts';

const SHELL_SOURCES = 'app/src/main/java/dev/angularlynx/shell';

/** What puts a widget's or a live activity's route in the intent of its tap. */
export const ANDROID_ROUTE_TAP_SOURCE = `${SHELL_SOURCES}/RouteTap.kt`;

/**
 * The files whose lines between `// angular-lynx:route-taps` markers take that
 * route to the router.
 */
export const ANDROID_ROUTE_TAP_MARKED: readonly string[] = [
  `${SHELL_SOURCES}/MainActivity.kt`,
  `${SHELL_SOURCES}/ShortcutsModule.kt`,
];

/** Takes the code out of an app with nothing of the kind to tap. */
export const leaveOutRouteTaps = (dir: string): void => {
  removeTemplateFiles(dir, [ANDROID_ROUTE_TAP_SOURCE]);
  for (const file of ANDROID_ROUTE_TAP_MARKED) {
    removeMarkedLines(path.join(dir, file), 'route-taps');
  }
};
