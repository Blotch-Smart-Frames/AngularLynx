import { describe, expect, it } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';

const packageDir = join(import.meta.dirname, '..');
const { bin } = JSON.parse(
  readFileSync(join(packageDir, 'package.json'), 'utf8'),
) as { bin: { dolan: string } };
const binPath = join(packageDir, bin.dolan);

// npm links a workspace's bin into node_modules/.bin when it installs, and
// makes the file executable then. A bin under dist/ breaks both in this repo:
// in a fresh clone dist/ isn't built yet, so npm links nothing and the
// examples' `dolan update` fails with `dolan: not found`; and a build that
// writes dist/index.js again (or turbo replaying one from its cache) leaves
// it without its executable bit, so it fails with `Permission denied`.
describe("dolan's bin", () => {
  it('is a committed file outside dist/, so npm links it before any build', () => {
    expect(normalize(bin.dolan).startsWith(`dist${sep}`)).toBe(false);
    expect(statSync(binPath).isFile()).toBe(true);
  });

  // Windows has no POSIX execute bit to read; git keeps the file's mode there.
  it.skipIf(process.platform === 'win32')('is executable', () => {
    expect(statSync(binPath).mode & 0o111).toBe(0o111);
  });

  it('runs the built CLI', () => {
    const source = readFileSync(binPath, 'utf8');
    // .gitattributes keeps it LF on every checkout; a CRLF shebang can't run.
    expect(source.startsWith('#!/usr/bin/env node\n')).toBe(true);
    expect(source).toContain("import '../dist/index.js';");
  });
});
