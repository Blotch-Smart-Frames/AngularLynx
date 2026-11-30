import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { callOnBackground } = vi.hoisted(() => ({
  callOnBackground: vi.fn(() => Promise.resolve()),
}));
vi.mock('../background-call', () => ({ callOnBackground }));

import {
  resetShellColorSchemeForTesting,
  tellShellColorScheme,
} from './shell-color-scheme';

describe('tellShellColorScheme', () => {
  beforeEach(() => {
    callOnBackground.mockClear();
    resetShellColorSchemeForTesting();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calls the shell's module from the main thread", () => {
    const invoke = vi.fn();
    const module = vi.fn(() => ({ invoke }));
    vi.stubGlobal('lynx', { module });
    tellShellColorScheme('dark');
    expect(module).toHaveBeenCalledWith('AngularLynxShell');
    expect(invoke).toHaveBeenCalledExactlyOnceWith('setColorScheme', 'dark');
    expect(callOnBackground).not.toHaveBeenCalled();
  });

  it('sends only a change, starting from system', () => {
    const invoke = vi.fn();
    vi.stubGlobal('lynx', { module: () => ({ invoke }) });
    // The shell starts at system: an app that follows the phone never calls.
    tellShellColorScheme('system');
    expect(invoke).not.toHaveBeenCalled();
    tellShellColorScheme('light');
    tellShellColorScheme('light');
    tellShellColorScheme('system');
    expect(invoke.mock.calls).toEqual([
      ['setColorScheme', 'light'],
      ['setColorScheme', 'system'],
    ]);
  });

  it('goes through the background thread without main-thread modules', () => {
    vi.stubGlobal('lynx', undefined);
    tellShellColorScheme('dark');
    expect(callOnBackground).toHaveBeenCalledExactlyOnceWith(
      'callModule',
      'native',
      'AngularLynxShell',
      'setColorScheme',
      ['dark'],
    );
  });

  it("goes through the background thread when the module won't take it", () => {
    vi.stubGlobal('lynx', {
      module: () => ({
        invoke: () => {
          throw new Error('no such method');
        },
      }),
    });
    tellShellColorScheme('light');
    expect(callOnBackground).toHaveBeenCalledOnce();
  });

  it("goes through the background thread when the host won't give the module", () => {
    vi.stubGlobal('lynx', {
      module: () => {
        throw new Error('no such module');
      },
    });
    tellShellColorScheme('dark');
    expect(callOnBackground).toHaveBeenCalledOnce();
  });

  it('goes through the background thread when the host has no such module', () => {
    vi.stubGlobal('lynx', { module: () => undefined });
    tellShellColorScheme('dark');
    expect(callOnBackground).toHaveBeenCalledOnce();
  });

  it('ignores a host without the module', async () => {
    vi.stubGlobal('lynx', undefined);
    callOnBackground.mockImplementationOnce(() =>
      Promise.reject(new Error('no module')),
    );
    tellShellColorScheme('dark');
    // The rejection is handled: nothing surfaces as unhandled.
    await Promise.resolve();
    expect(callOnBackground).toHaveBeenCalledOnce();
  });

  it('does nothing in the testing library', () => {
    const invoke = vi.fn();
    vi.stubGlobal('lynx', { module: () => ({ invoke }) });
    vi.stubGlobal('lynxTestingEnv', {});
    tellShellColorScheme('dark');
    expect(invoke).not.toHaveBeenCalled();
    expect(callOnBackground).not.toHaveBeenCalled();
  });
});
