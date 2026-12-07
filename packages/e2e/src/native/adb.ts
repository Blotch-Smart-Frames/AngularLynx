import { setTimeout as delay } from 'node:timers/promises';

import type { RunResult } from '../process.ts';

/**
 * What adb's daemon on the device prints when it can't start a process for
 * `adb shell`: the command never ran, so running it again changes nothing
 * it did.
 */
const FORK_FAILED = /^error: fork failed/m;

/**
 * Runs `once` again, after `waitMs`, while it fails because adb's daemon
 * couldn't start the command, up to `attempts` runs in all; any other result
 * is returned as it is.
 *
 * On run 47591336022 (#1250, issue #1255) the `pm revoke` right after
 * `adb install -r` printed "error: fork failed: Out of memory" and exited with
 * 126: the emulator had no memory to start `pm` with just after the install.
 * That failed the whole Android job before any flow ran, though the install
 * had succeeded and the same command passed on the job's next attempt.
 */
export const retryAdbForkFailure = async (
  once: () => Promise<RunResult>,
  { attempts = 5, waitMs = 2_000 }: { attempts?: number; waitMs?: number } = {},
): Promise<RunResult> => {
  for (let attempt = 1; ; attempt++) {
    const result = await once();
    if (
      result.code === 0 ||
      attempt >= attempts ||
      !FORK_FAILED.test(result.output)
    ) {
      return result;
    }
    console.log(
      `! adb's daemon couldn't start the command (fork failed); trying again in ${waitMs / 1000}s.`,
    );
    await delay(waitMs);
  }
};
