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

/**
 * The permissions the app's own build asks for to read the photos on an
 * emulator whose `ro.build.version.sdk` is `sdk`, as PhotoStore.kt does.
 * `pm revoke` fails for any other, which that Android doesn't have or the
 * app doesn't declare for it. Ignoring those failures would hide a real one,
 * and an app that kept its access never shows the prompt.
 */
export const photoPermissions = (sdk: string): string[] => {
  const version = Number(sdk.trim() || NaN);
  if (!Number.isInteger(version)) {
    throw new Error(
      `The emulator's ro.build.version.sdk is ${JSON.stringify(sdk)}, not a number.`,
    );
  }
  if (version < 33) return ['android.permission.READ_EXTERNAL_STORAGE'];
  return [
    'android.permission.READ_MEDIA_IMAGES',
    ...(version < 34
      ? []
      : ['android.permission.READ_MEDIA_VISUAL_USER_SELECTED']),
  ];
};
