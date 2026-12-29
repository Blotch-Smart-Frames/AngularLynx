import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAddToWalletButtonElement } from './create-add-to-wallet-button-element';

/**
 * Has the host answer for `AngularLynxWalletPasses`, and for no other module.
 */
const shellModule = (module: unknown) =>
  vi.stubGlobal('lynx', {
    module: (name: string) =>
      name === 'AngularLynxWalletPasses' ? module : undefined,
  });

beforeEach(() => {
  vi.stubGlobal('__WEB__', false);
  vi.stubGlobal('__CreateElement', (tag: string, page: number) => [tag, page]);
  vi.stubGlobal('__CreateView', (page: number) => ['view', page]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createAddToWalletButtonElement', () => {
  it("makes the platform's button where the shell has it", () => {
    shellModule({ invoke: () => ({ available: true }) });
    expect(createAddToWalletButtonElement(7)).toEqual([
      'add-to-wallet-button',
      7,
    ]);
  });

  // On Android an element nothing is registered for stops the elements after
  // it rendering.
  it.each([
    ['no main-thread modules', () => vi.stubGlobal('lynx', {})],
    ['no wallet passes module', () => shellModule(undefined)],
    [
      'a module that answers nothing',
      () => shellModule({ invoke: () => null }),
    ],
    [
      'the web preview',
      () => {
        shellModule({ invoke: () => ({ available: true }) });
        vi.stubGlobal('__WEB__', true);
      },
    ],
  ])('makes an empty view with %s', (_, host) => {
    host();
    expect(createAddToWalletButtonElement(7)).toEqual(['view', 7]);
  });
});
