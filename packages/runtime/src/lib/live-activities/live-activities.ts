import { DestroyRef, ErrorHandler, inject, Injectable } from '@angular/core';
import { callOnBackground } from '../background-call';
import {
  type Fields,
  fieldsOf,
  isObject,
  numberAt,
  oneOf,
  routeAt,
  textAt,
} from '../field-checks';
import { addHandler, type Handlers } from '../handlers';
import { isHeadless } from '../headless';
import { type JsonCompatible, type JsonValue, toJson } from '../json-value';
import { LynxNativeModule } from '../native-module/native-module';
import { utf8Length } from '../network/websocket';
import { pageWindow } from '../share/share';

/**
 * The native module and global event of the apps `ng build --platform` makes
 * with angular.json's `liveActivities` (`LiveActivitiesModule.swift` and
 * `LiveActivitiesModule.kt` in `packages/native/templates`).
 */
const LIVE_ACTIVITIES_MODULE = 'AngularLynxLiveActivities';
const LIVE_ACTIVITIES_EVENT = 'angularLynxLiveActivities';

/**
 * The most an activity's content and route take together, in bytes. It's
 * iOS's limit, kept on Android too, so what fits on one fits on the other.
 */
const MOST_BYTES = 4096;

/** The fields of a {@link LiveActivityContent}. */
const CONTENT_FIELDS = [
  'title',
  'text',
  'shortText',
  'progress',
  'endsAt',
  'values',
] as const;

/**
 * Nothing more to ask of values that JSON can hold. `Values & JsonCompatible`
 * would do too, but have TypeScript take a 3 for the type `3` and not `number`,
 * and then refuse the 2 it changes to.
 */
type OnlyJson<Values> = Values extends JsonCompatible<Values> ? unknown : never;

/** What a live activity shows. */
export type LiveActivityContent<Values = Readonly<Record<string, JsonValue>>> =
  {
    /** Its first line, such as "Sam is on the way". */
    readonly title: string;
    /** A second line. */
    readonly text?: string;
    /**
     * A few letters for the smallest places, such as "12 min": iOS's Dynamic
     * Island, and the status bar from Android 16 on, which shows about seven.
     */
    readonly shortText?: string;
    /** How far along it is, from 0 to 1, as a progress bar. */
    readonly progress?: number;
    /**
     * When it's over. The phone counts down to it by itself, also while the
     * app isn't running.
     */
    readonly endsAt?: Date;
    /**
     * More for the Swift the app draws the activity with on iOS, by the names
     * and types of its `Values` struct. Android doesn't use them.
     */
    readonly values?: Values & OnlyJson<Values>;
  };

/** What {@link LynxLiveActivities.start} takes. */
export type LiveActivityStart<Values = Readonly<Record<string, JsonValue>>> =
  LiveActivityContent<Values> & {
    /**
     * The page a tap opens, as the router's paths are written, such as
     * '/orders/42'. It can't change later. Without one, a tap opens the app
     * where it was.
     */
    readonly route?: string;
  };

/** What {@link LiveActivity.end} takes. */
export type LiveActivityEnding<Values = Readonly<Record<string, JsonValue>>> = (
  | LiveActivityContent<Values>
  | { readonly [Field in keyof LiveActivityContent]?: undefined }
) & {
  /**
   * When the phone takes it off the Lock Screen:
   *
   * - `'later'`: by itself, within four hours. The default.
   * - `'now'`: at once.
   * - A date: then, and within four hours.
   */
  readonly remove?: 'later' | 'now' | Date;
};

/** One live activity the person can see. */
export type LiveActivity<Values = Readonly<Record<string, JsonValue>>> = {
  /** This activity's own ID, which no other has. */
  readonly id: string;
  /** Its `kind` in angular.json's `liveActivities`. */
  readonly kind: string;
  /** The page its tap opens. */
  readonly route?: string;
  /**
   * Shows `content` in place of what it showed. A field left out is gone from
   * it.
   *
   * Android shows no more than one change a second, and always the latest.
   *
   * @returns `true`, or `false` when the activity is no longer shown, such as
   * after the person dismissed it. It isn't an error, and doesn't bring the
   * activity back.
   */
  update(content: LiveActivityContent<Values>): Promise<boolean>;
  /**
   * Ends the activity, with `content` as the last thing it shows, or else what
   * it shows now. It resolves too when it was already gone.
   */
  end(content?: LiveActivityEnding<Values>): Promise<void>;
};

/**
 * A live activity that went without the app ending it, as
 * {@link LynxLiveActivities.onGone} hears it.
 */
export type LiveActivityGone = {
  readonly id: string;
  readonly kind: string;
  readonly route?: string;
  /**
   * - `dismissed`: the person removed it. It doesn't mean they want what it's
   *   about, such as their order, to stop.
   * - `ended`: the phone did, since it had been shown for as long as it may,
   *   or since an Android phone was restarted, which clears them.
   */
  readonly reason: 'dismissed' | 'ended';
};

/** Whether the app can show live activities, as the phone is set now. */
export type LiveActivitiesStatus = {
  /**
   * - `on`: it can.
   * - `ask`: the person hasn't said yet. Ask with
   *   `LynxNotifications.requestPermission()`. Only Android 13 and later need
   *   it.
   * - `off`: the person turned them off in Settings, or notifications on
   *   Android.
   * - `unavailable`: the host has none: an app without angular.json's
   *   `liveActivities`, iOS before 16.2, Lynx Explorer or the web preview.
   */
  readonly state: 'on' | 'ask' | 'off' | 'unavailable';
  /**
   * Whether it's shown where the phone shows what goes on now: the Lock Screen
   * and the Dynamic Island on iOS, and Android 16's Live Updates. Elsewhere on
   * Android it's an ordinary notification.
   */
  readonly prominent: boolean;
};

/**
 * Why a {@link LynxLiveActivities} call failed:
 *
 * - `unavailable`: as the {@link LiveActivitiesStatus} of that name.
 * - `unknown-kind`: angular.json's `liveActivities` has none of this `kind`.
 *   Build the app again after adding one.
 * - `off`: the phone doesn't let the app show one.
 *   {@link LynxLiveActivities.status} says whether the person can be asked.
 * - `background`: one can only start while the app is on the screen.
 * - `too-many`: the app or the phone shows as many as it can.
 * - `too-large`: the content and the route take more than 4 KB.
 * - `invalid-values`: the app's Swift can't read `values`. The message says
 *   which one. Only iOS can tell.
 * - `failed`: anything else. The message says why, where the phone does.
 */
export type LiveActivityErrorCode =
  | 'unavailable'
  | 'unknown-kind'
  | 'off'
  | 'background'
  | 'too-many'
  | 'too-large'
  | 'invalid-values'
  | 'failed';

const MESSAGES: Readonly<
  Record<Exclude<LiveActivityErrorCode, 'unknown-kind'>, string>
> = {
  unavailable:
    'This app has no live activities. Build it with ng build --platform ios or android, and list them in "liveActivities" in angular.json. On an iPhone they need iOS 16.2.',
  off: "The phone doesn't let the app show live activities. LynxLiveActivities.status() says whether the person can be asked.",
  background: 'A live activity can only start while the app is on the screen.',
  'too-many': 'The phone shows as many live activities as it can.',
  'too-large': "A live activity's content and route take 4 KB at most.",
  'invalid-values':
    "The Swift of this live activity can't read `values`. Its Values struct needs the same names and types.",
  failed: "The phone couldn't do it.",
};

/** The error {@link LynxLiveActivities}' calls reject with. */
export class LiveActivityError extends Error {
  constructor(
    readonly code: LiveActivityErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LiveActivityError';
  }
}

/** What the native module answers with. */
type Answer = {
  readonly error?: unknown;
  readonly message?: unknown;
  /** `status`. */
  readonly state?: unknown;
  readonly prominent?: unknown;
  /** `start`: the new activity's ID. */
  readonly id?: unknown;
  /** `update`: whether it's still shown. */
  readonly shown?: unknown;
  /** `running` and `takeGone`. */
  readonly activities?: unknown;
};

/** An activity as the shells list it. */
type Listed = {
  readonly id: string;
  readonly kind: string;
  readonly route?: string;
  readonly reason?: unknown;
};

type GlobalEventEmitter = {
  addListener(name: string, listener: () => void): unknown;
  removeListener(name: string, listener: () => void): unknown;
};

const errorOf = (
  code: unknown,
  kind?: string,
  message?: unknown,
): LiveActivityError => {
  if (code === 'unknown-kind') {
    return new LiveActivityError(
      code,
      `angular.json's liveActivities has none of the kind "${kind}". If you've just added it, build the app again.`,
    );
  }
  const known = (
    Object.hasOwn(MESSAGES, String(code)) ? code : 'failed'
  ) as keyof typeof MESSAGES;
  return new LiveActivityError(
    known,
    typeof message === 'string' && message !== '' ? message : MESSAGES[known],
  );
};

const listedIn = (answer: Answer | undefined): readonly Listed[] =>
  Array.isArray(answer?.activities)
    ? (answer.activities as (Partial<Listed> | undefined)[]).filter(
        (activity): activity is Listed =>
          typeof activity?.id === 'string' && typeof activity.kind === 'string',
      )
    : [];

const dateAt = (value: unknown, place: string): number => {
  const time = value instanceof Date ? value.getTime() : NaN;
  if (Number.isNaN(time)) {
    throw new TypeError(`${place} has to be a valid Date.`);
  }
  return time;
};

/**
 * What an activity shows, as the JSON the shells keep. A date is a number of
 * milliseconds in it, since Swift would read one its own way.
 */
const contentJson = (content: Fields, route: string | undefined): string => {
  const { text, shortText, progress, endsAt, values } = content;
  if (values !== undefined && !isObject(values)) {
    throw new TypeError('values has to be an object.');
  }
  const json = toJson(
    {
      title: textAt(content['title'], 'title'),
      ...(text !== undefined && { text: textAt(text, 'text') }),
      ...(shortText !== undefined && {
        shortText: textAt(shortText, 'shortText'),
      }),
      ...(progress !== undefined && {
        progress: numberAt(progress, 'progress', 0, 1),
      }),
      ...(endsAt !== undefined && { endsAt: dateAt(endsAt, 'endsAt') }),
      ...(values !== undefined && { values }),
    },
    '`values` can only have what JSON can hold',
  );
  if (bytesOnIos(json) + bytesOnIos(JSON.stringify({ route })) > MOST_BYTES) {
    throw errorOf('too-large');
  }
  return json;
};

/**
 * How long a text of JSON is as iOS writes it, with each slash escaped.
 */
const bytesOnIos = (json: string): number =>
  utf8Length(json) + json.split('/').length - 1;

/**
 * Shows something that's going on outside the app until it's over, such as a
 * timer, a delivery or a game: a Live Activity on iOS, on the Lock Screen and
 * in the Dynamic Island, and a Live Update on Android 16. Android before that
 * shows an ordinary notification that stays.
 *
 * angular.json's `liveActivities` lists the kinds an app has. Android draws
 * them itself. On iOS the app can draw a kind of its own in Swift, and one
 * without gets a plain look.
 *
 * One can only start while the app is on the screen. After that the app
 * changes it whenever it runs, also in the background, and the countdown to
 * `endsAt` goes on by itself. Start one for something the person has begun and
 * wants to follow: both phones ask for that, and both let the person turn
 * them off.
 *
 * iOS ends an activity after eight hours, and Android does here too. iOS then
 * leaves it on the Lock Screen for up to four more.
 *
 * Only the apps `ng build --platform` and `ng serve --platform` make with
 * `liveActivities` have them. Elsewhere, such as in Lynx Explorer and the web
 * preview, `status()` says `unavailable` and the other calls reject with that
 * code.
 *
 * @usageNotes
 * ```json
 * "liveActivities": [{ "kind": "timer" }]
 * ```
 *
 * ```typescript
 * const timer = await inject(LynxLiveActivities).start('timer', {
 *   title: 'Pasta',
 *   endsAt: new Date(Date.now() + 9 * 60_000),
 *   route: '/timers/pasta',
 * });
 * await timer.end({ title: 'The pasta is done' });
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxLiveActivities {
  readonly #errorHandler = inject(ErrorHandler);
  readonly #modules = inject(LynxNativeModule);
  readonly #destroyRef = inject(DestroyRef);

  /** The activities the app has had in its hands, so each stays one object. */
  readonly #activities = new Map<string, unknown>();
  readonly #handlers: Handlers<(activity: LiveActivityGone) => void> =
    new Set();
  /** What went, and no handler was left to hear once the shell said so. */
  readonly #unheard: LiveActivityGone[] = [];
  #listens = false;

  /**
   * The call before, whichever way it ended. They reach the phone in the order
   * the app made them, so the last content is the one that stays.
   */
  #before: Promise<unknown> = Promise.resolve();

  /**
   * Whether the app can show live activities now. Ask again when the app comes
   * back to the screen: the person may have been in Settings.
   */
  async status(): Promise<LiveActivitiesStatus> {
    const answer = await callModule('status');
    const state = (['on', 'ask', 'off'] as const).find(
      (each) => each === answer?.state,
    );
    return {
      state: state ?? 'unavailable',
      prominent: state !== undefined && answer?.prominent === true,
    };
  }

  /**
   * Starts a live activity. It never asks the person for permission: see
   * {@link status}.
   *
   * @param kind - Its `kind` in angular.json's `liveActivities`.
   * @param content - What it shows, and the `route` its tap opens.
   *
   * Rejects with a `TypeError` or a `RangeError` for a mistake in the content,
   * and with a {@link LiveActivityError} otherwise.
   */
  async start<Values = Readonly<Record<string, JsonValue>>>(
    kind: string,
    content: LiveActivityStart<Values>,
  ): Promise<LiveActivity<Values>> {
    const fields = fieldsOf(content, 'The content', [
      ...CONTENT_FIELDS,
      'route',
    ]);
    const route =
      fields['route'] === undefined
        ? undefined
        : routeAt(fields['route'], 'route');
    const json = contentJson(fields, route);
    return this.#inOrder(async () => {
      const { id } = await call(
        'start',
        { kind, content: json, ...(route !== undefined && { route }) },
        kind,
      );
      if (typeof id !== 'string') throw errorOf('failed');
      return this.#activityOf<Values>({ id, kind, route });
    });
  }

  /**
   * The app's activities that are still shown, the oldest first, also the ones
   * it started before it was last closed. An activity is the same object each
   * time.
   *
   * @param kind - Only those of this `kind`.
   */
  async running<Values = Readonly<Record<string, JsonValue>>>(
    kind?: string,
  ): Promise<readonly LiveActivity<Values>[]> {
    return this.#inOrder(async () => {
      const listed = listedIn(await call('running'));
      const shown = new Set(listed.map(({ id }) => id));
      for (const id of this.#activities.keys()) {
        if (!shown.has(id)) this.#activities.delete(id);
      }
      return listed
        .filter((activity) => kind === undefined || activity.kind === kind)
        .map((activity) => this.#activityOf<Values>(activity));
    });
  }

  /**
   * Calls `handler` for each activity that went without the app ending it,
   * once. For one that went while the app wasn't running, that's the next time
   * it runs.
   *
   * Called from an injection context, such as a constructor, the handler is
   * removed when the component or service is destroyed.
   *
   * @returns A function that removes the handler.
   */
  onGone(handler: (activity: LiveActivityGone) => void): () => void {
    const remove = addHandler(this.#handlers, handler);
    this.#listen();
    // Once the code giving it has finished: a constructor that calls this
    // first hasn't yet set the fields the handler reads.
    queueMicrotask(() => void this.#tellGone());
    return remove;
  }

  /**
   * The one object for an activity, however often the app asks for it. The
   * type of its values is the app's word.
   */
  #activityOf<Values>({
    id,
    kind,
    route,
  }: Omit<Listed, 'reason'>): LiveActivity<Values> {
    const known = this.#activities.get(id);
    if (known) return known as LiveActivity<Values>;
    const activity: LiveActivity<Values> = {
      id,
      kind,
      ...(route !== undefined && { route }),
      update: async (content) => {
        const json = contentJson(
          fieldsOf(content, 'The content', CONTENT_FIELDS),
          route,
        );
        return this.#inOrder(async () => {
          const { shown } = await call('update', { id, content: json });
          return shown === true;
        });
      },
      end: async (content = {}) => {
        const fields = fieldsOf(content, 'The content', [
          ...CONTENT_FIELDS,
          'remove',
        ]);
        const { remove = 'later' } = fields;
        const changes = CONTENT_FIELDS.some(
          (field) => fields[field] !== undefined,
        );
        const request = {
          id,
          remove:
            remove instanceof Date
              ? dateAt(remove, 'remove')
              : oneOf(remove, 'remove', ['later', 'now']),
          ...(changes && { content: contentJson(fields, route) }),
        };
        await this.#inOrder(() => call('end', request));
      },
    };
    this.#activities.set(id, activity);
    return activity;
  }

  /**
   * Hears from the shell when an activity goes, from the first handler on.
   */
  #listen(): void {
    if (this.#listens) return;
    this.#listens = true;
    const emitter =
      this.#modules.getJSModule<GlobalEventEmitter>('GlobalEventEmitter');
    const listener = () => void this.#tellGone();
    const added = Promise.resolve().then(() =>
      emitter?.addListener(LIVE_ACTIVITIES_EVENT, listener),
    );
    // What went before is asked for as each handler is given. This is for what
    // goes between that and the shell's first event.
    void added.then(listener, () => {
      // Without a background thread there are no global events to hear.
    });
    this.#destroyRef.onDestroy(() => {
      void added
        .then(() => emitter?.removeListener(LIVE_ACTIVITIES_EVENT, listener))
        .catch(() => {
          // Without a background thread nothing was added.
        });
    });
  }

  /**
   * Tells the handlers which activities went. The shell keeps those until it's
   * asked, so without a handler they wait there. An app that a background
   * refresh started without a screen leaves them for the one the person opens.
   */
  async #tellGone(): Promise<void> {
    if (this.#handlers.size === 0 || isHeadless()) return;
    const listed = listedIn(await callModule('takeGone'));
    this.#unheard.push(
      ...listed.map(({ id, kind, route, reason }): LiveActivityGone => ({
        id,
        kind,
        ...(route !== undefined && { route }),
        reason: reason === 'ended' ? 'ended' : 'dismissed',
      })),
    );
    // The last handler may have gone while the shell answered.
    if (this.#handlers.size === 0) return;
    for (const gone of this.#unheard.splice(0)) {
      this.#activities.delete(gone.id);
      for (const { handler } of Array.from(this.#handlers)) {
        try {
          handler(gone);
        } catch (error) {
          this.#errorHandler.handleError(error);
        }
      }
    }
  }

  #inOrder<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#before.then(work);
    this.#before = result.catch(() => undefined);
    return result;
  }
}

/**
 * Calls the module, and resolves with its answer: undefined on a host without
 * the module, or in the web preview.
 */
const callModule = async (
  method: string,
  args: readonly unknown[] = [],
): Promise<Answer | undefined> => {
  if (pageWindow()) return undefined;
  try {
    return (await callOnBackground(
      'callNativeModuleAsync',
      LIVE_ACTIVITIES_MODULE,
      method,
      [...args],
    )) as Answer | undefined;
  } catch {
    return undefined;
  }
};

/**
 * Calls the module, and throws what it fails with.
 */
const call = async (
  method: string,
  request?: object,
  kind?: string,
): Promise<Answer> => {
  const answer = await callModule(method, request ? [request] : []);
  if (!answer) throw errorOf('unavailable');
  if (answer.error !== undefined) {
    throw errorOf(answer.error, kind, answer.message);
  }
  return answer;
};
