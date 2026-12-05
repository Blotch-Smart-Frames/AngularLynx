// Writes a generated project into a folder that already holds an earlier
// render of it, for build-ios.mjs. Its own module, with only Node's built-ins,
// so sync-project.test.mjs can run it without the app's dependencies.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

/**
 * Makes `dir` hold `files` (relative path → contents). Only files whose
 * contents changed are written, so Xcode's incremental build state survives a
 * rebuild; files the template no longer has are removed, except what
 * buildNativeApp() adds: the bundle it copies into LynxBundle and the
 * Frameworks link it makes.
 *
 * The cleanup never leaves `dir`. A symlink is removed as a link, never
 * walked: the project's Frameworks is a link to the shared Lynx frameworks
 * cache, and before issue #1000 a copy of that link under another name was
 * followed and every file in the cache deleted, which broke every Lynx iOS
 * build on the Mac.
 *
 * @param {string} dir
 * @param {Map<string, Buffer>} files
 */
export const syncProject = (dir, files) => {
  for (const relative of listFiles(dir)) {
    if (!files.has(relative) && !keep(relative))
      rmSync(path.join(dir, relative), { force: true });
  }
  for (const [relative, contents] of files) {
    const target = path.join(dir, relative);
    // A link where the template has a file would be written through, into
    // whatever it points at: replace it with the file.
    if (isSymlink(target)) rmSync(target);
    else if (existsSync(target) && readFileSync(target).equals(contents))
      continue;
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, contents);
  }
};

/**
 * What buildNativeApp() adds to the project, which the template doesn't have.
 *
 * @param {string} relative
 */
const keep = (relative) =>
  relative.startsWith('LynxBundle/') || relative === 'Frameworks';

/**
 * Whether `file` is a symlink, without following it.
 *
 * @param {string} file
 */
const isSymlink = (file) =>
  lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

/**
 * Every file and symlink under `dir`, relative to it. lstat, not stat, so a
 * link to a folder is listed as the link and not descended into.
 *
 * @param {string} dir
 * @returns {string[]}
 */
export const listFiles = (dir, prefix = '') => {
  const absolute = path.join(dir, prefix);
  if (!existsSync(absolute)) return [];
  return readdirSync(absolute).flatMap((name) => {
    const relative = path.posix.join(prefix, name);
    return lstatSync(path.join(dir, relative)).isDirectory()
      ? listFiles(dir, relative)
      : [relative];
  });
};
