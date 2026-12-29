import { Component, inject, Injector, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxNativeModule,
  LynxSyncedStorage,
  SyncedStorageError,
} from '@blotch/angular-lynx';

const KEY = 'e2e';

/** The part of the shells' module that this reads (SyncedStorageModule). */
type SyncedStorageModule = {
  read(
    options: { readonly keys: readonly string[] },
    done: (reading: {
      readonly entries?: readonly { readonly entry?: string }[];
    }) => void,
  ): Promise<unknown>;
  sync(done: (answer: { readonly sends?: boolean }) => void): Promise<unknown>;
};

/**
 * LynxSyncedStorage, which the app has because the harness turns on
 * angular.json's `syncedStorage` (addSyncedStorage in src/scaffold.ts), and
 * which native/synced-storage.yaml checks. A phone in CI is signed in to
 * nothing, so it's about what stays on this one.
 *
 * "Synced" shows what the storage held as the page opened, `none` or `kept`,
 * and fills in once the page has stored "kept" there, so a check can restart
 * the app as soon as it appears. It shows the error's code where that failed:
 * `unavailable` in a shell without the module, and in Lynx Explorer.
 *
 * "Module had" shows what the native module itself gave before the page
 * started the runtime's service, which stores "kept": `kept`, `empty`, or
 * `missing` without the module. On iOS it also says whether the module gives
 * iCloud what this phone saves: `sends`, or `waits` while iCloud's store on
 * the phone hasn't the mark by which the module knows the account again.
 *
 * "Full" saves more than there's room for at a tap, and shows the error's code
 * and what the storage holds then. "Sync" shows whether the app may sync, as
 * the module said, and at a tap how a sync went. "Clear synced" removes the
 * value, for the next run too.
 *
 * It covers the screen, like fonts.ts, and is opened from the audio page's
 * "Open synced".
 */
@Component({
  selector: 'app-synced-storage',
  imports: [LYNX_ELEMENTS],
  template: `
    <view
      style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 999; display: flex; flex-direction: column; background-color: white; padding-top: calc(env(safe-area-inset-top) + 16px); padding-left: 16px; padding-right: 16px;"
    >
      <text flatten="false">Synced: {{ synced() }}</text>
      <text flatten="false" style="margin-top: 16px;"
        >Module had: {{ moduleHad() }}</text
      >
      <text flatten="false" style="margin-top: 16px;" (bindtap)="fill()"
        >Full: {{ full() }}</text
      >
      <text flatten="false" style="margin-top: 16px;" (bindtap)="sync()"
        >Sync: {{ storage()?.permission() }}, {{ outcome() }}</text
      >
      <text flatten="false" style="margin-top: 16px;" (bindtap)="clear()"
        >Clear synced</text
      >
    </view>
  `,
})
export class SyncedStorageRoute {
  readonly #injector = inject(Injector);
  readonly #modules = inject(LynxNativeModule);
  /** Not injected until the module has answered: it writes as it starts. */
  readonly storage = signal<LynxSyncedStorage | undefined>(undefined);
  readonly synced = signal('…');
  readonly moduleHad = signal('…');
  readonly full = signal('tap');
  readonly outcome = signal('tap');

  constructor() {
    void this.#open();
  }

  async fill(): Promise<void> {
    this.full.set('…');
    const saved = await this.#run((storage) =>
      storage.setItem(KEY, 'x'.repeat(1_000_000)),
    );
    this.full.set(`${saved}, still ${await this.#held()}`);
  }

  async sync(): Promise<void> {
    this.outcome.set('…');
    this.outcome.set(await this.#run((storage) => storage.sync()));
  }

  async clear(): Promise<void> {
    this.synced.set('…');
    const removed = await this.#run((storage) => storage.removeItem(KEY));
    this.synced.set(removed === 'saved' ? await this.#held() : removed);
  }

  async #open(): Promise<void> {
    this.moduleHad.set(await this.#read());
    this.storage.set(this.#injector.get(LynxSyncedStorage));
    const held = await this.#held();
    const saved = await this.#run((storage) => storage.setItem(KEY, 'kept'));
    this.synced.set(saved === 'saved' ? held : saved);
  }

  #held(): Promise<string> {
    return this.#run(
      async (storage) => (await storage.getItem<string>(KEY)) ?? 'none',
    );
  }

  /**
   * What `work` gives, `saved` for nothing, or the error's code.
   */
  async #run(
    work: (storage: LynxSyncedStorage) => Promise<string | void>,
  ): Promise<string> {
    try {
      return (await work(this.storage()!)) ?? 'saved';
    } catch (error) {
      return error instanceof SyncedStorageError ? error.code : String(error);
    }
  }

  #read(): Promise<string> {
    const module = this.#modules.getNativeModule('AngularLynxSyncedStorage') as
      | SyncedStorageModule
      | undefined;
    return new Promise((resolve) => {
      if (!module) return resolve('missing');
      const missing = () => resolve('missing');
      module
        .read({ keys: [KEY] }, ({ entries }) => {
          const had = entries?.[0]?.entry?.includes('"kept"')
            ? 'kept'
            : 'empty';
          module
            .sync(({ sends }) =>
              resolve(
                sends === undefined
                  ? had
                  : `${had}, ${sends ? 'sends' : 'waits'}`,
              ),
            )
            .catch(missing);
        })
        .catch(missing);
    });
  }
}
