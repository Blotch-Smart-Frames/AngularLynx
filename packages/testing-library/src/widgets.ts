import type {
  PlacedWidget,
  WidgetErrorCode,
  WidgetSize,
} from '@blotch/angular-lynx';
import { sendShortcut } from './shortcuts.js';

/** What `LynxWidgets` calls, named as the shells name their module. */
const MODULE = 'AngularLynxWidgets';

/**
 * A view as the phone keeps it: what the app gave `LynxWidgets.show()`, with
 * the defaults filled in and each color as `{ light, dark }`. An image has its
 * file's place in {@link ShownWidget.images} as its `image`.
 */
export type ShownWidgetView = {
  readonly content: Readonly<Record<string, unknown>>;
  /** The sizes with a view of their own. */
  readonly sizes: Readonly<
    Partial<Record<WidgetSize, Readonly<Record<string, unknown>>>>
  >;
  readonly padding: number;
  readonly background?: { readonly light: string; readonly dark: string };
  readonly route?: string;
};

/** What a widget shows, as {@link shownWidget} reads it. */
export type ShownWidget = ShownWidgetView & {
  /** The versions for later, in the order they're due. */
  readonly later: readonly (ShownWidgetView & { readonly at: Date })[];
  /** The bytes of the images in all of the versions. */
  readonly images: readonly Uint8Array[];
};

type Answer = Readonly<Record<string, unknown>>;
type Done = (answer: Answer) => void;

type FakeWidgetsModule = {
  readonly shown: Map<string, ShownWidget>;
  placedWidgets: readonly PlacedWidget[];
  error: WidgetErrorCode | undefined;
  show(
    request: {
      readonly id: string;
      readonly view: string;
      readonly files: readonly { readonly base64: string }[];
    },
    done: Done,
  ): void;
  clear(request: { readonly id?: string }, done: Done): void;
  placed(done: Done): void;
};

type SavedView = ShownWidgetView & { readonly at: number };

/** The part of `@lynx-js/testing-environment`'s environment this uses. */
type TestingEnvironment = {
  readonly backgroundThread: {
    readonly globalThis: { NativeModules?: Record<string, unknown> };
  };
};

const decode = (base64: string): Uint8Array =>
  Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

/**
 * Whether a file starts as a PNG, a JPEG or a WebP does. A phone refuses
 * others, such as an SVG.
 */
const isImage = (bytes: Uint8Array): boolean => {
  const start = String.fromCharCode(...bytes.subarray(0, 12));
  return (
    start.startsWith('\x89PNG\r\n\x1a\n') ||
    start.startsWith('\xff\xd8\xff') ||
    /^RIFF[^]{4}WEBP/.test(start)
  );
};

/**
 * Fails as a call to a module that isn't there does.
 */
const check = ({ error }: FakeWidgetsModule): void => {
  if (error === 'unavailable') throw new Error(`There is no ${MODULE}.`);
};

/**
 * Gives the environment's background thread an `AngularLynxWidgets` module, as
 * the apps `ng build --platform` makes with angular.json's `widgets` have. It
 * keeps what each widget shows rather than drawing it, and takes any `id`: a
 * spec doesn't read angular.json. `LynxWidgets` reaches it through the
 * background thread, as it reaches the shells' module, so specs see the
 * runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's globals:
 * when it's created, and on the reset after each test, so each test starts
 * with empty widgets, and none on the Home Screen.
 */
export const installWidgetsModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakeWidgetsModule = {
    shown: new Map(),
    placedWidgets: [],
    error: undefined,
    show({ id, view, files }, done) {
      check(this);
      const images = files.map(({ base64 }) => decode(base64));
      const wrong = images.findIndex(
        (bytes) => this.error === 'invalid-image' || !isImage(bytes),
      );
      if (wrong !== -1) {
        done({ error: 'invalid-image', file: wrong });
      } else if (this.error !== undefined && this.error !== 'invalid-image') {
        done({ error: this.error });
      } else {
        const { entries } = JSON.parse(view) as {
          readonly entries: readonly SavedView[];
        };
        const [now, ...later] = entries.map(({ at, ...entry }) => ({
          ...entry,
          at: new Date(at),
        }));
        const { at: _, ...shown } = now!;
        this.shown.set(id, { ...shown, later, images });
        done({});
      }
    },
    clear({ id }, done) {
      check(this);
      const isUnknown = this.error === 'unknown-widget' && id !== undefined;
      if (this.error === 'failed' || isUnknown) {
        done({ error: this.error });
        return;
      }
      if (id === undefined) this.shown.clear();
      else this.shown.delete(id);
      done({});
    },
    placed(done) {
      check(this);
      done(
        this.error === 'failed'
          ? { error: this.error }
          : { placed: this.placedWidgets },
      );
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

const fakeModule = (name: string): FakeWidgetsModule => {
  // Read through the environment rather than kept here: under `ng test`, the
  // setup file and the specs can load different copies of this module.
  const env = (globalThis as any).lynxTestingEnv as
    | TestingEnvironment
    | undefined;
  const module = env?.backgroundThread.globalThis.NativeModules?.[MODULE] as
    | FakeWidgetsModule
    | undefined;
  if (!module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return module;
};

/**
 * What the widget `id` shows: the last view `LynxWidgets.show()` gave it in
 * this test, or `undefined` for one that's empty, before the app fills it and
 * after `clear()`.
 *
 * @example
 * ```ts
 * fireEvent.tap(screen.getByText('Finish walk'));
 * await waitForUpdate();
 * expect(shownWidget('walk')).toMatchObject({
 *   route: '/walks/today',
 *   content: { children: [{ text: '6,204 steps' }, { value: 0.62 }] },
 * });
 * ```
 */
export const shownWidget = (id: string): ShownWidget | undefined =>
  fakeModule('shownWidget').shown.get(id);

/**
 * Taps the widget `id` while the app is open, away from any column or row with
 * a route of its own: the router goes to the `route` the widget was given.
 * Without one, or on an empty widget, a tap only brings the app to the front,
 * and nothing happens here.
 */
export const tapWidget = (id: string): void => {
  const route = fakeModule('tapWidget').shown.get(id)?.route;
  if (route !== undefined) sendShortcut('tapWidget', { route });
};

/**
 * Sets the widgets the person has on their Home Screen, which
 * `LynxWidgets.placed()` answers. Each test starts with none.
 */
export const setPlacedWidgets = (widgets: readonly PlacedWidget[]): void => {
  fakeModule('setPlacedWidgets').placedWidgets = [...widgets];
};

/**
 * Has the calls after it fail with `code`, as `LynxWidgets` does on a phone
 * that can't: `failed` when it's out of space, `unavailable` where there are no
 * widgets, `unknown-widget` for an `id` that isn't in angular.json, and
 * `invalid-image` for a view with an image. `undefined` has them work again.
 * A call that can't fail that way still works, such as `placed()` with
 * `invalid-image`.
 */
export const setWidgetError = (code: WidgetErrorCode | undefined): void => {
  fakeModule('setWidgetError').error = code;
};
