import '@angular/compiler';
import { Injector } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LynxWifi, WifiError, type WifiErrorCode } from './wifi';

type Done = (answer: Record<string, unknown>) => void;

const createWifi = () =>
  Injector.create({ providers: [LynxWifi] }).get(LynxWifi);

/**
 * Stands in for the shells' AngularLynxWifi module, as the background thread
 * sees it, answering each method with `answers[method]`.
 */
const stubModule = (answers: Record<string, Record<string, unknown>>) => {
  const method = (name: string) =>
    vi.fn((...args: unknown[]) => {
      (args.at(-1) as Done)(answers[name] ?? { done: true });
    });
  const module = {
    currentNetwork: method('currentNetwork'),
    join: method('join'),
    leave: method('leave'),
  };
  vi.stubGlobal('NativeModules', { AngularLynxWifi: module });
  return module;
};

const rejection = async (
  promise: Promise<unknown>,
): Promise<{ code: WifiErrorCode; message: string }> => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(WifiError);
  const { code, message } = error as WifiError;
  return { code, message };
};

describe('LynxWifi', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('currentNetwork()', () => {
    it("resolves the phone's network, with its BSSID in lowercase", async () => {
      stubModule({
        currentNetwork: { ssid: 'Home', bssid: 'A4:2B:B0:12:34:56' },
      });
      await expect(createWifi().currentNetwork()).resolves.toEqual({
        ssid: 'Home',
        bssid: 'a4:2b:b0:12:34:56',
      });
    });

    it('leaves the BSSID out when the platform gives none', async () => {
      stubModule({ currentNetwork: { ssid: 'Home', bssid: '' } });
      await expect(createWifi().currentNetwork()).resolves.toEqual({
        ssid: 'Home',
      });
      stubModule({ currentNetwork: { ssid: 'Home' } });
      await expect(createWifi().currentNetwork()).resolves.toEqual({
        ssid: 'Home',
      });
    });

    it("resolves null when the phone isn't on Wi-Fi", async () => {
      stubModule({ currentNetwork: { none: true } });
      await expect(createWifi().currentNetwork()).resolves.toBeNull();
      stubModule({ currentNetwork: {} });
      await expect(createWifi().currentNetwork()).resolves.toBeNull();
    });

    it("rejects with the module's error and message", async () => {
      stubModule({
        currentNetwork: {
          error: 'denied',
          message: 'ACCESS_FINE_LOCATION is not granted.',
        },
      });
      expect(await rejection(createWifi().currentNetwork())).toEqual({
        code: 'denied',
        message: 'ACCESS_FINE_LOCATION is not granted.',
      });
    });

    it('rejects with a default message when the module gives none, and failed for a code it does not know', async () => {
      stubModule({ currentNetwork: { error: 'denied' } });
      expect(await rejection(createWifi().currentNetwork())).toEqual({
        code: 'denied',
        message: "The app may not read the Wi-Fi network's name.",
      });
      stubModule({ currentNetwork: { error: 'somethingNew' } });
      expect(await rejection(createWifi().currentNetwork())).toEqual({
        code: 'failed',
        message: "The Wi-Fi request didn't work.",
      });
    });

    it('rejects with unavailable where the host has no module, or not the method', async () => {
      vi.stubGlobal('NativeModules', {});
      const { code, message } = await rejection(createWifi().currentNetwork());
      expect(code).toBe('unavailable');
      expect(message).toContain('readCurrentNetwork');

      vi.stubGlobal('NativeModules', {
        AngularLynxWifi: { join: vi.fn() },
      });
      expect((await rejection(createWifi().currentNetwork())).code).toBe(
        'unavailable',
      );
    });

    it('resolves null when the module calls back with nothing', async () => {
      vi.stubGlobal('NativeModules', {
        AngularLynxWifi: {
          currentNetwork: (done: Done) => done(undefined as never),
        },
      });
      await expect(createWifi().currentNetwork()).resolves.toBeNull();
    });
  });

  describe('join()', () => {
    it('sends the network, with joinOnce false by default, and resolves once it is joined', async () => {
      const module = stubModule({});
      await expect(
        createWifi().join({ ssid: 'Home', password: 'correct horse' }),
      ).resolves.toBeUndefined();
      expect(module.join.mock.calls[0]![0]).toEqual({
        ssid: 'Home',
        password: 'correct horse',
        joinOnce: false,
      });
    });

    it('sends an open network without a password, and joinOnce as given', async () => {
      const module = stubModule({});
      await createWifi().join({ ssid: 'Blotch-1234', joinOnce: true });
      expect(module.join.mock.calls[0]![0]).toEqual({
        ssid: 'Blotch-1234',
        joinOnce: true,
      });
    });

    it.each(['notFound', 'canceled', 'failed', 'unavailable'] as const)(
      'rejects with %s when the module answers it',
      async (code) => {
        stubModule({ join: { error: code, message: `It was ${code}.` } });
        expect(await rejection(createWifi().join({ ssid: 'Home' }))).toEqual({
          code,
          message: `It was ${code}.`,
        });
      },
    );

    it('throws for a name or password neither platform takes, without calling the module', async () => {
      const module = stubModule({});
      const wifi = createWifi();
      await expect(wifi.join({ ssid: '' })).rejects.toThrow(TypeError);
      await expect(
        wifi.join(undefined as unknown as { ssid: string }),
      ).rejects.toThrow(TypeError);
      // 33 bytes: 11 three-byte characters.
      await expect(wifi.join({ ssid: '日'.repeat(11) })).rejects.toThrow(
        'longer than 32 bytes',
      );
      for (const password of [
        'short',
        'x'.repeat(64),
        'naïve password',
        12345678,
      ]) {
        await expect(
          wifi.join({ ssid: 'Home', password: password as string }),
        ).rejects.toThrow('8 to 63 printable ASCII characters');
      }
      expect(module.join).not.toHaveBeenCalled();
    });

    it('takes a name of 32 bytes, counting characters outside the BMP as 4', async () => {
      const module = stubModule({});
      const wifi = createWifi();
      // 30 ASCII bytes and a two-byte character.
      await wifi.join({ ssid: `${'a'.repeat(30)}é` });
      // 28 ASCII bytes and a four-byte emoji.
      await wifi.join({ ssid: `${'a'.repeat(28)}📶` });
      expect(module.join).toHaveBeenCalledTimes(2);
    });

    it('rejects with unavailable where the host has no module', async () => {
      vi.stubGlobal('NativeModules', {});
      const { code, message } = await rejection(
        createWifi().join({ ssid: 'Home' }),
      );
      expect(code).toBe('unavailable');
      expect(message).toContain('"wifi": { "join": true }');
    });
  });

  describe('leave()', () => {
    it('sends the network name and resolves once it is forgotten', async () => {
      const module = stubModule({});
      await expect(createWifi().leave('Blotch-1234')).resolves.toBeUndefined();
      expect(module.leave.mock.calls[0]![0]).toBe('Blotch-1234');
    });

    it('throws for an empty name, and rejects with the module error', async () => {
      stubModule({ leave: { error: 'failed', message: 'Nope.' } });
      await expect(createWifi().leave('')).rejects.toThrow(TypeError);
      expect(await rejection(createWifi().leave('Home'))).toEqual({
        code: 'failed',
        message: 'Nope.',
      });
    });
  });
});
