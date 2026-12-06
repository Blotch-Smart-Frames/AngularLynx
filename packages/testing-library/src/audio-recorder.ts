import type { MicrophonePermission } from '@blotch/angular-lynx';

/** What `LynxAudioRecorder` calls and hears, named as the shells name them. */
const MODULE = 'AngularLynxAudioRecorder';
const EVENT = 'angularLynxAudioRecorder';

/**
 * Whether the fake phone lets the app use its microphone, as
 * `@blotch/angular-lynx`'s `MicrophonePermission` names it.
 */
export type FakeMicrophonePermission = MicrophonePermission;

/** What the fake phone's recordings hold, which {@link setRecordedAudio} sets. */
export type FakeRecordedAudio = {
  /** The clip's bytes, which its `blob()` resolves with. */
  readonly bytes?: Uint8Array;
  /** Its type. `audio/mp4` when left out, as the shells record. */
  readonly mimeType?: string;
  /**
   * How long it plays, in milliseconds. When left out, how long it recorded
   * by the clock, which `vi.useFakeTimers()` moves.
   */
  readonly durationMs?: number;
};

/** The recording the app has open, as {@link audioRecording} reports it. */
export type FakeAudioRecordingInfo = {
  /** `paused` after the app's `pause()` or {@link interruptAudioRecording}. */
  readonly state: 'recording' | 'paused';
  /** The `maxDuration` the app started it with, in milliseconds. */
  readonly maxDuration?: number;
  /**
   * The `notification` the app started it with, which Android shows while
   * it records in the background.
   */
  readonly notification?: { readonly title?: string; readonly text?: string };
};

type Done = (answer: object) => void;

type Open = {
  readonly id: number;
  readonly maxDuration?: number;
  readonly title?: string;
  readonly text?: string;
  recorded: number;
  since: number | undefined;
};

type FakeAudioRecorderModule = {
  permissionState: FakeMicrophonePermission;
  audio: FakeRecordedAudio;
  open: Open | undefined;
  ended: object | undefined;
  clips: number;
  readonly files: Map<string, Uint8Array>;
  permission(done: Done): void;
  requestPermission(done: Done): void;
  start(
    options: {
      recording: number;
      maxDuration?: number;
      title?: string;
      text?: string;
    },
    done: Done,
  ): void;
  pause(done: Done): void;
  resume(done: Done): void;
  stop(done: Done): void;
  cancel(done: Done): void;
  read(options: { uri: string }, done: Done): void;
  delete(options: { uri: string }, done: Done): void;
};

type Emitter = { emit(name: string, args: unknown[]): void };

type BackgroundGlobals = {
  NativeModules?: Record<string, unknown>;
  lynx?: { getJSModule(name: string): Emitter | undefined };
};

/** The part of `@lynx-js/testing-environment`'s environment this uses. */
type TestingEnvironment = {
  readonly backgroundThread: { readonly globalThis: BackgroundGlobals };
  switchToBackgroundThread(): void;
  switchToMainThread(): void;
};

/**
 * What a recording holds when a spec doesn't say: a few bytes, which is all
 * an app's code sees of a clip it uploads or shares.
 */
const DEFAULT_BYTES = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);

const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const failure = (error: string, message: string) => ({ error, message });

const environment = (): TestingEnvironment | undefined =>
  (globalThis as any).lynxTestingEnv;

/**
 * Sends one of the shells' global events from the background thread, where
 * they arrive, and comes back to the main thread, where specs run.
 */
const emit = (payload: object): void => {
  const env = environment()!;
  env.switchToBackgroundThread();
  try {
    env.backgroundThread.globalThis
      .lynx!.getJSModule('GlobalEventEmitter')!
      .emit(EVENT, [payload]);
  } finally {
    env.switchToMainThread();
  }
};

const elapsed = (open: Open): number =>
  open.recorded + (open.since === undefined ? 0 : Date.now() - open.since);

/**
 * Gives the environment's background thread an `AngularLynxAudioRecorder`
 * module, as the apps `ng build --platform` makes with
 * `permissions.microphone` have. Its person hasn't been asked yet: the first
 * start asks, and they allow it, unless {@link setMicrophonePermission} says
 * otherwise. Each recording holds a few bytes, or what
 * {@link setRecordedAudio} says. `LynxAudioRecorder` reaches it through the
 * background thread, as it reaches the shells' module, so specs see the
 * runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's globals:
 * when it's created, and on the reset after each test, so each test starts
 * afresh. Only `NativeModules.AngularLynxAudioRecorder` is added.
 */
export const installAudioRecorderModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  /**
   * Stops the open recording, and describes the clip it made.
   */
  const finish = (): object | undefined => {
    const open = module.open;
    if (!open) return undefined;
    module.open = undefined;
    const bytes = module.audio.bytes ?? DEFAULT_BYTES;
    const mimeType = module.audio.mimeType ?? 'audio/mp4';
    const name = `recording-${++module.clips}.${mimeType === 'audio/mp4' ? 'm4a' : 'audio'}`;
    const uri = `file:///fake/recordings/${name}`;
    // A copy, so a spec changing its array afterwards can't change this clip.
    // Not slice(): a Buffer's slice() shares its memory.
    module.files.set(uri, new Uint8Array(bytes));
    return {
      uri,
      name,
      durationMs: module.audio.durationMs ?? Math.round(elapsed(open)),
      mimeType,
      size: bytes.length,
    };
  };
  const module: FakeAudioRecorderModule = {
    permissionState: 'undetermined',
    audio: {},
    open: undefined,
    ended: undefined,
    clips: 0,
    files: new Map(),
    permission: (done) => done({ permission: module.permissionState }),
    requestPermission: (done) => {
      // The person allows it when asked, as most do.
      if (module.permissionState === 'undetermined') {
        module.permissionState = 'granted';
      }
      done({ permission: module.permissionState });
    },
    start: (options, done) => {
      module.requestPermission(() => {});
      if (module.permissionState === 'unsupported') {
        done(failure('unavailable', "The fake phone can't record."));
        return;
      }
      if (module.permissionState === 'denied') {
        done(failure('denied', "The person didn't allow the microphone."));
        return;
      }
      module.open = {
        id: options.recording,
        ...(options.maxDuration !== undefined && {
          maxDuration: options.maxDuration,
        }),
        ...(options.title !== undefined && { title: options.title }),
        ...(options.text !== undefined && { text: options.text }),
        recorded: 0,
        since: Date.now(),
      };
      module.ended = undefined;
      done({});
    },
    // The runtime pauses only a recording that records, and resumes only
    // one that's paused, and refuses a second start itself.
    pause: (done) => {
      const open = module.open!;
      open.recorded = elapsed(open);
      open.since = undefined;
      done({});
    },
    resume: (done) => {
      module.open!.since = Date.now();
      done({});
    },
    stop: (done) => {
      const clip = finish() ?? module.ended;
      done(clip ? { clip } : failure('failed', 'Nothing is recording.'));
    },
    cancel: (done) => {
      module.open = undefined;
      module.ended = undefined;
      done({});
    },
    read: ({ uri }, done) => {
      const bytes = module.files.get(uri);
      done(
        bytes
          ? { base64: toBase64(bytes) }
          : failure('failed', "The recording couldn't be read."),
      );
    },
    // As the shells do: a file whose resolved folder is its recordings
    // folder, whether or not the file is still there.
    delete: ({ uri }, done) => {
      const url = URL.canParse(uri) ? new URL(uri) : undefined;
      if (
        url?.protocol !== 'file:' ||
        url.pathname.slice(0, url.pathname.lastIndexOf('/')) !==
          '/fake/recordings'
      ) {
        done(failure('failed', "That isn't one of this app's recordings."));
        return;
      }
      module.files.delete(uri);
      done({});
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

const fakeModule = (caller: string): FakeAudioRecorderModule => {
  // Read through the environment rather than kept here: under `ng test`, the
  // setup file and the specs can load different copies of this module.
  const module = environment()?.backgroundThread.globalThis.NativeModules?.[
    MODULE
  ] as FakeAudioRecorderModule | undefined;
  if (!module) {
    throw new Error(
      `${caller}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return module;
};

/**
 * Sets whether the fake phone lets the app use its microphone: what
 * `LynxAudioRecorder.permission` reads, and what `start()` finds. `denied`
 * has `start()` reject with `denied`, and `unsupported` with `unavailable`,
 * as on a phone without the module. `undetermined`, where each test starts,
 * has the next start ask and the person allow it.
 *
 * Set it before the component that injects `LynxAudioRecorder` renders: the
 * service reads the permission when it's created, and each time the app
 * comes back to the foreground.
 */
export const setMicrophonePermission = (
  permission: FakeMicrophonePermission,
): void => {
  fakeModule('setMicrophonePermission').permissionState = permission;
};

/**
 * Sets what the fake phone's recordings hold from now on: the bytes a
 * clip's `blob()` resolves with, its type and its length.
 *
 * @example
 * ```ts
 * setRecordedAudio({ bytes: voiceNote, durationMs: 4200 });
 * await render(VoiceNote);
 * fireEvent.tap(screen.getByText('Record'));
 * await waitForUpdate();
 * fireEvent.tap(screen.getByText('Stop'));
 * expect(await screen.findByText('0:04')).toBeInTheDocument();
 * ```
 */
export const setRecordedAudio = (audio: FakeRecordedAudio): void => {
  fakeModule('setRecordedAudio').audio = audio;
};

/**
 * The recording the app has open, or undefined while none is, such as
 * before `start()` and after `stop()`.
 */
export const audioRecording = (): FakeAudioRecordingInfo | undefined => {
  const open = fakeModule('audioRecording').open;
  if (!open) return undefined;
  return {
    state: open.since === undefined ? 'paused' : 'recording',
    ...(open.maxDuration !== undefined && { maxDuration: open.maxDuration }),
    ...((open.title !== undefined || open.text !== undefined) && {
      notification: {
        ...(open.title !== undefined && { title: open.title }),
        ...(open.text !== undefined && { text: open.text }),
      },
    }),
  };
};

/**
 * Sends the open recording's level (0..1) and its length so far by the
 * clock, as the shells do about ten times a second. Once it's as long as its
 * `maxDuration`, it ends instead, as the shells end it, and the app's
 * `stop()` resolves with the clip. Does nothing while none records.
 */
export const emitAudioLevel = (level: number): void => {
  const module = fakeModule('emitAudioLevel');
  const open = module.open;
  if (!open || open.since === undefined) return;
  const durationMs = Math.round(elapsed(open));
  if (open.maxDuration !== undefined && durationMs >= open.maxDuration) {
    module.ended = finishOpen(module);
    emit({ type: 'ended', recording: open.id, clip: module.ended });
    return;
  }
  emit({ type: 'level', recording: open.id, level, durationMs });
};

/**
 * Pauses the open recording as the system does for a phone call, or for the
 * app going to the background without angular.json's `backgroundRecording`:
 * the app's recording turns `paused`, and its `resume()` carries on. Does
 * nothing while none records.
 */
export const interruptAudioRecording = (): void => {
  const module = fakeModule('interruptAudioRecording');
  const open = module.open;
  if (!open || open.since === undefined) return;
  open.recorded = elapsed(open);
  open.since = undefined;
  emit({ type: 'paused', recording: open.id });
};

/**
 * Ends the open recording with an error, as the shells do when the
 * microphone fails: the app's recording turns `stopped`, its `error` holds
 * an `AudioRecorderError` with code `failed` and `message`, and its `stop()`
 * rejects with it. Does nothing while none is open.
 */
export const failAudioRecording = (
  message = 'The microphone failed.',
): void => {
  const module = fakeModule('failAudioRecording');
  const open = module.open;
  if (!open) return;
  module.open = undefined;
  emit({ type: 'ended', recording: open.id, error: 'failed', message });
};

/**
 * The open recording's clip, through the module's own stop.
 */
const finishOpen = (module: FakeAudioRecorderModule): object => {
  let clip: object | undefined;
  module.stop((answer) => {
    clip = (answer as { clip: object }).clip;
  });
  return clip!;
};
