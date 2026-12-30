/**
 * LynxGames under the testing library: the setup gives the environment's
 * background thread an AngularLynxGames module, a fake game service that
 * setGames() fills, setGamePlayer() signs people in to, and
 * reportedAchievements() and reportedScores() read.
 */

import { Component, inject, signal } from '@angular/core';
import {
  type GamePlayer,
  type GameScore,
  type GamesError,
  type GamesErrorCode,
  LYNX_ELEMENTS,
  LynxGames,
} from '@blotch/angular-lynx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  openedGameScreens,
  render,
  reportedAchievements,
  reportedScores,
  screen,
  setBestScore,
  setGamePlayer,
  setGames,
  setGamesError,
  setGameSignInAnswer,
  setGamesStatus,
  waitForUpdate,
} from './index.js';

const ada: GamePlayer = { id: 'ada', name: 'Ada' };
const grace: GamePlayer = { id: 'grace', name: 'Grace' };

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 6; i++) await waitForUpdate();
};

@Component({
  selector: 'game-home',
  imports: [LYNX_ELEMENTS],
  template: `
    <text>Status: {{ games.status() }}</text>
    <text>Player: {{ games.player()?.name ?? 'nobody' }}</text>
    <text>Last: {{ last() }}</text>
  `,
})
class Home {
  readonly games = inject(LynxGames);
  readonly last = signal('');

  /**
   * Makes a call, and shows how it went.
   */
  async run(call: (games: LynxGames) => Promise<unknown>) {
    try {
      this.last.set(JSON.stringify(await call(this.games)) ?? 'done');
    } catch (error) {
      this.last.set((error as GamesError).code);
    }
    await settle();
    return this.last();
  }
}

const start = async () => {
  const { componentRef } = await render(Home);
  await settle();
  return componentRef.instance;
};

beforeEach(() =>
  setGames({
    achievements: { 'first-win': {}, collector: { steps: 50 } },
    leaderboards: { 'high-score': {}, 'best-lap': { score: 'time' } },
  }),
);

afterEach(() => vi.unstubAllGlobals());

describe('the player', () => {
  it('is nobody as each test starts, then who the spec signs in and out', async () => {
    await start();
    expect(screen.getByText('Status: signed-out')).toBeInTheDocument();
    setGamePlayer(ada);
    expect(await screen.findByText('Player: Ada')).toBeInTheDocument();
    setGamePlayer(grace);
    expect(await screen.findByText('Player: Grace')).toBeInTheDocument();
    setGamePlayer(undefined);
    expect(await screen.findByText('Player: nobody')).toBeInTheDocument();
    expect(screen.getByText('Status: signed-out')).toBeInTheDocument();
  });

  it.each(['starting', 'signed-out', 'unavailable'] as const)(
    'can be missing while %s',
    async (status) => {
      setGamePlayer(ada);
      setGamesStatus(status);
      await start();
      expect(screen.getByText(`Status: ${status}`)).toBeInTheDocument();
      expect(screen.getByText('Player: nobody')).toBeInTheDocument();
    },
  );

  it('signs in as the spec answers', async () => {
    const home = await start();
    expect(await home.run((games) => games.signIn())).toBe('done');
    expect(screen.getByText('Status: signed-out')).toBeInTheDocument();
    setGameSignInAnswer(ada);
    expect(await home.run((games) => games.signIn())).toBe(JSON.stringify(ada));
    expect(screen.getByText('Player: Ada')).toBeInTheDocument();
    // Someone who's signed in stays, whoever would have answered.
    setGameSignInAnswer(grace);
    expect(await home.run((games) => games.signIn())).toBe(JSON.stringify(ada));
  });

  it('has settled once signIn() has, though the phone was still starting', async () => {
    setGamesStatus('starting');
    const home = await start();
    await home.run((games) => games.signIn());
    expect(screen.getByText('Status: signed-out')).toBeInTheDocument();
  });

  it("can't sign in without a game service", async () => {
    setGamesStatus('unavailable');
    const home = await start();
    expect(await home.run((games) => games.signIn())).toBe('unavailable');
  });
});

describe('reports', () => {
  it('lists the achievements, with who they were for', async () => {
    setGamePlayer(ada);
    const home = await start();
    await home.run((games) => games.unlockAchievement('first-win'));
    await home.run((games) => games.setAchievementSteps('collector', 0));
    await home.run((games) => games.setAchievementSteps('collector', 12));
    setGamePlayer(grace);
    await settle();
    await home.run((games) => games.setAchievementSteps('collector', 80));
    await home.run((games) => games.unlockAchievement('collector'));
    expect(reportedAchievements()).toEqual([
      { name: 'first-win', playerId: 'ada' },
      { name: 'collector', steps: 12, playerId: 'ada' },
      { name: 'collector', steps: 50, playerId: 'grace' },
      { name: 'collector', steps: 50, playerId: 'grace' },
    ]);
  });

  it('lists the scores, with who they were for', async () => {
    setGamePlayer({ name: 'Ada' });
    const home = await start();
    await home.run((games) => games.submitScore('high-score', 1200));
    setGamePlayer(grace);
    await settle();
    await home.run((games) => games.submitScore('best-lap', 61_238));
    expect(reportedScores()).toEqual([
      { name: 'high-score', score: 1200 },
      { name: 'best-lap', score: 61_230, playerId: 'grace' },
    ]);
  });

  it('refuses one made as another player, as the shells do', async () => {
    setGamePlayer(ada);
    const home = await start();
    setGamePlayer(grace);
    // The app still shows Ada, and means Ada's score.
    expect(home.games.player()).toEqual(ada);
    expect(await home.run((games) => games.submitScore('high-score', 1))).toBe(
      'signed-out',
    );
    expect(reportedScores()).toEqual([]);
  });

  it('refuses steps for an achievement without them', async () => {
    setGamePlayer(ada);
    const home = await start();
    expect(
      await home.run((games) => games.setAchievementSteps('first-win', 1)),
    ).toBe('failed');
    expect(reportedAchievements()).toEqual([]);
  });

  it('lists the screens the app opened', async () => {
    setGamePlayer(ada);
    const home = await start();
    await home.run((games) => games.showAchievements());
    await home.run((games) => games.showLeaderboard());
    await home.run((games) => games.showLeaderboard('high-score'));
    expect(openedGameScreens()).toEqual([
      { screen: 'achievements' },
      { screen: 'leaderboards' },
      { screen: 'leaderboards', name: 'high-score' },
    ]);
  });
});

describe('best scores', () => {
  const best = (home: Home, name = 'high-score') =>
    home
      .run((games) => games.bestScore(name))
      .then((shown) =>
        shown === 'done' ? undefined : (JSON.parse(shown) as GameScore),
      );

  it("keeps each player's best of what the app sends", async () => {
    setGamePlayer(ada);
    const home = await start();
    expect(await best(home)).toBeUndefined();
    for (const score of [500, 1200, 800]) {
      await home.run((games) => games.submitScore('high-score', score));
    }
    expect(await best(home)).toEqual({ value: 1200 });
    for (const time of [61_230, 59_990, 60_000]) {
      await home.run((games) => games.submitScore('best-lap', time));
    }
    expect(await best(home, 'best-lap')).toEqual({ value: 59_990 });
    setGamePlayer({ name: 'Ada' });
    await settle();
    expect(await best(home)).toBeUndefined();
    setGamePlayer(ada);
    await settle();
    expect(await best(home)).toEqual({ value: 1200 });
  });

  it('starts from the one the spec sets', async () => {
    setGamePlayer(ada);
    setBestScore('high-score', { value: 900, rank: 3 });
    const home = await start();
    expect(await best(home)).toEqual({ value: 900, rank: 3 });
    await home.run((games) => games.submitScore('high-score', 1000));
    expect(await best(home)).toEqual({ value: 1000, rank: 3 });
    setBestScore('high-score', undefined);
    expect(await best(home)).toBeUndefined();
  });

  it('needs a player to set one for', () => {
    expect(() => setBestScore('high-score', { value: 1 })).toThrow(
      'sign one in with setGamePlayer() first',
    );
  });
});

/** Every call that needs a player, with a name the spec has. */
const CALLS: readonly [string, (games: LynxGames) => Promise<unknown>][] = [
  ['unlockAchievement', (games) => games.unlockAchievement('first-win')],
  ['setAchievementSteps', (games) => games.setAchievementSteps('collector', 1)],
  ['submitScore', (games) => games.submitScore('high-score', 1)],
  ['bestScore', (games) => games.bestScore('high-score')],
  ['showAchievements', (games) => games.showAchievements()],
  ['showLeaderboard', (games) => games.showLeaderboard('high-score')],
];

describe('failures', () => {
  const nothing = () => {
    expect(reportedAchievements()).toEqual([]);
    expect(reportedScores()).toEqual([]);
    expect(openedGameScreens()).toEqual([]);
  };

  it.each(CALLS)(
    '%s fails with each code, then goes through',
    async (_, call) => {
      setGamePlayer(ada);
      const home = await start();
      for (const code of [
        'unavailable',
        'signed-out',
        'unknown-id',
        'network',
        'failed',
      ] satisfies GamesErrorCode[]) {
        setGamesError(code);
        expect(await home.run(call)).toBe(code);
      }
      nothing();
      setGamesError(undefined);
      expect(await home.run(call)).toBe('done');
    },
  );

  it.each(CALLS)('%s needs a player and a game service', async (_, call) => {
    const home = await start();
    expect(await home.run(call)).toBe('signed-out');
    setGamesStatus('unavailable');
    await settle();
    expect(await home.run(call)).toBe('unavailable');
    nothing();
  });

  it('knows only the names the spec gives', async () => {
    setGames({});
    setGamePlayer(ada);
    const home = await start();
    for (const [name, call] of CALLS) {
      expect(await home.run(call), name).toBe(
        name === 'showAchievements' ? 'done' : 'unknown-id',
      );
    }
  });

  it("takes angular.json's own games, as TypeScript reads the file", async () => {
    // Not `as const`: a string in a JSON file is a `string`, which is what
    // the type check of this file has to let through.
    const games = {
      android: { projectId: '123456789012' },
      achievements: {
        'first-win': { ios: 'first_win', android: 'CgkI-first-win' },
        collector: { ios: 'collector', android: 'CgkI-collector', steps: 50 },
      },
      leaderboards: {
        'high-score': { ios: 'high_score', android: 'CgkI-high-score' },
        'best-lap': {
          ios: 'best_lap',
          android: 'CgkI-best-lap',
          score: 'time',
        },
      },
    };
    setGames(games);
    setGamePlayer(ada);
    const home = await start();
    await home.run((games) => games.setAchievementSteps('collector', 60));
    await home.run((games) => games.submitScore('best-lap', 61_239));
    expect(reportedAchievements()).toEqual([
      { name: 'collector', steps: 50, playerId: 'ada' },
    ]);
    expect(reportedScores()).toEqual([
      { name: 'best-lap', score: 61_230, playerId: 'ada' },
    ]);
  });

  it('refuses a score that is neither a number nor a time', () => {
    expect(() =>
      setGames({ leaderboards: { 'best-lap': { score: 'laps' } } }),
    ).toThrow(
      new TypeError(
        'setGames(): best-lap\'s score is "laps". Use "number" or "time", as in angular.json.',
      ),
    );
  });

  it('says which name to add, whoever is signed in', async () => {
    const home = await start();
    await expect(home.games.submitScore('typo', 1)).rejects.toThrow(
      'The fake game service has no leaderboard typo: add it with setGames().',
    );
  });

  it("gives the app the spec's message", async () => {
    setGamePlayer(ada);
    const home = await start();
    setGamesError('failed', 'Banned.');
    await expect(home.games.signIn()).rejects.toThrow('Banned.');
    await expect(home.games.showAchievements()).rejects.toThrow('Banned.');
    // Offline, the phone still says who's playing.
    setGamesError('network');
    expect(await home.games.signIn()).toEqual(ada);
  });

  it("needs the testing library's environment", () => {
    vi.stubGlobal('lynxTestingEnv', undefined);
    expect(() => reportedScores()).toThrow(
      "reportedScores() needs the testing library's environment",
    );
  });
});
