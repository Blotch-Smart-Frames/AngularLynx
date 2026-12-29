/**
 * `LynxWatchApp` in rendered specs, through the environment's own background
 * thread.
 */

import { Component, ErrorHandler, inject, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxWatchApp,
  WatchAppError,
  type WatchMessage,
  type WatchValue,
} from '@blotch/angular-lynx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  answerOnWatch,
  fireEvent,
  render,
  requestFromWatch,
  screen,
  sendFromWatch,
  sentToWatch,
  setStateOnWatch,
  setWatchAppStatus,
  unreadFromWatch,
  waitForUpdate,
} from './index.js';

@Component({
  selector: 'cook-home',
  imports: [LYNX_ELEMENTS],
  template: `
    <text>Status: {{ watch.status() }}</text>
    <text>Step: {{ step() }}</text>
    <text>Result: {{ result() }}</text>
    <text (click)="run(watch.setState({ name: 'Soup' }))">Set</text>
    <text (click)="run(watch.send({ name: 'Soup' }))">Send</text>
    <text (click)="run(watch.request('pulse'))">Ask</text>
  `,
})
class Home {
  readonly watch = inject(LynxWatchApp);
  readonly result = signal('');
  readonly step = () => JSON.stringify(this.watch.state());

  async run(call: Promise<unknown>): Promise<void> {
    try {
      this.result.set(`${JSON.stringify(await call)}`);
    } catch (error) {
      this.result.set(error instanceof WatchAppError ? error.code : 'other');
    }
  }
}

/**
 * Takes what the watch sends, as `take` and `answer` say.
 */
@Component({ selector: 'cook-reader', template: '' })
class Reader {
  static take: (message: WatchMessage) => void | Promise<unknown>;
  static answer: (value: WatchValue) => WatchValue | Promise<WatchValue>;

  constructor() {
    const watch = inject(LynxWatchApp);
    watch.onMessage((message) => Reader.take(message));
    watch.onRequest((value) => Reader.answer(value));
  }
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await waitForUpdate();
};

const tap = async (label: string): Promise<void> => {
  fireEvent.tap(screen.getByText(label));
  await settle();
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the watch app in specs', () => {
  it('can be reached, and gets what the app sends', async () => {
    await render(Home);
    await settle();
    expect(screen.getByText('Status: reachable')).toBeInTheDocument();
    expect(sentToWatch()).toEqual({ state: undefined, messages: [] });
    await tap('Set');
    await tap('Send');
    await tap('Send');
    expect(sentToWatch()).toEqual({
      state: { name: 'Soup' },
      messages: [{ name: 'Soup' }, { name: 'Soup' }],
    });
  });

  it('starts over in the next test', () => {
    expect(sentToWatch()).toEqual({ state: undefined, messages: [] });
  });

  // What the docs say each call does without the watch.
  it.each([
    ['unavailable', 'unavailable', 'unavailable', 'unavailable'],
    ['no-watch', 'undefined', 'no-watch', 'no-watch'],
    ['no-app', 'undefined', 'no-app', 'no-app'],
    ['out-of-reach', 'undefined', 'undefined', 'out-of-reach'],
    ['reachable', 'undefined', 'undefined', 'no-answer'],
  ] as const)(
    'refuses what a phone does while it is %s',
    async (status, set, send, ask) => {
      setWatchAppStatus(status);
      await render(Home);
      await settle();
      expect(screen.getByText(`Status: ${status}`)).toBeInTheDocument();
      for (const [label, result] of [
        ['Set', set],
        ['Send', send],
        ['Ask', ask],
      ] as const) {
        await tap(label);
        expect(screen.getByText(`Result: ${result}`)).toBeInTheDocument();
      }
    },
  );

  it('changes while the app runs', async () => {
    await render(Home);
    setWatchAppStatus('out-of-reach');
    setStateOnWatch({ step: 2 });
    await settle();
    expect(screen.getByText('Status: out-of-reach')).toBeInTheDocument();
    expect(screen.getByText('Step: {"step":2}')).toBeInTheDocument();
  });

  it('answers a request', async () => {
    answerOnWatch(async (value) => ({ asked: value }));
    await render(Home);
    await tap('Ask');
    expect(screen.getByText('Result: {"asked":"pulse"}')).toBeInTheDocument();
    answerOnWatch(() => {
      throw new Error('Broken.');
    });
    await tap('Ask');
    expect(screen.getByText('Result: failed')).toBeInTheDocument();
  });

  it('sends messages, which wait until they are read', async () => {
    sendFromWatch('early');
    expect(unreadFromWatch()).toEqual(['early']);
    const got: WatchMessage[] = [];
    let saved!: () => void;
    Reader.take = (message) => {
      got.push(message);
      return new Promise<void>((resolve) => (saved = resolve));
    };
    await render(Reader);
    await settle();
    expect(got).toEqual([{ id: 'message-1', value: 'early' }]);
    expect(unreadFromWatch()).toEqual(['early']);
    // The same one again, while the first is still being saved.
    sendFromWatch('early', { id: 'message-1' });
    saved();
    await settle();
    expect(unreadFromWatch()).toEqual([]);
    expect(got).toHaveLength(1);
    // And after it was read.
    sendFromWatch('early', { id: 'message-1' });
    await settle();
    expect(got).toHaveLength(2);
  });

  it('keeps one a handler failed on, for the next app', async () => {
    Reader.take = ({ value }) => {
      if (value === 'done') throw new Error('Broken.');
    };
    const handleError = vi.fn();
    await render(Reader, {
      providers: [{ provide: ErrorHandler, useValue: { handleError } }],
    });
    sendFromWatch('done');
    sendFromWatch('fine');
    await settle();
    expect(handleError).toHaveBeenCalledTimes(1);
    expect(unreadFromWatch()).toEqual(['done']);
    const take = vi.fn();
    Reader.take = take;
    await render(Reader);
    await settle();
    expect(take.mock.calls).toEqual([[{ id: 'message-1', value: 'done' }]]);
    expect(unreadFromWatch()).toEqual([]);
  });

  it('drops the oldest of more than a phone keeps', () => {
    for (let i = 0; i <= 200; i++) sendFromWatch(i);
    const unread = unreadFromWatch();
    expect(unread).toHaveLength(200);
    expect(unread[0]).toBe(1);
  });

  it('asks the app', async () => {
    Reader.answer = async (value) => ({ got: value });
    await render(Reader);
    await expect(requestFromWatch('timer')).resolves.toEqual({ got: 'timer' });
    Reader.answer = () => {
      throw new Error('Broken.');
    };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(requestFromWatch('timer')).rejects.toThrow('failed');
  });

  it('hears nothing from an app that takes no requests', async () => {
    await render(Home);
    await expect(requestFromWatch('timer')).rejects.toThrow('no-answer');
  });

  it('stops waiting for an app that takes too long', async () => {
    let late!: (value: WatchValue) => void;
    Reader.answer = () => new Promise((resolve) => (late = resolve));
    await render(Reader);
    await settle();
    vi.useFakeTimers();
    const asked = requestFromWatch('timer');
    const outcome = expect(asked).rejects.toThrow('no-answer');
    await vi.advanceTimersByTimeAsync(10_000);
    await outcome;
    // Nobody waits for it now.
    late('late');
    await vi.advanceTimersByTimeAsync(0);
  });

  it("needs the testing library's environment", () => {
    vi.stubGlobal('lynxTestingEnv', undefined);
    expect(() => setWatchAppStatus('no-app')).toThrow(
      "setWatchAppStatus() needs the testing library's environment",
    );
  });
});
