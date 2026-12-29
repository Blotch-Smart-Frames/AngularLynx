/**
 * LynxAppleHome in rendered specs.
 *
 * There's no home in a spec, so the setup file gives the environment a home
 * module that setHomes(), setHomeAccessories() and setAppleHomePermission()
 * fill. The answers go through the background thread, as the shell's do.
 */

import { Component, inject } from '@angular/core';
import {
  type AppleHomeError,
  LYNX_ELEMENTS,
  LynxAppleHome,
} from '@blotch/angular-lynx';
import { afterEach, describe, expect, it } from 'vitest';
import {
  render,
  screen,
  setAppleHomePermission,
  setHomeAccessories,
  setHomes,
  waitForUpdate,
} from './index.js';

@Component({
  selector: 'room-list',
  imports: [LYNX_ELEMENTS],
  template: `<text>Permission: {{ home.permission() }}</text>`,
})
class Rooms {
  static last: Rooms;
  readonly home = inject(LynxAppleHome);

  constructor() {
    Rooms.last = this;
  }
}

/**
 * The service of a component a spec renders, as an app injects it.
 */
const renderHome = async () => {
  await render(Rooms);
  for (let i = 0; i < 5; i++) await waitForUpdate();
  return Rooms.last.home;
};

describe('LynxAppleHome in specs', () => {
  it('starts with an empty home, and the person allows it when asked', async () => {
    const home = await renderHome();
    expect(screen.getByText('Permission: undetermined')).toBeInTheDocument();
    await expect(home.requestPermission()).resolves.toBe('granted');
    await expect(home.requestPermission()).resolves.toBe('granted');
    await expect(home.homes()).resolves.toEqual([
      { id: 'Home', name: 'Home', rooms: [] },
    ]);
    await expect(home.accessories()).resolves.toEqual([]);
  });

  it('reads the homes with their rooms, and the accessories of each', async () => {
    setHomes([
      { name: 'Home' },
      { id: 'cabin', name: 'Cabin', rooms: ['Loft', 'Shed'] },
    ]);
    setHomeAccessories([
      {
        name: 'Thermostat',
        room: 'Hall',
        states: [
          { kind: 'temperature', value: 20.5 },
          { kind: 'heating', value: 'heat' },
        ],
      },
      { name: 'Bridge' },
      { name: 'Lamp', room: 'Hall' },
      {
        id: 'strip',
        name: 'Power strip',
        homeId: 'cabin',
        room: 'Loft',
        states: [{ kind: 'on', name: 'Outlet 1', value: true }],
      },
      { name: 'Nowhere', homeId: 'sold' },
    ]);
    const home = await renderHome();
    await expect(home.homes()).resolves.toEqual([
      { id: 'Home', name: 'Home', rooms: ['Hall'] },
      { id: 'cabin', name: 'Cabin', rooms: ['Loft', 'Shed'] },
    ]);
    const strip = {
      id: 'strip',
      name: 'Power strip',
      homeId: 'cabin',
      room: 'Loft',
      reachable: true,
      states: [{ kind: 'on', name: 'Outlet 1', value: true }],
    };
    await expect(home.accessories()).resolves.toEqual([
      {
        id: 'Thermostat',
        name: 'Thermostat',
        homeId: 'Home',
        room: 'Hall',
        reachable: true,
        states: [
          { kind: 'temperature', name: 'Thermostat', value: 20.5 },
          { kind: 'heating', name: 'Thermostat', value: 'heat' },
        ],
      },
      {
        id: 'Bridge',
        name: 'Bridge',
        homeId: 'Home',
        reachable: true,
        states: [],
      },
      {
        id: 'Lamp',
        name: 'Lamp',
        homeId: 'Home',
        room: 'Hall',
        reachable: true,
        states: [],
      },
      strip,
    ]);
    await expect(home.accessories({ home: 'cabin' })).resolves.toEqual([strip]);
  });

  it("answers only what's asked, and nothing for an accessory out of reach", async () => {
    const states = [
      { kind: 'temperature', value: 19 },
      { kind: 'battery', value: 80 },
    ] as const;
    setHomeAccessories([
      { name: 'Near', states },
      { name: 'Far', reachable: false, states },
    ]);
    const home = await renderHome();
    const read = await home.accessories({ states: ['battery'] });
    expect(read.map((one) => [one.reachable, one.states])).toEqual([
      [true, [{ kind: 'battery', name: 'Near', value: 80 }]],
      [false, []],
    ]);
  });

  it("rejects once the person refused, and where the host can't read the home", async () => {
    setAppleHomePermission('denied');
    const home = await renderHome();
    expect(screen.getByText('Permission: denied')).toBeInTheDocument();
    const codes = async () =>
      Promise.all(
        [home.homes(), home.accessories()].map((read) =>
          read.then(
            () => 'read',
            (error: AppleHomeError) => error.code,
          ),
        ),
      );
    expect(await codes()).toEqual(Array(2).fill('permission-denied'));
    setAppleHomePermission('unsupported');
    expect(await codes()).toEqual(Array(2).fill('unavailable'));
  });
});

describe('without the setup file', () => {
  const environment = (globalThis as any).lynxTestingEnv;

  afterEach(() => {
    (globalThis as any).lynxTestingEnv = environment;
  });

  it('says what the helpers need', () => {
    (globalThis as any).lynxTestingEnv = undefined;
    for (const [name, call] of Object.entries({
      setAppleHomePermission: () => setAppleHomePermission('denied'),
      setHomes: () => setHomes([]),
      setHomeAccessories: () => setHomeAccessories([]),
    })) {
      expect(call).toThrow(`${name}() needs the testing library's environment`);
    }
  });
});
