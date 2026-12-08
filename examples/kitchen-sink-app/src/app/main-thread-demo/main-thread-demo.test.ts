import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnce } from '../../test-utils/render-once';
import { MainThreadDemo } from './main-thread-demo';

let destroyDemo: (() => void) | null = null;

afterEach(() => {
  destroyDemo?.();
  destroyDemo = null;
});

describe('MainThreadDemo', () => {
  it('resets the cross-thread count once the background thread has reset its own', async () => {
    const { instance, destroy } = await renderOnce(MainThreadDemo);
    destroyDemo = destroy;
    instance.crossThreadCount.set(3);

    // The counter is a background function, so ng test runs it in its
    // background realm, with the background thread's globals, as a device
    // does: a file the background thread can't load fails here too.
    instance.resetCrossThread();

    await vi.waitFor(() => expect(instance.crossThreadCount()).toBe(0));
  });
});
