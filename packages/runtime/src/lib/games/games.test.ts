// @vitest-environment jsdom
import '@angular/compiler';
import { provideZonelessChangeDetection } from '@angular/core';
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
import { GamesError, LynxGames } from './games';

/** Where the app runs: a phone's screen, unless a test says otherwise. */
const host = vi.hoisted(() => ({ headless: false, web: false }));
vi.mock('../headless', () => ({ isHeadless: () => host.headless }));
vi.mock('../share/share', () => ({
  pageWindow: () => (host.web ? {} : undefined),
}));

type Callback = (answer: unknown) => void;

/** The global events the shell would send, by name. */
let listeners: Record<string, () => void>;
/** What the module's methods answer, by name, unless a test says otherwise. */
let answers: Record<string, unknown>;
/** The calls to the module, in order, with their argument. */
let calls: { method: string; arg?: unknown }[];

const ada = {
  status: 'signed-in',
  session: 1,
  player: { id: 'A:_1', name: 'Ada' },
};
const grace = {
  status: 'signed-in',
  session: 2,
  player: { id: 'A:_2', name: 'Grace' },
};
const nobody = { status: 'signed-out', session: 0 };

/**
 * An answer that comes only once the test calls `answer`.
 */
class Late {
  answer: Callback = () => {
    throw new Error('Nobody asked.');
  };
}

const METHODS = [
  'state',
  'signIn',
  'achieve',
  'submit',
  'best',
  'showAchievements',
  'showLeaderboard',
];

/**
 * Stands in for an app `ng build --platform` made with games: its module and
 * global event, as the background thread sees them.
 */
const stubHost = (opts: { module?: null; emitter?: null } = {}) => {
  const method =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push({ method: name, ...(args.length > 1 && { arg: args[0] }) });
      const done = args.at(-1) as Callback;
      const answer = answers[name] ?? {};
      if (answer instanceof Late) answer.answer = done;
      else done(answer);
    };
  vi.stubGlobal('NativeModules', {
    ...(opts.module !== null && {
      AngularLynxGames: Object.fromEntries(
        METHODS.map((name) => [name, method(name)]),
      ),
    }),
  });
  vi.stubGlobal('lynx', {
    getJSModule: (name: string) =>
      name === 'GlobalEventEmitter' && opts.emitter !== null
        ? {
            addListener: (event: string, fn: () => void) =>
              (listeners[event] = fn),
            removeListener: (event: string, fn: () => void) => {
              if (listeners[event] === fn) delete listeners[event];
            },
          }
        : undefined,
  });
};

/**
 * Lets the calls to the background thread, and what follows them, settle.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve));

const create = async () => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection()],
  });
  const games = TestBed.inject(LynxGames);
  await settle();
  return games;
};

/**
 * The shell says the player changed.
 */
const change = async (state: unknown) => {
  answers['state'] = state;
  listeners['angularLynxGames']!();
  await settle();
};

const reject = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as GamesError;
  }
  throw new Error('It resolved.');
};

/**
 * The calls that aren't questions about the player.
 */
const sent = () => calls.filter(({ method }) => method !== 'state');

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

beforeEach(() => {
  host.headless = false;
  host.web = false;
  listeners = {};
  answers = { state: ada };
  calls = [];
  stubHost();
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

describe('LynxGames', () => {
  describe('status and player', () => {
    it('is starting until the shell answers, then has the player', async () => {
      const late = (answers['state'] = new Late());
      const games = await create();
      expect(games.status()).toBe('starting');
      expect(games.player()).toBeUndefined();
      late.answer(ada);
      await settle();
      expect(games.status()).toBe('signed-in');
      expect(games.player()).toEqual({ id: 'A:_1', name: 'Ada' });
    });

    it.each(['starting', 'signed-out', 'unavailable'] as const)(
      'has no player while %s',
      async (status) => {
        answers['state'] = { ...ada, status };
        const games = await create();
        expect(games.status()).toBe(status);
        expect(games.player()).toBeUndefined();
      },
    );

    it('follows the player as they change', async () => {
      const games = await create();
      await change(grace);
      expect(games.player()).toEqual({ id: 'A:_2', name: 'Grace' });
      await change(nobody);
      expect(games.status()).toBe('signed-out');
      expect(games.player()).toBeUndefined();
    });

    it('keeps the same player object while nothing changed', async () => {
      const games = await create();
      const player = games.player();
      await change({ ...ada, player: { ...ada.player } });
      expect(games.player()).toBe(player);
      await change({ ...ada, player: { ...ada.player, name: 'Ada L' } });
      expect(games.player()).toEqual({ id: 'A:_1', name: 'Ada L' });
    });

    it('drops an answer that comes after a later one', async () => {
      const games = await create();
      const late = new Late();
      await change(late);
      await change(grace);
      late.answer(ada);
      await settle();
      expect(games.player()?.name).toBe('Grace');
    });

    it('has no ID for a player with a temporary one', async () => {
      answers['state'] = { ...ada, player: { name: 'Ada' } };
      expect((await create()).player()).toEqual({ name: 'Ada' });
      answers['state'] = { ...ada, player: { id: '', name: 'Ada' } };
      expect((await create()).player()).toEqual({ name: 'Ada' });
    });

    it.each([
      ['no player', { status: 'signed-in', session: 1 }],
      ['a player without a name', { ...ada, player: { id: 'A:_1' } }],
      ['no session', { status: 'signed-in', player: ada.player }],
      ['a status it does not know', { status: 'paused' }],
      ['nothing', undefined],
      ['text', 'signed-in'],
    ])('reads %s as signed out', async (_, answer) => {
      answers['state'] = answer ?? {};
      expect((await create()).status()).toBe('signed-out');
    });

    it('keeps what it knows when a question fails', async () => {
      const games = await create();
      await change({ error: 'failed', message: 'No screen.' });
      expect(games.player()?.name).toBe('Ada');
    });

    it('is unavailable without the module', async () => {
      stubHost({ module: null });
      expect((await create()).status()).toBe('unavailable');
    });

    it('works without the global events', async () => {
      stubHost({ emitter: null });
      expect((await create()).player()?.name).toBe('Ada');
    });

    it('works, and is destroyed, when the global events fail', async () => {
      // A background thread whose emitter throws, as one torn down mid-call.
      vi.stubGlobal('lynx', {
        getJSModule: () => ({
          addListener: () => {
            throw new Error('No thread.');
          },
          removeListener: () => {
            throw new Error('No thread.');
          },
        }),
      });
      expect((await create()).player()?.name).toBe('Ada');
      TestBed.resetTestingModule();
      await settle();
    });

    it('stops listening once destroyed', async () => {
      const games = await create();
      const listener = listeners['angularLynxGames']!;
      TestBed.resetTestingModule();
      await settle();
      expect(listeners).toEqual({});
      calls = [];
      listener();
      await settle();
      expect(calls).toEqual([]);
      expect(games.player()?.name).toBe('Ada');
    });

    it('drops an answer that comes once destroyed', async () => {
      const games = await create();
      const late = new Late();
      await change(late);
      TestBed.resetTestingModule();
      late.answer(grace);
      await settle();
      expect(games.player()?.name).toBe('Ada');
    });
  });

  describe('where nobody can sign in', () => {
    it('is unavailable at once in the web preview', async () => {
      host.web = true;
      const games = await create();
      expect(games.status()).toBe('unavailable');
      expect((await reject(games.signIn())).code).toBe('unavailable');
      expect(calls).toEqual([]);
    });

    it('is unavailable at once in a refresh in the background', async () => {
      host.headless = true;
      const games = await create();
      expect(games.status()).toBe('unavailable');
      expect((await reject(games.submitScore('high-score', 1))).code).toBe(
        'unavailable',
      );
      expect(calls).toEqual([]);
    });
  });

  describe('signIn', () => {
    it('resolves with the player', async () => {
      answers['state'] = nobody;
      const games = await create();
      answers['signIn'] = ada;
      expect(await games.signIn()).toEqual({ id: 'A:_1', name: 'Ada' });
      expect(games.status()).toBe('signed-in');
    });

    it('resolves with undefined when nobody signs in', async () => {
      answers['state'] = nobody;
      const games = await create();
      answers['signIn'] = nobody;
      expect(await games.signIn()).toBeUndefined();
      expect(games.status()).toBe('signed-out');
    });

    it('asks once for calls that overlap, and again later', async () => {
      const games = await create();
      const late = (answers['signIn'] = new Late());
      const both = [games.signIn(), games.signIn()];
      await settle();
      late.answer(ada);
      expect(await Promise.all(both)).toEqual([ada.player, ada.player]);
      expect(sent()).toHaveLength(1);
      answers['signIn'] = ada;
      await games.signIn();
      expect(sent()).toHaveLength(2);
    });

    it('replaces an older answer about the player', async () => {
      const games = await create();
      const late = new Late();
      await change(late);
      answers['signIn'] = grace;
      await games.signIn();
      late.answer(ada);
      await settle();
      expect(games.player()?.name).toBe('Grace');
    });

    it('rejects where there is no game service', async () => {
      answers['signIn'] = { status: 'unavailable', session: 0 };
      const games = await create();
      expect((await reject(games.signIn())).code).toBe('unavailable');
      expect(games.status()).toBe('unavailable');
    });
  });

  describe('achievements', () => {
    it('reports one as earned, for the player signed in', async () => {
      const games = await create();
      await games.unlockAchievement('first-win');
      expect(sent()).toEqual([
        { method: 'achieve', arg: { name: 'first-win', session: 1 } },
      ]);
    });

    it('reports its steps so far', async () => {
      const games = await create();
      await games.setAchievementSteps('collector', 12);
      expect(sent()).toEqual([
        {
          method: 'achieve',
          arg: { name: 'collector', steps: 12, session: 1 },
        },
      ]);
    });

    it.each([-1, 1.5, NaN, Infinity, 2 ** 53])(
      'refuses %s steps without a call',
      async (steps) => {
        const games = await create();
        await expect(
          games.setAchievementSteps('collector', steps),
        ).rejects.toThrow(RangeError);
        expect(sent()).toEqual([]);
      },
    );

    it('sends the player it was called for, though they change', async () => {
      const games = await create();
      const reported = games.unlockAchievement('first-win');
      await change(grace);
      await reported;
      expect(sent()[0]!.arg).toMatchObject({ session: 1 });
    });

    it('waits for the first answer about the player', async () => {
      const late = (answers['state'] = new Late());
      const games = await create();
      const reported = games.unlockAchievement('first-win');
      await settle();
      expect(sent()).toEqual([]);
      late.answer(ada);
      await reported;
      expect(sent()[0]!.arg).toMatchObject({ session: 1 });
    });

    it('sends no player while nobody is signed in', async () => {
      answers['state'] = nobody;
      answers['achieve'] = { error: 'signed-out', message: 'Nobody.' };
      const games = await create();
      expect((await reject(games.unlockAchievement('first-win'))).code).toBe(
        'signed-out',
      );
      expect(sent()[0]!.arg).toMatchObject({ session: -1 });
    });
  });

  describe('scores', () => {
    it.each([0, 1200, Number.MAX_SAFE_INTEGER])('sends %s', async (score) => {
      const games = await create();
      await games.submitScore('high-score', score);
      expect(sent()).toEqual([
        { method: 'submit', arg: { name: 'high-score', score, session: 1 } },
      ]);
    });

    it.each([-1, 0.5, NaN, Infinity, 2 ** 53])(
      'refuses %s without a call',
      async (score) => {
        const games = await create();
        await expect(games.submitScore('high-score', score)).rejects.toThrow(
          RangeError,
        );
        expect(sent()).toEqual([]);
      },
    );

    it("reads the player's best", async () => {
      answers['best'] = { value: 1200, rank: 3 };
      const games = await create();
      expect(await games.bestScore('high-score')).toEqual({
        value: 1200,
        rank: 3,
      });
      expect(sent()).toEqual([
        { method: 'best', arg: { name: 'high-score', session: 1 } },
      ]);
    });

    it('has none for a player without a score', async () => {
      expect(await (await create()).bestScore('high-score')).toBeUndefined();
    });

    it.each([undefined, 0, -1, 1.5, '1'])(
      'leaves out a rank of %s',
      async (rank) => {
        answers['best'] = { value: 0, rank };
        expect(await (await create()).bestScore('high-score')).toEqual({
          value: 0,
        });
      },
    );

    it.each([1.5, '12', null, 2 ** 53])(
      'fails for a score of %s',
      async (value) => {
        answers['best'] = { value };
        const games = await create();
        expect((await reject(games.bestScore('high-score'))).code).toBe(
          'failed',
        );
      },
    );
  });

  describe("the phone's own screens", () => {
    it('opens them', async () => {
      const games = await create();
      await games.showAchievements();
      await games.showLeaderboard('high-score');
      await games.showLeaderboard();
      expect(sent()).toEqual([
        { method: 'showAchievements', arg: { session: 1 } },
        {
          method: 'showLeaderboard',
          arg: { name: 'high-score', session: 1 },
        },
        { method: 'showLeaderboard', arg: { session: 1 } },
      ]);
    });
  });

  describe('errors', () => {
    it.each([
      'unavailable',
      'signed-out',
      'unknown-id',
      'network',
      'failed',
    ] as const)('rejects with %s', async (code) => {
      answers['submit'] = { error: code, message: 'Why.' };
      const games = await create();
      const error = await reject(games.submitScore('high-score', 1));
      expect(error).toBeInstanceOf(GamesError);
      expect(error).toMatchObject({
        name: 'GamesError',
        code,
        message: 'Why.',
      });
    });

    it('reads a code it does not know as failed', async () => {
      answers['submit'] = { error: 'banned' };
      const games = await create();
      const error = await reject(games.submitScore('high-score', 1));
      expect(error.code).toBe('failed');
      expect(error.message).toBe('The game service failed without saying why.');
    });
  });
});
