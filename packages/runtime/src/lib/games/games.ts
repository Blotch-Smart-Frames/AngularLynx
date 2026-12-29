import {
  computed,
  DestroyRef,
  inject,
  Injectable,
  type Signal,
  signal,
} from '@angular/core';
import { callOnBackground } from '../background-call';
import { isHeadless } from '../headless';
import { LynxNativeModule } from '../native-module/native-module';
import { pageWindow } from '../share/share';

/**
 * The native module and global event of the apps `ng build --platform` makes
 * with angular.json's `games` (`GamesModule.swift` and `GamesModule.kt` in
 * `packages/native/templates`). The event carries nothing: it says the
 * player has changed, and the runtime asks who it is.
 */
const GAMES_MODULE = 'AngularLynxGames';
const GAMES_EVENT = 'angularLynxGames';

/** The person playing, as the phone's game service knows them. */
export type GamePlayer = {
  /**
   * An ID that stays the same for this person in this game: Game Center's
   * `gamePlayerID`, or the Play Games player ID. Undefined for a person Game
   * Center gives only a temporary one.
   *
   * It says whose saved game to open, and isn't proof of who someone is: a
   * changed app can send a server any ID.
   */
  readonly id?: string;
  /** The nickname they chose, to show. They can change it. */
  readonly name: string;
};

/** The player's own score on a leaderboard. */
export type GameScore = {
  /** The score, or the time in milliseconds. */
  readonly value: number;
  /**
   * Their place, from 1. Undefined where Google doesn't rank them, such as
   * someone who keeps their game activity to themselves.
   */
  readonly rank?: number;
};

/**
 * Who's playing, as {@link LynxGames.status} says it:
 *
 * - `starting`: the phone hasn't said yet. It lasts seconds at most.
 * - `signed-in`: {@link LynxGames.player} has them.
 * - `signed-out`: nobody is, because they said no, have no account, or the
 *   store doesn't know the game yet.
 * - `unavailable`: the host has no game service: an app without angular.json's
 *   `games`, an Android phone without Google Play services, Lynx Explorer,
 *   the web preview, or a refresh in the background.
 */
export type GamesStatus =
  | 'starting'
  | 'signed-in'
  | 'signed-out'
  | 'unavailable';

/**
 * Why a call failed:
 *
 * - `unavailable`: the host has no game service (see {@link GamesStatus}).
 * - `signed-out`: nobody is signed in, or someone else has signed in since
 *   the call was made. Nothing was sent.
 * - `unknown-id`: angular.json's `games` has no achievement or leaderboard of
 *   that name, or the store doesn't know the ID it has there.
 * - `network`: the game service couldn't be reached.
 * - `failed`: anything else; the message has the phone's reason.
 */
export type GamesErrorCode =
  | 'unavailable'
  | 'signed-out'
  | 'unknown-id'
  | 'network'
  | 'failed';

/** The error {@link LynxGames} rejects with. */
export class GamesError extends Error {
  constructor(
    readonly code: GamesErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'GamesError';
  }
}

/**
 * The codes the shells send. One this runtime doesn't know, from a newer
 * shell, reads as `failed`, so an app's `switch` on the code stays complete.
 */
const ERROR_CODES: readonly unknown[] = [
  'unavailable',
  'signed-out',
  'unknown-id',
  'network',
  'failed',
] satisfies GamesErrorCode[];

const STATUSES: readonly unknown[] = [
  'starting',
  'signed-in',
  'signed-out',
  'unavailable',
] satisfies GamesStatus[];

const unavailable = () =>
  new GamesError(
    'unavailable',
    "This host has no game service. Only the apps `ng build --platform` makes with angular.json's `games` have one, on a phone with Game Center or Google Play services.",
  );

/** What the shells answer, before it's checked. */
type Answer = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Answer =>
  typeof value === 'object' && value !== null;

/**
 * Calls the shells' module.
 *
 * @throws GamesError - for an answer with an error, or `unavailable` without a
 * module.
 */
const callModule = async (
  method: string,
  args: readonly unknown[] = [],
): Promise<Answer> => {
  // The web preview has no shell to call, and a refresh in the background no
  // screen for anyone to sign in on.
  if (pageWindow() || isHeadless()) throw unavailable();
  let answer: unknown;
  try {
    // callNativeModuleAsync keeps the module's callback on the background
    // thread, where NativeModules lives, so nothing stays registered once it
    // answers.
    answer = await callOnBackground(
      'callNativeModuleAsync',
      GAMES_MODULE,
      method,
      [...args],
    );
  } catch {
    throw unavailable();
  }
  if (!isRecord(answer)) return {};
  if (answer['error'] !== undefined) {
    const { error, message } = answer;
    throw new GamesError(
      (ERROR_CODES.includes(error) ? error : 'failed') as GamesErrorCode,
      typeof message === 'string'
        ? message
        : 'The game service failed without saying why.',
    );
  }
  return answer;
};

/** What the runtime knows about the player. */
type State = {
  readonly status: GamesStatus;
  readonly player?: GamePlayer;
  /**
   * The shell's number for this player, which goes back with each call: the
   * shell refuses it once someone else is signed in.
   */
  readonly session?: number;
};

const toPlayer = (value: unknown): GamePlayer | undefined => {
  if (!isRecord(value) || typeof value['name'] !== 'string') return undefined;
  const { id, name } = value;
  return { ...(typeof id === 'string' && id && { id }), name };
};

const toState = (answer: Answer): State => {
  const player =
    answer['status'] === 'signed-in' ? toPlayer(answer['player']) : undefined;
  if (player && typeof answer['session'] === 'number') {
    return { status: 'signed-in', player, session: answer['session'] };
  }
  // Signed in without a player can't be used, and a status this runtime
  // doesn't know says nobody is.
  return {
    status:
      answer['status'] !== 'signed-in' && STATUSES.includes(answer['status'])
        ? (answer['status'] as GamesStatus)
        : 'signed-out',
  };
};

const isSame = (a: State, b: State): boolean =>
  a.status === b.status &&
  a.session === b.session &&
  a.player?.id === b.player?.id &&
  a.player?.name === b.player?.name;

/**
 * Checks a score or a number of steps, which both services keep as whole
 * numbers. From 0: Google doesn't say what a negative score does, so one is
 * refused on both rather than ranked on one of them alone.
 */
const checkCount = (name: string, value: number): void => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(
      `${name} has to be a whole number from 0, not ${value}.`,
    );
  }
};

type GlobalEventEmitter = {
  addListener(name: string, listener: () => void): unknown;
  removeListener(name: string, listener: () => void): unknown;
};

/**
 * The phone's game service, Game Center on iOS and Play Games Services on
 * Android: who's playing, their achievements, and their scores on
 * leaderboards.
 *
 * Both sign the player in by themselves as the app starts, and may show a
 * screen of their own to someone who has no account yet. The game goes on
 * meanwhile, and without it: {@link player} has the person once they're
 * signed in.
 *
 * Achievements and leaderboards are made in App Store Connect and Play
 * Console, and angular.json's `games` gives each a name for the app's code,
 * with its ID in both.
 *
 * Progress reported while nobody is signed in, or the phone is offline, can be
 * lost. So a game keeps its own totals, and reports them again when someone
 * signs in: steps only go up, and only the best score counts. On a phone two
 * people share, keep the totals by {@link GamePlayer.id}, or one person's
 * progress is reported as the other's.
 *
 * The native module is in an app only when angular.json's build options set
 * `games`. Without it, and in Lynx Explorer and the web preview, `status` is
 * `unavailable`. The testing library's `setGamePlayer()` signs someone in in
 * specs, and `reportedScores()` and `reportedAchievements()` say what the app
 * reported.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "games": {
 *   "android": { "projectId": "123456789012" },
 *   "achievements": {
 *     "collector": { "ios": "collector", "android": "CgkI…", "steps": 50 }
 *   },
 *   "leaderboards": {
 *     "high-score": { "ios": "high_score", "android": "CgkI…" }
 *   }
 * }
 * ```
 *
 * ```typescript
 * @Service()
 * export class Progress {
 *   readonly #games = inject(LynxGames);
 *   readonly #saved = inject(SavedGames);
 *
 *   constructor() {
 *     // Runs as someone signs in, and again as their totals change.
 *     effect(() => {
 *       const id = this.#games.player()?.id;
 *       if (!id) return;
 *       // Each player's own: two people can share a phone.
 *       const { coins, best } = this.#saved.totals(id);
 *       void this.#report(coins, best);
 *     });
 *   }
 *
 *   async #report(coins: number, best: number) {
 *     try {
 *       await this.#games.setAchievementSteps('collector', coins);
 *       await this.#games.submitScore('high-score', best);
 *     } catch (error) {
 *       // The game goes on, and reports the totals again next time.
 *       if (!(error instanceof GamesError)) throw error;
 *     }
 *   }
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxGames {
  readonly #state = signal<State>(
    { status: pageWindow() || isHeadless() ? 'unavailable' : 'starting' },
    { equal: isSame },
  );
  #isDestroyed = false;
  /**
   * How many times the state has been asked for, and which of them it holds:
   * an answer that comes after a later one's says who was playing before.
   */
  #asked = 0;
  #kept = 0;
  /** Set until the first answer, which a call made before it waits for. */
  #starting: Promise<void> | undefined;
  #signingIn: Promise<GamePlayer | undefined> | undefined;

  /**
   * Whether someone is signed in. It can change at any time: people change
   * accounts in the phone's settings.
   */
  readonly status: Signal<GamesStatus> = computed(() => this.#state().status);

  /** The person signed in, or undefined while nobody is. */
  readonly player: Signal<GamePlayer | undefined> = computed(
    () => this.#state().player,
  );

  constructor() {
    // Listening before the first question, so a change that comes meanwhile
    // isn't missed.
    const emitter =
      inject(LynxNativeModule).getJSModule<GlobalEventEmitter>(
        'GlobalEventEmitter',
      );
    const listener = () => void this.#ask();
    const added = Promise.resolve()
      .then(() => emitter?.addListener(GAMES_EVENT, listener))
      .catch(() => {
        // Without a background thread there are no global events to hear.
      });
    this.#starting = added
      .then(() => this.#ask())
      .then(() => {
        this.#starting = undefined;
      });
    inject(DestroyRef).onDestroy(() => {
      this.#isDestroyed = true;
      void added
        .then(() => emitter?.removeListener(GAMES_EVENT, listener))
        .catch(() => {
          // Without a background thread there's nothing to take off.
        });
    });
  }

  /**
   * Asks the shell who's playing.
   */
  async #ask(): Promise<void> {
    if (this.#isDestroyed) return;
    const question = ++this.#asked;
    try {
      this.#keep(question, toState(await callModule('state')));
    } catch (error) {
      // Any other failure leaves what the app knows.
      if ((error as GamesError).code === 'unavailable') {
        this.#keep(question, { status: 'unavailable' });
      }
    }
  }

  #keep(question: number, state: State): void {
    if (this.#isDestroyed || question < this.#kept) return;
    this.#kept = question;
    this.#state.set(state);
  }

  /**
   * Calls the module as the player signed in now, whoever that is by the time
   * it answers.
   */
  async #call(
    method: string,
    options: Readonly<Record<string, unknown>> = {},
  ): Promise<Answer> {
    if (this.#starting) await this.#starting;
    return callModule(method, [
      { ...options, session: this.#state().session ?? -1 },
    ]);
  }

  /**
   * Asks the person to sign in, for a button in the app's own settings: they
   * may have said no when the app started. Resolves with the player, or with
   * undefined when nobody is signed in after it.
   *
   * Android shows Google's screen again. iOS decides for itself when to show
   * Apple's, and may show nothing: when this resolves with undefined there,
   * point the person to Game Center in the Settings app.
   *
   * Neither platform lets an app sign a person out. They do it in the phone's
   * settings.
   *
   * Rejects with a {@link GamesError}: `unavailable` where the host has no
   * game service, and `failed`.
   */
  signIn(): Promise<GamePlayer | undefined> {
    this.#signingIn ??= this.#signIn().finally(() => {
      this.#signingIn = undefined;
    });
    return this.#signingIn;
  }

  async #signIn(): Promise<GamePlayer | undefined> {
    const state = toState(await callModule('signIn'));
    // Newer than any question still waiting, which was asked before it.
    this.#keep(++this.#asked, state);
    if (state.status === 'unavailable') throw unavailable();
    return state.player;
  }

  /**
   * Reports an achievement as earned, by its name in angular.json's
   * `games.achievements`. One with `steps` gets all of them. The phone shows
   * its own message the first time; earning one again does nothing.
   *
   * Resolves once the report is made. Rejects with a {@link GamesError}:
   * `unavailable`, `signed-out`, `unknown-id`, `network` or `failed`.
   * Offline, iOS rejects with `network`, and Android may keep the report and
   * resolve. Report it again later either way.
   */
  async unlockAchievement(name: string): Promise<void> {
    await this.#call('achieve', { name });
  }

  /**
   * Reports how many steps of an achievement the player has done, in all:
   * the total so far, not the steps since the last report. Fewer than
   * reported before changes nothing, and reaching the `steps` angular.json
   * gives it earns it.
   *
   * Resolves and rejects as {@link unlockAchievement} does, with `failed` for
   * an achievement without `steps`.
   *
   * @throws RangeError - when `steps` isn't a whole number from 0.
   */
  async setAchievementSteps(name: string, steps: number): Promise<void> {
    checkCount('The number of steps', steps);
    await this.#call('achieve', { name, steps });
  }

  /**
   * Sends a score to a leaderboard, by its name in angular.json's
   * `games.leaderboards`: a whole number, or for one with `"score": "time"` a
   * time in milliseconds, which both platforms round down to a hundredth of a
   * second. A leaderboard with decimals takes the number without its point,
   * such as 1234 for 12.34.
   *
   * Resolves and rejects as {@link unlockAchievement} does.
   *
   * @throws RangeError - when `score` isn't a whole number from 0.
   */
  async submitScore(name: string, score: number): Promise<void> {
    checkCount('A score', score);
    await this.#call('submit', { name, score });
  }

  /**
   * The player's own best score of all time on a leaderboard, or undefined
   * when they have none. Other people's are on the phone's own screen (see
   * {@link showLeaderboard}).
   *
   * Rejects with a {@link GamesError}: `unavailable`, `signed-out`,
   * `unknown-id`, `network` or `failed`.
   */
  async bestScore(name: string): Promise<GameScore | undefined> {
    const { value, rank } = await this.#call('best', { name });
    if (value === undefined) return undefined;
    if (!Number.isSafeInteger(value)) {
      throw new GamesError('failed', 'The game service sent no usable score.');
    }
    return {
      value: value as number,
      ...(Number.isSafeInteger(rank) &&
        (rank as number) > 0 && { rank: rank as number }),
    };
  }

  /**
   * Opens the phone's own screen of the game's achievements, and resolves once
   * it has been asked to open. Neither platform says reliably when the person
   * closes it.
   *
   * Rejects with a {@link GamesError}: `unavailable`, `signed-out`, `network`
   * or `failed`.
   */
  async showAchievements(): Promise<void> {
    await this.#call('showAchievements');
  }

  /**
   * Opens the phone's own screen of a leaderboard, or of all of them without a
   * name. Resolves as {@link showAchievements} does.
   *
   * Rejects with a {@link GamesError}: `unavailable`, `signed-out`,
   * `unknown-id`, `network` or `failed`.
   */
  async showLeaderboard(name?: string): Promise<void> {
    await this.#call('showLeaderboard', name === undefined ? {} : { name });
  }
}
