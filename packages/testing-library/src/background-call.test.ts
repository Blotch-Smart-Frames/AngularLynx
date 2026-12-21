/**
 * Background calls in rendered specs (issue #198).
 *
 * Angular runs on the main thread, and the services that need the background
 * thread, such as LynxLocalStorage and LynxSecureStorage, relay their calls
 * there. The testing environment emulates both threads but loads the runtime
 * once, on the main thread, so nothing answered on the background thread: the
 * calls never settled, and a spec reading storage timed out instead of
 * getting the in-memory store, as Lynx Explorer does. The runtime now
 * installs both halves of its relay there (background-call.ts).
 */

import { Component, inject, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxAccessibility,
  LynxLocalStorage,
  LynxNativeModule,
  LynxSecureStorage,
} from '@blotch/angular-lynx';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { render, screen, waitForUpdate } from './index.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

@Component({
  selector: 'session-label',
  imports: [LYNX_ELEMENTS],
  template: `<text>{{ label() }}</text>`,
})
class SessionLabel {
  readonly #storage = inject(LynxSecureStorage);
  readonly label = signal('Loading');

  constructor() {
    void this.#load();
  }

  async #load() {
    await this.#storage.setItem('session', { user: 'ada' });
    const session = await this.#storage.getItem<{ user: string }>('session');
    this.label.set(`Signed in as ${session?.user}`);
  }
}

@Component({
  selector: 'units-label',
  imports: [LYNX_ELEMENTS],
  template: `<text>{{ label() }}</text>`,
})
class UnitsLabel {
  readonly #storage = inject(LynxLocalStorage);
  readonly label = signal('Loading');

  constructor() {
    void this.#load();
  }

  async #load() {
    const before = await this.#storage.getItem('units');
    await this.#storage.setItem('units', 'metric');
    this.label.set(`${before} then ${await this.#storage.getItem('units')}`);
  }
}

describe('background calls under the testing library', () => {
  it('keeps LynxSecureStorage values in memory, as Lynx Explorer does', async () => {
    await render(SessionLabel);
    await settle();

    expect(screen.getByText('Signed in as ada')).toBeInTheDocument();
  });

  // Runs after the first test's reset(), which gives each thread new
  // contexts: the relay has to be installed on those too.
  it('still answers after the environment resets', async () => {
    await render(UnitsLabel);
    await settle();

    expect(screen.getByText('null then metric')).toBeInTheDocument();
  });

  // The environment has no NativeModules, like Lynx Explorer has none of the
  // app's own modules.
  it('answers native module calls as a host without the module does', async () => {
    const modules = new LynxNativeModule();
    const missing = modules.getNativeModule('Missing') as {
      ping(): Promise<unknown>;
    };

    await expect(missing.ping()).rejects.toThrow(
      'NativeModules: Missing.ping is not available',
    );
    await expect(modules.call('getDeviceId')).resolves.toBeUndefined();
  });

  // Removing a relayed listener used to leave the main thread holding the
  // function, and what it closes over, for the page's lifetime (issue #995).
  it('lets go of a GlobalEventEmitter listener once it is removed', async () => {
    // A full collection shows whether anything still holds the listener.
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    const emitter = new LynxNativeModule().getJSModule<{
      addListener(event: string, fn: (value: string) => void): Promise<void>;
      removeListener(event: string, fn: (value: string) => void): Promise<void>;
    }>('GlobalEventEmitter')!;
    // Global events arrive on the background thread, whose stand-in for the
    // listener calls the main thread's, so they're sent from it.
    const env = (globalThis as any).lynxTestingEnv;
    const emit = (value: string) => {
      env.switchToBackgroundThread();
      try {
        env.backgroundThread.globalThis.lynx
          .getJSModule('GlobalEventEmitter')
          .emit('refresh', [value]);
      } finally {
        env.switchToMainThread();
      }
    };
    const seen: string[] = [];
    // Made in a function of its own: what the spec's closures share would
    // keep the state alive otherwise.
    let held!: WeakRef<object>;
    const screenListener = () => {
      const state = { title: 'Inbox', rows: new Uint8Array(10_000) };
      held = new WeakRef(state);
      return (value: string) => seen.push(`${state.title}: ${value}`);
    };
    let listener: ((value: string) => void) | undefined = screenListener();

    await emitter.addListener('refresh', listener!);
    emit('now');
    await settle();
    await emitter.removeListener('refresh', listener!);
    emit('later');
    listener = undefined;
    await settle();
    gc();

    expect(seen).toEqual(['Inbox: now']);
    expect(held.deref()).toBeUndefined();
  });

  // on() kept its callback for the page's lifetime, with no way to stop
  // listening but release() (issue #1491). Ending the subscription lets go of
  // the listener, and of what reached the subscription with it.
  it('lets go of a bridge event listener once its subscription ends', async () => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    const env = (globalThis as any).lynxTestingEnv;
    const background = env.backgroundThread.globalThis;
    const listeners: Array<(...args: unknown[]) => void> = [];
    const modules = background.NativeModules;
    background.NativeModules = {
      ...modules,
      bridge: {
        call: () => {},
        on: (_name: string, fn: (...args: unknown[]) => void) =>
          listeners.push(fn),
      },
    };
    /**
     * Bridge events arrive on the background thread, whose stand-in for the
     * listener calls the main thread's, so they're sent from it.
     */
    const emit = (url: string) => {
      env.switchToBackgroundThread();
      try {
        for (const listener of listeners) listener(url);
      } finally {
        env.switchToMainThread();
      }
    };
    try {
      const seen: string[] = [];
      let held!: WeakRef<object>;
      /**
       * Made in a function of its own: what the spec's closures share would
       * keep the state alive otherwise.
       */
      const subscribe = () => {
        const state = { title: 'Inbox', rows: new Uint8Array(10_000) };
        held = new WeakRef(state);
        return new LynxNativeModule()
          .events<[string]>('onDeepLink')
          .subscribe(([url]) => seen.push(`${state.title}: ${url}`));
      };
      const subscription = subscribe();
      await settle();

      emit('app://now');
      await settle();
      subscription.unsubscribe();
      emit('app://later');
      await settle();
      gc();

      expect(listeners).toHaveLength(1);
      expect(seen).toEqual(['Inbox: app://now']);
      expect(held.deref()).toBeUndefined();
    } finally {
      background.NativeModules = modules;
    }
  });

  it("rejects a call to a Lynx API the environment's background thread lacks", async () => {
    await expect(new LynxAccessibility().announce('Saved')).rejects.toThrow(
      'lynx.accessibilityAnnounce is not available in this environment',
    );
  });
});
