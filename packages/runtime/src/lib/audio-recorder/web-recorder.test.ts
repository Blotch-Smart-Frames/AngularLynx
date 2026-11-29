import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecordingSink } from './audio-recorder';
import { browserHost, levelOf, webRecorderHost } from './web-recorder';

type Recorder = {
  mimeType: string;
  state: string;
  options?: { mimeType?: string };
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: { error?: { message?: string } }) => void) | null;
  start(): void;
  pause(): void;
  resume(): void;
  stop(): void;
};

let recorders: Recorder[];
let tracksStopped: number;
let intervals: Map<number, () => void>;
let nextInterval: number;
let urls: number;
/** What the analyzer hands back as the microphone's samples. */
let sample: number;

/** What stop() does: by default, the last chunk and then onstop. */
let stopRecorder: (recorder: Recorder) => void;

const stream = () => ({
  getTracks: () => [{ stop: () => void tracksStopped++ }],
});

const fakeWindow = (
  overrides: {
    getUserMedia?: () => Promise<unknown>;
    permission?: () => Promise<{ state: string }>;
    supported?: readonly string[];
    noIsTypeSupported?: boolean;
    noAudioContext?: boolean;
    brokenAudioContext?: boolean;
    failingClose?: boolean;
    noPermissions?: boolean;
    noMediaRecorder?: boolean;
  } = {},
) => {
  class FakeMediaRecorder implements Recorder {
    mimeType: string;
    state = 'inactive';
    ondataavailable: Recorder['ondataavailable'] = null;
    onstop: Recorder['onstop'] = null;
    onerror: Recorder['onerror'] = null;
    constructor(
      _stream: unknown,
      readonly options?: { mimeType?: string },
    ) {
      this.mimeType = options?.mimeType ?? '';
      recorders.push(this);
    }
    static isTypeSupported = overrides.noIsTypeSupported
      ? undefined
      : (type: string) => (overrides.supported ?? ['audio/mp4']).includes(type);
    start() {
      this.state = 'recording';
    }
    pause() {
      this.state = 'paused';
    }
    resume() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      stopRecorder(this);
    }
  }
  class FakeAudioContext {
    constructor() {
      if (overrides.brokenAudioContext) throw new Error('No audio');
    }
    createAnalyser() {
      return {
        fftSize: 4,
        getFloatTimeDomainData: (array: Float32Array) => array.fill(sample),
      };
    }
    createMediaStreamSource() {
      return { connect: () => {} };
    }
    close() {
      return overrides.failingClose
        ? Promise.reject(new Error('closed already'))
        : Promise.resolve();
    }
  }
  return {
    navigator: {
      mediaDevices: {
        getUserMedia: overrides.getUserMedia ?? (async () => stream()),
      },
      ...(!overrides.noPermissions && {
        permissions: {
          query: overrides.permission ?? (async () => ({ state: 'prompt' })),
        },
      }),
    },
    ...(!overrides.noMediaRecorder && { MediaRecorder: FakeMediaRecorder }),
    ...(!overrides.noAudioContext && { AudioContext: FakeAudioContext }),
    URL: { createObjectURL: () => `blob:recording-${++urls}` },
    setInterval: (handler: () => void) => {
      const id = ++nextInterval;
      intervals.set(id, handler);
      return id;
    },
    clearInterval: (id: number) => void intervals.delete(id),
  };
};

const tick = () => {
  for (const handler of intervals.values()) handler();
};

const sink = () => {
  const events: unknown[] = [];
  const value: RecordingSink = {
    level: (level, durationMs) => events.push({ level, durationMs }),
    paused: () => events.push('paused'),
    ended: (result) => events.push(result),
  };
  return { sink: value, events };
};

beforeEach(() => {
  recorders = [];
  tracksStopped = 0;
  intervals = new Map();
  nextInterval = 0;
  urls = 0;
  sample = 0.1;
  stopRecorder = (recorder) => {
    recorder.ondataavailable?.({
      data: new Blob([new Uint8Array([1, 2])], { type: 'audio/mp4' }),
    });
    recorder.ondataavailable?.({ data: new Blob([]) });
    recorder.onstop?.();
  };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('levelOf', () => {
  it('scales -60 dBFS to 0 dBFS onto 0..1', () => {
    expect(levelOf(1)).toBe(1);
    expect(levelOf(0.001)).toBeCloseTo(0);
    expect(levelOf(0.0001)).toBe(0);
    expect(levelOf(0)).toBe(0);
    expect(levelOf(Number.NaN)).toBe(0);
    expect(levelOf(Math.SQRT1_2 / 10 ** 1.5)).toBeCloseTo(0.45, 1);
  });
});

describe('webRecorderHost', () => {
  it('is only for the web preview', () => {
    expect(webRecorderHost()).toBeUndefined();
    vi.stubGlobal('SystemInfo', { platform: 'iOS' });
    expect(webRecorderHost()).toBeUndefined();
  });

  it("records in the page's window, through the iframe's frameElement", () => {
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    vi.stubGlobal('frameElement', {
      ownerDocument: { defaultView: fakeWindow() },
    });
    expect(webRecorderHost()).toBeDefined();
  });

  it("falls back on the iframe's own window", () => {
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    vi.stubGlobal('frameElement', null);
    vi.stubGlobal('document', { defaultView: fakeWindow() });
    expect(webRecorderHost()).toBeDefined();
    vi.stubGlobal('document', { defaultView: null });
    expect(webRecorderHost()).toBeUndefined();
  });

  it("falls back on the iframe's own window for a page of another origin", () => {
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    Object.defineProperty(globalThis, 'frameElement', {
      configurable: true,
      get: () => {
        throw new Error('cross-origin');
      },
    });
    try {
      vi.stubGlobal('document', { defaultView: fakeWindow() });
      expect(webRecorderHost()).toBeDefined();
      vi.stubGlobal('document', undefined);
      expect(webRecorderHost()).toBeUndefined();
    } finally {
      delete (globalThis as { frameElement?: unknown }).frameElement;
    }
  });
});

describe('the web preview recorder', () => {
  it('records, follows the level, and stops into a clip', async () => {
    const host = browserHost(fakeWindow() as never);
    const { sink: s, events } = sink();
    await host.start(1, {}, s);
    expect(recorders[0]!.options).toEqual({ mimeType: 'audio/mp4' });
    vi.setSystemTime(250);
    tick();
    expect(events).toEqual([
      { level: expect.closeTo(0.67, 1), durationMs: 250 },
    ]);
    vi.setSystemTime(1000);
    const clip = await host.stop();
    expect(clip).toEqual({
      uri: 'blob:recording-1',
      name: 'recording-1000.m4a',
      durationMs: 1000,
      mimeType: 'audio/mp4',
      size: 2,
    });
    expect(tracksStopped).toBe(1);
    expect(intervals.size).toBe(0);
    // A second stop is the same clip.
    expect(await host.stop()).toEqual(clip);
    const blob = await host.blob(clip);
    expect(blob.size).toBe(2);
    await expect(
      host.blob({ ...clip, uri: 'blob:somewhere-else' }),
    ).rejects.toMatchObject({ code: 'failed' });
  });

  it('leaves the pauses out of the length', async () => {
    const host = browserHost(fakeWindow() as never);
    const { sink: s, events } = sink();
    await host.start(1, {}, s);
    vi.setSystemTime(400);
    await host.pause();
    expect(recorders[0]!.state).toBe('paused');
    // No level while paused, and a second pause does nothing.
    tick();
    await host.pause();
    vi.setSystemTime(5000);
    await host.resume();
    await host.resume();
    vi.setSystemTime(5600);
    tick();
    expect(events).toEqual([{ level: expect.any(Number), durationMs: 1000 }]);
    expect((await host.stop()).durationMs).toBe(1000);
    // Nothing to pause or resume once it's stopped.
    await host.pause();
    await host.resume();
  });

  it('stops while paused, at the length it had', async () => {
    const host = browserHost(fakeWindow() as never);
    await host.start(1, {}, sink().sink);
    vi.setSystemTime(700);
    await host.pause();
    vi.setSystemTime(9000);
    expect((await host.stop()).durationMs).toBe(700);
  });

  it('ends by itself at maxDuration', async () => {
    const host = browserHost(fakeWindow() as never);
    const { sink: s, events } = sink();
    await host.start(1, { maxDuration: 500 }, s);
    vi.setSystemTime(600);
    tick();
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual([
      { clip: expect.objectContaining({ durationMs: 600 }) },
    ]);
    // Its stop() is the same clip.
    expect((await host.stop()).durationMs).toBe(600);
    // The next one can start.
    await host.start(2, {}, sink().sink);
  });

  it('says so when the recorder fails as it stops', async () => {
    stopRecorder = (recorder) => recorder.onerror?.({});
    const host = browserHost(fakeWindow() as never);
    const { sink: s, events } = sink();
    await host.start(1, { maxDuration: 100 }, s);
    vi.setSystemTime(200);
    tick();
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual([
      {
        error: expect.objectContaining({
          code: 'failed',
          message: "The browser couldn't record.",
        }),
      },
    ]);
    stopRecorder = (recorder) =>
      recorder.onerror?.({ error: { message: 'Disk full' } });
    const other = browserHost(fakeWindow() as never);
    await other.start(1, {}, sink().sink);
    await expect(other.stop()).rejects.toMatchObject({ message: 'Disk full' });
  });

  it('takes the type the browser chose, and its own extension', async () => {
    const host = browserHost(
      fakeWindow({ supported: ['audio/webm;codecs=opus'] }) as never,
    );
    stopRecorder = (recorder) => recorder.onstop?.();
    await host.start(1, {}, sink().sink);
    expect(await host.stop()).toMatchObject({
      mimeType: 'audio/webm',
      name: expect.stringMatching(/\.webm$/),
      size: 0,
    });
  });

  it("takes the chunks' type when the recorder has none", async () => {
    const host = browserHost(fakeWindow({ noIsTypeSupported: true }) as never);
    stopRecorder = (recorder) => {
      recorder.ondataavailable?.({
        data: new Blob([new Uint8Array([1])], { type: 'audio/ogg' }),
      });
      recorder.onstop?.();
    };
    await host.start(1, {}, sink().sink);
    expect(recorders[0]!.options).toEqual({});
    expect(await host.stop()).toMatchObject({
      mimeType: 'audio/ogg',
      name: expect.stringMatching(/\.ogg$/),
    });
  });

  it('names a clip of an unknown type as WebM, and records WebM without any type', async () => {
    const host = browserHost(fakeWindow({ supported: [] }) as never);
    stopRecorder = (recorder) => {
      recorder.ondataavailable?.({
        data: new Blob([new Uint8Array([1])], { type: 'audio/x-odd' }),
      });
      recorder.onstop?.();
    };
    await host.start(1, {}, sink().sink);
    expect(await host.stop()).toMatchObject({
      mimeType: 'audio/x-odd',
      name: expect.stringMatching(/\.webm$/),
    });
    stopRecorder = (recorder) => recorder.onstop?.();
    await host.start(2, {}, sink().sink);
    expect((await host.stop()).mimeType).toBe('audio/webm');
  });

  it('records with a meter at 0 where there is no audio context', async () => {
    for (const overrides of [
      { noAudioContext: true },
      { brokenAudioContext: true },
      { failingClose: true },
    ]) {
      const host = browserHost(fakeWindow(overrides) as never);
      const { sink: s, events } = sink();
      await host.start(1, {}, s);
      tick();
      expect(events).toEqual([
        {
          level: overrides.failingClose ? expect.any(Number) : 0,
          durationMs: 0,
        },
      ]);
      await host.stop();
    }
  });

  it('refuses a second recording while one is open', async () => {
    const host = browserHost(fakeWindow() as never);
    await host.start(1, {}, sink().sink);
    await expect(host.start(2, {}, sink().sink)).rejects.toMatchObject({
      code: 'busy',
    });
  });

  it('cancels, letting go of the microphone', async () => {
    const host = browserHost(fakeWindow() as never);
    await host.start(1, {}, sink().sink);
    await host.cancel();
    expect(tracksStopped).toBe(1);
    expect(intervals.size).toBe(0);
    await host.cancel();
    await expect(host.stop()).rejects.toMatchObject({ code: 'failed' });
    // Canceling one that has stopped lets it go too.
    await host.start(2, {}, sink().sink);
    await host.stop();
    await host.cancel();
  });

  it('is unsupported without MediaRecorder or a microphone', async () => {
    const host = browserHost(fakeWindow({ noMediaRecorder: true }) as never);
    expect(await host.permission()).toBe('unsupported');
    expect(await host.requestPermission()).toBe('unsupported');
    await expect(host.start(1, {}, sink().sink)).rejects.toMatchObject({
      code: 'unavailable',
    });
  });

  it("reads the browser's permission", async () => {
    for (const [state, permission] of [
      ['granted', 'granted'],
      ['denied', 'denied'],
      ['prompt', 'undetermined'],
    ]) {
      const host = browserHost(
        fakeWindow({ permission: async () => ({ state: state! }) }) as never,
      );
      expect(await host.permission()).toBe(permission);
    }
    const firefox = browserHost(
      fakeWindow({
        permission: () => Promise.reject(new TypeError('microphone?')),
      }) as never,
    );
    expect(await firefox.permission()).toBe('undetermined');
    const old = browserHost(fakeWindow({ noPermissions: true }) as never);
    expect(await old.permission()).toBe('undetermined');
  });

  it('asks for the microphone, and remembers a refusal', async () => {
    const granted = browserHost(fakeWindow() as never);
    expect(await granted.requestPermission()).toBe('granted');
    expect(tracksStopped).toBe(1);
    const refused = browserHost(
      fakeWindow({
        getUserMedia: () =>
          Promise.reject(
            Object.assign(new Error('no'), { name: 'NotAllowedError' }),
          ),
      }) as never,
    );
    expect(await refused.requestPermission()).toBe('denied');
    expect(await refused.permission()).toBe('denied');
  });

  it('rejects a start the person refuses with denied', async () => {
    for (const name of ['NotAllowedError', 'SecurityError']) {
      const host = browserHost(
        fakeWindow({
          getUserMedia: () =>
            Promise.reject(Object.assign(new Error('no'), { name })),
        }) as never,
      );
      await expect(host.start(1, {}, sink().sink)).rejects.toMatchObject({
        code: 'denied',
      });
      expect(await host.permission()).toBe('denied');
    }
  });

  it("rejects a start whose microphone won't open with failed", async () => {
    const host = browserHost(
      fakeWindow({
        getUserMedia: () =>
          Promise.reject(
            Object.assign(new Error('In use'), { name: 'NotReadableError' }),
          ),
      }) as never,
    );
    await expect(host.start(1, {}, sink().sink)).rejects.toMatchObject({
      code: 'failed',
      message: 'In use',
    });
    const silent = browserHost(
      fakeWindow({ getUserMedia: () => Promise.reject(undefined) }) as never,
    );
    await expect(silent.start(1, {}, sink().sink)).rejects.toMatchObject({
      message: "The browser couldn't open the microphone.",
    });
  });
});
