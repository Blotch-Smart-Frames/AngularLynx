import type { PlatformType } from '../system-info/system-info';
import {
  AudioRecorderError,
  type MicrophonePermission,
  type RawClip,
  type RecorderHost,
  type RecordingSink,
} from './audio-recorder';

/** How often the web preview measures the level, as the shells send it. */
const LEVEL_INTERVAL = 100;

/** The quietest level a meter shows, in dBFS: 0 below it, as in the shells. */
const LEVEL_FLOOR_DB = -60;

/**
 * The parts of the browser the web preview's recorder uses. The runtime
 * builds without the DOM's types, since Lynx has no DOM.
 */
type WebMediaStream = {
  getTracks(): readonly { stop(): void }[];
};

type WebMediaRecorder = {
  readonly mimeType: string;
  readonly state: 'inactive' | 'recording' | 'paused';
  ondataavailable: ((event: { readonly data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: { readonly error?: { message?: string } }) => void) | null;
  start(): void;
  pause(): void;
  resume(): void;
  stop(): void;
};

type WebAnalyzer = {
  readonly fftSize: number;
  getFloatTimeDomainData(array: Float32Array): void;
};

type WebAudioContext = {
  createMediaStreamSource(stream: WebMediaStream): {
    connect(node: WebAnalyzer): void;
  };
  createAnalyser(): WebAnalyzer;
  close(): Promise<void>;
};

type WebWindow = {
  readonly navigator: {
    readonly mediaDevices?: {
      getUserMedia(constraints: { audio: boolean }): Promise<WebMediaStream>;
    };
    readonly permissions?: {
      query(descriptor: { name: string }): Promise<{ readonly state: string }>;
    };
  };
  readonly MediaRecorder?: {
    new (
      stream: WebMediaStream,
      options?: { mimeType?: string },
    ): WebMediaRecorder;
    isTypeSupported?(type: string): boolean;
  };
  readonly AudioContext?: new () => WebAudioContext;
  readonly URL: { createObjectURL(blob: Blob): string };
  setInterval(handler: () => void, ms: number): number;
  clearInterval(id: number): void;
};

type WebGlobal = {
  readonly frameElement?: {
    readonly ownerDocument: { readonly defaultView: WebWindow | null };
  } | null;
  readonly document?: { readonly defaultView: WebWindow | null };
};

/**
 * The window of the page showing the app in Lynx for Web, or undefined
 * elsewhere.
 *
 * Web-core runs the main thread, where Angular runs, in a hidden iframe of
 * the page's origin. The microphone prompt and the recorder belong to the
 * page the person sees, so the recorder records there, as the image picker
 * opens its dialog there. Elsewhere it's left alone even where a document
 * exists, such as in unit tests under jsdom, which stand in for a native host.
 */
const webWindow = (): WebWindow | undefined => {
  if (
    typeof SystemInfo === 'undefined' ||
    // `@lynx-js/types`' PlatformType leaves out the 'web' web-core reports.
    (SystemInfo.platform as PlatformType) !== 'web'
  ) {
    return undefined;
  }
  const web = globalThis as unknown as WebGlobal;
  try {
    return (
      web.frameElement?.ownerDocument.defaultView ??
      web.document?.defaultView ??
      undefined
    );
  } catch {
    // A page of another origin, which the iframe can't reach.
    return web.document?.defaultView ?? undefined;
  }
};

/**
 * The formats to ask for, best first: the shells' AAC in MPEG-4, which every
 * platform plays, before Chrome's and Firefox's WebM.
 */
const PREFERRED_TYPES = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];

/**
 * `audio/webm;codecs=opus` → `audio/webm`.
 */
const baseType = (type: string): string =>
  type.split(';')[0]!.trim() || 'audio/webm';

const EXTENSIONS: Record<string, string> = {
  'audio/mp4': 'm4a',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
};

/**
 * Loudness on the shells' scale: the decibels of `rms` (1 is full scale),
 * from {@link LEVEL_FLOOR_DB} to 0, as 0..1.
 */
export const levelOf = (rms: number): number => {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db - LEVEL_FLOOR_DB) / -LEVEL_FLOOR_DB));
};

/** The type of the {@link RecorderHost} the web preview records with. */
export type WebRecorderHost = RecorderHost;

/**
 * The web preview's recorder, with the browser's `MediaRecorder`, or
 * undefined outside the web preview.
 */
export const webRecorderHost = (): WebRecorderHost | undefined => {
  const web = webWindow();
  return web ? browserHost(web) : undefined;
};

/** The recorder of the page `web` is, exported for its tests. */
export const browserHost = (web: WebWindow): RecorderHost => {
  const unavailable = () =>
    new AudioRecorderError(
      'unavailable',
      "This browser can't record audio: it has no MediaRecorder or microphone.",
    );
  const supported = () =>
    web.MediaRecorder !== undefined && web.navigator.mediaDevices !== undefined;
  /** Whether the person refused when this page asked. */
  let refused = false;
  let session:
    | {
        readonly recorder: WebMediaRecorder;
        readonly stream: WebMediaStream;
        readonly context?: WebAudioContext;
        readonly chunks: Blob[];
        readonly sink: RecordingSink;
        readonly maxDuration?: number;
        readonly timer: number;
        /** How long it recorded before its latest start or resume. */
        recorded: number;
        /** When it last started or resumed, or undefined while paused. */
        since: number | undefined;
        /** Settles with the clip once the recorder stops. */
        finished?: Promise<RawClip>;
      }
    | undefined;

  /** The clips' bytes, by their blob: URL. */
  const blobs = new Map<string, Blob>();

  const elapsed = (s: NonNullable<typeof session>): number =>
    s.recorded + (s.since === undefined ? 0 : Date.now() - s.since);

  const release = (s: NonNullable<typeof session>) => {
    web.clearInterval(s.timer);
    for (const track of s.stream.getTracks()) track.stop();
    void s.context?.close().catch(() => {});
  };

  /**
   * Stops the recorder, and resolves with the clip it made.
   */
  const finish = (): Promise<RawClip> => {
    const s = session!;
    if (s.finished) return s.finished;
    const durationMs = Math.round(elapsed(s));
    s.since = undefined;
    s.recorded = durationMs;
    s.finished = new Promise<RawClip>((resolve, reject) => {
      s.recorder.onstop = () => {
        release(s);
        const mimeType = baseType(
          s.recorder.mimeType || s.chunks[0]?.type || '',
        );
        const blob = new Blob(s.chunks, { type: mimeType });
        const uri = web.URL.createObjectURL(blob);
        // blob() hands back the bytes themselves: they're the page's already.
        blobs.set(uri, blob);
        resolve({
          uri,
          name: `recording-${Date.now()}.${EXTENSIONS[mimeType] ?? 'webm'}`,
          durationMs,
          mimeType,
          size: blob.size,
        });
      };
      s.recorder.onerror = (event) =>
        reject(
          new AudioRecorderError(
            'failed',
            event.error?.message ?? "The browser couldn't record.",
          ),
        );
      s.recorder.stop();
    });
    return s.finished;
  };

  return {
    permission: async () => {
      if (!supported()) return 'unsupported';
      if (refused) return 'denied';
      try {
        const status = await web.navigator.permissions?.query({
          name: 'microphone',
        });
        if (status?.state === 'granted') return 'granted';
        if (status?.state === 'denied') return 'denied';
      } catch {
        // Firefox doesn't know the microphone's permission name.
      }
      return 'undetermined';
    },
    requestPermission: async (): Promise<MicrophonePermission> => {
      if (!supported()) return 'unsupported';
      try {
        const stream = await web.navigator.mediaDevices!.getUserMedia({
          audio: true,
        });
        for (const track of stream.getTracks()) track.stop();
        return 'granted';
      } catch {
        refused = true;
        return 'denied';
      }
    },
    start: async (_id, { maxDuration }, sink) => {
      if (!supported()) throw unavailable();
      if (session && !session.finished) {
        throw new AudioRecorderError('busy', 'Another recording is open.');
      }
      let stream: WebMediaStream;
      try {
        stream = await web.navigator.mediaDevices!.getUserMedia({
          audio: true,
        });
      } catch (error) {
        const name = (error as { name?: string })?.name;
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          refused = true;
          throw new AudioRecorderError(
            'denied',
            "The person didn't allow the microphone.",
          );
        }
        throw new AudioRecorderError(
          'failed',
          (error as { message?: string })?.message ??
            "The browser couldn't open the microphone.",
        );
      }
      const Recorder = web.MediaRecorder!;
      const mimeType = PREFERRED_TYPES.find(
        (type) => Recorder.isTypeSupported?.(type) ?? false,
      );
      const recorder = new Recorder(stream, mimeType ? { mimeType } : {});
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      // The level, from the loudness of the microphone's latest samples.
      let context: WebAudioContext | undefined;
      let analyzer: WebAnalyzer | undefined;
      try {
        context = web.AudioContext ? new web.AudioContext() : undefined;
        analyzer = context?.createAnalyser();
        if (context && analyzer) {
          context.createMediaStreamSource(stream).connect(analyzer);
        }
      } catch {
        // A meter that stays at 0 is better than no recording.
      }
      const samples = new Float32Array(analyzer?.fftSize ?? 0);
      const timer = web.setInterval(() => {
        const s = session;
        if (!s || s.finished || s.since === undefined) return;
        const durationMs = Math.round(elapsed(s));
        if (s.maxDuration !== undefined && durationMs >= s.maxDuration) {
          finish().then(
            (clip) => s.sink.ended({ clip }),
            (error: AudioRecorderError) => s.sink.ended({ error }),
          );
          return;
        }
        let level = 0;
        if (analyzer) {
          analyzer.getFloatTimeDomainData(samples);
          let sum = 0;
          for (const sample of samples) sum += sample * sample;
          level = levelOf(Math.sqrt(sum / samples.length));
        }
        s.sink.level(level, durationMs);
      }, LEVEL_INTERVAL);
      session = {
        recorder,
        stream,
        context,
        chunks,
        sink,
        maxDuration,
        timer,
        recorded: 0,
        since: Date.now(),
      };
      recorder.start();
    },
    pause: async () => {
      if (!session || session.finished || session.since === undefined) return;
      session.recorder.pause();
      session.recorded = elapsed(session);
      session.since = undefined;
    },
    resume: async () => {
      if (!session || session.finished || session.since !== undefined) return;
      session.recorder.resume();
      session.since = Date.now();
    },
    stop: async () => {
      if (!session) {
        throw new AudioRecorderError('failed', 'Nothing is recording.');
      }
      const clip = await finish();
      return clip;
    },
    cancel: async () => {
      if (!session) return;
      const s = session;
      session = undefined;
      if (!s.finished) {
        s.recorder.onstop = () => release(s);
        s.recorder.stop();
      }
    },
    blob: async (clip) => {
      const blob = blobs.get(clip.uri);
      if (!blob) {
        throw new AudioRecorderError(
          'failed',
          `${clip.name} isn't one of this page's recordings.`,
        );
      }
      return blob;
    },
  };
};
