import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { appendFileSync } from 'node:fs';

/**
 * Thrown when an E2E check fails. The message must say what the user would
 * see go wrong and where to look, because CI logs are the only thing a
 * maintainer has when a nightly run fails.
 */
export class CheckError extends Error {
  override name = 'CheckError';
}

/** Fails the run with `message` unless `condition` holds. */
export const check: (
  condition: unknown,
  message: string,
) => asserts condition = (condition, message) => {
  if (!condition) {
    throw new CheckError(message);
  }
};

/** Prints a step heading so the CI log shows which step a failure is in. */
export const step = (title: string) => {
  console.log(`\n━━ ${title}`);
};

export type RunOptions = {
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  /** Every line of output is also appended here, for the failure artifacts. */
  readonly logFile?: string;
  /** Print output as it arrives. On by default so CI shows progress. */
  readonly echo?: boolean;
  /**
   * Kills the command, with its children, once it runs for `ms` without
   * printing a line that matches `progress` (or at all, without `progress`).
   * For commands that can hang outright, as Maestro did waiting on a device:
   * CI had no timeout of its own, so a hang ran until GitHub killed the job
   * hours later, with no logs to show for it.
   */
  readonly timeout?: {
    readonly ms: number;
    readonly progress?: RegExp;
  };
  /**
   * Called with each whole line of output. Once it returns a reason, the
   * command is stopped, with its children, as {@link timeout} stops it, and
   * {@link RunResult.stopped} says why. For a command whose output shows it
   * has stopped doing anything useful long before it would end: a Maestro
   * session on a device that every flow then fails on.
   */
  readonly stopOn?: (line: string) => string | undefined;
};

export type RunResult = {
  readonly code: number;
  /** stdout and stderr interleaved, as a user would see them in a terminal. */
  readonly output: string;
  /**
   * Set when {@link RunOptions.timeout} stopped the command, with what it had
   * printed by then. What it prints while it shuts down isn't a result: told
   * to stop, Maestro reported the flow it hung on, and every flow after it, as
   * failed.
   */
  readonly timedOut?: { readonly output: string };
  /**
   * Set when {@link RunOptions.stopOn} stopped the command: its reason, and
   * what the command had printed by then, for the same reason as
   * {@link timedOut}'s.
   */
  readonly stopped?: { readonly reason: string; readonly output: string };
};

// On Windows `npm` and `npx` are `.cmd` shims, which only start through a
// shell. Everywhere else, skipping the shell keeps arguments unmangled.
const useShell = process.platform === 'win32';

/** What cmd.exe leaves alone in an argument: no operator, escape or space. */
const PLAIN_CMD_ARGUMENT = /^[\w@/\\.:=+,-]+$/;

/**
 * `arg` as cmd.exe has to see it to pass it on whole. Node joins a shell
 * command's arguments with spaces and leaves the quoting to the caller, and
 * cmd.exe reads `|`, `&`, `<` and `>` as operators and `^` as its escape
 * character. An install of a peer range such as `^3.3.0 || ^4.0.0` lost
 * `^4.0.0` and every package after it to a second command, which failed the
 * nightly E2E run on Windows (issue #1257). Inside double quotes they're
 * plain characters, and the `.cmd` shims hand `%*` on with the quotes, which
 * the program's own argument parsing then takes off. A quote inside is
 * doubled, which keeps cmd.exe inside the quotes.
 */
export const quoteForCmd = (arg: string): string =>
  PLAIN_CMD_ARGUMENT.test(arg) ? arg : `"${arg.replaceAll('"', '""')}"`;

/**
 * The commands {@link start} started whose output is still open, for
 * {@link exitWhenDone} to name the ones that kept the run from ending.
 */
const running = new Map<ChildProcess, string>();

/** Starts a command without waiting for it, teeing its output to the log. */
export const start = (
  command: string,
  args: readonly string[],
  options: RunOptions,
): { child: ChildProcess; output: () => string } => {
  const display = [command, ...args].join(' ');
  if (options.logFile) {
    appendFileSync(options.logFile, `\n$ ${display}  (in ${options.cwd})\n`);
  }
  console.log(`$ ${display}`);

  const child = spawn(command, useShell ? args.map(quoteForCmd) : args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    shell: useShell,
    stdio: ['ignore', 'pipe', 'pipe'],
    // A process group lets `stop()` kill the whole tree. `npm start` runs
    // rspeedy through a shell, and killing only npm would leave the dev
    // server holding its port.
    detached: process.platform !== 'win32',
  });

  let output = '';
  const onData = (chunk: Buffer) => {
    const text = chunk.toString();
    output += text;
    if (options.echo !== false) {
      process.stdout.write(text);
    }
    if (options.logFile) {
      appendFileSync(options.logFile, text);
    }
  };
  child.stdout!.on('data', onData);
  child.stderr!.on('data', onData);
  running.set(child, display);
  const forget = () => running.delete(child);
  child.once('close', forget);
  child.once('error', forget);

  return { child, output: () => output };
};

/**
 * Kills a process started with {@link start}, including its children. With
 * `killAfterMs`, a process group still running that long after SIGTERM gets
 * SIGKILL: a hung program may never get to the end of its shutdown.
 */
export const stop = (
  child: ChildProcess,
  { killAfterMs }: { killAfterMs?: number } = {},
) => {
  // A command that has exited can still have a process in its group holding
  // its output open, which `running` knows by its 'close' not having come
  // yet: that group still gets the signal, or it outlives the run. The group
  // keeps the leader's PID while it has a member, so the signal can't reach
  // another process.
  if (
    child.pid === undefined ||
    (child.exitCode !== null && !running.has(child))
  ) {
    return;
  }
  try {
    if (process.platform === 'win32') {
      // Wait for taskkill: Windows won't delete a folder while a process
      // still has files open in it, so the work-dir cleanup right after
      // stopping Verdaccio failed with EPERM.
      spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
    } else {
      process.kill(-child.pid, 'SIGTERM');
      if (killAfterMs !== undefined) {
        const pid = child.pid;
        const timer = setTimeout(() => {
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {
            // The group ended after SIGTERM.
          }
        }, killAfterMs);
        child.once('close', () => clearTimeout(timer));
      }
    }
  } catch {
    // Already gone.
  }
};

/** How long {@link exitWhenDone} gives a command to end after SIGTERM. */
const EXIT_KILL_AFTER_MS = 5_000;

/**
 * Whether a process group still has a member, which signal 0 tests without
 * sending anything. Only ESRCH means it's gone: EPERM means a member exists
 * that this process can't signal.
 */
const groupExists = (pid: number) => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
};

/**
 * Ends the run with `code` once nothing is left for Node to wait on, as it
 * would by itself, or after `ms` if something still is. Then it says what was
 * left (Node's own list of what holds it open, and the commands {@link start}
 * started that are still running), stops those commands and exits anyway: the
 * run's result is already known. On #1311's run, the iOS Layer 6 printed that
 * it passed and then sat until the step's 40-minute limit failed it, after a
 * Maestro session in which the simulator had shut down by itself and been
 * restarted. Nothing it left was in the log.
 */
export const exitWhenDone = (code: number, ms: number) => {
  process.exitCode = code;
  setTimeout(() => {
    const commands = [...running.values()];
    console.warn(
      `\n! The run ended ${ms / 1000}s ago, but Node still waits on: ${process.getActiveResourcesInfo().join(', ') || 'nothing it lists'}.${commands.length > 0 ? ` Stopping the commands still running: ${commands.join('; ')}.` : ''} Exiting with code ${code}.`,
    );
    // Each command's process group, which stop() signals. On Windows,
    // taskkill has already forced the tree to end.
    const groups =
      process.platform === 'win32'
        ? []
        : [...running.keys()].flatMap((child) =>
            child.pid === undefined ? [] : [child.pid],
          );
    for (const child of running.keys()) {
      stop(child);
    }
    // A hung command can ignore SIGTERM, and its detached group would then
    // outlive the run, as would a process in it that ignores SIGTERM after
    // the command itself has closed. So it watches the groups, not the
    // commands, and sends SIGKILL to any left at the deadline: nothing can
    // send it once Node has exited.
    const deadline = Date.now() + EXIT_KILL_AFTER_MS;
    const exitOnceStopped = () => {
      const left = groups.filter(groupExists);
      if (left.length > 0 && Date.now() < deadline) {
        setTimeout(exitOnceStopped, 100);
        return;
      }
      for (const pid of left) {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          // The group ended in the meantime.
        }
      }
      process.exit(code);
    };
    exitOnceStopped();
  }, ms).unref();
};

/** Runs a command to completion and returns its exit code and output. */
export const runAllowFailure = (
  command: string,
  args: readonly string[],
  options: RunOptions,
): Promise<RunResult> => {
  const { child, output } = start(command, args, options);
  const { timeout, stopOn } = options;
  let timedOut: RunResult['timedOut'];
  let stopped: RunResult['stopped'];
  let timer: NodeJS.Timeout | undefined;
  const watch = (ms: number, message: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = { output: output() };
      console.error(`\n! \`${command}\` ${message}; stopping it.`);
      stop(child, { killAfterMs: 10_000 });
    }, ms);
  };
  const { ms, progress } = timeout ?? {};
  const limit = `${Math.round((ms ?? 0) / 1000)}s`;
  if (ms !== undefined) {
    watch(ms, progress ? `made no progress for ${limit}` : `ran for ${limit}`);
  }
  if ((ms !== undefined && progress) || stopOn) {
    // Whole lines only: a line can arrive split across chunks.
    let partial = '';
    const onData = (chunk: Buffer) => {
      const lines = (partial + chunk.toString()).split('\n');
      partial = lines.pop()!;
      // Once stopped, a command's output no longer counts: what it prints
      // while it shuts down isn't progress, nor a reason to stop it again.
      if (timedOut || stopped) {
        return;
      }
      if (
        ms !== undefined &&
        progress &&
        lines.some((line) => progress.test(line))
      ) {
        watch(ms, `made no progress for ${limit}`);
      }
      for (const line of lines) {
        const reason = stopOn?.(line);
        if (reason !== undefined) {
          clearTimeout(timer);
          stopped = { reason, output: output() };
          console.error(`\n! ${reason}; stopping \`${command}\`.`);
          stop(child, { killAfterMs: 10_000 });
          return;
        }
      }
    };
    child.stdout!.on('data', onData);
    child.stderr!.on('data', onData);
  }
  return new Promise((resolve, reject) => {
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, output: output(), timedOut, stopped });
    });
  });
};

/**
 * Runs a command and fails the run if it exits non-zero. Most E2E steps go
 * through here. Its exit code alone proves little (`ng add` exited 0 on
 * 22.2.1 while doing nothing), so callers check the files it produced too.
 */
export const run = async (
  command: string,
  args: readonly string[],
  options: RunOptions,
): Promise<RunResult> => {
  const result = await runAllowFailure(command, args, options);
  check(
    result.code === 0,
    `\`${[command, ...args].join(' ')}\` exited with code ${result.code}. Its output is above.`,
  );
  return result;
};

/** Waits until `predicate` returns true, polling every `intervalMs`. */
export const waitFor = async (
  description: string,
  predicate: () => boolean | Promise<boolean>,
  { timeoutMs, intervalMs = 500 }: { timeoutMs: number; intervalMs?: number },
) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new CheckError(
    `Timed out after ${timeoutMs / 1000}s waiting for ${description}.`,
  );
};
