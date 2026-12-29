// @vitest-environment jsdom
import '@angular/compiler';
import { provideZonelessChangeDetection, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { isHeadless } from './headless';
import { LynxLinking } from './linking/linking';
import { LynxNotifications } from './notifications/notifications';
import { LynxPushNotifications } from './push-notifications/push-notifications';
import { LynxShareTarget } from './share-target/share-target';
import { LynxShortcuts } from './shortcuts/shortcuts';

const settle = () => new Promise((resolve) => setTimeout(resolve));

const stubProps = (props?: object) =>
  vi.stubGlobal('lynx', {
    ...(props && { __globalProps: props }),
    getJSModule: () => ({ addListener: vi.fn(), removeListener: vi.fn() }),
  });

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

it('tells the app started with no screen from any other', () => {
  vi.stubGlobal('lynx', undefined);
  expect(isHeadless()).toBe(false);
  stubProps();
  expect(isHeadless()).toBe(false);
  stubProps({ appState: 'background' });
  expect(isHeadless()).toBe(false);
  stubProps({ headless: true });
  expect(isHeadless()).toBe(true);
});

describe('what waits in the shell for the app', () => {
  it.each<
    [
      name: string,
      module: string,
      method: string,
      service: Type<unknown>,
      listen?: (service: any) => void,
    ]
  >([
    ['a shortcut', 'AngularLynxShortcuts', 'take', LynxShortcuts],
    [
      'a link',
      'AngularLynxLinking',
      'takeURLs',
      LynxLinking,
      (linking: LynxLinking) => linking.onURL(() => {}),
    ],
    ['a tap', 'AngularLynxNotifications', 'take', LynxNotifications],
    ['a push', 'AngularLynxPush', 'take', LynxPushNotifications],
    [
      'a share',
      'AngularLynxShareTarget',
      'take',
      LynxShareTarget,
      (target: LynxShareTarget) => target.onShare(() => {}),
    ],
  ])(
    'leaves %s to the one the person sees',
    async (_, module, method, service, listen) => {
      const take = vi.fn((done: (answer: object) => void) => done({}));
      vi.stubGlobal('NativeModules', { [module]: { [method]: take } });
      const start = async () => {
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
          providers: [provideZonelessChangeDetection()],
        });
        listen?.(TestBed.inject(service));
        TestBed.inject(service);
        await settle();
      };
      stubProps({ headless: true });
      await start();
      expect(take).not.toHaveBeenCalled();
      stubProps({ headless: false });
      await start();
      expect(take).toHaveBeenCalled();
    },
  );
});
