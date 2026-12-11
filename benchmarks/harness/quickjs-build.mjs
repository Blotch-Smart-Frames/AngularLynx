// The QuickJS that node-mount.mjs --quickjs and node-scroll.mjs --quickjs run
// the main-thread script in, when they aren't given a qjs of their own.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// Bellard's QuickJS, at one commit, so that each machine times with the same
// interpreter. A newer QuickJS can change the times, but not between the two
// scripts of one comparison, which both run in the same one.
const QUICKJS_REPO = 'https://github.com/bellard/quickjs';
const QUICKJS_COMMIT = '1febd3c32a91a246a452428b33020a4a5ebc2c21';
// Git-ignored (harness/.gitignore).
const QUICKJS_DIR = path.join(HERE, '.quickjs');

/**
 * A path as the output gives it: from the working directory when it's under
 * it, and in full when it isn't.
 */
export const shown = (file) => {
  const relative = path.relative(process.cwd(), file);
  return relative.startsWith('..') ? file : relative;
};

/**
 * The qjs to run when none is given: QUICKJS_COMMIT of bellard/quickjs,
 * fetched and built into QUICKJS_DIR the first time, which takes a few
 * seconds (`make qjs`, with a C compiler and make).
 */
export const builtQuickJS = () => {
  const qjs = path.join(QUICKJS_DIR, 'qjs');
  const git = (...args) =>
    execFileSync('git', ['-C', QUICKJS_DIR, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    }).trim();
  if (existsSync(qjs) && git('rev-parse', 'HEAD') === QUICKJS_COMMIT) {
    return qjs;
  }
  console.error(
    `Building QuickJS ${QUICKJS_COMMIT.slice(0, 7)} into ${shown(QUICKJS_DIR)}`,
  );
  rmSync(QUICKJS_DIR, { recursive: true, force: true });
  mkdirSync(QUICKJS_DIR);
  git('init', '--quiet');
  git('fetch', '--quiet', '--depth', '1', QUICKJS_REPO, QUICKJS_COMMIT);
  git('checkout', '--quiet', 'FETCH_HEAD');
  execFileSync('make', ['qjs'], {
    cwd: QUICKJS_DIR,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return qjs;
};
