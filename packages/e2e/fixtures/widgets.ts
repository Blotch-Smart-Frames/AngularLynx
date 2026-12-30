import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  LYNX_ELEMENTS,
  LynxWidgets,
  WidgetError,
  type WidgetView,
} from '@blotch/angular-lynx';

/** A 32×32 square, which the shells decode, scale and save again. */
const SQUARE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR42mMQW+xFU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAGwnDD30EIiYAAAAAElFTkSuQmCC';

/** What the page puts in the widget: each block there is, and a route. */
const VIEW: WidgetView = {
  route: '/widgets',
  background: { light: '#ffffff', dark: '#1c1c1e' },
  content: {
    type: 'column',
    spacing: 8,
    children: [
      {
        type: 'row',
        spacing: 8,
        children: [
          { type: 'image', source: SQUARE, width: 24, height: 24 },
          { type: 'text', text: '6,204 steps', fontWeight: 'bold', fill: true },
        ],
      },
      { type: 'progress', value: 0.62, color: '#16a34a', label: 'Steps' },
    ],
  },
};

/**
 * How a call ended, for the page.
 */
const ending = (call: Promise<unknown>, worked: string): Promise<string> =>
  call.then(
    () => worked,
    (error: unknown) =>
      error instanceof WidgetError ? error.code : String(error),
  );

/**
 * LynxWidgets, which the app has because the harness puts two Home Screen
 * widgets in angular.json's `widgets` (addWidgets in src/scaffold.ts).
 *
 * "Placed" shows the widgets the person has on their Home Screen: `none` on a
 * new simulator or emulator, which is the phone's own answer. "Widget" fills
 * one, with a version for later, and shows `saved` once the phone has it, then
 * empties it again: `saved, cleared`. "Mistakes" shows what the shell says to
 * a widget that isn't in angular.json, and to an image that isn't one:
 * `unknown-widget, invalid-image`. Without the module, as in Lynx Explorer,
 * each shows `unavailable`.
 *
 * Nothing here can put the widget on the Home Screen, so what it looks like
 * there isn't checked. What a tap on one opens is (src/native/private-taps.ts).
 * It covers the screen, like fonts.ts, and is opened from
 * the places page's "Open widgets". "Open activities" opens
 * live-activities.ts, as that page has no room for one more.
 */
@Component({
  selector: 'app-widgets',
  imports: [LYNX_ELEMENTS, RouterLink],
  template: `
    <view
      style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 999; display: flex; flex-direction: column; background-color: white; padding-top: calc(env(safe-area-inset-top) + 16px); padding-left: 16px; padding-right: 16px;"
    >
      <text flatten="false">Placed: {{ placed() }}</text>
      <text flatten="false" style="margin-top: 16px;" (bindtap)="fill()"
        >Widget: {{ widget() }}</text
      >
      <text flatten="false" style="margin-top: 16px;" (bindtap)="mistake()"
        >Mistakes: {{ mistakes() }}</text
      >
      <text
        flatten="false"
        style="margin-top: 16px;"
        routerLink="/live-activities"
        >Open activities</text
      >
    </view>
  `,
})
export class WidgetsRoute {
  readonly #widgets = inject(LynxWidgets);
  readonly placed = signal('…');
  readonly widget = signal('tap');
  readonly mistakes = signal('tap');

  constructor() {
    this.#widgets
      .placed()
      .then((widgets) =>
        widgets.length === 0
          ? 'none'
          : widgets.map(({ id, size }) => `${id} ${size}`).join(', '),
      )
      .catch((error: unknown) =>
        error instanceof WidgetError ? error.code : String(error),
      )
      .then((placed) => this.placed.set(placed));
  }

  async fill(): Promise<void> {
    this.widget.set('…');
    const inAnHour = new Date(Date.now() + 60 * 60 * 1000);
    const saved = await ending(
      this.#widgets.show('walk', VIEW, {
        later: [
          { at: inAnHour, content: { type: 'text', text: 'Time for a walk' } },
        ],
      }),
      'saved',
    );
    const cleared = await ending(this.#widgets.clear('walk'), 'cleared');
    this.widget.set(`${saved}, ${cleared}`);
  }

  async mistake(): Promise<void> {
    this.mistakes.set('…');
    const unknown = await ending(
      this.#widgets.show('not-in-angular-json', VIEW),
      'saved',
    );
    const notAnImage = await ending(
      this.#widgets.show('walk', {
        content: {
          type: 'image',
          source: new Blob(['Not an image'], { type: 'image/png' }),
          width: 24,
          height: 24,
        },
      }),
      'saved',
    );
    this.mistakes.set(`${unknown}, ${notAnImage}`);
  }
}
