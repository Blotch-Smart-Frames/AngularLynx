import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPayButtonElement } from './create-pay-button-element';

/**
 * Has the host answer for `AngularLynxPay`, and for no other module.
 */
const shellModule = (module: unknown) =>
  vi.stubGlobal('lynx', {
    module: (name: string) => (name === 'AngularLynxPay' ? module : undefined),
  });

beforeEach(() => {
  vi.stubGlobal('__WEB__', false);
  vi.stubGlobal('__CreateElement', (tag: string, page: number) => [tag, page]);
  vi.stubGlobal('__CreateView', (page: number) => ['view', page]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createPayButtonElement', () => {
  it("makes the platform's button where the shell has it", () => {
    shellModule({ invoke: () => ({ available: true }) });
    expect(createPayButtonElement(7)).toEqual(['pay-button', 7]);
  });

  // On Android an element nothing is registered for stops the elements after
  // it rendering.
  it.each([
    ['no main-thread modules', () => vi.stubGlobal('lynx', {})],
    ['no payment module', () => shellModule(undefined)],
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
    expect(createPayButtonElement(7)).toEqual(['view', 7]);
  });
});
