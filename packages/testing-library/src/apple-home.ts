import type {
  AppleHome,
  AppleHomePermission,
  HomeAccessory,
  HomeState,
} from '@blotch/angular-lynx';
import { fakeWatches, type FakeWatches, tellWatches } from './data-watches.js';

/** What `LynxAppleHome` calls, named as the shell names its module. */
const MODULE = 'AngularLynxAppleHome';

/**
 * Whether the fake phone lets the app read the home, as
 * `@blotch/angular-lynx`'s `AppleHomePermission` names it.
 */
export type FakeAppleHomePermission = AppleHomePermission;

/**
 * A home for {@link setHomes}: its name, and whatever else the spec needs.
 * Its `id` is its name unless it has one, and it has the rooms of its
 * accessories unless it says.
 */
export type FakeHome = Partial<AppleHome> & { readonly name: string };

/**
 * An accessory for {@link setHomeAccessories}: its name, and whatever else
 * the spec needs. Its `id` is its name unless it has one, it's in the first
 * home unless `homeId` says, and the phone can reach it unless `reachable` is
 * false.
 */
export type FakeHomeAccessory = Partial<Omit<HomeAccessory, 'states'>> & {
  readonly name: string;
  /**
   * What it says of itself. Each `name` is the accessory's own unless it has
   * one.
   */
  readonly states?: readonly FakeHomeState[];
};

type WithoutName<State> = State extends HomeState
  ? Omit<State, 'name'> & { readonly name?: string }
  : never;

/** One of the things a {@link FakeHomeAccessory} says of itself. */
export type FakeHomeState = WithoutName<HomeState>;

type Done = (answer: Readonly<Record<string, unknown>>) => void;

type FakeAppleHomeModule = FakeWatches & {
  /** Whether the app may read the home. */
  access: FakeAppleHomePermission;
  /** The person's homes. */
  homeList: readonly FakeHome[];
  /** The accessories in them. */
  accessoryList: readonly FakeHomeAccessory[];
  permission(done: Done): void;
  requestPermission(done: Done): void;
  homes(done: Done): void;
  accessories(
    options: { readonly home?: string; readonly states: readonly string[] },
    done: Done,
  ): void;
};

/** The home each test starts with. */
const HOME: FakeHome = { name: 'Home' };

/**
 * Answers `done` with the refusal a read finds, or returns true when the app
 * may read. The person allows an app that asks, as the fake's prompt does.
 */
const allowed = (module: FakeAppleHomeModule, done: Done): boolean => {
  if (module.access === 'undetermined') module.access = 'granted';
  if (module.access === 'granted') return true;
  done(
    module.access === 'denied'
      ? {
          error: 'permission-denied',
          message: "The person didn't allow the app to read their home.",
        }
      : {
          error: 'unavailable',
          message:
            "The fake home is set to 'unsupported', as on Android or in an app without permissions.appleHome.",
        },
  );
  return false;
};

const idOf = (item: FakeHome | FakeHomeAccessory): string =>
  item.id ?? item.name;

/**
 * The accessories of the module's homes, each with the id of its home, as
 * HomeKit finds an accessory through the home it's in.
 */
const placed = (module: FakeAppleHomeModule) =>
  module.homeList.flatMap((home, index) =>
    module.accessoryList
      .filter(({ homeId }) =>
        homeId === undefined ? index === 0 : homeId === idOf(home),
      )
      .map((accessory) => ({ ...accessory, homeId: idOf(home) })),
  );

/**
 * Gives the environment's background thread an `AngularLynxAppleHome`
 * module, as the iOS apps `ng build --platform ios` makes with
 * angular.json's `permissions.appleHome` have. `LynxAppleHome` reaches it
 * through the background thread, as it reaches the shell's module, so specs
 * see the runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test, so each test
 * starts with one home, no accessories and nobody asked.
 */
export const installAppleHomeModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakeAppleHomeModule = {
    ...fakeWatches(),
    access: 'undetermined',
    homeList: [HOME],
    accessoryList: [],
    permission(done) {
      done({ permission: this.access });
    },
    requestPermission(done) {
      if (this.access === 'undetermined') this.access = 'granted';
      done({ permission: this.access });
    },
    homes(done) {
      if (!allowed(this, done)) return;
      const accessories = placed(this);
      done({
        permission: this.access,
        homes: this.homeList.map((home) => ({
          rooms: [
            ...new Set(
              accessories
                .filter(({ homeId }) => homeId === idOf(home))
                .flatMap(({ room }) => room ?? []),
            ),
          ],
          ...home,
          id: idOf(home),
        })),
      });
    },
    accessories({ home, states: kinds }, done) {
      if (!allowed(this, done)) return;
      done({
        permission: this.access,
        accessories: placed(this)
          .filter(({ homeId }) => home === undefined || homeId === home)
          .map(({ states = [], reachable = true, ...accessory }) => ({
            ...accessory,
            id: idOf(accessory),
            reachable,
            // The phone asks only the accessories it can reach.
            states: states
              .filter(({ kind }) => reachable && kinds.includes(kind))
              .map((state) => ({ name: accessory.name, ...state })),
          })),
      });
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

/**
 * The fake module, read through the environment rather than kept here:
 * under `ng test`, the setup file and the specs can load different copies of
 * this file.
 */
const fakeModule = (name: string): FakeAppleHomeModule => {
  const module = (globalThis as any).lynxTestingEnv?.backgroundThread.globalThis
    .NativeModules?.[MODULE] as FakeAppleHomeModule | undefined;
  if (!module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return module;
};

/**
 * Sets whether the app may read the person's home, as if they'd answered the
 * prompt or changed it in Settings: `LynxAppleHome.permission`, and what its
 * calls find. Each test starts `undetermined`, where the person allows an app
 * that asks. `unsupported` is a host that can't read it, such as Android: the
 * calls reject with `unavailable`.
 *
 * `LynxAppleHome` reads it when it's created, and again when the app comes
 * back to the foreground, so set it before `render()`.
 *
 * @example
 * ```ts
 * setAppleHomePermission('denied');
 * await render(Rooms);
 *
 * expect(screen.getByText('Allow Home in Settings')).toBeInTheDocument();
 * ```
 */
export const setAppleHomePermission = (
  permission: FakeAppleHomePermission,
): void => {
  fakeModule('setAppleHomePermission').access = permission;
};

/**
 * Gives the person these homes, in place of the ones they had, for
 * `LynxAppleHome.homes()`. Each test starts with one, called Home.
 *
 * @example
 * ```ts
 * setHomes([{ name: 'Home' }, { name: 'Cabin', rooms: ['Loft'] }]);
 * await render(HomePicker);
 * await waitForUpdate();
 *
 * expect(screen.getByText('Cabin')).toBeInTheDocument();
 * ```
 */
export const setHomes = (homes: readonly FakeHome[]): void => {
  const module = fakeModule('setHomes');
  module.homeList = [...homes];
  tellWatches(MODULE, module);
};

/**
 * Fills the person's homes with these accessories, in place of the ones they
 * had, for `LynxAppleHome.accessories()`. Each test starts with none.
 *
 * @example
 * ```ts
 * setHomeAccessories([
 *   {
 *     name: 'Thermostat',
 *     room: 'Hall',
 *     states: [{ kind: 'temperature', value: 20.5 }],
 *   },
 * ]);
 * await render(Rooms);
 * await waitForUpdate();
 *
 * expect(screen.getByText('Hall 20.5°')).toBeInTheDocument();
 * ```
 */
export const setHomeAccessories = (
  accessories: readonly FakeHomeAccessory[],
): void => {
  const module = fakeModule('setHomeAccessories');
  module.accessoryList = [...accessories];
  tellWatches(MODULE, module);
};
