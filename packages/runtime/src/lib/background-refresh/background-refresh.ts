import {
  ApplicationInitStatus,
  DestroyRef,
  effect,
  EnvironmentInjector,
  type EnvironmentProviders,
  ErrorHandler,
  inject,
  Injectable,
  InjectionToken,
  makeEnvironmentProviders,
  provideEnvironmentInitializer,
  runInInjectionContext,
  type Signal,
  signal,
  untracked,
  ɵENABLE_ROOT_COMPONENT_BOOTSTRAP,
} from '@angular/core';
import { LynxAppState } from '../app-state/app-state';
import { callOnBackground } from '../background-call';
import { isHeadless } from '../headless';
import { LynxNativeModule } from '../native-module/native-module';
import { checkWhole } from '../personal-data/personal-data';
import { pageWindow } from '../share/share';

/**
 * The native module and global event of the apps `ng build --platform` makes
 * with angular.json's `backgroundRefresh` (`BackgroundRefreshModule.swift` and
 * `BackgroundRefreshModule.kt` in `packages/native/templates`).
 */
const BACKGROUND_REFRESH_MODULE = 'AngularLynxBackgroundRefresh';
const BACKGROUND_REFRESH_EVENT = 'angularLynxBackgroundRefresh';

/** How often {@link LynxBackgroundRefresh.start} asks for, in minutes. */
const DEFAULT_MINUTES = 60;
/** The least Android's JobScheduler takes, in minutes. */
const LEAST_MINUTES = 15;

/**
 * Whether the phone can run the app in the background now, as
 * {@link LynxBackgroundRefresh.status} reports it:
 *
 * - `available`: it can.
 * - `denied`: the person turned it off for the app, with Background App
 *   Refresh in iOS's Settings or by restricting the app's battery use on
 *   Android, or the phone is managed and doesn't allow it.
 * - `unsupported`: the host can't: an app without angular.json's
 *   `backgroundRefresh`, Lynx Explorer or the web preview.
 */
export type BackgroundRefreshStatus = 'available' | 'denied' | 'unsupported';

/** What {@link LynxBackgroundRefresh.start} takes. */
export type BackgroundRefreshOptions = {
  /**
   * About how many minutes to leave between refreshes: 15 or more, and 60 by
   * default. The phone waits longer when it sees fit, and Android, which runs
   * one in each stretch of that long, can also run two closer together.
   */
  readonly every?: number;
};

type GlobalEventEmitter = {
  addListener(name: string, listener: () => void): unknown;
  removeListener(name: string, listener: () => void): unknown;
};

const STATUSES: readonly unknown[] = [
  'available',
  'denied',
] satisfies BackgroundRefreshStatus[];

/**
 * Calls the module, and resolves with its answer: undefined on a host without
 * the module, or in the web preview.
 */
const callModule = async (
  method: string,
  args: readonly unknown[] = [],
): Promise<Readonly<Record<string, unknown>> | undefined> => {
  if (pageWindow()) return undefined;
  try {
    return (await callOnBackground(
      'callNativeModuleAsync',
      BACKGROUND_REFRESH_MODULE,
      method,
      [...args],
    )) as Readonly<Record<string, unknown>> | undefined;
  } catch {
    return undefined;
  }
};

const statusOf = (
  answer: Readonly<Record<string, unknown>> | undefined,
): BackgroundRefreshStatus =>
  STATUSES.includes(answer?.['status'])
    ? (answer!['status'] as BackgroundRefreshStatus)
    : 'unsupported';

/**
 * Lets the phone run the app now and then while nobody has it open, so what
 * it shows, or what it sends somewhere else, stays up to date. What it runs
 * is the function {@link provideBackgroundRefresh} gives, and this turns the
 * refreshes on and off.
 *
 * angular.json's `backgroundRefresh` puts the native code in the app:
 * `BGAppRefreshTask` on iOS and `JobScheduler` on Android. Without it, in Lynx
 * Explorer and in the web preview, `status` is `unsupported` and nothing
 * runs. Under the testing library, `runBackgroundRefresh()` runs one.
 *
 * The phone decides when a refresh runs, from its battery, its connection
 * and how often the person opens the app. An app nobody opens may not run at
 * all, and iOS runs none after the person closes the app in the app
 * switcher, until they open it again. So use it to be fresher, not for
 * something that has to happen on time.
 *
 * @usageNotes
 * ```json
 * "backgroundRefresh": true
 * ```
 *
 * ```typescript
 * export const appConfig: ApplicationConfig = {
 *   providers: [
 *     provideRenderer(),
 *     provideBackgroundRefresh(() => inject(Forecast).update()),
 *   ],
 * };
 *
 * export class Settings {
 *   readonly #refresh = inject(LynxBackgroundRefresh);
 *
 *   async keepUpToDate(on: boolean) {
 *     if (on) await this.#refresh.start({ every: 60 });
 *     else await this.#refresh.stop();
 *   }
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxBackgroundRefresh {
  readonly #status = signal<BackgroundRefreshStatus>('unsupported');

  /**
   * Whether the phone can run the app in the background now. It's read as
   * the service is made, and again each time the app comes back to the
   * foreground, since the person can change it in Settings. `unsupported`
   * until the first read has answered.
   */
  readonly status: Signal<BackgroundRefreshStatus> = this.#status.asReadonly();

  constructor() {
    const appState = inject(LynxAppState);
    // Once wherever the app is: a refresh starts it in the background.
    let isRead = false;
    effect(() => {
      if (appState.active() || !isRead) {
        isRead = true;
        untracked(() => void this.#read('status'));
      }
    });
  }

  /**
   * Turns the refreshes on, about `every` so many minutes, and resolves with
   * the {@link status}. They stay on after the app or the phone restarts,
   * until {@link stop}. Call it each time the app opens too, while the person
   * wants them: the same `every` leaves the wait under way as it is, and
   * Android drops the refreshes when the person force-stops the app in
   * Settings.
   *
   * While the person doesn't allow them, it resolves `denied`, and the
   * refreshes start by themselves the next time the app opens after they do.
   *
   * @throws A `RangeError` for an `every` that isn't a whole number from 15,
   * the least Android takes.
   */
  start(
    options: BackgroundRefreshOptions = {},
  ): Promise<BackgroundRefreshStatus> {
    const { every = DEFAULT_MINUTES } = options;
    checkWhole('every', every, LEAST_MINUTES);
    return this.#read('start', [every]);
  }

  /**
   * Turns the refreshes off. One that's running goes on to its end.
   */
  async stop(): Promise<void> {
    await callModule('stop');
  }

  /**
   * Calls a method that answers with the status, and keeps it.
   */
  async #read(
    method: string,
    args?: readonly unknown[],
  ): Promise<BackgroundRefreshStatus> {
    const status = statusOf(await callModule(method, args));
    this.#status.set(status);
    return status;
  }
}

/** What the app does in a refresh: each function given for it. */
const REFRESHES = new InjectionToken<readonly (() => unknown)[]>(
  'AngularLynx background refreshes',
);

/**
 * Runs the app's functions when the shell has a refresh for them. Made as the
 * app starts, since the refresh may be why it did.
 */
@Injectable({ providedIn: 'root' })
class BackgroundRefreshRunner {
  readonly #refreshes = inject(REFRESHES);
  readonly #injector = inject(EnvironmentInjector);
  readonly #errorHandler = inject(ErrorHandler);
  readonly #ready = inject(ApplicationInitStatus).donePromise;
  /**
   * Set once the app is destroyed, such as when the testing library renders
   * another: an event sent before the listener is taken off must not take the
   * new app's refresh.
   */
  #destroyed = false;

  constructor() {
    if (pageWindow()) return;
    // Listening before the first take means none is missed: the one the app
    // was started for waits in the shell until it's taken.
    const emitter =
      inject(LynxNativeModule).getJSModule<GlobalEventEmitter>(
        'GlobalEventEmitter',
      );
    const listener = () => void this.#run();
    const added = Promise.resolve().then(() =>
      emitter?.addListener(BACKGROUND_REFRESH_EVENT, listener),
    );
    void added
      .catch(() => {
        // Without a background thread there are no global events to hear.
      })
      .then(() => this.#run());
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      void added
        .then(() => emitter?.removeListener(BACKGROUND_REFRESH_EVENT, listener))
        .catch(() => {
          // Without a background thread nothing was added.
        });
    });
  }

  /**
   * Takes the refresh that's waiting, if there is one, runs the app's
   * functions for it, and tells the shell how it went, which lets the phone
   * suspend the app again.
   */
  async #run(): Promise<void> {
    // The app's initializers first, such as one that restores a sign-in the
    // refresh needs. An app that fails to start has reported it already.
    await this.#ready.catch(() => undefined);
    if (this.#destroyed) return;
    const id = (await callModule('take'))?.['id'];
    if (typeof id !== 'number') return;
    // Destroyed while the shell answered, its injector can't run anything,
    // but the phone still waits for the end.
    const succeeded = this.#destroyed
      ? [false]
      : await Promise.all(
          this.#refreshes.map((refresh) => this.#succeeds(refresh)),
        );
    await callModule('finish', [id, succeeded.every(Boolean)]);
  }

  /**
   * Runs one function to its end. An error goes to the app's `ErrorHandler`.
   */
  async #succeeds(refresh: () => unknown): Promise<boolean> {
    try {
      await runInInjectionContext(this.#injector, refresh);
      return true;
    } catch (error) {
      try {
        this.#errorHandler.handleError(error);
      } catch {
        // An ErrorHandler that throws: its own error has nowhere left to go,
        // and the phone still waits for the refresh to end.
      }
      return false;
    }
  }
}

/**
 * Gives the app the function that runs in each background refresh, once
 * {@link LynxBackgroundRefresh.start} has turned them on.
 *
 * It runs in an injection context, so it can `inject()` services. The phone
 * lets the app run until its promise settles, or its time is up: about half a
 * minute on iOS, and some minutes on Android. A rejection goes to the app's
 * `ErrorHandler`, and tells the phone the refresh failed.
 *
 * Give it in the app's own providers, not a route's: when the app isn't
 * running, the phone starts it for the refresh with no screen, and ends it
 * after. Its providers and app initializers run then, and no component is
 * made and no route opened.
 *
 * @usageNotes
 * ```typescript
 * export const appConfig: ApplicationConfig = {
 *   providers: [
 *     provideRenderer(),
 *     provideBackgroundRefresh(async () => {
 *       const forecast = inject(Forecast);
 *       await forecast.update();
 *     }),
 *   ],
 * };
 * ```
 */
export const provideBackgroundRefresh = (
  refresh: () => unknown,
): EnvironmentProviders =>
  makeEnvironmentProviders([
    { provide: REFRESHES, useValue: refresh, multi: true },
    {
      provide: ɵENABLE_ROOT_COMPONENT_BOOTSTRAP,
      useFactory: () => !isHeadless(),
    },
    provideEnvironmentInitializer(() => {
      inject(BackgroundRefreshRunner);
    }),
  ]);
