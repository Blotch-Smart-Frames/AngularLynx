import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// `@blotch/angular-lynx/tsconfig.shared.json` is for a library of stores and
// services that a web app and an AngularLynx app both import. It types that
// library against what Lynx's main thread has (main-thread-globals.d.ts)
// rather than the DOM, so a browser-only API is a type error there instead of
// a crash on a phone. These tests type-check a small such library
// (test-fixtures/shared-library) the way its own tsconfig.json would, through
// the package's exports, as a library installed beside the runtime does.

const runtime = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = join(runtime, 'test-fixtures/shared-library');

type CompilerOptionsJson = Record<string, unknown>;

/**
 * Type-checks the fixture library with `files` added to its `src` folder, and
 * returns the configuration's errors and each file's diagnostics as text.
 */
const typeCheck = (
  files: Record<string, string>,
  compilerOptions: CompilerOptionsJson = {},
) => {
  const configPath = join(fixture, 'tsconfig.json');
  const { config } = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(
    {
      ...config,
      compilerOptions: { ...config.compilerOptions, ...compilerOptions },
    },
    ts.sys,
    fixture,
    undefined,
    configPath,
  );
  const added = new Map(
    Object.entries(files).map(([name, text]) => [
      join(fixture, 'src', name),
      text,
    ]),
  );
  const host = ts.createCompilerHost(parsed.options);
  const { fileExists, getSourceFile, readFile } = host;
  host.fileExists = (name) => added.has(name) || fileExists(name);
  host.readFile = (name) => added.get(name) ?? readFile(name);
  host.getSourceFile = (name, language, ...rest) => {
    const text = added.get(name);
    return text === undefined
      ? getSourceFile(name, language, ...rest)
      : ts.createSourceFile(name, text, language);
  };
  const program = ts.createProgram(
    [...parsed.fileNames, ...added.keys()],
    parsed.options,
    host,
  );
  const byFile = new Map<string, string[]>();
  for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
    const file = diagnostic.file
      ? diagnostic.file.fileName.slice(fixture.length + 1)
      : '(global)';
    const messages = byFile.get(file) ?? [];
    messages.push(
      ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
    );
    byFile.set(file, messages);
  }
  return {
    configErrors: parsed.errors.map((error) =>
      ts.flattenDiagnosticMessageText(error.messageText, '\n'),
    ),
    byFile,
  };
};

/**
 * Browser APIs that Lynx's main thread doesn't have, or has with less than
 * the web's version, each with what TypeScript says about it under the
 * preset. Checked on Lynx 4.1's main thread on iOS and Android.
 */
const DISALLOWED: Record<string, { code: string; error: string }> = {
  document: {
    code: `document.querySelector('view');`,
    error: `Cannot find name 'document'`,
  },
  window: { code: `window.innerWidth;`, error: `Cannot find name 'window'` },
  navigator: {
    code: `navigator.userAgent;`,
    error: `Cannot find name 'navigator'`,
  },
  localStorage: {
    code: `localStorage.getItem('token');`,
    error: `Cannot find name 'localStorage'`,
  },
  getComputedStyle: {
    code: `getComputedStyle({});`,
    error: `Cannot find name 'getComputedStyle'`,
  },
  structuredClone: {
    code: `structuredClone({ a: 1 });`,
    error: `Cannot find name 'structuredClone'`,
  },
  EventTarget: {
    code: `new EventTarget();`,
    error: `Cannot find name 'EventTarget'`,
  },
  FormData: { code: `new FormData();`, error: `Cannot find name 'FormData'` },
  WebSocket: {
    code: `new WebSocket('wss://example.com');`,
    error: `Cannot find name 'WebSocket'`,
  },
  XMLHttpRequest: {
    code: `new XMLHttpRequest();`,
    error: `Cannot find name 'XMLHttpRequest'`,
  },
  Float16Array: {
    code: `new Float16Array(1);`,
    error: `Cannot find name 'Float16Array'`,
  },
  Atomics: { code: `Atomics.notify;`, error: `Cannot find name 'Atomics'` },
  getRandomValues: {
    code: `crypto.getRandomValues(new Uint8Array(4));`,
    error: `Property 'getRandomValues' does not exist on type 'Crypto'`,
  },
  'AbortSignal.timeout': {
    code: `AbortSignal.timeout(1000);`,
    error: `Property 'timeout' does not exist`,
  },
  'console.assert': {
    code: `console.assert(true);`,
    error: `Property 'assert' does not exist on type 'Console'`,
  },
  'setTimeout arguments': {
    code: `setTimeout((name: string) => name, 0, 'Ada');`,
    error: `Expected 1-2 arguments, but got 3`,
  },
  'Error cause': {
    code: `new Error('Failed', { cause: 1 });`,
    error: `Expected 0-1 arguments, but got 2`,
  },
  'resizable ArrayBuffer': {
    code: `new ArrayBuffer(8, { maxByteLength: 16 });`,
    error: `Expected 0-1 arguments, but got 2`,
  },
  'TextDecoder label': {
    code: `new TextDecoder('utf-16le');`,
    error: `'"utf-16le"' is not assignable`,
  },
  'a stream request body': {
    code: `fetch('https://example.com', { body: {} as ReadableStream });`,
    error: `is not assignable to type 'BodyInit | null | undefined'`,
  },
};

describe('tsconfig.shared.json', () => {
  it('type-checks a store that uses HttpClient, httpResource and the globals Lynx has', () => {
    const { configErrors, byFile } = typeCheck({});

    expect(configErrors).toEqual([]);
    expect(Object.fromEntries(byFile)).toEqual({});
  });

  it.each(Object.entries(DISALLOWED))(
    'makes %s a type error',
    (name, { code, error }) => {
      const file = `${name.replaceAll(/\W/g, '-')}.ts`;
      const { byFile } = typeCheck({ [file]: `export {};\n${code}\n` });

      expect(byFile.get(`src/${file}`)?.join('\n')).toContain(error);
    },
  );

  it('leaves the DOM to a library that sets its own lib and types', () => {
    // The way back to typing a library against the DOM: `types` and `lib`
    // in its own tsconfig.json replace the preset's.
    const { configErrors, byFile } = typeCheck(
      { 'dom.ts': `export const view = document.querySelector('view');\n` },
      { lib: ['ES2025', 'DOM'], types: [] },
    );

    expect(configErrors).toEqual([]);
    expect(Object.fromEntries(byFile)).toEqual({});
  });

  it('declares the globals checked on the main thread and nothing else', () => {
    // Each name here was checked with `typeof` on Lynx 4.1's main thread, on
    // iOS and Android. A global added to the declaration file needs the same
    // check before it's listed.
    const source = ts.createSourceFile(
      'main-thread-globals.d.ts',
      readFileSync(join(runtime, 'main-thread-globals.d.ts'), 'utf8'),
      ts.ScriptTarget.Latest,
    );
    const globals = source.statements.flatMap((statement) => {
      if (ts.isFunctionDeclaration(statement) && statement.name) {
        return [statement.name.text];
      }
      if (ts.isVariableStatement(statement)) {
        return statement.declarationList.declarations.map((declaration) =>
          declaration.name.getText(source),
        );
      }
      return [];
    });

    expect(new Set(globals)).toEqual(
      new Set([
        'console',
        'setTimeout',
        'setInterval',
        'clearTimeout',
        'clearInterval',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'requestIdleCallback',
        'cancelIdleCallback',
        'queueMicrotask',
        'performance',
        'AbortSignal',
        'AbortController',
        'URL',
        'URLSearchParams',
        'atob',
        'btoa',
        'DOMException',
        'TextEncoder',
        'TextDecoder',
        'crypto',
        'Blob',
        'ReadableStream',
        'Headers',
        'Request',
        'Response',
        'fetch',
      ]),
    );
  });
});
