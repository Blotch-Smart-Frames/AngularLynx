import '@angular/compiler';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LynxBlob } from '../network/blob';
import { WidgetError, LynxWidgets } from './widgets';
import type { WidgetView } from './widget-view';

const TEXT: WidgetView = { content: { type: 'text', text: 'Hello' } };

type Done = (result?: object) => void;

let native: {
  show: ReturnType<typeof vi.fn>;
  clear: ReturnType<typeof vi.fn>;
  placed: ReturnType<typeof vi.fn>;
};

/**
 * A method of the module's that calls back with `result`.
 */
const answer = (result?: object) =>
  vi.fn((...args: unknown[]) => (args.at(-1) as Done)(result));

const image = (...bytes: number[]) =>
  new LynxBlob([new Uint8Array(bytes)]) as unknown as Blob;

const withImage = (source: Blob | string): WidgetView => ({
  content: { type: 'image', source, width: 20, height: 10 },
});

describe('LynxWidgets', () => {
  let widgets: LynxWidgets;

  beforeEach(() => {
    native = { show: answer({}), clear: answer({}), placed: answer({}) };
    vi.stubGlobal('NativeModules', { AngularLynxWidgets: native });
    widgets = new LynxWidgets();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('hands the phone the view and its images', async () => {
    await expect(
      widgets.show('walk', withImage(image(1, 2, 3)), {
        later: [{ ...TEXT, at: new Date(600_000) }],
      }),
    ).resolves.toBeUndefined();
    const [request] = native.show.mock.calls[0]!;
    expect(request).toEqual({
      id: 'walk',
      view: expect.any(String),
      files: [{ base64: btoa('\x01\x02\x03'), width: 20, height: 10 }],
    });
    expect(JSON.parse((request as { view: string }).view)).toMatchObject({
      entries: [
        { at: 0, content: { type: 'image', image: 0 } },
        { at: 600_000, content: { type: 'text' } },
      ],
    });
  });

  it('reads an image the app imports', async () => {
    await widgets.show(
      'walk',
      withImage(`data:image/png;base64,${btoa('\x01\x02\x03')}`),
    );
    expect(native.show.mock.calls[0]![0]).toMatchObject({
      files: [{ base64: btoa('\x01\x02\x03') }],
    });
  });

  it('rejects a mistake before it asks the phone anything', async () => {
    await expect(
      widgets.show('walk', { content: { type: 'text' } } as never),
    ).rejects.toThrow(new TypeError('content.text has to be text.'));
    expect(native.show).not.toHaveBeenCalled();
  });

  it('shows the view as it was at the call', async () => {
    const children = [TEXT.content];
    const shown = widgets.show('walk', {
      content: { type: 'column', children },
    });
    children.push(TEXT.content);
    await shown;
    const { view } = native.show.mock.calls[0]![0] as { view: string };
    expect(JSON.parse(view).entries[0].content.children).toHaveLength(1);
  });

  it('keeps the order of the calls, also after one that failed', async () => {
    let arrive!: (bytes: ArrayBuffer) => void;
    const slow = {
      arrayBuffer: () => new Promise<ArrayBuffer>((done) => (arrive = done)),
    } as Blob;
    const first = widgets.show('walk', withImage(slow));
    const broken = widgets.show('walk', withImage('/missing.png'));
    const last = widgets.clear('walk');
    await expect.poll(() => arrive as typeof arrive | undefined).toBeDefined();
    expect(native.clear).not.toHaveBeenCalled();
    arrive(new ArrayBuffer(1));
    await first;
    await expect(broken).rejects.toThrow(WidgetError);
    await last;
    expect(native.show).toHaveBeenCalledOnce();
    expect(native.show.mock.invocationCallOrder[0]).toBeLessThan(
      native.clear.mock.invocationCallOrder[0]!,
    );
  });

  describe('names an image', () => {
    it("the app doesn't have", async () => {
      await expect(
        widgets.show('walk', withImage('/missing.png')),
      ).rejects.toMatchObject({
        name: 'WidgetError',
        code: 'invalid-image',
        message: "content.source couldn't be read.",
      });
    });

    it('too large to hand over', async () => {
      const large = {
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(10_500_000)),
      } as Blob;
      await expect(widgets.show('walk', withImage(large))).rejects.toThrow(
        new RangeError(
          'content.source is 10.0 MB. An image in a widget is 10 MB at most.',
        ),
      );
    });

    it("the phone can't read", async () => {
      native.show = answer({ error: 'invalid-image', file: 0 });
      vi.stubGlobal('NativeModules', { AngularLynxWidgets: native });
      await expect(
        widgets.show('walk', withImage(image(1))),
      ).rejects.toMatchObject({
        code: 'invalid-image',
        message:
          "content.source isn't an image the phone can read. Use a PNG, JPEG or WebP.",
      });
    });
  });

  it.each([
    [
      { error: 'unknown-widget' },
      'unknown-widget',
      'angular.json\'s widgets has none with the id "run". If you\'ve just added it, build the app again.',
    ],
    [
      { error: 'invalid-image' },
      'invalid-image',
      "An image isn't an image the phone can read. Use a PNG, JPEG or WebP.",
    ],
    [{ error: 'failed', message: 'No space left' }, 'failed', 'No space left'],
    [{ error: 'something new' }, 'failed', "The phone couldn't do it."],
  ])(
    'rejects with what the phone answers: %j',
    async (result, code, message) => {
      native.show = answer(result);
      vi.stubGlobal('NativeModules', { AngularLynxWidgets: native });
      await expect(widgets.show('run', TEXT)).rejects.toMatchObject({
        code,
        message,
      });
    },
  );

  it('clears one widget, or all of them', async () => {
    await widgets.clear('walk');
    await widgets.clear();
    expect(native.clear.mock.calls.map(([request]) => request)).toEqual([
      { id: 'walk' },
      {},
    ]);
  });

  it('says which widgets are placed, and leaves out what it does not know', async () => {
    native.placed = answer({
      placed: [
        { id: 'walk', size: 'small' },
        { id: 'walk', size: 'extra-large' },
        { size: 'small' },
        null,
        { id: 'weather', size: 'large', more: true },
      ],
    });
    vi.stubGlobal('NativeModules', { AngularLynxWidgets: native });
    await expect(widgets.placed()).resolves.toEqual([
      { id: 'walk', size: 'small' },
      { id: 'weather', size: 'large' },
    ]);
  });

  it.each([[undefined], [{}]])(
    'says none are placed when the phone answers %j',
    async (result) => {
      native.placed = answer(result);
      vi.stubGlobal('NativeModules', { AngularLynxWidgets: native });
      await expect(widgets.placed()).resolves.toEqual([]);
    },
  );

  it('rejects with unavailable on a host without the module', async () => {
    vi.stubGlobal('NativeModules', {});
    for (const call of [
      widgets.show('walk', TEXT),
      widgets.clear(),
      widgets.placed(),
    ]) {
      await expect(call).rejects.toMatchObject({ code: 'unavailable' });
    }
  });

  it('rejects with unavailable in the web preview, without looking for the module', async () => {
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    await expect(widgets.placed()).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringContaining('"widgets" in angular.json'),
    });
    expect(native.placed).not.toHaveBeenCalled();
  });
});
