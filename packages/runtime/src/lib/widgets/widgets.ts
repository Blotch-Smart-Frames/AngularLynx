import { Injectable } from '@angular/core';
import { callOnBackground } from '../background-call';
import { bytesToBase64 } from '../network/base64';
import { fetchBytes } from '../network/file-bytes';
import { pageWindow } from '../share/share';
import {
  type ImageRequest,
  type LaterWidgetView,
  readViews,
  type WidgetSize,
  type WidgetView,
  WIDGET_SIZES,
} from './widget-view';

/**
 * The native module of the apps `ng build --platform` makes with angular.json's
 * `widgets` (`WidgetsModule.swift` and `WidgetsModule.kt` in
 * `packages/native/templates`).
 */
const WIDGETS_MODULE = 'AngularLynxWidgets';

/** The largest image file, in bytes: it crosses to the shell as text. */
const MOST_IMAGE_BYTES = 10 * 1024 * 1024;

const UNAVAILABLE =
  'This app has no widgets. Build it with ng build --platform ios or android, and list them in "widgets" in angular.json.';

/**
 * Why a {@link LynxWidgets} call failed:
 * - `unavailable`: the host has no widgets. Only the apps
 *   `ng build --platform` makes with `widgets` in angular.json have them;
 *   Lynx Explorer and the web preview don't.
 * - `unknown-widget`: angular.json's `widgets` has none with this `id`. Build
 *   the app again after adding one.
 * - `invalid-image`: an image couldn't be read, or isn't an image the phone
 *   knows. The message says which one.
 * - `failed`: the phone couldn't save the widget, such as when it's out of
 *   space, or couldn't say which are placed.
 */
export type WidgetErrorCode =
  | 'unavailable'
  | 'unknown-widget'
  | 'invalid-image'
  | 'failed';

/** The error a {@link LynxWidgets} call rejects with. */
export class WidgetError extends Error {
  constructor(
    readonly code: WidgetErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WidgetError';
  }
}

/** A widget the person has on their Home Screen. */
export type PlacedWidget = {
  /** Its `id` in angular.json's `widgets`. */
  readonly id: string;
  /** The size it is now: on Android, the person can stretch it. */
  readonly size: WidgetSize;
};

/** What the module calls back with. */
type NativeResult = {
  readonly error?: unknown;
  readonly message?: unknown;
  /** For `invalid-image`, which of the files it was. */
  readonly file?: unknown;
  readonly placed?: unknown;
};

/**
 * Fills the app's Home Screen widgets, the ones angular.json's `widgets`
 * lists: WidgetKit widgets on iOS, and app widgets on Android.
 *
 * Neither phone runs the app's code in a widget, so a widget can't hold an
 * Angular component. The app describes what it shows, out of columns, rows,
 * text, images and progress bars, and the phone keeps that and draws it, also
 * while the app isn't running, until the app gives it something else. To
 * change it without the person opening the app, give the versions for later
 * now, or call {@link show} from `provideBackgroundRefresh()`.
 *
 * What a widget shows stays on the phone, and goes in no backup. While the
 * phone is locked, a widget without `showWhenLocked` in angular.json shows
 * the app's icon and its own name in place of it.
 *
 * Only the apps `ng build --platform` and `ng serve --platform` make with
 * `widgets` have them. Elsewhere, such as in Lynx Explorer and the web
 * preview, every call rejects with `unavailable`.
 *
 * @usageNotes
 * ```json
 * "widgets": [
 *   { "id": "walk", "name": "Today's walk", "sizes": ["small", "medium"] }
 * ]
 * ```
 *
 * ```typescript
 * await inject(LynxWidgets).show('walk', {
 *   route: '/walks/today',
 *   content: {
 *     type: 'column',
 *     spacing: 8,
 *     children: [
 *       { type: 'text', text: '6,204 steps', fontSize: 22, fontWeight: 'bold' },
 *       { type: 'progress', value: 0.62, color: '#16a34a', label: 'Steps' },
 *     ],
 *   },
 * });
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxWidgets {
  /**
   * The call before, whichever way it ended. They reach the phone in the
   * order the app made them: a widget with images to read would otherwise
   * be saved after, and over, a later one without.
   */
  #before: Promise<unknown> = Promise.resolve();

  /**
   * Makes the widget show `view`, wherever the person has it, and keeps it
   * for when they add it. It replaces what the widget had, with its versions
   * for later.
   *
   * The phone redraws the widget when it sees fit, which for an app on screen
   * is at once. From the background, iOS allows a widget some 40 to 70 times
   * a day.
   *
   * @param id - The widget's `id` in angular.json's `widgets`.
   * @param view - What it shows. Checked here, so a mistake names its place.
   * @param options - `later`: what it shows from a date on, up to 24 of them
   * and each five minutes or more after the one before. The phone changes to
   * them without running the app, on Android ten minutes late or more.
   *
   * Rejects with a `TypeError` or a `RangeError` for a mistake in the view,
   * and with a {@link WidgetError} otherwise.
   */
  async show(
    id: string,
    view: WidgetView,
    options: { readonly later?: readonly LaterWidgetView[] } = {},
  ): Promise<void> {
    // Before anything waits, so a list the app changes afterwards is shown as
    // it was at the call.
    const { entries, images } = readViews(view, options.later ?? []);
    const text = JSON.stringify({ entries });
    await this.#inOrder(async () => {
      const files = [];
      for (const image of images) files.push(await readImage(image));
      const result = await this.#call('show', [{ id, view: text, files }]);
      throwIfFailed(id, result, images);
    });
  }

  /**
   * Empties the widget `id`, or every widget without one, back to the app's
   * icon and the widget's name, such as when the person signs out. What they
   * showed is deleted from the phone.
   */
  async clear(id?: string): Promise<void> {
    await this.#inOrder(async () => {
      const args = id === undefined ? {} : { id };
      throwIfFailed(id, await this.#call('clear', [args]), []);
    });
  }

  /**
   * The app's widgets on the person's Home Screen now, one for each: a widget
   * added twice is there twice. Empty when they've added none. An app can
   * skip work for a widget that isn't placed.
   */
  async placed(): Promise<readonly PlacedWidget[]> {
    const result = await this.#call('placed', []);
    throwIfFailed(undefined, result, []);
    const placed = result?.placed;
    if (!Array.isArray(placed)) return [];
    return (placed as Partial<PlacedWidget>[])
      .filter(
        (widget): widget is PlacedWidget =>
          typeof widget?.id === 'string' &&
          WIDGET_SIZES.includes(widget.size as WidgetSize),
      )
      .map(({ id, size }) => ({ id, size }));
  }

  #inOrder<T>(call: () => Promise<T>): Promise<T> {
    const result = this.#before.then(call);
    this.#before = result.catch(() => undefined);
    return result;
  }

  async #call(
    method: string,
    args: unknown[],
  ): Promise<NativeResult | undefined> {
    if (pageWindow()) throw new WidgetError('unavailable', UNAVAILABLE);
    try {
      return (await callOnBackground(
        'callNativeModuleAsync',
        WIDGETS_MODULE,
        method,
        args,
      )) as NativeResult | undefined;
    } catch {
      // The host has no such module.
      throw new WidgetError('unavailable', UNAVAILABLE);
    }
  }
}

/**
 * An image's file, as the module takes it.
 */
const readImage = async ({ source, place, width, height }: ImageRequest) => {
  let bytes: Uint8Array;
  try {
    bytes =
      typeof source === 'string'
        ? await fetchBytes(source)
        : new Uint8Array(await source.arrayBuffer());
  } catch {
    throw new WidgetError('invalid-image', `${place} couldn't be read.`);
  }
  if (bytes.byteLength > MOST_IMAGE_BYTES) {
    throw new RangeError(
      `${place} is ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB. An image in a widget is ${MOST_IMAGE_BYTES / 1024 / 1024} MB at most.`,
    );
  }
  return { base64: bytesToBase64(bytes), width, height };
};

const throwIfFailed = (
  id: string | undefined,
  result: NativeResult | undefined,
  images: readonly ImageRequest[],
): void => {
  const error = result?.error;
  if (error === undefined) return;
  if (error === 'unknown-widget') {
    throw new WidgetError(
      'unknown-widget',
      `angular.json's widgets has none with the id "${id}". If you've just added it, build the app again.`,
    );
  }
  if (error === 'invalid-image') {
    const place = images[result?.file as number]?.place ?? 'An image';
    throw new WidgetError(
      'invalid-image',
      `${place} isn't an image the phone can read. Use a PNG, JPEG or WebP.`,
    );
  }
  const message = result?.message;
  throw new WidgetError(
    'failed',
    typeof message === 'string' ? message : "The phone couldn't do it.",
  );
};
