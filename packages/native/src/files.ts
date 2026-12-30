import { readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import { NativeConfigError } from './options.ts';

/** A file found by {@link listFiles}. */
export type ListedFile = {
  /** Its path under the listed folder, with `/` between the parts. */
  readonly relative: string;
  readonly absolute: string;
  /** Whether it's a folder, which only `folders` lists. */
  readonly folder?: true;
};

/**
 * Every file under `dir`, sorted by name, so a hash of them doesn't depend
 * on the file system's order. A symbolic link is followed, so a linked folder
 * is listed as the folder it points at rather than read as a file, and two
 * links to one folder list it twice.
 *
 * @param dir - The folder to list.
 * @param options - Whether to list each folder too, before its files, so
 *   an empty one counts.
 * @throws NativeConfigError for a link to a folder it is in, whose files
 *   would never end.
 */
export const listFiles = (
  dir: string,
  { folders = false }: { readonly folders?: boolean } = {},
): ListedFile[] => {
  const list = (
    folder: string,
    prefix: string,
    // The real path of each folder from `dir` down to this one, to the path
    // it was listed by.
    around: ReadonlyMap<string, string>,
  ): ListedFile[] =>
    readdirSync(folder, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))
      .flatMap((entry) => {
        const relative = path.posix.join(prefix, entry.name);
        const absolute = path.join(folder, entry.name);
        if (
          entry.isSymbolicLink()
            ? !statSync(absolute).isDirectory()
            : !entry.isDirectory()
        ) {
          return [{ relative, absolute }];
        }
        const real = realpathSync(absolute);
        const loop = around.get(real);
        if (loop !== undefined) {
          throw new NativeConfigError(
            `${relative} in ${dir} links to a folder it is in, ${loop}, so its files would never end. Link to a folder outside it.`,
          );
        }
        return [
          ...(folders ? [{ relative, absolute, folder: true as const }] : []),
          ...list(absolute, relative, new Map([...around, [real, absolute]])),
        ];
      });
  return list(dir, '', new Map([[realpathSync(dir), dir]]));
};

/**
 * {@link listFiles} without the hidden ones, such as Finder's `.DS_Store`,
 * which are nobody's code.
 */
export const listVisibleFiles = (dir: string): ListedFile[] =>
  listFiles(dir).filter(
    ({ relative }) => !relative.split('/').some((part) => part.startsWith('.')),
  );
