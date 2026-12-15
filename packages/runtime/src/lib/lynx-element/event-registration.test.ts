import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElementRef } from '../types/lynx';
import {
  addNativeEvent,
  endEventTaskForTesting,
  replaceNativeEvent,
  runLynxEvent,
  runNativeEvent,
} from './event-registration';

const element = {} as ElementRef;
const handler = { type: 'worklet', value: () => {} };

beforeEach(() => {
  endEventTaskForTesting();
  globalThis.__AddEvent = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('addNativeEvent', () => {
  it('adds the handler at once on iOS and Android, even during an event', () => {
    vi.stubGlobal('__WEB__', false);
    runLynxEvent(() => addNativeEvent(element, 'bindEvent', 'tap', handler));
    expect(__AddEvent).toHaveBeenCalledWith(
      element,
      'bindEvent',
      'tap',
      handler,
    );
  });

  it('adds it at once on the web when no Lynx event is running', () => {
    vi.stubGlobal('__WEB__', true);
    addNativeEvent(element, 'bindEvent', 'tap', handler);
    expect(__AddEvent).toHaveBeenCalledTimes(1);
  });

  // web-core holds its handlers while it runs one, and throws "recursive use
  // of an object" for a change meanwhile (#459).
  it('waits for the running event on the web, keeping the order', async () => {
    vi.stubGlobal('__WEB__', true);
    const removed = { type: 'worklet', value: {} };
    runLynxEvent(() => {
      addNativeEvent(element, 'bindEvent', 'tap', removed);
      // An event an event's code makes happen.
      runLynxEvent(() =>
        addNativeEvent(element, 'bindEvent', 'layoutchange', handler),
      );
      addNativeEvent(element, 'bindEvent', 'tap', handler);
    });
    expect(__AddEvent).not.toHaveBeenCalled();

    await Promise.resolve();

    expect(vi.mocked(__AddEvent).mock.calls).toEqual([
      [element, 'bindEvent', 'tap', removed],
      [element, 'bindEvent', 'layoutchange', handler],
      [element, 'bindEvent', 'tap', handler],
    ]);
    // Over: the next one goes at once.
    addNativeEvent(element, 'global-bindEvent', 'tap', undefined);
    expect(__AddEvent).toHaveBeenCalledTimes(4);
  });

  // A microtask the event's code queued before its first change runs after
  // the event, but ahead of the waiting changes: its own change must follow
  // them, or an older removal would undo it.
  it('keeps a change made after the event behind the ones still waiting', async () => {
    vi.stubGlobal('__WEB__', true);
    const removed = { type: 'worklet', value: {} };
    runLynxEvent(() => {
      queueMicrotask(() =>
        addNativeEvent(element, 'bindEvent', 'tap', handler),
      );
      addNativeEvent(element, 'bindEvent', 'tap', removed);
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(vi.mocked(__AddEvent).mock.calls.map((call) => call[3])).toEqual([
      removed,
      handler,
    ]);
  });

  it('counts an event over when its code throws', () => {
    vi.stubGlobal('__WEB__', true);
    expect(() =>
      runLynxEvent(() => {
        throw new Error('handler failed');
      }),
    ).toThrow('handler failed');
    addNativeEvent(element, 'bindEvent', 'tap', handler);
    expect(__AddEvent).toHaveBeenCalledTimes(1);
  });

  it('returns what the event’s code returns', () => {
    expect(runLynxEvent(() => 42)).toBe(42);
  });
});

// Native Lynx frees the handler __AddEvent replaces, and holds raw pointers
// to the handlers on an event's path while it calls main-thread code for
// each, running the microtasks one queued before the next: a handler freed
// by the first listener's code crashed the next one (SIGSEGV in
// lepus::Value::Value(std::string const&), Flock's appearance dialog). The
// whole event is one task, so a timer comes after it.
describe('replaceNativeEvent', () => {
  const removed = { type: 'worklet', value: {} };

  beforeEach(() => {
    vi.stubGlobal('__WEB__', false);
    vi.useFakeTimers();
  });

  it('replaces a handler at once outside an event, on iOS and Android', () => {
    replaceNativeEvent(element, 'catchEvent', 'tap', removed);
    expect(__AddEvent).toHaveBeenCalledExactlyOnceWith(
      element,
      'catchEvent',
      'tap',
      removed,
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it('replaces it once the task an event came in has ended', async () => {
    expect(
      runNativeEvent(() => {
        // A tick run by a microtask, after Lynx's call has returned.
        queueMicrotask(() =>
          replaceNativeEvent(element, 'catchEvent', 'tap', removed),
        );
        return 42;
      }),
    ).toBe(42);
    await Promise.resolve();
    expect(__AddEvent).not.toHaveBeenCalled();

    vi.runAllTimers();
    expect(__AddEvent).toHaveBeenCalledExactlyOnceWith(
      element,
      'catchEvent',
      'tap',
      removed,
    );

    // The task is over: the next change is made at once.
    replaceNativeEvent(element, 'bindEvent', 'tap', handler);
    expect(__AddEvent).toHaveBeenCalledTimes(2);
  });

  it('ends the task with one timer, however many events came in it', () => {
    runNativeEvent(() => runNativeEvent(() => undefined));
    runNativeEvent(() => undefined);
    expect(vi.getTimerCount()).toBe(1);
    vi.runAllTimers();
    expect(__AddEvent).not.toHaveBeenCalled();
  });

  it('ends the task when the event threw', () => {
    expect(() =>
      runNativeEvent(() => {
        throw new Error('listener');
      }),
    ).toThrow('listener');
    replaceNativeEvent(element, 'catchEvent', 'tap', removed);
    expect(__AddEvent).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(__AddEvent).toHaveBeenCalledOnce();
  });

  it('keeps a change to a waiting handler behind it, and adds a new one at once', () => {
    const other = {} as ElementRef;
    runNativeEvent(() => {
      replaceNativeEvent(element, 'catchEvent', 'tap', removed);
      // A listener's type changed: the handler waiting is replaced again,
      // after it.
      addNativeEvent(element, 'bindEvent', 'tap', handler);
      // A `global-bindEvent` handler is in a table of its own.
      replaceNativeEvent(element, 'global-bindEvent', 'tap', undefined);
      // Neither has anything waiting: they free nothing.
      addNativeEvent(element, 'bindEvent', 'scroll', handler);
      addNativeEvent(other, 'bindEvent', 'tap', handler);
    });
    expect(vi.mocked(__AddEvent).mock.calls).toEqual([
      [element, 'bindEvent', 'scroll', handler],
      [other, 'bindEvent', 'tap', handler],
    ]);

    vi.runAllTimers();
    expect(vi.mocked(__AddEvent).mock.calls.slice(2)).toEqual([
      [element, 'catchEvent', 'tap', removed],
      [element, 'bindEvent', 'tap', handler],
      [element, 'global-bindEvent', 'tap', undefined],
    ]);

    // Over: a handler changed now is changed at once.
    addNativeEvent(element, 'bindEvent', 'tap', removed);
    replaceNativeEvent(element, 'bindEvent', 'tap', handler);
    expect(__AddEvent).toHaveBeenCalledTimes(7);
  });

  it('replaces it at once in the testing library, where nothing is freed', () => {
    vi.stubGlobal('lynxTestingEnv', {});
    runNativeEvent(() =>
      replaceNativeEvent(element, 'catchEvent', 'tap', removed),
    );
    expect(__AddEvent).toHaveBeenCalledExactlyOnceWith(
      element,
      'catchEvent',
      'tap',
      removed,
    );
  });

  it('replaces it as addNativeEvent does on the web', async () => {
    vi.stubGlobal('__WEB__', true);
    replaceNativeEvent(element, 'bindEvent', 'tap', removed);
    expect(__AddEvent).toHaveBeenCalledExactlyOnceWith(
      element,
      'bindEvent',
      'tap',
      removed,
    );

    runLynxEvent(() =>
      replaceNativeEvent(element, 'bindEvent', 'tap', handler),
    );
    expect(__AddEvent).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(__AddEvent).toHaveBeenCalledTimes(2);
  });
});
