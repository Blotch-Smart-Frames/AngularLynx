import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addEventMethods,
  beginDispatch,
  endDispatch,
  stoppedBefore,
} from './propagation';

describe('propagation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('lets go of the stopped event and its element once its path is done', () => {
    const stopping = {};
    const after = {};
    const event: Record<string, unknown> = {};
    addEventMethods(event);
    const dispatch = beginDispatch(stopping, event);
    (event['stopPropagation'] as () => void).call(event);
    (event['stopImmediatePropagation'] as () => void).call(event);
    endDispatch(dispatch);

    // The elements after it on the path, before anything else runs.
    expect(stoppedBefore(event, after)).toBe(true);
    expect(stoppedBefore(event, stopping)).toBe(false);

    vi.runAllTimers();
    expect(stoppedBefore(event, after)).toBe(false);
  });
});
