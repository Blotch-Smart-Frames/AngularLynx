import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type * as TypescriptModule from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readProjectFileNames } from './project-file-names';

// A controllable flag lets a single test force ts.parseJsonConfigFileContent to
// throw so the defensive catch is exercised, while every other test keeps the
// real TypeScript behavior. We can't vi.spyOn a native ESM export (its module
// namespace is frozen), and no malformed tsconfig on disk makes TypeScript throw
// — it always returns diagnostics instead — so replacing the module and
// delegating to the original by default is the only way to reach the catch.
const parseState = vi.hoisted(() => ({ shouldThrow: false }));

vi.mock('typescript', async (importOriginal) => {
  const actual = await importOriginal<typeof TypescriptModule>();
  return {
    ...actual,
    default: actual,
    parseJsonConfigFileContent: (
      ...args: Parameters<typeof actual.parseJsonConfigFileContent>
    ): ReturnType<typeof actual.parseJsonConfigFileContent> => {
      if (parseState.shouldThrow) {
        throw new Error('boom');
      }
      return actual.parseJsonConfigFileContent(...args);
    },
  };
});

describe('readProjectFileNames', () => {
  let root: string;

  const write = (rel: string, contents: string): string => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents);
    return full;
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-files-'));
  });

  afterEach(() => {
    parseState.shouldThrow = false;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('lists the files the tsconfig includes, without the excluded ones', () => {
    const app = write('src/app.ts', 'export class App {}');
    const main = write('src/main.ts', 'export {};');
    write('src/app.spec.ts', 'export {};');
    const tsconfig = write(
      'tsconfig.app.json',
      JSON.stringify({
        include: ['src/**/*.ts'],
        exclude: ['src/**/*.spec.ts'],
      }),
    );

    expect(readProjectFileNames(tsconfig).sort()).toEqual([app, main]);
  });

  it('returns no files when the tsconfig cannot be parsed', () => {
    const tsconfig = write('tsconfig.json', '{}');
    parseState.shouldThrow = true;

    expect(readProjectFileNames(tsconfig)).toEqual([]);
  });
});
