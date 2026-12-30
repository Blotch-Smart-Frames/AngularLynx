import type {
  GamePlayer,
  GameScore,
  GamesErrorCode,
  GamesStatus,
} from '@blotch/angular-lynx';

/** What `LynxGames` calls and hears, named as the shells name them. */
const MODULE = 'AngularLynxGames';
const EVENT = 'angularLynxGames';

/**
 * What the stores know an achievement or a leaderboard by. The fake doesn't
 * read it: it's here so that {@link setGames} takes angular.json's own.
 */
type StoreIds = { readonly ios?: string; readonly android?: string };

/**
 * The achievements and leaderboards {@link setGames} gives the app: the same
 * object as angular.json's `games`, of which the fake reads only the names,
 * `steps` and `score`.
 */
export type FakeGames = {
  readonly achievements?: Readonly<
    Record<string, StoreIds & { readonly steps?: number }>
  >;
  readonly leaderboards?: Readonly<
    Record<
      string,
      StoreIds & {
        /**
         * `number` when left out. Any string, since that's what TypeScript
         * makes of a value in a JSON file: {@link setGames} refuses others.
         */
        readonly score?: 'number' | 'time' | (string & {});
      }
    >
  >;
  /** Google's project for the game, which the fake doesn't read. */
  readonly android?: { readonly projectId?: string };
};

/** A report the app made, as {@link reportedAchievements} lists it. */
export type ReportedAchievement = {
  readonly name: string;
  /**
   * How many of its steps the player had done, for an achievement with
   * `steps`: all of them when the app unlocked it.
   */
  readonly steps?: number;
  /** The `id` of the player it was reported for. */
  readonly playerId?: string;
};

/** A score the app sent, as {@link reportedScores} lists it. */
export type ReportedScore = {
  readonly name: string;
  readonly score: number;
  /** The `id` of the player it was sent for. */
  readonly playerId?: string;
};

/** A screen of the phone's the app opened, as {@link openedGameScreens} has it. */
export type OpenedGameScreen =
  | { readonly screen: 'achievements' }
  /** Every leaderboard, without a `name`. */
  | { readonly screen: 'leaderboards'; readonly name?: string };

type Done = (answer: Record<string, unknown>) => void;

/** What the runtime sends with each call, the player's number included. */
type Call = { readonly session: number };

/** What the spec has set, and what the app has reported. */
type FakeGameService = {
  games: FakeGames;
  status: GamesStatus;
  player: GamePlayer | undefined;
  /** Changes with the player, as the shells' does. */
  session: number;
  /** Who signs in when the app asks. */
  answer: GamePlayer | undefined;
  error:
    | { readonly code: GamesErrorCode; readonly message: string }
    | undefined;
  readonly achievements: ReportedAchievement[];
  readonly scores: ReportedScore[];
  readonly screens: OpenedGameScreen[];
  /** Each player's best scores, by the player's key and the leaderboard. */
  readonly best: Map<string, GameScore>;
};

type FakeGamesModule = {
  readonly service: FakeGameService;
  state(done: Done): void;
  signIn(done: Done): void;
  achieve(call: Call & { name: string; steps?: number }, done: Done): void;
  submit(call: Call & { name: string; score: number }, done: Done): void;
  best(call: Call & { name: string }, done: Done): void;
  showAchievements(call: Call, done: Done): void;
  showLeaderboard(call: Call & { name?: string }, done: Done): void;
};

type BackgroundGlobals = {
  NativeModules?: Record<string, unknown>;
  readonly lynx: {
    getJSModule(name: string): { emit(event: string): void };
  };
};

/** The part of `@lynx-js/testing-environment`'s environment this uses. */
type TestingEnvironment = {
  readonly backgroundThread: { readonly globalThis: BackgroundGlobals };
  switchToBackgroundThread(): void;
  switchToMainThread(): void;
};

const failure = (code: GamesErrorCode, message: string) => ({
  error: code,
  message,
});

const unknownId = (kind: 'achievement' | 'leaderboard', name: string) =>
  failure(
    'unknown-id',
    `The fake game service has no ${kind} ${name}: add it with setGames().`,
  );

/**
 * Keeps each player's scores apart, a player without an ID by their name.
 */
const bestKey = ({ id, name }: GamePlayer, leaderboard: string) =>
  JSON.stringify([id ?? null, id ? null : name, leaderboard]);

const become = (
  service: FakeGameService,
  status: GamesStatus,
  player?: GamePlayer,
): void => {
  if (service.player?.id !== player?.id || !service.player !== !player) {
    service.session += 1;
  }
  service.status = status;
  service.player = player;
};

const stateOf = ({ status, session, player }: FakeGameService) => ({
  status,
  session,
  ...(player && { player: { ...player } }),
});

/**
 * Why a call can't go through, in the shells' order: the service is missing,
 * someone else is signed in by now, or the spec made it fail.
 */
const refusal = (service: FakeGameService, { session }: Call) => {
  if (service.status === 'unavailable') {
    return failure('unavailable', 'The fake host has no game service.');
  }
  if (!service.player || session !== service.session) {
    return failure('signed-out', 'Nobody is signed in, or someone else is.');
  }
  return service.error && failure(service.error.code, service.error.message);
};

/**
 * Gives the environment's background thread an `AngularLynxGames` module, as
 * the apps `ng build --platform` makes with angular.json's `games` have. It
 * has the achievements and leaderboards {@link setGames} adds, and the player
 * {@link setGamePlayer} signs in. `LynxGames` reaches it through the
 * background thread, as it reaches the shells' module, so specs see the
 * runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's globals:
 * when it's created, and on the reset after each test, so each test starts
 * with nobody signed in and nothing reported.
 */
export const installGamesModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const service: FakeGameService = {
    games: {},
    status: 'signed-out',
    player: undefined,
    session: 0,
    answer: undefined,
    error: undefined,
    achievements: [],
    scores: [],
    screens: [],
    best: new Map(),
  };
  const module: FakeGamesModule = {
    service,
    state(done) {
      done(stateOf(service));
    },
    signIn(done) {
      // The shells' own only fails without a screen to ask on.
      if (service.error?.code === 'failed') {
        return done(failure('failed', service.error.message));
      }
      if (!service.player && service.answer) {
        become(service, 'signed-in', service.answer);
      }
      if (service.status === 'starting') become(service, 'signed-out');
      done(stateOf(service));
    },
    achieve({ name, steps, ...call }, done) {
      const achievement = service.games.achievements?.[name];
      if (!achievement) return done(unknownId('achievement', name));
      const total = achievement.steps;
      if (steps !== undefined && total === undefined) {
        return done(
          failure(
            'failed',
            `The fake game service's ${name} has no steps: give setGames() its steps.`,
          ),
        );
      }
      const refused = refusal(service, call);
      if (refused) return done(refused);
      // The shells send nothing for no steps, which Google doesn't take.
      if (steps !== 0) {
        service.achievements.push({
          name,
          ...(total !== undefined && {
            steps: Math.min(steps ?? total, total),
          }),
          ...(service.player?.id && { playerId: service.player.id }),
        });
      }
      done({});
    },
    submit({ name, score, ...call }, done) {
      const leaderboard = service.games.leaderboards?.[name];
      if (!leaderboard) return done(unknownId('leaderboard', name));
      const refused = refusal(service, call);
      if (refused) return done(refused);
      const player = service.player!;
      // As the shells: a time is as fine as Game Center's, in hundredths of a
      // second.
      const isTime = leaderboard.score === 'time';
      const value = isTime ? Math.floor(score / 10) * 10 : score;
      service.scores.push({
        name,
        score: value,
        ...(player.id && { playerId: player.id }),
      });
      const key = bestKey(player, name);
      const best = service.best.get(key);
      if (!best || (isTime ? value < best.value : value > best.value)) {
        service.best.set(key, { ...best, value });
      }
      done({});
    },
    best({ name, ...call }, done) {
      if (!service.games.leaderboards?.[name]) {
        return done(unknownId('leaderboard', name));
      }
      done(
        refusal(service, call) ?? {
          ...service.best.get(bestKey(service.player!, name)),
        },
      );
    },
    showAchievements(call, done) {
      const refused = refusal(service, call);
      if (!refused) service.screens.push({ screen: 'achievements' });
      done(refused ?? {});
    },
    showLeaderboard({ name, ...call }, done) {
      if (name !== undefined && !service.games.leaderboards?.[name]) {
        return done(unknownId('leaderboard', name));
      }
      const refused = refusal(service, call);
      if (!refused) {
        service.screens.push({
          screen: 'leaderboards',
          ...(name !== undefined && { name }),
        });
      }
      done(refused ?? {});
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

/**
 * The fake service and the environment, read through the environment rather
 * than kept here: under `ng test`, the setup file and the specs can load
 * different copies of this file.
 */
const fake = (
  caller: string,
): { env: TestingEnvironment; service: FakeGameService } => {
  const env = (globalThis as unknown as { lynxTestingEnv?: TestingEnvironment })
    .lynxTestingEnv;
  const module = env?.backgroundThread.globalThis.NativeModules?.[MODULE] as
    | FakeGamesModule
    | undefined;
  if (!env || !module) {
    throw new Error(
      `${caller}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return { env, service: module.service };
};

/**
 * Changes the player and tells the app. A global event arrives on the
 * background thread, so it's sent from there, and specs go on on the main
 * thread.
 */
const change = (
  caller: string,
  status: GamesStatus,
  player?: GamePlayer,
): void => {
  const { env, service } = fake(caller);
  become(service, status, player);
  env.switchToBackgroundThread();
  try {
    env.backgroundThread.globalThis.lynx
      .getJSModule('GlobalEventEmitter')
      .emit(EVENT);
  } finally {
    env.switchToMainThread();
  }
};

/**
 * Gives the fake game service the app's achievements and leaderboards, as the
 * stores have them. It takes angular.json's `games`, or an object with the
 * same names. Each test starts with none, so a report rejects with
 * `unknown-id`, as for a name angular.json doesn't have.
 *
 * @throws A TypeError for a `score` other than `number` or `time`.
 *
 * @example
 * ```ts
 * setGames({
 *   achievements: { 'first-win': {}, collector: { steps: 50 } },
 *   leaderboards: { 'high-score': {}, 'best-lap': { score: 'time' } },
 * });
 * ```
 */
export const setGames = (games: FakeGames): void => {
  for (const [name, { score }] of Object.entries(games.leaderboards ?? {})) {
    // The type can't tell, and a typo would quietly make it one of numbers.
    if (score !== undefined && score !== 'number' && score !== 'time') {
      throw new TypeError(
        `setGames(): ${name}'s score is ${JSON.stringify(score)}. Use "number" or "time", as in angular.json.`,
      );
    }
  }
  fake('setGames').service.games = games;
};

/**
 * Signs a player in, or out with `undefined`, as they do in the phone's
 * settings, and tells the app: `LynxGames.player` follows once the update
 * after it has run, so wait with `findByText()`. A second player takes the
 * first one's place, as on a phone two people share. Each test starts with
 * nobody signed in.
 *
 * @example
 * ```ts
 * await render(Home);
 * setGamePlayer({ id: 'ada', name: 'Ada' });
 * expect(await screen.findByText('Hi, Ada')).toBeInTheDocument();
 * ```
 */
export const setGamePlayer = (player: GamePlayer | undefined): void =>
  change('setGamePlayer', player ? 'signed-in' : 'signed-out', player);

/**
 * Sets `LynxGames.status` to one nobody is signed in with, and tells the app:
 * `starting`, before the phone has said who's playing, `signed-out`, or
 * `unavailable`, as on an Android phone without Google Play services.
 */
export const setGamesStatus = (status: Exclude<GamesStatus, 'signed-in'>) =>
  change('setGamesStatus', status);

/**
 * Sets who signs in when the app calls `LynxGames.signIn()`. Each test starts
 * with `undefined`: the person says no, and `signIn()` resolves with
 * undefined.
 *
 * @example
 * ```ts
 * setGameSignInAnswer({ id: 'ada', name: 'Ada' });
 * fireEvent.tap(screen.getByText('Sign in'));
 * expect(await screen.findByText('Hi, Ada')).toBeInTheDocument();
 * ```
 */
export const setGameSignInAnswer = (player: GamePlayer | undefined): void => {
  fake('setGameSignInAnswer').service.answer = player;
};

/**
 * Makes every call that reports, reads a score or opens a screen reject with
 * a code from now on, or go through again with `undefined`. `signIn()` rejects
 * for `failed` alone, as on a phone.
 *
 * As on a phone, two mistakes come first: a name {@link setGames} doesn't have
 * gives `unknown-id`, and a call while nobody is signed in gives `signed-out`.
 * So sign a player in with {@link setGamePlayer} too.
 *
 * For what the phone itself does, use
 * {@link setGamePlayer} for a player who has left, {@link setGamesStatus} for
 * a phone without a game service, and a name {@link setGames} doesn't have.
 *
 * @example
 * ```ts
 * setGamePlayer({ name: 'Ada' });
 * setGamesError('network');
 * fireEvent.tap(screen.getByText('Send score'));
 * expect(await screen.findByText('Sent next time')).toBeInTheDocument();
 * ```
 */
export const setGamesError = (
  code: GamesErrorCode | undefined,
  message = `The fake game service failed (${code}).`,
): void => {
  fake('setGamesError').service.error = code && { code, message };
};

/**
 * Sets the best score the player signed in has on a leaderboard, for
 * `LynxGames.bestScore()`, or takes it away with `undefined`. Better ones the
 * app submits replace it and keep the rank: higher ones or, on a leaderboard
 * of times, shorter ones.
 *
 * @throws An error while nobody is signed in: call {@link setGamePlayer}
 * first.
 */
export const setBestScore = (
  leaderboard: string,
  score: GameScore | undefined,
): void => {
  const { service } = fake('setBestScore');
  if (!service.player) {
    throw new Error(
      'setBestScore() needs a player: sign one in with setGamePlayer() first.',
    );
  }
  const key = bestKey(service.player, leaderboard);
  if (score) service.best.set(key, { ...score });
  else service.best.delete(key);
};

/**
 * What the app has reported with `unlockAchievement()` and
 * `setAchievementSteps()` and the fake took, oldest first. A report of 0
 * steps isn't in it, since the phone sends nothing.
 *
 * @example
 * ```ts
 * expect(reportedAchievements()).toEqual([
 *   { name: 'collector', steps: 12, playerId: 'ada' },
 * ]);
 * ```
 */
export const reportedAchievements = (): ReportedAchievement[] => [
  ...fake('reportedAchievements').service.achievements,
];

/**
 * The scores the app has sent with `submitScore()` and the fake took, oldest
 * first. A time is rounded down to a hundredth of a second, as on a phone.
 *
 * @example
 * ```ts
 * expect(reportedScores()).toEqual([
 *   { name: 'high-score', score: 1200, playerId: 'ada' },
 * ]);
 * ```
 */
export const reportedScores = (): ReportedScore[] => [
  ...fake('reportedScores').service.scores,
];

/**
 * The phone's own screens the app has opened with `showAchievements()` and
 * `showLeaderboard()`, oldest first.
 *
 * @example
 * ```ts
 * expect(openedGameScreens()).toEqual([
 *   { screen: 'leaderboards', name: 'high-score' },
 * ]);
 * ```
 */
export const openedGameScreens = (): OpenedGameScreen[] => [
  ...fake('openedGameScreens').service.screens,
];
