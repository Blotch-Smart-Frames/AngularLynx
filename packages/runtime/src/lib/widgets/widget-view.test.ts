import { describe, expect, it, vi } from 'vitest';
import { LynxBlob } from '../network/blob';
import {
  type LaterWidgetView,
  readViews,
  type WidgetBlock,
  type WidgetView,
} from './widget-view';

const png = () => new LynxBlob([new Uint8Array(4)]) as unknown as Blob;
const text = (more: object = {}): WidgetBlock => ({
  type: 'text',
  text: 'Hello',
  ...more,
});

type Read = Record<string, unknown> & { readonly children: readonly Read[] };

/**
 * What the shells get for `content`.
 */
const read = (content: unknown): Read =>
  readViews({ content } as WidgetView, []).entries[0]!['content'] as Read;

const readView = (view: unknown) => readViews(view, []);

/**
 * Whether a block fills its parent across and down.
 */
const fills = ({ fillWidth, fillHeight }: Read) => [fillWidth, fillHeight];

describe('readViews', () => {
  it('gives each block what the app left out', () => {
    const source = png();
    expect(
      readViews(
        {
          content: {
            type: 'column',
            children: [
              text(),
              { type: 'image', source, width: 24, height: 20 },
              { type: 'progress', value: 0.5 },
              { type: 'row', children: [] },
            ],
          },
        },
        [],
      ),
    ).toEqual({
      images: [{ source, place: expect.any(String), width: 24, height: 20 }],
      entries: [
        {
          at: 0,
          padding: 16,
          sizes: {},
          content: {
            type: 'column',
            fillWidth: true,
            fillHeight: true,
            spacing: 0,
            padding: 0,
            align: 'start',
            justify: 'start',
            children: [
              {
                type: 'text',
                fillWidth: true,
                fillHeight: false,
                text: 'Hello',
                fontSize: 14,
                fontWeight: 'normal',
                align: 'start',
              },
              {
                type: 'image',
                fillWidth: false,
                fillHeight: false,
                image: 0,
                width: 24,
                height: 20,
              },
              {
                type: 'progress',
                fillWidth: true,
                fillHeight: false,
                value: 0.5,
              },
              {
                type: 'row',
                fillWidth: true,
                fillHeight: false,
                spacing: 0,
                padding: 0,
                align: 'center',
                justify: 'start',
                children: [],
              },
            ],
          },
        },
      ],
    });
  });

  it('keeps what the app gave', () => {
    const { entries } = readView({
      background: { light: '#fff', dark: 'rgba(0, 0, 0, 0.5)' },
      padding: 0,
      route: '/walks/today?tab=map#end',
      content: {
        type: 'row',
        spacing: 8,
        padding: 4,
        align: 'end',
        justify: 'between',
        children: [
          text({
            fontSize: 22,
            fontWeight: 'bold',
            color: '#16a34a',
            align: 'end',
            maxLines: 2,
          }),
          {
            type: 'image',
            source: '/static/a.png',
            width: 10,
            height: 10,
            tint: '#000',
            label: 'A map',
          },
          {
            type: 'progress',
            value: 1,
            fill: false,
            color: '#fff',
            label: 'Steps',
          },
          { type: 'column', route: '/walks', children: [] },
        ],
      },
      sizes: { small: text({ text: 'Small' }) },
    });
    const green = { light: '#16A34AFF', dark: '#16A34AFF' };
    expect(entries[0]).toMatchObject({
      background: { light: '#FFFFFFFF', dark: '#00000080' },
      padding: 0,
      route: '/walks/today?tab=map#end',
      sizes: { small: { type: 'text', text: 'Small' } },
      content: {
        spacing: 8,
        padding: 4,
        align: 'end',
        justify: 'between',
        children: [
          {
            fontSize: 22,
            fontWeight: 'bold',
            color: green,
            align: 'end',
            maxLines: 2,
          },
          { tint: { light: '#000000FF' }, label: 'A map' },
          { color: { dark: '#FFFFFFFF' }, label: 'Steps' },
          { route: '/walks' },
        ],
      },
    });
  });

  describe('works out which blocks fill their parent', () => {
    it('in a column: what stretches across it, and what has fill down it', () => {
      const { children } = read({
        type: 'column',
        children: [
          text({ fill: true }),
          { type: 'row', children: [text(), text({ fill: true })] },
          { type: 'image', source: '/a.png', fill: true },
          { type: 'progress', value: 0, fill: true },
        ],
      });
      expect(children.map(fills)).toEqual([
        [true, true],
        [true, false],
        [true, true],
        [true, true],
      ]);
      expect(children[1]!.children.map(fills)).toEqual([
        [false, false],
        [true, false],
      ]);
    });

    it('in a row: columns down it, and what has fill across it', () => {
      const { children } = read({
        type: 'row',
        children: [
          text(),
          { type: 'column', children: [text()] },
          { type: 'column', fill: true, children: [text()] },
          { type: 'progress', value: 0 },
          { type: 'progress', value: 0, fill: false },
        ],
      });
      expect(children.map(fills)).toEqual([
        [false, false],
        [false, true],
        [true, true],
        [true, false],
        [false, false],
      ]);
      // A column as wide as its text has no width for the text to take.
      expect(children[1]!.children.map(fills)).toEqual([[false, false]]);
      expect(children[2]!.children.map(fills)).toEqual([[true, false]]);
    });

    it('nothing across one with align, and nothing where the parent has no space left', () => {
      const { children } = read({
        type: 'column',
        align: 'center',
        children: [
          text(),
          {
            type: 'row',
            children: [text({ fill: true }), { type: 'progress', value: 0 }],
          },
          { type: 'progress', value: 0 },
        ],
      });
      expect(children.map(fills)).toEqual([
        [false, false],
        [false, false],
        [true, false],
      ]);
      expect(children[1]!.children.map(fills)).toEqual([
        [false, false],
        [false, false],
      ]);
    });

    it('the widget itself, by all but an image with a size', () => {
      expect(fills(read(text()))).toEqual([true, true]);
      expect(
        fills(read({ type: 'image', source: '/a.png', fill: true })),
      ).toEqual([true, true]);
      expect(
        fills(read({ type: 'image', source: '/a.png', width: 1, height: 1 })),
      ).toEqual([false, false]);
    });
  });

  it('justifies only where there is space left over', () => {
    const justify = (box: object) =>
      read({ justify: 'end', ...box })['justify'];
    expect(justify({ type: 'column', children: [text()] })).toBe('end');
    expect(justify({ type: 'column', children: [text({ fill: true })] })).toBe(
      'start',
    );
    expect(
      read({
        type: 'column',
        children: [{ type: 'column', justify: 'end', children: [] }],
      }).children[0]!['justify'],
    ).toBe('start');
  });

  describe('images', () => {
    const image = (source: unknown, more: object) => ({
      type: 'image',
      source,
      ...more,
    });
    const column = (...children: unknown[]) => ({ type: 'column', children });
    const sizesOf = (view: unknown) =>
      readView(view).images.map(({ width, height }) => [width, height]);

    it('save a file once, as large as the largest place it has', () => {
      const icon = png();
      const { images, entries } = readView({
        content: column(
          image(icon, { width: 20, height: 40 }),
          image('/static/map.png', { width: 30, height: 30 }),
          image(icon, { width: 50, height: 10 }),
        ),
      });
      expect(images).toEqual([
        {
          source: icon,
          place: 'content.children[0].source',
          width: 50,
          height: 40,
        },
        {
          source: '/static/map.png',
          place: 'content.children[1].source',
          width: 30,
          height: 30,
        },
      ]);
      expect(
        (entries[0]!['content'] as Read).children.map(({ image }) => image),
      ).toEqual([0, 1, 0]);
    });

    it('are as large as the size of widget they fill', () => {
      const fill = image('/a.png', { fill: true });
      expect(sizesOf({ content: fill })).toEqual([[380, 460]]);
      expect(sizesOf({ content: fill, sizes: { large: text() } })).toEqual([
        [380, 220],
      ]);
      expect(sizesOf({ content: text(), sizes: { small: fill } })).toEqual([
        [170, 220],
      ]);
      expect(
        sizesOf({
          content: fill,
          sizes: { small: text(), medium: text(), large: text() },
        }),
      ).toEqual([[170, 220]]);
    });

    it('together cover no more than the widget', () => {
      const four = [1, 2, 3, 4].map((n) => image(`/${n}.png`, { fill: true }));
      expect(sizesOf({ content: column(...four) })).toEqual(
        Array.from({ length: 4 }, () => [190, 230]),
      );
      // Larger than the widget, which cuts the rest off.
      expect(
        sizesOf({ content: image('/a.png', { width: 500, height: 500 }) }),
      ).toEqual([[380, 460]]);
    });

    it.each([
      ['a relative address', 'static/a.png'],
      ['the file itself', 'data:image/png;base64,AAAA'],
      ['the dev server', 'http://192.168.1.2:3000/static/a.png'],
    ])('take a file the app imports: %s', (_what, source) => {
      vi.stubGlobal('__webpack_public_path__', 'http://192.168.1.2:3000/');
      expect(read(image(source, { fill: true }))['image']).toBe(0);
      vi.unstubAllGlobals();
    });

    it.each([
      ['a web address', 'https://example.com/a.png', '/'],
      ['another server', 'https://example.com/a.png', 'http://192.168.1.2/'],
      ['an address without its scheme', '//example.com/a.png', undefined],
      ['a file of the phone', 'file:///etc/hosts', undefined],
      ['nothing', '', undefined],
      ['bytes without a Blob', new Uint8Array(1), undefined],
      ['null', null, undefined],
    ])('refuse %s', (_what, source, publicPath) => {
      vi.stubGlobal('__webpack_public_path__', publicPath);
      expect(() => read(image(source, { fill: true }))).toThrow(
        new TypeError(
          'content.source has to be a Blob, or a file the app imports. For an image on the web, download it and give its Blob.',
        ),
      );
      vi.unstubAllGlobals();
    });
  });

  describe('names the place of a mistake', () => {
    const inColumn = (child: unknown) => ({
      type: 'column',
      children: [text(), child],
    });
    const at = 'content.children[1]';

    it.each<[string, unknown, new (message: string) => Error, string]>([
      ['no block', undefined, TypeError, `${at} has to be a block`],
      ['a list', [], TypeError, `${at} has to be a block`],
      [
        'an unknown type',
        { type: 'button' },
        TypeError,
        `${at}.type has to be 'column' or 'row' or 'text' or 'image' or 'progress', not "button".`,
      ],
      [
        'an unknown field',
        text({ size: 4 }),
        TypeError,
        `${at}.size is not something it can have. It has type, text,`,
      ],
      ['text that is a number', text({ text: 4 }), TypeError, `${at}.text has`],
      [
        'text too long',
        text({ text: 'a'.repeat(501) }),
        RangeError,
        `${at}.text has 501 characters. A text in a widget has 500 at most.`,
      ],
      [
        'a font size of none',
        text({ fontSize: 0 }),
        RangeError,
        `${at}.fontSize has to be from 1 to 200, not 0.`,
      ],
      [
        'a font size that is text',
        text({ fontSize: '14px' }),
        TypeError,
        `${at}.fontSize has to be a number.`,
      ],
      [
        'half a line',
        text({ maxLines: 1.5 }),
        TypeError,
        `${at}.maxLines has to be a whole number.`,
      ],
      [
        'no lines',
        text({ maxLines: 0 }),
        RangeError,
        `${at}.maxLines has to be from 1 to 100, not 0.`,
      ],
      [
        'an unknown weight',
        text({ fontWeight: 'black' }),
        TypeError,
        `${at}.fontWeight has to be 'normal' or 'medium' or 'bold', not "black".`,
      ],
      [
        "a color's name",
        text({ color: 'red' }),
        TypeError,
        `${at}.color "red" is not a color.`,
      ],
      [
        'a color for light mode alone',
        text({ color: { light: '#fff' } }),
        TypeError,
        `${at}.color.dark undefined is not a color.`,
      ],
      [
        'fill that is text',
        text({ fill: 'yes' }),
        TypeError,
        `${at}.fill has to be true or false.`,
      ],
      [
        'a value over 1',
        { type: 'progress', value: 62 },
        RangeError,
        `${at}.value has to be from 0 to 1, not 62.`,
      ],
      [
        'a value that is no number',
        { type: 'progress', value: NaN },
        RangeError,
        `${at}.value has to be from 0 to 1, not NaN.`,
      ],
      [
        'no children',
        { type: 'row' },
        TypeError,
        `${at}.children has to be a list of blocks.`,
      ],
      [
        'a route to another site',
        { type: 'row', children: [], route: '//example.com' },
        TypeError,
        `${at}.route "//example.com" is not a route.`,
      ],
      [
        'an image without a size',
        { type: 'image', source: '/a.png' },
        TypeError,
        `${at} needs a width and a height, or fill: true, and not both.`,
      ],
      [
        'an image with both',
        { type: 'image', source: '/a.png', width: 4, fill: true },
        TypeError,
        `${at} needs a width and a height, or fill: true, and not both.`,
      ],
      [
        'an image with half a size',
        { type: 'image', source: '/a.png', width: 4 },
        TypeError,
        `${at}.height has to be a number.`,
      ],
      [
        'an image to fill a row only as large as it is',
        {
          type: 'row',
          children: [{ type: 'image', source: '/a.png', fill: true }],
        },
        TypeError,
        `${at}.children[0] can't fill a row that's only as large as what's in it.`,
      ],
    ])('%s', (_what, block, type, message) => {
      const mistake = () => read(inColumn(block));
      expect(mistake).toThrow(type);
      expect(mistake).toThrow(message);
    });

    it.each<[string, unknown, string]>([
      ['no view', undefined, 'The view has to be an object.'],
      ['no content', {}, 'content has to be a block, such as a column.'],
      [
        'an unknown field',
        { content: text(), color: '#fff' },
        'The view.color is not something it can have.',
      ],
      [
        'an unknown size',
        { content: text(), sizes: { huge: text() } },
        'sizes.huge is not something it can have. It has small, medium, large.',
      ],
      [
        'one in a size',
        { content: text(), sizes: { small: { type: 'text' } } },
        'sizes.small.text has to be text.',
      ],
      [
        'an address for a route',
        { content: text(), route: 'https://example.com' },
        'route "https://example.com" is not a route.',
      ],
      [
        'a backslash after the slash, which browsers read as two slashes',
        { content: text(), route: '/\\example.com' },
        'is not a route.',
      ],
      [
        'a line break in a route',
        { content: text(), route: '/a\nb' },
        'is not a route.',
      ],
      [
        'a route in a route',
        {
          content: {
            type: 'column',
            route: '/a',
            children: [
              {
                type: 'row',
                children: [{ type: 'row', route: '/b', children: [] }],
              },
            ],
          },
        },
        'content.children[0].children[0].route is inside another block with a route. A tap can only open one.',
      ],
    ])('%s in the view', (_what, view, message) => {
      expect(() => readView(view)).toThrow(message);
    });
  });

  describe('takes no more than', () => {
    const column = (...children: unknown[]) => ({ type: 'column', children });

    it('50 blocks in a size', () => {
      const many = (count: number) =>
        column(...Array.from({ length: count }, () => text()));
      expect(read(many(49)).children).toHaveLength(49);
      expect(() => read(many(50))).toThrow(
        new RangeError(
          'content.children[49] is one block too many. A widget has 50 in each size at most.',
        ),
      );
      // Each size has its own.
      expect(() =>
        readView({ content: many(49), sizes: { small: many(49) } }),
      ).not.toThrow();
    });

    it('four blocks deep', () => {
      expect(() => read(column(column(column(text()))))).not.toThrow();
      expect(() => read(column(column(column(column()))))).not.toThrow();
      expect(() => read(column(column(column(column(text())))))).toThrow(
        new RangeError(
          "content.children[0].children[0].children[0].children[0] is inside too many others. A widget's blocks go 4 deep at most.",
        ),
      );
    });

    it('eight images in a size, the same file or not', () => {
      const image = { type: 'image', source: '/a.png', width: 9, height: 9 };
      const many = (count: number) =>
        column(...Array.from({ length: count }, () => image));
      expect(() => read(many(8))).not.toThrow();
      expect(() => read(many(9))).toThrow(
        new RangeError(
          'content.children[8] is one image too many. A widget has 8 in each size at most.',
        ),
      );
    });

    it('24 versions for later', () => {
      const later = Array.from({ length: 25 }, (_, index) => ({
        content: text(),
        at: new Date(index * 300_000),
      })) as LaterWidgetView[];
      expect(() => readViews({ content: text() }, later)).toThrow(
        new RangeError('later has 25 views. A widget takes 24 at most.'),
      );
      expect(
        readViews({ content: text() }, later.slice(1)).entries,
      ).toHaveLength(25);
    });
  });

  describe('versions for later', () => {
    const at = (minutes: number, words = 'Later') => ({
      at: new Date(minutes * 60_000),
      content: text({ text: words }),
    });

    it('go in the order they are due', () => {
      const { entries } = readViews({ content: text() }, [
        at(20, 'Third'),
        at(10, 'Second'),
      ]);
      expect(
        entries.map((entry) => [
          entry['at'],
          (entry['content'] as Read)['text'],
        ]),
      ).toEqual([
        [0, 'Hello'],
        [600_000, 'Second'],
        [1_200_000, 'Third'],
      ]);
    });

    it.each<[string, unknown, string]>([
      ['anything but a list', at(5), 'later has to be a list of views.'],
      [
        'a time that is a number',
        [{ ...at(5), at: 5 }],
        'later[0].at has to be',
      ],
      [
        'a date that is not one',
        [{ ...at(5), at: new Date(NaN) }],
        'later[0].at has to be a valid Date.',
      ],
      [
        'two closer than five minutes',
        [at(9), at(20), at(5)],
        "later[0].at is less than 5 minutes after later[2].at. The phone doesn't redraw a widget more often.",
      ],
      [
        'a mistake, which it names',
        [{ ...at(5), content: { type: 'text' } }],
        'later[0].content.text has to be text.',
      ],
      [
        'a mistake in what is around the content',
        [{ ...at(5), padding: 101 }],
        'later[0].padding has to be from 0 to 100, not 101.',
      ],
    ])('refuse %s', (_what, later, message) => {
      expect(() => readViews({ content: text() }, later)).toThrow(message);
    });
  });
});
