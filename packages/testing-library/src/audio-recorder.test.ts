/**
 * LynxAudioRecorder in rendered specs (issue #922).
 *
 * The setup file gives the environment an audio recorder module whose
 * permission setMicrophonePermission() sets, whose clips setRecordedAudio()
 * fills, and whose level emitAudioLevel() sends. Calls go through the
 * background thread, as the shells' do.
 */

import { Component, inject, signal } from '@angular/core';
import {
  type AudioClip,
  AudioRecorderError,
  type AudioRecording,
  type AudioRecordingNotification,
  LYNX_ELEMENTS,
  LynxAudioRecorder,
} from '@blotch/angular-lynx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  audioRecording,
  emitAudioLevel,
  failAudioRecording,
  fireEvent,
  interruptAudioRecording,
  render,
  screen,
  setMicrophonePermission,
  setRecordedAudio,
  waitForUpdate,
} from './index.js';
import { installAudioRecorderModule } from './audio-recorder.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

/** Each app's recorder, in the order the apps were rendered in. */
const recorders: LynxAudioRecorder[] = [];

@Component({
  selector: 'voice-note',
  imports: [LYNX_ELEMENTS],
  template: `
    <view (bindtap)="record()"><text>Record</text></view>
    <view (bindtap)="pause()"><text>Pause</text></view>
    <view (bindtap)="resume()"><text>Resume</text></view>
    <view (bindtap)="stop()"><text>Stop</text></view>
    <view (bindtap)="cancel()"><text>Cancel</text></view>
    <text>Permission: {{ recorder.permission() }}</text>
    <text>State: {{ recording()?.state() ?? 'idle' }}</text>
    <text>Level: {{ recording()?.level() ?? 0 }}</text>
    <text>{{ status() }}</text>
    <text>Bytes: {{ bytes() }}</text>
  `,
})
class VoiceNote {
  readonly recorder = inject(LynxAudioRecorder);

  constructor() {
    recorders.push(this.recorder);
  }
  readonly recording = signal<AudioRecording | undefined>(undefined);
  readonly status = signal('Nothing yet');
  readonly bytes = signal('');

  async record(): Promise<void> {
    try {
      this.recording.set(await this.recorder.start({ maxDuration: 60_000 }));
    } catch (error) {
      this.status.set(
        error instanceof AudioRecorderError ? `Error: ${error.code}` : 'Error',
      );
    }
  }

  pause = () => this.recording()?.pause();
  resume = () => this.recording()?.resume();
  cancel = () => this.recording()?.cancel();

  async stop(): Promise<void> {
    try {
      const clip = await this.recording()!.stop();
      const bytes = new Uint8Array(await (await clip.blob()).arrayBuffer());
      this.status.set(`${clip.name} ${clip.mimeType} ${clip.durationMs}ms`);
      this.bytes.set(bytes.join(','));
    } catch (error) {
      this.status.set(
        error instanceof AudioRecorderError
          ? `Error: ${error.code} ${error.message}`
          : 'Error',
      );
    }
  }
}

/**
 * Stops a note without reading it, so a spec can read it later.
 */
@Component({
  selector: 'kept-note',
  imports: [LYNX_ELEMENTS],
  template: `
    <view (bindtap)="record()"><text>Record</text></view>
    <view (bindtap)="keep()"><text>Keep</text></view>
    <view (bindtap)="read()"><text>Read</text></view>
    <view (click)="discard()"><text>Discard</text></view>
    <text>Kept: {{ bytes() }}</text>
  `,
})
class KeptNote {
  readonly #recorder = inject(LynxAudioRecorder);
  #recording?: AudioRecording;
  #clip?: AudioClip;
  readonly bytes = signal('');

  record = async () => {
    this.#recording = await this.#recorder.start();
  };
  keep = async () => {
    this.#clip = await this.#recording!.stop();
  };
  read = async () => {
    try {
      const blob = await this.#clip!.blob();
      this.bytes.set(new Uint8Array(await blob.arrayBuffer()).join(','));
    } catch (error) {
      this.bytes.set((error as Error).message);
    }
  };
  discard = async () => {
    await this.#clip!.delete();
    this.bytes.set('deleted');
  };
}

/**
 * Records a meeting, with the notification Android shows while it goes on
 * in the background: each button starts one with a different part of it.
 */
@Component({
  selector: 'meeting-recorder',
  imports: [LYNX_ELEMENTS],
  template: `
    <view (bindtap)="record({ title: 'Team meeting', text: 'Recording' })">
      <text>Both</text>
    </view>
    <view (bindtap)="record({ title: 'Team meeting' })">
      <text>Title</text>
    </view>
    <view (bindtap)="record({ text: 'Recording' })"><text>Text</text></view>
    <view (bindtap)="cancel()"><text>Cancel</text></view>
  `,
})
class MeetingRecorder {
  readonly #recorder = inject(LynxAudioRecorder);
  #recording?: AudioRecording;

  record = async (notification: AudioRecordingNotification) => {
    this.#recording = await this.#recorder.start({ notification });
  };
  cancel = () => this.#recording?.cancel();
}

const tap = async (text: string) => {
  fireEvent.tap(screen.getByText(text));
  await settle();
};

afterEach(() => {
  vi.useRealTimers();
});

describe('LynxAudioRecorder under the testing library', () => {
  it('asks on the first start, records, and stops into a clip', async () => {
    setRecordedAudio({ bytes: new Uint8Array([7, 8, 9]), durationMs: 4200 });
    await render(VoiceNote);
    await settle();
    expect(screen.getByText('Permission: undetermined')).toBeInTheDocument();
    expect(audioRecording()).toBeUndefined();

    await tap('Record');
    expect(screen.getByText('Permission: granted')).toBeInTheDocument();
    expect(screen.getByText('State: recording')).toBeInTheDocument();
    expect(audioRecording()).toEqual({
      state: 'recording',
      maxDuration: 60_000,
    });

    emitAudioLevel(0.5);
    await settle();
    expect(screen.getByText('Level: 0.5')).toBeInTheDocument();

    await tap('Stop');
    expect(
      screen.getByText('recording-1.m4a audio/mp4 4200ms'),
    ).toBeInTheDocument();
    expect(screen.getByText('Bytes: 7,8,9')).toBeInTheDocument();
    expect(audioRecording()).toBeUndefined();
    // Nothing records now, so a level goes nowhere.
    emitAudioLevel(0.5);
  });

  it("reports the notification each recording started with, and none when it's left out", async () => {
    await render(MeetingRecorder);
    for (const [button, notification] of [
      ['Both', { title: 'Team meeting', text: 'Recording' }],
      ['Title', { title: 'Team meeting' }],
      ['Text', { text: 'Recording' }],
    ] as const) {
      await tap(button);
      expect(audioRecording()).toEqual({ state: 'recording', notification });
      await tap('Cancel');
    }
  });

  it('times a clip by the clock, leaving pauses out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(0);
    setRecordedAudio({ mimeType: 'audio/ogg' });
    await render(VoiceNote);
    await tap('Record');
    vi.setSystemTime(1000);
    await tap('Pause');
    expect(audioRecording()?.state).toBe('paused');
    // A paused recording sends no level, and pausing again does nothing.
    emitAudioLevel(0.9);
    await tap('Pause');
    vi.setSystemTime(5000);
    await tap('Resume');
    await tap('Resume');
    vi.setSystemTime(5500);
    await tap('Stop');
    expect(
      screen.getByText('recording-1.audio audio/ogg 1500ms'),
    ).toBeInTheDocument();
  });

  it('stops a paused recording at the length it had', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(0);
    await render(VoiceNote);
    await tap('Record');
    vi.setSystemTime(800);
    await tap('Pause');
    vi.setSystemTime(9000);
    await tap('Stop');
    expect(
      screen.getByText('recording-1.m4a audio/mp4 800ms'),
    ).toBeInTheDocument();
  });

  it('ends a recording at its maxDuration', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(0);
    await render(VoiceNote);
    await tap('Record');
    vi.setSystemTime(60_000);
    emitAudioLevel(0.2);
    await settle();
    expect(screen.getByText('State: stopped')).toBeInTheDocument();
    await tap('Stop');
    expect(
      screen.getByText('recording-1.m4a audio/mp4 60000ms'),
    ).toBeInTheDocument();
  });

  it('is paused by an interruption, and resumes', async () => {
    await render(VoiceNote);
    await tap('Record');
    interruptAudioRecording();
    await settle();
    expect(screen.getByText('State: paused')).toBeInTheDocument();
    // Only a recording that records can be interrupted.
    interruptAudioRecording();
    await tap('Resume');
    expect(screen.getByText('State: recording')).toBeInTheDocument();
  });

  it('fails a recording', async () => {
    await render(VoiceNote);
    failAudioRecording();
    await tap('Record');
    failAudioRecording('The microphone broke');
    await settle();
    expect(screen.getByText('State: stopped')).toBeInTheDocument();
    await tap('Stop');
    expect(
      screen.getByText('Error: failed The microphone broke'),
    ).toBeInTheDocument();
  });

  it('cancels a recording, after which it has no clip', async () => {
    await render(VoiceNote);
    await tap('Record');
    await tap('Cancel');
    expect(screen.getByText('State: stopped')).toBeInTheDocument();
    expect(audioRecording()).toBeUndefined();
    await tap('Stop');
    expect(screen.getByText(/^Error: failed/)).toBeInTheDocument();
  });

  it('refuses a second recording while one is open', async () => {
    await render(VoiceNote);
    await tap('Record');
    await tap('Record');
    expect(screen.getByText('Error: busy')).toBeInTheDocument();
  });

  it('rejects a start once the person refused, or on a phone that cannot record', async () => {
    setMicrophonePermission('denied');
    await render(VoiceNote);
    await settle();
    expect(screen.getByText('Permission: denied')).toBeInTheDocument();
    await tap('Record');
    expect(screen.getByText('Error: denied')).toBeInTheDocument();

    setMicrophonePermission('unsupported');
    await tap('Record');
    expect(screen.getByText('Error: unavailable')).toBeInTheDocument();
  });

  it("reads back only the fake phone's own recordings", () => {
    // The installer's contract, on globals of the spec's own.
    const threadGlobals: { NativeModules?: Record<string, unknown> } = {};
    installAudioRecorderModule(threadGlobals);
    const module = threadGlobals.NativeModules!['AngularLynxAudioRecorder'] as {
      read(options: object, done: (answer: object) => void): void;
      stop(done: (answer: object) => void): void;
    };
    const answers: object[] = [];
    module.read({ uri: 'file:///elsewhere.m4a' }, (answer) =>
      answers.push(answer),
    );
    module.stop((answer) => answers.push(answer));
    expect(answers).toEqual([
      { error: 'failed', message: "The recording couldn't be read." },
      { error: 'failed', message: 'Nothing is recording.' },
    ]);
  });

  it("deletes a stopped clip's file", async () => {
    await render(KeptNote);
    await tap('Record');
    await tap('Keep');
    await tap('Discard');
    expect(screen.getByText('Kept: deleted')).toBeInTheDocument();
    await tap('Read');
    expect(
      screen.getByText('Kept: recording-1.m4a was deleted.'),
    ).toBeInTheDocument();
  });

  it("deletes only the fake phone's own recordings, gone or not", () => {
    const threadGlobals: { NativeModules?: Record<string, unknown> } = {};
    installAudioRecorderModule(threadGlobals);
    const module = threadGlobals.NativeModules!['AngularLynxAudioRecorder'] as {
      start(options: object, done: (answer: object) => void): void;
      stop(done: (answer: object) => void): void;
      read(options: object, done: (answer: object) => void): void;
      delete(options: object, done: (answer: object) => void): void;
    };
    const answers: object[] = [];
    const push = (answer: object) => answers.push(answer);
    module.start({ recording: 1 }, push);
    let uri = '';
    module.stop((answer) => {
      uri = (answer as { clip: { uri: string } }).clip.uri;
    });
    module.delete({ uri: 'file:///elsewhere.m4a' }, push);
    module.delete({ uri: 'file:///fake/recordings/../outside.m4a' }, push);
    module.delete({ uri: 'not a url' }, push);
    module.delete({ uri }, push);
    module.read({ uri }, push);
    module.delete({ uri }, push);
    expect(answers).toEqual([
      {},
      { error: 'failed', message: "That isn't one of this app's recordings." },
      { error: 'failed', message: "That isn't one of this app's recordings." },
      { error: 'failed', message: "That isn't one of this app's recordings." },
      {},
      { error: 'failed', message: "The recording couldn't be read." },
      {},
    ]);
  });

  it('keeps the bytes a clip was recorded with', async () => {
    // A Buffer's slice() shares its memory, so it's the harder case.
    const bytes = Buffer.from([7, 8, 9]);
    setRecordedAudio({ bytes });
    await render(KeptNote);
    await tap('Record');
    await tap('Keep');
    bytes[0] = 1;
    await tap('Read');
    expect(screen.getByText('Kept: 7,8,9')).toBeInTheDocument();
  });

  it('leaves the recording of an app it replaced as it was', async () => {
    await render(VoiceNote);
    await settle();
    const recording = await recorders.at(-1)!.start();
    await render(VoiceNote);
    await settle();

    emitAudioLevel(0.5);
    await settle();

    expect(recording.level()).toBe(0);
  });

  it('says what it needs outside the environment', () => {
    const env = (globalThis as { lynxTestingEnv?: unknown }).lynxTestingEnv;
    (globalThis as { lynxTestingEnv?: unknown }).lynxTestingEnv = undefined;
    try {
      expect(() => setMicrophonePermission('granted')).toThrow(
        /setMicrophonePermission\(\) needs the testing library's environment/,
      );
    } finally {
      (globalThis as { lynxTestingEnv?: unknown }).lynxTestingEnv = env;
    }
  });
});
