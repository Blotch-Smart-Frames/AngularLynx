// @vitest-environment jsdom
import '@angular/compiler';
import {
  ErrorHandler,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { LynxAppState } from '../app-state/app-state';
import { bytesToBase64 } from '../network/base64';
import { AudioRecorderError, LynxAudioRecorder } from './audio-recorder';

type Done = (result?: object) => void;
/** A method of the shell's module the runtime calls with nothing but a callback. */
type NoArguments = (done: Done) => void;
/** One it calls with an options object, then the callback. */
type WithOptions = (options: object, done: Done) => void;
type Listener = (event: object) => void;

const CLIP = {
  uri: 'file:///tmp/recordings/recording-1.m4a',
  name: 'recording-1.m4a',
  durationMs: 4200,
  mimeType: 'audio/mp4',
  size: 3,
};

let listener: Listener | undefined;
/** The id the runtime gave the recording it started last, which events name. */
let recordingId: number | undefined;

/**
 * Stands in for the shells' AngularLynxAudioRecorder module, as the
 * background thread sees it: each method calls back once, with what
 * `answers` holds for it, or `{}`. Unit tests run as the background thread,
 * so the service calls it directly.
 */
const stubModule = (answers: Record<string, object | undefined> = {}) => {
  const answer =
    (method: string, fallback: object = {}) =>
    (...args: unknown[]) =>
      (args.at(-1) as Done)(method in answers ? answers[method] : fallback);
  // Each fake takes the arguments the runtime calls the shell's method with
  // (callModule's), then the callback it answers through, so a test's
  // replacement for one has to take them too.
  const module = {
    permission: vi.fn<NoArguments>(
      answer('permission', { permission: 'granted' }),
    ),
    requestPermission: vi.fn<NoArguments>(
      answer('requestPermission', { permission: 'granted' }),
    ),
    start: vi.fn((options: { recording: number }, done: Done) => {
      recordingId = options.recording;
      answer('start')(options, done);
    }),
    pause: vi.fn<NoArguments>(answer('pause')),
    resume: vi.fn<NoArguments>(answer('resume')),
    stop: vi.fn<NoArguments>(answer('stop', { clip: CLIP })),
    cancel: vi.fn<NoArguments>(answer('cancel')),
    read: vi.fn<WithOptions>(
      answer('read', { base64: bytesToBase64(new Uint8Array([1, 2, 3])) }),
    ),
    delete: vi.fn<WithOptions>(answer('delete')),
  };
  vi.stubGlobal('NativeModules', { AngularLynxAudioRecorder: module });
  return module;
};

const stubEmitter = (emitter?: object | null) => {
  vi.stubGlobal('lynx', {
    getJSModule: (name: string) =>
      name === 'GlobalEventEmitter' && emitter !== null
        ? (emitter ?? {
            addListener: (event: string, fn: Listener) => {
              if (event === 'angularLynxAudioRecorder') listener = fn;
            },
            removeListener: (event: string, fn: Listener) => {
              if (event === 'angularLynxAudioRecorder' && listener === fn) {
                listener = undefined;
              }
            },
          })
        : undefined,
  });
};

const send = (event: object) =>
  listener?.({ recording: recordingId, ...event });

/**
 * Lets the calls to the background thread, and what follows them, settle.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const active = signal(true);

const createRecorder = async () => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxAppState, useValue: { active } },
      { provide: ErrorHandler, useValue: { handleError: () => {} } },
    ],
  });
  const recorder = TestBed.inject(LynxAudioRecorder);
  TestBed.tick();
  await settle();
  return recorder;
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

beforeEach(() => {
  listener = undefined;
  recordingId = undefined;
  stubEmitter();
});

afterEach(() => {
  TestBed.resetTestingModule();
  active.set(true);
  vi.unstubAllGlobals();
});

describe('LynxAudioRecorder', () => {
  it('reads the permission when it is created', async () => {
    stubModule({ permission: { permission: 'denied' } });
    const recorder = await createRecorder();
    expect(recorder.permission()).toBe('denied');
  });

  it('reads the permission again each time the app comes back', async () => {
    const module = stubModule({ permission: { permission: 'denied' } });
    const recorder = await createRecorder();
    active.set(false);
    TestBed.tick();
    module.permission.mockImplementation((done: Done) =>
      done({ permission: 'granted' }),
    );
    active.set(true);
    TestBed.tick();
    await settle();
    expect(recorder.permission()).toBe('granted');
  });

  it("keeps the person's answer over a read of the permission that started before it", async () => {
    const module = stubModule({ permission: { permission: 'undetermined' } });
    const recorder = await createRecorder();
    let answerRead: Done | undefined;
    module.permission.mockImplementation((done: Done) => {
      answerRead = done;
    });
    active.set(false);
    TestBed.tick();
    active.set(true);
    TestBed.tick();
    await settle();
    expect(await recorder.requestPermission()).toBe('granted');
    answerRead!({ permission: 'undetermined' });
    await settle();
    expect(recorder.permission()).toBe('granted');
  });

  it('keeps the answer over a read that started while the person was being asked', async () => {
    const module = stubModule({ permission: { permission: 'undetermined' } });
    const recorder = await createRecorder();
    let answerRequest: Done | undefined;
    module.requestPermission.mockImplementation((done: Done) => {
      answerRequest = done;
    });
    let answerRead: Done | undefined;
    module.permission.mockImplementation((done: Done) => {
      answerRead = done;
    });
    const asked = recorder.requestPermission();
    await settle();
    active.set(false);
    TestBed.tick();
    active.set(true);
    TestBed.tick();
    await settle();
    answerRequest!({ permission: 'granted' });
    expect(await asked).toBe('granted');
    answerRead!({ permission: 'undetermined' });
    await settle();
    expect(recorder.permission()).toBe('granted');
  });

  it('reads an unknown permission, or none, as unsupported', async () => {
    stubModule({ permission: { permission: 'maybe' } });
    expect((await createRecorder()).permission()).toBe('unsupported');
    stubModule({ permission: undefined });
    expect((await createRecorder()).permission()).toBe('unsupported');
  });

  it('is unsupported where there is no module', async () => {
    vi.stubGlobal('NativeModules', {});
    const recorder = await createRecorder();
    expect(recorder.permission()).toBe('unsupported');
    expect(await recorder.requestPermission()).toBe('unsupported');
    await expect(recorder.start()).rejects.toMatchObject({
      name: 'AudioRecorderError',
      code: 'unavailable',
    });
  });

  it('asks for the microphone with requestPermission()', async () => {
    const module = stubModule({
      permission: { permission: 'undetermined' },
      requestPermission: { permission: 'granted' },
    });
    const recorder = await createRecorder();
    expect(recorder.permission()).toBe('undetermined');
    expect(await recorder.requestPermission()).toBe('granted');
    expect(recorder.permission()).toBe('granted');
    expect(module.requestPermission).toHaveBeenCalledOnce();
  });

  it.each([
    ['failed', 'The permission prompt closed.'],
    ['busy', 'Another permission prompt is open.'],
  ])(
    'rejects with %s when nobody answered the prompt, and stays undetermined',
    async (code, message) => {
      stubModule({
        permission: { permission: 'undetermined' },
        requestPermission: { error: code, message },
      });
      const recorder = await createRecorder();
      await expect(recorder.requestPermission()).rejects.toMatchObject({
        name: 'AudioRecorderError',
        code,
        message,
      });
      expect(recorder.permission()).toBe('undetermined');
    },
  );

  it('starts a recording, with its maxDuration rounded up, and stops it into a clip', async () => {
    const module = stubModule();
    const recorder = await createRecorder();
    const recording = await recorder.start({ maxDuration: 1500.2 });
    expect(module.start).toHaveBeenCalledWith(
      { maxDuration: 1501, recording: 1 },
      expect.any(Function),
    );
    expect(recording.state()).toBe('recording');
    const clip = await recording.stop();
    expect(clip).toMatchObject(CLIP);
    expect(recording.state()).toBe('stopped');
    expect(recording.durationMs()).toBe(4200);
    // A second stop() is the same clip, without asking the shell again.
    expect(await recording.stop()).toBe(clip);
    expect(module.stop).toHaveBeenCalledOnce();
  });

  // The text of Android's notification while it records in the background,
  // which RecordingService reads from the start's title and text.
  it("hands the shell the notification's title and text, each only when given", async () => {
    const module = stubModule();
    const recorder = await createRecorder();
    await (
      await recorder.start({
        notification: { title: 'Team meeting', text: 'Recording' },
      })
    ).cancel();
    await (
      await recorder.start({ notification: { text: 'Recording' } })
    ).cancel();
    await (await recorder.start({ notification: {} })).cancel();
    expect(module.start.mock.calls.map(([options]) => options)).toEqual([
      { title: 'Team meeting', text: 'Recording', recording: 1 },
      { text: 'Recording', recording: 2 },
      { recording: 3 },
    ]);
  });

  it("reads a clip's bytes with blob()", async () => {
    const module = stubModule();
    const recorder = await createRecorder();
    const clip = await (await recorder.start()).stop();
    const blob = await clip.blob();
    expect(blob.type).toBe('audio/mp4');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    expect(module.read).toHaveBeenCalledWith(
      { uri: CLIP.uri },
      expect.any(Function),
    );
  });

  it("rejects blob() once the file can't be read", async () => {
    stubModule({ read: {} });
    const recorder = await createRecorder();
    const clip = await (await recorder.start()).stop();
    await expect(clip.blob()).rejects.toMatchObject({ code: 'failed' });
  });

  it("deletes a clip's file once, after which blob() rejects", async () => {
    const module = stubModule();
    const recorder = await createRecorder();
    const clip = await (await recorder.start()).stop();
    await Promise.all([clip.delete(), clip.delete()]);
    expect(module.delete).toHaveBeenCalledOnce();
    expect(module.delete.mock.calls[0]![0]).toEqual({ uri: CLIP.uri });
    await expect(clip.blob()).rejects.toMatchObject({
      code: 'failed',
      message: 'recording-1.m4a was deleted.',
    });
    expect(module.read).not.toHaveBeenCalled();
    await clip.delete();
    expect(module.delete).toHaveBeenCalledOnce();
  });

  it('deletes the clip that maxDuration ended, which every stop() resolves with', async () => {
    const module = stubModule();
    const recorder = await createRecorder();
    const recording = await recorder.start({ maxDuration: 1000 });
    send({ type: 'ended', clip: CLIP });
    await (await recording.stop()).delete();
    await expect((await recording.stop()).blob()).rejects.toMatchObject({
      code: 'failed',
    });
    expect(module.delete).toHaveBeenCalledOnce();
  });

  it('lets delete() be tried again after the shell refused it, and keeps blob() working meanwhile', async () => {
    const module = stubModule({
      delete: { error: 'failed', message: "The file couldn't be deleted." },
    });
    const recorder = await createRecorder();
    const clip = await (await recorder.start()).stop();
    await expect(clip.delete()).rejects.toMatchObject({
      code: 'failed',
      message: "The file couldn't be deleted.",
    });
    await expect(clip.blob()).resolves.toBeInstanceOf(Blob);
    module.delete.mockImplementationOnce((_options: object, done: Done) =>
      done({}),
    );
    await clip.delete();
    expect(module.delete).toHaveBeenCalledTimes(2);
    await expect(clip.blob()).rejects.toMatchObject({ code: 'failed' });
  });

  it('rejects a stop the shell answers without a clip', async () => {
    stubModule({ stop: {} });
    const recorder = await createRecorder();
    const recording = await recorder.start();
    await expect(recording.stop()).rejects.toMatchObject({ code: 'failed' });
    expect(recording.error()).toBeInstanceOf(AudioRecorderError);
    expect(recording.state()).toBe('stopped');
  });

  it('refuses a maxDuration that is not a positive number', async () => {
    stubModule();
    const recorder = await createRecorder();
    for (const maxDuration of [0, -1, Number.NaN, Infinity]) {
      await expect(recorder.start({ maxDuration })).rejects.toThrow(RangeError);
    }
  });

  it('refuses a second recording while one is open, and allows one after', async () => {
    stubModule();
    const recorder = await createRecorder();
    const recording = await recorder.start();
    await expect(recorder.start()).rejects.toMatchObject({ code: 'busy' });
    await recording.stop();
    const next = await recorder.start();
    expect(next.state()).toBe('recording');
  });

  it('notes a refusal in permission', async () => {
    stubModule({
      start: { error: 'denied', message: 'No microphone for you' },
    });
    const recorder = await createRecorder();
    await expect(recorder.start()).rejects.toMatchObject({
      code: 'denied',
      message: 'No microphone for you',
    });
    expect(recorder.permission()).toBe('denied');
    // The failed start isn't open.
    stubModule();
    await expect(recorder.start()).resolves.toBeDefined();
    expect(recorder.permission()).toBe('granted');
  });

  it('reads an unknown error code as failed, with a default message', async () => {
    stubModule({ start: { error: 'onFire' } });
    const recorder = await createRecorder();
    await expect(recorder.start()).rejects.toMatchObject({
      code: 'failed',
      message: "The recording couldn't be made.",
    });
  });

  it('follows the level and length the shell sends while it records', async () => {
    stubModule();
    const recorder = await createRecorder();
    const recording = await recorder.start();
    send({ type: 'level', level: 0.5, durationMs: 300 });
    expect(recording.level()).toBe(0.5);
    expect(recording.durationMs()).toBe(300);
    send({ type: 'level', level: 7, durationMs: 400 });
    expect(recording.level()).toBe(1);
    send({ type: 'level', level: 'loud', durationMs: undefined });
    expect(recording.level()).toBe(0);
    expect(recording.durationMs()).toBe(0);
    // Another recording's events, or none of this module's, are dropped.
    send({ type: 'level', level: 0.3, durationMs: 500, recording: 99 });
    listener?.(undefined as unknown as object);
    send({ type: 'somethingNew' });
    expect(recording.level()).toBe(0);
  });

  it('pauses and resumes', async () => {
    const module = stubModule();
    const recorder = await createRecorder();
    const recording = await recorder.start();
    send({ type: 'level', level: 0.5, durationMs: 300 });
    await recording.pause();
    expect(recording.state()).toBe('paused');
    expect(recording.level()).toBe(0);
    // A level while paused is ignored, and a second pause does nothing.
    send({ type: 'level', level: 0.5, durationMs: 300 });
    expect(recording.level()).toBe(0);
    await recording.pause();
    expect(module.pause).toHaveBeenCalledOnce();
    await recording.resume();
    expect(recording.state()).toBe('recording');
    await recording.resume();
    expect(module.resume).toHaveBeenCalledOnce();
  });

  it('keeps the state a stop reached while a pause or resume waited', async () => {
    const module = stubModule();
    const recorder = await createRecorder();
    const recording = await recorder.start();
    module.pause.mockImplementationOnce((done: Done) => {
      send({ type: 'ended', clip: CLIP });
      done({});
    });
    await recording.pause();
    expect(recording.state()).toBe('stopped');

    const next = await recorder.start();
    await next.pause();
    module.resume.mockImplementationOnce((done: Done) => {
      send({ type: 'ended', clip: CLIP });
      done({});
    });
    await next.resume();
    expect(next.state()).toBe('stopped');
  });

  it('is paused by the system', async () => {
    stubModule();
    const recorder = await createRecorder();
    const recording = await recorder.start();
    send({ type: 'paused' });
    expect(recording.state()).toBe('paused');
    // Only a recording that records can be paused.
    send({ type: 'paused' });
    expect(recording.state()).toBe('paused');
  });

  it('ends by itself at its maxDuration, and stop() resolves with that clip', async () => {
    const module = stubModule();
    const recorder = await createRecorder();
    const recording = await recorder.start({ maxDuration: 1000 });
    send({ type: 'ended', clip: { ...CLIP, durationMs: 1000 } });
    expect(recording.state()).toBe('stopped');
    expect(recording.durationMs()).toBe(1000);
    expect((await recording.stop()).durationMs).toBe(1000);
    expect(module.stop).not.toHaveBeenCalled();
    // A second end is ignored, and the next recording can start.
    send({ type: 'ended', clip: CLIP });
    await expect(recorder.start()).resolves.toBeDefined();
  });

  it('ends by itself when the recorder fails, and stop() rejects with why', async () => {
    stubModule();
    const recorder = await createRecorder();
    const recording = await recorder.start();
    send({ type: 'ended', error: 'failed', message: 'The microphone broke' });
    expect(recording.state()).toBe('stopped');
    expect(recording.error()).toMatchObject({
      code: 'failed',
      message: 'The microphone broke',
    });
    await expect(recording.stop()).rejects.toBe(recording.error());
  });

  it('cancels a recording, after which stop() rejects', async () => {
    const module = stubModule();
    const recorder = await createRecorder();
    const recording = await recorder.start();
    await recording.cancel();
    expect(recording.state()).toBe('stopped');
    expect(module.cancel).toHaveBeenCalledOnce();
    await expect(recording.stop()).rejects.toMatchObject({ code: 'failed' });
    // Canceling again does nothing.
    await recording.cancel();
    expect(module.cancel).toHaveBeenCalledOnce();
    expect(module.stop).not.toHaveBeenCalled();
    // Events for it are dropped.
    send({ type: 'level', level: 0.5, durationMs: 1 });
    expect(recording.level()).toBe(0);
  });

  it('drops a start the shell refused, so its events reach nothing', async () => {
    const module = stubModule();
    const recorder = await createRecorder();
    module.start.mockImplementationOnce(
      (options: { recording: number }, done: Done) => {
        recordingId = options.recording;
        done({ error: 'busy' });
      },
    );
    await expect(recorder.start()).rejects.toMatchObject({ code: 'busy' });
    send({ type: 'level', level: 0.5, durationMs: 1 });
    // A newer start the old one's failure doesn't let go of.
    const recording = await recorder.start();
    send({ type: 'level', level: 0.5, durationMs: 1 });
    expect(recording.level()).toBe(0.5);
  });

  it('does nothing on an event that reaches its listener once its injector is destroyed', async () => {
    stubModule();
    const recorder = await createRecorder();
    const recording = await recorder.start();
    // An event that reaches the old listener before it's taken off.
    const stale = listener!;
    TestBed.resetTestingModule();

    stale({ recording: recordingId, type: 'level', level: 0.5, durationMs: 1 });

    expect(recording.level()).toBe(0);
  });

  it("takes its listener off the shell's event once its injector is destroyed", async () => {
    stubModule();
    await createRecorder();
    expect(listener).toBeDefined();

    TestBed.resetTestingModule();
    await settle();

    // The emitter, and the relay to it, no longer keep the old recorder.
    expect(listener).toBeUndefined();
  });

  it('still takes off a listener whose addition failed once its injector is destroyed', async () => {
    // On the main thread the relay counts a listener before it sends the
    // addition, so one whose addition fails is still held there until it's
    // taken off.
    stubEmitter({
      addListener: async (event: string, fn: Listener) => {
        if (event === 'angularLynxAudioRecorder') listener = fn;
        throw new Error('no background thread');
      },
      removeListener: (event: string, fn: Listener) => {
        if (event === 'angularLynxAudioRecorder' && listener === fn)
          listener = undefined;
      },
    });
    stubModule();
    await createRecorder();
    expect(listener).toBeDefined();

    TestBed.resetTestingModule();
    await settle();

    expect(listener).toBeUndefined();
  });

  it('records without global events', async () => {
    stubEmitter(null);
    stubModule();
    const recorder = await createRecorder();
    const recording = await recorder.start();
    expect((await recording.stop()).uri).toBe(CLIP.uri);
  });

  it("records when the emitter can't be listened to", async () => {
    stubEmitter({
      addListener: () => {
        throw new Error('no background thread');
      },
    });
    stubModule();
    const recorder = await createRecorder();
    await expect(recorder.start()).resolves.toBeDefined();
  });
});
