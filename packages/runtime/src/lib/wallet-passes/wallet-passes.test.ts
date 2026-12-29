import '@angular/compiler';
import { Injector } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LynxWalletPasses,
  MAX_PASS_BYTES,
  MAX_TOKEN_LENGTH,
  WalletPassError,
  type WalletPassSources,
} from './wallet-passes';

type Done = (result: unknown) => void;

const createPasses = () =>
  Injector.create({ providers: [LynxWalletPasses] }).get(LynxWalletPasses);

const APPLE = { takes: 'pkpass' };
const GOOGLE = { takes: 'jwt' };
const TOKEN = 'header.the_pass-1.signature';

/**
 * Stands in for the shells' AngularLynxWalletPasses module, as the background
 * thread sees it. Each method answers with what it's given.
 */
const stubModule = ({
  availability,
  add,
}: {
  availability?: unknown;
  add?: unknown;
}) => {
  const module = {
    availability: vi.fn((done: Done) => done(availability)),
    add: vi.fn((_request: unknown, done: Done) => done(add)),
  };
  vi.stubGlobal('NativeModules', { AngularLynxWalletPasses: module });
  return module;
};

const rejection = async (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => expect.fail('it resolved'),
    (reason: unknown) => reason,
  );

/**
 * The two sources, of which a test gives the one its phone should call.
 */
const sources = (given: Partial<WalletPassSources>): WalletPassSources => ({
  ios: () => expect.fail("it fetched Apple's pass"),
  android: () => expect.fail("it fetched Google's pass"),
  ...given,
});

describe('LynxWalletPasses', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('canAdd', () => {
    it.each([
      [APPLE, true],
      [GOOGLE, true],
      [{}, false],
      [undefined, false],
      [{ takes: 'new' }, false],
      [{ error: 'failed' }, false],
    ])('reads the answer %j as %s', async (availability, expected) => {
      stubModule({ availability });
      await expect(createPasses().canAdd()).resolves.toBe(expected);
    });

    it('is false where the host has no module', async () => {
      vi.stubGlobal('NativeModules', {});
      await expect(createPasses().canAdd()).resolves.toBe(false);
    });

    // Lynx for Web runs in a page, with no shell behind it.
    it('is false in the web preview', async () => {
      const module = stubModule({ availability: APPLE });
      vi.stubGlobal('SystemInfo', { platform: 'web' });
      await expect(createPasses().canAdd()).resolves.toBe(false);
      expect(module.availability).not.toHaveBeenCalled();
    });
  });

  describe('the pass it offers', () => {
    it("fetches only Apple's on a phone whose wallet takes a .pkpass", async () => {
      const module = stubModule({
        availability: APPLE,
        add: { result: 'added' },
      });
      await expect(
        createPasses().add(sources({ ios: async () => new Blob(['PK!']) })),
      ).resolves.toBe('added');
      expect(module.add).toHaveBeenCalledWith(
        { files: ['UEsh'] },
        expect.any(Function),
      );
    });

    it('offers several files at once', async () => {
      const module = stubModule({
        availability: APPLE,
        add: { result: 'added' },
      });
      await createPasses().add(
        sources({ ios: () => [new Blob(['PK!']), new Blob(['abc'])] }),
      );
      expect(module.add).toHaveBeenCalledWith(
        { files: ['UEsh', 'YWJj'] },
        expect.any(Function),
      );
    });

    it.each([TOKEN, `https://pay.google.com/gp/v/save/${TOKEN}`])(
      "fetches only Google's on a phone whose wallet takes a token: %s",
      async (token) => {
        const module = stubModule({
          availability: GOOGLE,
          add: { result: 'added' },
        });
        await expect(
          createPasses().add(sources({ android: async () => token })),
        ).resolves.toBe('added');
        expect(module.add).toHaveBeenCalledWith(
          { token: TOKEN },
          expect.any(Function),
        );
      },
    );
  });

  // A shell never says it was added unless the platform did.
  it.each([{ result: 'canceled' }, { result: 'new' }, {}, undefined])(
    'resolves with canceled for %j',
    async (add) => {
      stubModule({ availability: GOOGLE, add });
      await expect(
        createPasses().add(sources({ android: () => TOKEN })),
      ).resolves.toBe('canceled');
    },
  );

  describe('what it refuses', () => {
    it.each([
      ['a web page', '<html> not found </html>'],
      // What the E2E app offers: past this check, Google's sheet would open
      // on the emulator and wait for a person.
      ['plain words', 'not a token'],
      ['the unsigned JSON', '{"iss":"a@b.c"}'],
      ['a token without a signature', 'header.the_pass-1.'],
      ['another link', `https://example.com/${TOKEN}`],
      ['the JSON it came in', { token: TOKEN }],
      ['nothing', undefined],
      ['a token too long', `a.${'b'.repeat(MAX_TOKEN_LENGTH)}.c`],
    ])("rejects %s given as Google's token", async (_, token) => {
      const module = stubModule({ availability: GOOGLE });
      const error = await rejection(
        createPasses().add(sources({ android: () => token as string })),
      );
      expect(error).toBeInstanceOf(WalletPassError);
      expect(error).toMatchObject({ code: 'invalid' });
      // The token holds what's on the person's pass.
      expect((error as Error).message).not.toContain('the_pass');
      expect(module.add).not.toHaveBeenCalled();
    });

    it.each([
      ['no files', []],
      ['text', 'PK!'],
      ['nothing', undefined],
      ['a list with a hole', [new Blob(['PK!']), null]],
    ])("rejects %s given as Apple's pass", async (_, files) => {
      const module = stubModule({ availability: APPLE });
      await expect(
        createPasses().add(sources({ ios: () => files as unknown as Blob })),
      ).rejects.toMatchObject({ name: 'WalletPassError', code: 'invalid' });
      expect(module.add).not.toHaveBeenCalled();
    });

    // Encoding it would freeze the app, so it's refused by its size alone.
    it('rejects files that are too big together, without reading them', async () => {
      const module = stubModule({ availability: APPLE });
      const arrayBuffer = vi.fn();
      const half = { size: MAX_PASS_BYTES / 2, arrayBuffer };
      const files = [half, half, { size: 1, arrayBuffer }];
      await expect(
        createPasses().add(
          sources({ ios: () => files as unknown as readonly Blob[] }),
        ),
      ).rejects.toMatchObject({ code: 'invalid' });
      expect(arrayBuffer).not.toHaveBeenCalled();
      expect(module.add).not.toHaveBeenCalled();
    });

    // Its size was never counted, so it could be of any.
    it('leaves out a file the app adds to its list while the others are read', async () => {
      const module = stubModule({
        availability: APPLE,
        add: { result: 'added' },
      });
      const files: Blob[] = [];
      const first = {
        size: 1,
        arrayBuffer: async () => {
          files.push(new Blob(['late']));
          return new Uint8Array([1]).buffer;
        },
      };
      files.push(first as unknown as Blob);
      await createPasses().add(sources({ ios: () => files }));
      expect(module.add).toHaveBeenCalledWith(
        { files: ['AQ=='] },
        expect.any(Function),
      );
    });

    // Found on the first phone it's run on, whichever that is.
    it.each([
      undefined,
      {},
      { ios: () => new Blob() },
      { android: () => TOKEN },
    ])('throws a TypeError for %j as the sources', async (given) => {
      stubModule({ availability: APPLE });
      await expect(
        createPasses().add(given as unknown as WalletPassSources),
      ).rejects.toThrow(TypeError);
    });
  });

  describe('its errors', () => {
    it('rejects before it fetches a pass nobody could add', async () => {
      stubModule({ availability: {} });
      await expect(createPasses().add(sources({}))).rejects.toMatchObject({
        code: 'unavailable',
      });
    });

    it('rejects with what the source threw', async () => {
      stubModule({ availability: GOOGLE });
      const offline = new Error('offline');
      await expect(
        createPasses().add(sources({ android: () => Promise.reject(offline) })),
      ).rejects.toBe(offline);
    });

    it.each(['unavailable', 'busy', 'invalid', 'failed'])(
      "passes on the shell's %s, with its message",
      async (error) => {
        stubModule({ availability: GOOGLE, add: { error, message: 'Why.' } });
        await expect(
          createPasses().add(sources({ android: () => TOKEN })),
        ).rejects.toMatchObject({ code: error, message: 'Why.' });
      },
    );

    it('reads a code it does not know as failed', async () => {
      stubModule({ availability: GOOGLE, add: { error: 'new' } });
      await expect(
        createPasses().add(sources({ android: () => TOKEN })),
      ).rejects.toMatchObject({
        code: 'failed',
        message: expect.stringContaining("didn't say why"),
      });
    });

    it('rejects with busy while another is open, and opens again after it', async () => {
      const module = stubModule({ availability: GOOGLE });
      let close: Done | undefined;
      module.add.mockImplementationOnce((_request, done) => (close = done));
      const passes = createPasses();
      const first = passes.add(sources({ android: () => TOKEN }));
      await vi.waitFor(() => expect(close).toBeDefined());
      await expect(
        passes.add(sources({ android: () => TOKEN })),
      ).rejects.toMatchObject({ code: 'busy' });
      close!({ result: 'canceled' });
      await expect(first).resolves.toBe('canceled');
      stubModule({ availability: GOOGLE, add: { result: 'added' } });
      await expect(passes.add(sources({ android: () => TOKEN }))).resolves.toBe(
        'added',
      );
    });

    it('opens again after one that failed', async () => {
      stubModule({ availability: GOOGLE, add: { result: 'added' } });
      const passes = createPasses();
      await rejection(passes.add(sources({ android: () => '' })));
      await expect(passes.add(sources({ android: () => TOKEN }))).resolves.toBe(
        'added',
      );
    });
  });
});
