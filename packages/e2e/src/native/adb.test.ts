import { describe, expect, it, vi } from 'vitest';

import type { RunResult } from '../process.ts';
import { photoPermissions, retryAdbForkFailure } from './adb.ts';

/**
 * A run of `adb` that answers with each result in turn.
 */
const runs = (...results: RunResult[]) => {
  const once = vi.fn<() => Promise<RunResult>>();
  for (const result of results) once.mockResolvedValueOnce(result);
  return once;
};

// What the `pm revoke` printed on run 47591336022 (issue #1255).
const forkFailed: RunResult = {
  code: 126,
  output: 'error: fork failed: Out of memory\n',
};
const passed: RunResult = { code: 0, output: '' };

describe('retryAdbForkFailure', () => {
  it("runs a command again when adb's daemon couldn't start it", async () => {
    const once = runs(forkFailed, forkFailed, passed);
    await expect(retryAdbForkFailure(once, { waitMs: 0 })).resolves.toBe(
      passed,
    );
    expect(once).toHaveBeenCalledTimes(3);
  });

  it('gives up after its attempts, with the last failure', async () => {
    const once = runs(forkFailed, forkFailed, forkFailed);
    await expect(
      retryAdbForkFailure(once, { attempts: 3, waitMs: 0 }),
    ).resolves.toBe(forkFailed);
    expect(once).toHaveBeenCalledTimes(3);
  });

  it('returns any other failure at once, since the command may have run', async () => {
    const failed: RunResult = {
      code: 255,
      output: "Exception occurred while executing 'revoke'\n",
    };
    const once = runs(failed, passed);
    await expect(retryAdbForkFailure(once, { waitMs: 0 })).resolves.toBe(
      failed,
    );
    expect(once).toHaveBeenCalledTimes(1);
  });

  it('runs a command that passes once', async () => {
    const once = runs(passed);
    await expect(retryAdbForkFailure(once)).resolves.toBe(passed);
    expect(once).toHaveBeenCalledTimes(1);
  });
});

describe('photoPermissions', () => {
  const STORAGE = 'android.permission.READ_EXTERNAL_STORAGE';
  const IMAGES = 'android.permission.READ_MEDIA_IMAGES';
  const CHOSEN = 'android.permission.READ_MEDIA_VISUAL_USER_SELECTED';

  it('names only the ones that Android has', () => {
    expect(photoPermissions('29\n')).toEqual([STORAGE]);
    expect(photoPermissions('32\n')).toEqual([STORAGE]);
    expect(photoPermissions('33\n')).toEqual([IMAGES]);
    expect(photoPermissions('34\n')).toEqual([IMAGES, CHOSEN]);
    expect(photoPermissions('36\r\n')).toEqual([IMAGES, CHOSEN]);
  });

  it('fails when the emulator gives no version', () => {
    expect(() => photoPermissions('\n')).toThrow('not a number');
    expect(() => photoPermissions('error: closed')).toThrow('not a number');
  });
});
