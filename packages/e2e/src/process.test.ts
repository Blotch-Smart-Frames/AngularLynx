import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { quoteForCmd, runAllowFailure, start } from './process.ts';

describe('quoteForCmd', () => {
  it('leaves package names, flags and paths as they are', () => {
    for (const arg of [
      'install',
      '--no',
      '--save-dev',
      '@blotch/angular-lynx-build',
      '@formatjs/intl-locale@5.4.2',
      '--registry=http://localhost:4873/',
      'D:\\a\\_temp\\angular-lynx-e2e-aHaIO7',
      'projects/e2e-prebuilt-library/tsconfig.json',
    ]) {
      expect(quoteForCmd(arg)).toBe(arg);
    }
  });

  // The install that failed the nightly run on Windows (issue #1257): cmd.exe
  // ran `^4.0.0 @formatjs/intl-locale@^5.4.2` as a second command, and took
  // `^` as its escape character.
  it("quotes a peer range's || and ^, so cmd.exe reads them as text", () => {
    expect(
      quoteForCmd('@formatjs/intl-getcanonicallocales@^3.3.0 || ^4.0.0'),
    ).toBe('"@formatjs/intl-getcanonicallocales@^3.3.0 || ^4.0.0"');
    expect(quoteForCmd('@formatjs/intl-locale@^5.4.2')).toBe(
      '"@formatjs/intl-locale@^5.4.2"',
    );
  });

  it("quotes cmd.exe's other operators, and spaces", () => {
    for (const arg of [
      'a&b',
      'a<b',
      'a>b',
      'a|b',
      'C:\\Program Files\\nodejs',
    ]) {
      expect(quoteForCmd(arg)).toBe(`"${arg}"`);
    }
  });

  it('doubles a quote inside, and keeps an empty argument', () => {
    expect(quoteForCmd('say "hi"')).toBe('"say ""hi"""');
    expect(quoteForCmd('')).toBe('""');
  });
});

// Without a shell (every platform but Windows), the arguments reach the
// program as they were given, so they mustn't be quoted.
describe.skipIf(process.platform === 'win32')('start without a shell', () => {
  it('passes a peer range on unchanged', async () => {
    const range = '@formatjs/intl-getcanonicallocales@^3.3.0 || ^4.0.0';
    const { child, output } = start(
      process.execPath,
      ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', range],
      { cwd: process.cwd(), echo: false },
    );
    await once(child, 'close');
    expect(JSON.parse(output())).toEqual([range]);
  });
});

// exitWhenDone() ends the process it runs in, so each case runs in a Node of
// its own.
describe.skipIf(process.platform === 'win32')('exitWhenDone', () => {
  const processModule = pathToFileURL(
    path.join(import.meta.dirname, 'process.ts'),
  ).href;
  const runScript = async (body: string) => {
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { exitWhenDone, start } from ${JSON.stringify(processModule)};\n${body}`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const [code] = await once(child, 'close');
    return { code: code as number, output };
  };
  const isRunning = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it('ends the run with its code once nothing is left, without waiting', async () => {
    const started = Date.now();
    const { code, output } = await runScript('exitWhenDone(4, 60_000);');
    expect(code).toBe(4);
    expect(output).toBe('');
    expect(Date.now() - started).toBeLessThan(30_000);
  });

  // The run that passed and then sat until CI's limit (#1311).
  it('names a command left running, stops it and ends the run anyway', async () => {
    const { code, output } = await runScript(`
      const { child } = start('sleep', ['30'], { cwd: process.cwd(), echo: false });
      console.log('pid ' + child.pid);
      exitWhenDone(0, 200);
    `);
    expect(code).toBe(0);
    expect(output).toContain('Stopping the commands still running: sleep 30.');
    expect(output).toContain('Exiting with code 0.');
    const pid = Number(/pid (\d+)/.exec(output)![1]);
    await expect.poll(() => isRunning(pid), { timeout: 5_000 }).toBe(false);
  });

  // The command itself exited, but a process it started still holds its
  // output open, so it's still running as far as exitWhenDone() can tell.
  it('stops what a command left running after the command exited', async () => {
    const { code, output } = await runScript(`
      start('sh', ['-c', 'sleep 30 & echo pid $!'], { cwd: process.cwd() });
      exitWhenDone(0, 500);
    `);
    expect(code).toBe(0);
    expect(output).toContain('Stopping the commands still running: sh -c');
    const pid = Number(/pid (\d+)/.exec(output)![1]);
    await expect.poll(() => isRunning(pid), { timeout: 5_000 }).toBe(false);
  });

  // A hung command can ignore SIGTERM. SIGKILL has to come before the run
  // exits, since nothing is left to send it after.
  it('kills a command that ignores SIGTERM before it exits', async () => {
    const { code, output } = await runScript(`
      start('sh', ['-c', "trap '' TERM; sleep 30 & echo pid $!; wait"], { cwd: process.cwd() });
      exitWhenDone(0, 500);
    `);
    expect(code).toBe(0);
    const pid = Number(/pid (\d+)/.exec(output)![1]);
    // Polled: a killed process stays a zombie, which signal 0 still finds,
    // until init reaps it.
    await expect.poll(() => isRunning(pid), { timeout: 5_000 }).toBe(false);
  }, 15_000);

  // The command closed, but a process in its group that ignores SIGTERM and
  // writes elsewhere is still running, so the command's 'close' doesn't mean
  // its group has ended.
  it('kills what ignores SIGTERM in a group whose command has closed', async () => {
    const { code, output } = await runScript(`
      start('sh', ['-c', "(trap '' TERM; exec sleep 30) >/dev/null 2>&1 & echo pid $!; exec sleep 60"], { cwd: process.cwd() });
      exitWhenDone(0, 500);
    `);
    expect(code).toBe(0);
    const pid = Number(/pid (\d+)/.exec(output)![1]);
    await expect.poll(() => isRunning(pid), { timeout: 5_000 }).toBe(false);
  }, 15_000);
});

describe.skipIf(process.platform === 'win32')(
  'runAllowFailure with stopOn',
  () => {
    // Prints a line every 50ms for 30 seconds, as a Maestro session prints a
    // result line per flow.
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const lines = [
      '-e',
      'let n = 0; const t = setInterval(() => console.log(`line ${++n}`), 50); setTimeout(() => clearInterval(t), 30_000);',
    ];

    it('stops the command at the line stopOn gives a reason for, with what it printed until then', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const result = await runAllowFailure(process.execPath, lines, {
        cwd: process.cwd(),
        echo: false,
        stopOn: (line) => (line === 'line 3' ? 'three lines' : undefined),
      });

      expect(result.stopped).toEqual({
        reason: 'three lines',
        output: expect.stringMatching(/^line 1\nline 2\nline 3\n/),
      });
      expect(result.stopped!.output).not.toContain('line 5');
      expect(result.timedOut).toBeUndefined();
      expect(console.error).toHaveBeenCalledWith(
        `\n! three lines; stopping \`${process.execPath}\`.`,
      );
    });

    it('lets the command finish when stopOn never gives a reason', async () => {
      const result = await runAllowFailure(
        process.execPath,
        ['-e', 'console.log("a"); console.log("b")'],
        { cwd: process.cwd(), echo: false, stopOn: () => undefined },
      );

      expect(result).toEqual({ code: 0, output: 'a\nb\n' });
    });
  },
);
