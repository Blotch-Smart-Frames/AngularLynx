import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/** A file found by {@link listFiles}. */
export type ListedFile = {
  /** Its path under the listed folder, with `/` between the parts. */
  readonly relative: string;
  readonly absolute: string;
};

/**
 * Every file under `dir`, sorted by name, so a hash of them doesn't depend
 * on the file system's order. A symbolic link is followed, so a linked folder
 * is listed as the folder it points at rather than read as a file.
 *
 * @param dir - The folder to list.
 * @param prefix - The relative path of `dir` itself, for the recursion.
 */
export const listFiles = (dir: string, prefix = ''): ListedFile[] =>
  readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const relative = path.posix.join(prefix, entry.name);
      const absolute = path.join(dir, entry.name);
      const isDirectory = entry.isSymbolicLink()
        ? statSync(absolute).isDirectory()
        : entry.isDirectory();
      return isDirectory
        ? listFiles(absolute, relative)
        : [{ relative, absolute }];
    });
