// @vitest-environment jsdom
import '@angular/compiler';
import {
  ErrorHandler,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { LynxAppState } from '../app-state/app-state';
import { AppleHomeError, LynxAppleHome } from './apple-home';

type Done = (answer: Record<string, unknown>) => void;

/**
 * A new service, in a fresh injector: each reads the permission as it's
 * made, as an app's does. How it asks is PersonalData's, which the specs of
 * LynxReminders and LynxPhotoAlbums cover.
 */
const createHome = () => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxAppState, useValue: { active: signal(true) } },
      { provide: ErrorHandler, useValue: { handleError: () => {} } },
    ],
  });
  return TestBed.inject(LynxAppleHome);
};

/**
 * Stands in for the shell's AngularLynxAppleHome module, as the background
 * thread sees it.
 */
const stubModule = (methods: Record<string, unknown>) => {
  vi.stubGlobal('NativeModules', { AngularLynxAppleHome: methods });
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

describe('LynxAppleHome', () => {
  it('asks for the permission, which the signal then has', async () => {
    stubModule({
      requestPermission: (done: Done) => done({ permission: 'granted' }),
    });
    const home = createHome();
    expect(home.permission()).toBe('undetermined');
    await expect(home.requestPermission()).resolves.toBe('granted');
    expect(home.permission()).toBe('granted');
  });

  it('rejects with an AppleHomeError, unavailable where the host has no module', async () => {
    stubModule({
      homes: (done: Done) => done({ error: 'permission-denied' }),
    });
    await expect(createHome().homes()).rejects.toEqual(
      new AppleHomeError(
        'permission-denied',
        "The person didn't allow the app their home.",
      ),
    );
    vi.stubGlobal('NativeModules', undefined);
    const error = await createHome()
      .homes()
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(AppleHomeError);
    expect(error).toMatchObject({
      name: 'AppleHomeError',
      code: 'unavailable',
    });
  });
});

describe('LynxAppleHome.homes', () => {
  it('reads each home with its rooms, leaving out one without an id', async () => {
    stubModule({
      homes: (done: Done) =>
        done({
          permission: 'granted',
          homes: [
            { id: '1', name: 'Home', rooms: ['Hall', 7, 'Kitchen'] },
            { id: '2' },
            { name: 'No id' },
          ],
        }),
    });
    await expect(createHome().homes()).resolves.toEqual([
      { id: '1', name: 'Home', rooms: ['Hall', 'Kitchen'] },
      { id: '2', name: '', rooms: [] },
    ]);
  });
});

describe('LynxAppleHome.accessories', () => {
  it('reads each accessory, without the states this version does not know', async () => {
    stubModule({
      accessories: (_options: unknown, done: Done) =>
        done({
          permission: 'granted',
          accessories: [
            {
              id: '1',
              name: 'Thermostat',
              homeId: '9',
              room: 'Hall',
              reachable: true,
              states: [
                { kind: 'temperature', name: 'Thermostat', value: 20.5 },
                { kind: 'heating', name: 'Thermostat', value: 'heat' },
                { kind: 'on', value: false },
                { kind: 'temperature', name: 'Wrong type', value: 'warm' },
                { kind: 'scent', name: 'Unknown kind', value: 1 },
              ],
            },
            { id: '2' },
            { name: 'No id' },
          ],
        }),
    });
    await expect(createHome().accessories()).resolves.toEqual([
      {
        id: '1',
        name: 'Thermostat',
        homeId: '9',
        room: 'Hall',
        reachable: true,
        states: [
          { kind: 'temperature', name: 'Thermostat', value: 20.5 },
          { kind: 'heating', name: 'Thermostat', value: 'heat' },
          { kind: 'on', name: '', value: false },
        ],
      },
      { id: '2', name: '', homeId: '', reachable: false, states: [] },
    ]);
  });

  it('asks every home for everything, or what the options say', async () => {
    const read = vi.fn(
      (_options: { home?: string; states: string[] }, done: Done) =>
        done({ permission: 'granted', accessories: [] }),
    );
    stubModule({ accessories: read });
    const home = createHome();
    await home.accessories();
    const everything = read.mock.calls[0]![0];
    expect(everything).not.toHaveProperty('home');
    expect(everything.states).toHaveLength(19);
    expect(everything.states).toContain('temperature');
    await home.accessories({ home: '9', states: ['lock'] });
    expect(read.mock.calls[1]![0]).toEqual({ home: '9', states: ['lock'] });
    await home.accessories({ states: [] });
    expect(read.mock.calls[2]![0]).toEqual({ states: [] });
  });
});
