import path from 'node:path';

import { removeMarkedLines, removeTemplateFiles } from '../features.ts';

/**
 * The route of a tapped widget or Live Activity as WidgetKit carries it, which
 * the app and the extension that draws are both built from.
 */
export const IOS_ROUTE_TAP_SOURCE = 'WidgetLink.swift';

/**
 * The files whose lines between `// angular-lynx:route-taps` markers take that
 * route to the router.
 */
export const IOS_ROUTE_TAP_MARKED: readonly string[] = [
  'App/AppDelegate.swift',
  'App/LynxViewController.swift',
  'App/ShortcutsModule.swift',
];

/** Takes the code out of an app with nothing of the kind to tap. */
export const leaveOutRouteTaps = (dir: string): void => {
  removeTemplateFiles(dir, [`App/${IOS_ROUTE_TAP_SOURCE}`]);
  for (const file of IOS_ROUTE_TAP_MARKED) {
    removeMarkedLines(path.join(dir, file), 'route-taps');
  }
};
