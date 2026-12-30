/**
 * LynxSyncedStorage in rendered specs.
 *
 * A spec has no other phone, so the setup file gives the environment a module
 * whose other phones setSyncedValues() speaks for. The answers and the events
 * go through the background thread, as the shell's do.
 */

import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  LYNX_ELEMENTS,
  LynxSyncedStorage,
  SyncedStorageError,
} from '@blotch/angular-lynx';
import { afterEach, describe, expect, it } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  setSyncedStorageError,
  setSyncedStorageFull,
  setSyncedStoragePermission,
  setSyncedValues,
  waitForUpdate,
} from './index.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 10; i++) await waitForUpdate();
};

const tap = async (label: string) => {
  fireEvent.tap(screen.getByText(label));
  await settle();
};

@Component({
  selector: 'synced-settings',
  imports: [LYNX_ELEMENTS],
  template: `
    <text>Units: {{ units() ?? 'none' }}</text>
    <text>Changed: {{ changed() }}</text>
    <text>Permission: {{ storage.permission() }}</text>
    <text>Error: {{ storage.syncError() ?? 'none' }}</text>
    <text>Last: {{ last() }}</text>
    <text (bindtap)="save('metric')">Save</text>
    <text (bindtap)="save('metric, and much more')">Save more</text>
    <text (bindtap)="remove()">Remove</text>
    <text (bindtap)="ask()">Ask</text>
    <text (bindtap)="sync()">Sync</text>
  `,
})
class Settings {
  readonly storage = inject(LynxSyncedStorage);
  readonly units = signal<string | null>(null);
  readonly changed = signal('');
  readonly last = signal('');

  constructor() {
    void this.load();
    this.storage.changes.pipe(takeUntilDestroyed()).subscribe((keys) => {
      this.changed.set(keys.join(' '));
      void this.load();
    });
  }

  async load(): Promise<void> {
    this.units.set(await this.storage.getItem<string>('units'));
  }

  save(units: string): Promise<void> {
    return this.#run(() => this.storage.setItem('units', units));
  }

  remove(): Promise<void> {
    return this.#run(() => this.storage.removeItem('units'));
  }

  ask(): Promise<void> {
    return this.#run(() => this.storage.requestPermission());
  }

  sync(): Promise<void> {
    return this.#run(() => this.storage.sync());
  }

  async #run(work: () => Promise<unknown>): Promise<void> {
    this.last.set(
      await work().then(
        (answer) => `${answer ?? 'done'}`,
        (error: SyncedStorageError) => `rejected ${error.code}`,
      ),
    );
    await this.load();
  }
}

const show = async () => {
  await render(Settings);
  await settle();
};

describe('the fake synced storage', () => {
  it('keeps what the app saves, though it may not sync', async () => {
    await show();
    expect(screen.getByText('Units: none')).toBeInTheDocument();
    await tap('Save');
    expect(screen.getByText('Units: metric')).toBeInTheDocument();
    await tap('Remove');
    expect(screen.getByText('Units: none')).toBeInTheDocument();
    await tap('Sync');
    expect(
      screen.getByText('Last: rejected permission-denied'),
    ).toBeInTheDocument();
    expect(screen.getByText('Error: none')).toBeInTheDocument();
  });

  it('starts each test with nothing saved and nobody asked', async () => {
    await show();
    expect(screen.getByText('Units: none')).toBeInTheDocument();
    expect(screen.getByText('Permission: undetermined')).toBeInTheDocument();
  });

  it("brings the other phones' values once the person allows it", async () => {
    setSyncedValues({ units: 'imperial', theme: 'dark' });
    await show();
    expect(screen.getByText('Units: none')).toBeInTheDocument();
    await tap('Ask');
    expect(screen.getByText('Last: granted')).toBeInTheDocument();
    expect(screen.getByText('Permission: granted')).toBeInTheDocument();
    expect(screen.getByText('Changed: units theme')).toBeInTheDocument();
    expect(screen.getByText('Units: imperial')).toBeInTheDocument();
    await tap('Sync');
    expect(screen.getByText('Last: synced')).toBeInTheDocument();
  });

  it('has them from the start when it may sync, and changes them while the app is open', async () => {
    setSyncedStoragePermission('granted');
    setSyncedValues({ units: 'imperial' });
    await show();
    expect(screen.getByText('Units: imperial')).toBeInTheDocument();
    setSyncedValues({ units: 'metric' });
    await settle();
    expect(screen.getByText('Units: metric')).toBeInTheDocument();
    setSyncedValues({ units: undefined });
    await settle();
    expect(screen.getByText('Units: none')).toBeInTheDocument();
  });

  it("keeps the app's change when it's the newest", async () => {
    setSyncedValues({ units: 'imperial' });
    await show();
    await tap('Save');
    await tap('Ask');
    expect(screen.getByText('Units: metric')).toBeInTheDocument();
    expect(screen.getByText('Changed:')).toBeInTheDocument();
  });

  it('refuses for a person who does, each time', async () => {
    setSyncedStoragePermission('denied');
    await show();
    await tap('Ask');
    expect(screen.getByText('Last: denied')).toBeInTheDocument();
    expect(screen.getByText('Permission: denied')).toBeInTheDocument();
  });

  it('has nowhere to sync with on a phone without Google Play services', async () => {
    setSyncedStoragePermission('unsupported');
    await show();
    await tap('Save');
    expect(screen.getByText('Units: metric')).toBeInTheDocument();
    await tap('Sync');
    expect(screen.getByText('Last: rejected unavailable')).toBeInTheDocument();
  });

  it('fails each sync until it is told otherwise', async () => {
    setSyncedStoragePermission('granted');
    await show();
    setSyncedStorageError('network');
    setSyncedValues({ units: 'imperial' });
    await settle();
    expect(screen.getByText('Error: network')).toBeInTheDocument();
    expect(screen.getByText('Units: none')).toBeInTheDocument();
    await tap('Sync');
    expect(screen.getByText('Last: rejected network')).toBeInTheDocument();

    setSyncedStorageError(undefined);
    await settle();
    expect(screen.getByText('Error: none')).toBeInTheDocument();
    expect(screen.getByText('Units: imperial')).toBeInTheDocument();
  });

  it('has no room while it is full, and keeps what was there', async () => {
    await show();
    await tap('Save');
    setSyncedStorageFull();
    await tap('Save more');
    expect(screen.getByText('Last: rejected full')).toBeInTheDocument();
    expect(screen.getByText('Units: metric')).toBeInTheDocument();
    await tap('Remove');
    expect(screen.getByText('Last: done')).toBeInTheDocument();

    setSyncedStorageFull(false);
    await tap('Save more');
    expect(
      screen.getByText('Units: metric, and much more'),
    ).toBeInTheDocument();
  });

  it('writes nothing over a value that changed since it was read', async () => {
    const module = (globalThis as any).lynxTestingEnv.backgroundThread
      .globalThis.NativeModules.AngularLynxSyncedStorage;
    let answer: unknown;
    module.write(
      { changes: [{ key: 'units', was: 'old', entry: 'new' }] },
      (given: unknown) => (answer = given),
    );
    expect(answer).toEqual({ written: false });
    await show();
    expect(screen.getByText('Units: none')).toBeInTheDocument();
  });

  it('drops the keys removed long ago when the runtime needs their room', async () => {
    const module = (globalThis as any).lynxTestingEnv.backgroundThread
      .globalThis.NativeModules.AngularLynxSyncedStorage;
    module.entries.set('gone', '{"version":1,"changed":1}');
    setSyncedStorageFull();
    await show();
    await tap('Save');
    expect(module.entries.has('gone')).toBe(false);
  });
});

/**
 * The settings page the docs open with, as written there.
 */
@Component({
  selector: 'app-settings',
  imports: [LYNX_ELEMENTS],
  template: `
    <view role="button" aria-label="Change units" (click)="toggle()">
      <text aria-hidden="true">Units: {{ units() }}</text>
    </view>
    @switch (storage.permission()) {
      @case ('undetermined') {
        <view role="button" aria-label="Sync my phones" (click)="turnOn()">
          <text aria-hidden="true">Sync my phones</text>
        </view>
      }
      @case ('denied') {
        <view role="button" aria-label="Sync my phones" (click)="turnOn()">
          <text aria-hidden="true">Sync my phones</text>
        </view>
      }
    }
    @if (problem()) {
      <text>{{ problem() }}</text>
    }
  `,
})
class DocsSettings {
  readonly storage = inject(LynxSyncedStorage);
  readonly units = signal<'metric' | 'imperial'>('metric');
  readonly problem = signal('');

  constructor() {
    void this.load();
    this.storage.changes
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.load());
  }

  async load() {
    this.units.set(
      (await this.storage.getItem<'metric' | 'imperial'>('units')) ?? 'metric',
    );
  }

  async toggle() {
    const units = this.units() === 'metric' ? 'imperial' : 'metric';
    await this.storage.setItem('units', units);
    this.units.set(units);
  }

  async turnOn() {
    this.problem.set('');
    try {
      await this.storage.requestPermission();
    } catch (error) {
      if (!(error instanceof SyncedStorageError)) throw error;
      this.problem.set(
        error.code === 'network' ? "You're offline." : "That didn't work.",
      );
    }
  }
}

describe("the docs' example", () => {
  it("shows the other phone's units once the person turns it on", async () => {
    setSyncedValues({ units: 'imperial' });
    await render(DocsSettings);
    await waitForUpdate();
    expect(screen.getByText('Units: metric')).toBeInTheDocument();

    fireEvent.tap(screen.getByText('Sync my phones'));
    await waitForUpdate();
    expect(screen.getByText('Units: imperial')).toBeInTheDocument();
    expect(screen.queryByText('Sync my phones')).toBeNull();
  });

  it('keeps what the person chose', async () => {
    setSyncedStoragePermission('granted');
    setSyncedValues({ units: 'imperial' });
    await render(DocsSettings);
    await waitForUpdate();
    expect(screen.getByText('Units: imperial')).toBeInTheDocument();
    fireEvent.tap(screen.getByText('Units: imperial'));
    await waitForUpdate();
    expect(screen.getByText('Units: metric')).toBeInTheDocument();
  });
});

describe('without the environment', () => {
  const env = (globalThis as any).lynxTestingEnv;

  afterEach(() => {
    (globalThis as any).lynxTestingEnv = env;
  });

  it('says what the functions need', () => {
    (globalThis as any).lynxTestingEnv = undefined;
    for (const [name, call] of [
      ['setSyncedValues', () => setSyncedValues({})],
      [
        'setSyncedStoragePermission',
        () => setSyncedStoragePermission('denied'),
      ],
      ['setSyncedStorageError', () => setSyncedStorageError('network')],
      ['setSyncedStorageFull', () => setSyncedStorageFull()],
    ] as const) {
      expect(call).toThrow(`${name}() needs the testing library's environment`);
    }
  });
});
