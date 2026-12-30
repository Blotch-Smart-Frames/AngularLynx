/**
 * LynxWidgets under the testing library: the setup gives the environment's
 * background thread an AngularLynxWidgets module, which keeps what each widget
 * shows for shownWidget(). Calls go through the background thread, as they do
 * to the shells' module.
 */

import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import {
  LYNX_ELEMENTS,
  LynxWidgets,
  provideRouter,
  type WidgetView,
} from '@blotch/angular-lynx';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  render,
  screen,
  setPlacedWidgets,
  setWidgetError,
  shownWidget,
  tapWidget,
  waitForUpdate,
} from './index.js';
import { installWidgetsModule } from './widgets.js';

const PNG = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0])], {
  type: 'image/png',
});

const steps = (count: string, route?: string): WidgetView => ({
  ...(route !== undefined && { route }),
  content: { type: 'text', text: count },
});

const withImage = (source: Blob): WidgetView => ({
  content: { type: 'image', source, width: 20, height: 20 },
});

@Component({
  selector: 'home-page',
  imports: [LYNX_ELEMENTS],
  template: `<text>Home</text>`,
})
class Home {}

@Component({
  selector: 'walks-page',
  imports: [LYNX_ELEMENTS],
  template: `<text>Walks</text>`,
})
class Walks {}

@Component({
  selector: 'app-root',
  imports: [LYNX_ELEMENTS, RouterOutlet],
  template: `<router-outlet />`,
})
class App {}

const code = (call: Promise<unknown>) =>
  call.then(
    () => 'worked',
    (error: { code?: string }) => error.code,
  );

const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

describe('LynxWidgets under the testing library', () => {
  let widgets: LynxWidgets;

  beforeEach(async () => {
    const { componentRef } = await render(App, {
      providers: [
        provideRouter([
          { path: '', component: Home },
          { path: 'walks', component: Walks },
        ]),
      ],
    });
    widgets = componentRef.injector.get(LynxWidgets);
    await settle();
  });

  it('shows nothing until the app fills a widget', async () => {
    expect(shownWidget('walk')).toBeUndefined();
    await widgets.show('walk', {
      background: '#ffffff',
      ...steps('6,204 steps', '/walks'),
    });
    expect(shownWidget('walk')).toMatchObject({
      route: '/walks',
      padding: 16,
      background: { light: '#FFFFFFFF', dark: '#FFFFFFFF' },
      content: { type: 'text', text: '6,204 steps' },
      later: [],
      images: [],
    });
    expect(shownWidget('walk')).not.toHaveProperty('at');
    expect(shownWidget('weather')).toBeUndefined();
  });

  it('keeps the versions for later and the images', async () => {
    const at = new Date(Date.UTC(2030, 0, 1));
    await widgets.show('walk', withImage(PNG), {
      later: [{ at, ...steps('A new day') }],
    });
    const shown = shownWidget('walk');
    expect(shown?.later).toMatchObject([
      { at, content: { text: 'A new day' } },
    ]);
    expect(shown?.images.map((bytes) => [...bytes])).toEqual([
      [137, 80, 78, 71, 13, 10, 26, 10, 0],
    ]);
  });

  it.each([
    ['PNG', '\x89PNG\r\n\x1a\n'],
    ['JPEG', '\xff\xd8\xff\xe0'],
    ['WebP', 'RIFF\x10\0\0\0WEBP'],
  ])('takes a %s', async (_, start) => {
    const file = Uint8Array.from(start, (char) => char.charCodeAt(0));
    expect(await code(widgets.show('walk', withImage(new Blob([file]))))).toBe(
      'worked',
    );
  });

  it('refuses a file a phone has no image for', async () => {
    const svg = new Blob(['<svg></svg>'], { type: 'image/svg+xml' });
    expect(await code(widgets.show('walk', withImage(svg)))).toBe(
      'invalid-image',
    );
    expect(shownWidget('walk')).toBeUndefined();
  });

  it('empties one widget, or all of them', async () => {
    for (const id of ['walk', 'weather', 'news']) {
      await widgets.show(id, steps('1'));
    }
    await widgets.clear('walk');
    expect(shownWidget('walk')).toBeUndefined();
    expect(shownWidget('weather')).toBeDefined();
    await widgets.clear();
    expect(shownWidget('weather')).toBeUndefined();
    expect(shownWidget('news')).toBeUndefined();
  });

  it('says which widgets the person has', async () => {
    expect(await widgets.placed()).toEqual([]);
    setPlacedWidgets([{ id: 'walk', size: 'medium' }]);
    expect(await widgets.placed()).toEqual([{ id: 'walk', size: 'medium' }]);
  });

  it.each([
    [
      'unavailable',
      ['unavailable', 'unavailable', 'unavailable', 'unavailable'],
    ],
    [
      'unknown-widget',
      ['unknown-widget', 'unknown-widget', 'worked', 'worked'],
    ],
    ['invalid-image', ['invalid-image', 'worked', 'worked', 'worked']],
    ['failed', ['failed', 'failed', 'failed', 'failed']],
  ] as const)('fails with %s where a phone does', async (error, codes) => {
    setWidgetError(error);
    expect([
      await code(widgets.show('walk', withImage(PNG))),
      await code(widgets.clear('walk')),
      await code(widgets.clear()),
      await code(widgets.placed()),
    ]).toEqual(codes);
    setWidgetError(undefined);
    expect(await code(widgets.show('walk', withImage(PNG)))).toBe('worked');
  });

  it('has an image to refuse only in a view with one', async () => {
    setWidgetError('invalid-image');
    expect(await code(widgets.show('walk', steps('1')))).toBe('worked');
  });

  it('starts each test with working, empty widgets', async () => {
    expect(shownWidget('walk')).toBeUndefined();
    expect(await widgets.placed()).toEqual([]);
  });

  it("goes to a widget's route with a tap", async () => {
    await widgets.show('news', steps('1'));
    tapWidget('news');
    tapWidget('empty');
    await settle();
    expect(screen.getByText('Home')).toBeInTheDocument();

    await widgets.show('walk', steps('1', '/walks'));
    tapWidget('walk');
    await settle();
    expect(screen.getByText('Walks')).toBeInTheDocument();
  });

  it('says what it needs outside of its environment', () => {
    const env = (globalThis as any).lynxTestingEnv;
    (globalThis as any).lynxTestingEnv = undefined;
    try {
      expect(() => shownWidget('walk')).toThrow(
        "shownWidget() needs the testing library's environment",
      );
    } finally {
      (globalThis as any).lynxTestingEnv = env;
    }
  });

  it('leaves the other modules as they are', () => {
    const threadGlobals = { NativeModules: { Other: 1 } };
    installWidgetsModule(threadGlobals);
    expect(threadGlobals.NativeModules).toMatchObject({
      Other: 1,
      AngularLynxWidgets: expect.any(Object),
    });
  });
});
