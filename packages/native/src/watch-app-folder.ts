import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

import { type ListedFile, listVisibleFiles } from './files.ts';
import type { Platform } from './generate.ts';
import { NativeConfigError, type WatchAppOptions } from './options.ts';

/** One platform's folder of the watch app `watchApp` names. */
export type WatchAppFolder = {
  /** The folder as angular.json has it: `native/watch/ios`. */
  readonly source: string;
  readonly files: readonly ListedFile[];
};

const PLATFORMS: Record<
  Platform,
  { readonly app: string; readonly code: string; readonly sources: RegExp }
> = {
  ios: { app: 'the Apple Watch app', code: 'Swift', sources: /\.swift$/ },
  android: {
    app: 'the Wear OS app',
    code: 'Kotlin',
    sources: /\.(kt|java)$/,
  },
};

/**
 * A platform's folder of the watch app, or undefined for an app without
 * `watchApp`'s `path`, or whose folder only has the other platform's.
 *
 * @throws NativeConfigError for a folder with nothing to build.
 */
export const watchAppFolder = (
  watchApp: boolean | WatchAppOptions,
  projectRoot: string,
  platform: Platform,
): WatchAppFolder | undefined => {
  if (typeof watchApp === 'boolean') return undefined;
  const isFolder = (folder: string) =>
    existsSync(folder) && statSync(folder).isDirectory();
  const root = path.resolve(projectRoot, watchApp.path);
  if (!isFolder(root)) {
    throw new NativeConfigError(
      `watchApp has the path ${watchApp.path}, which is not a folder. Give the watch app's, relative to the project root.`,
    );
  }
  const folder = path.join(root, platform);
  if (!isFolder(folder)) {
    if (isFolder(path.join(root, platform === 'ios' ? 'android' : 'ios'))) {
      return undefined;
    }
    throw new NativeConfigError(
      `${watchApp.path}, which watchApp names, has no ios folder with an Apple Watch app in Swift, and no android folder with a Wear OS app in Kotlin.`,
    );
  }
  const source = path.posix.join(watchApp.path, platform);
  const files = listVisibleFiles(folder);
  const { app, code, sources } = PLATFORMS[platform];
  if (!files.some(({ relative }) => sources.test(relative))) {
    throw new NativeConfigError(
      `${source} has no ${code} in it, which ${app} is made of. To only talk to a watch app you build elsewhere, set watchApp to true.`,
    );
  }
  return { source, files };
};
