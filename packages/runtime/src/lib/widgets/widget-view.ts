import { hexColor } from '../hex-color';

/**
 * How large a widget is, by the sizes angular.json's `widgets` lists: `small`
 * is a square, `medium` as tall and twice as wide, and `large` as wide as
 * that and twice as tall. Android's are taller than wide, as its Home Screen's
 * cells are.
 */
export type WidgetSize = 'small' | 'medium' | 'large';

/**
 * A hex color, such as `#1e3a8a`, or `rgb()` or `rgba()` with commas. One for
 * light mode and one for dark mode follow the phone, also while the app isn't
 * running.
 */
export type WidgetColor =
  | string
  | { readonly light: string; readonly dark: string };

/** What columns, rows and text have. */
type WidgetSpace = {
  /**
   * Takes the space its column or row has left, shared equally with the
   * others that do. It does nothing in a column that's only as tall as what's
   * in it, or a row only as wide, which have none left.
   */
  readonly fill?: boolean;
};

/** What columns and rows have. */
type WidgetBox = WidgetSpace & {
  readonly children: readonly WidgetBlock[];
  /** The space between the children, in points or dp. 0 by default. */
  readonly spacing?: number;
  /** The space around the children, in points or dp. 0 by default. */
  readonly padding?: number;
  /**
   * Where the children are across the column or row. Without it, each column,
   * row and text in a column is as wide as the column, and each column and
   * row in a row is as tall as the row, while a row centers the rest.
   */
  readonly align?: 'start' | 'center' | 'end';
  /**
   * Where the children are along the column or row, or `between` for the first
   * at one end, the last at the other and equal space between them. `start`
   * by default.
   */
  readonly justify?: 'start' | 'center' | 'end' | 'between';
  /**
   * The route a tap on it opens, in place of the widget's own. A small widget
   * has only one place to tap, so there a tap anywhere opens the widget's own.
   */
  readonly route?: string;
};

/** Its children one under the other. */
export type WidgetColumn = WidgetBox & { readonly type: 'column' };

/** Its children side by side, in the phone's reading direction. */
export type WidgetRow = WidgetBox & { readonly type: 'row' };

/** Text, which grows with the phone's text size. */
export type WidgetText = WidgetSpace & {
  readonly type: 'text';
  /** Up to 500 characters. */
  readonly text: string;
  /** In points or sp. 14 by default. */
  readonly fontSize?: number;
  /** `normal` by default. */
  readonly fontWeight?: 'normal' | 'medium' | 'bold';
  /** Black in light mode and white in dark mode by default. */
  readonly color?: WidgetColor;
  /** `start` by default. */
  readonly align?: 'start' | 'center' | 'end';
  /** Cuts longer text off with an ellipsis. No limit by default. */
  readonly maxLines?: number;
};

/** An image, scaled to cover the size it's given and cropped to it. */
export type WidgetImage = {
  readonly type: 'image';
  /**
   * The image's `Blob`, or a file of the app's own, as importing it gives. A
   * PNG, JPEG or WebP. For one on the web, download it and give its `Blob`.
   */
  readonly source: Blob | string;
  /** Draws the image's shape in this color, as an icon. */
  readonly tint?: WidgetColor;
  /** What a screen reader says for it. It skips an image without one. */
  readonly label?: string;
} & (
  | {
      /** In points or dp. */
      readonly width: number;
      /** In points or dp. */
      readonly height: number;
      readonly fill?: false;
    }
  | {
      /** Takes the space its column or row has left, and all of it across. */
      readonly fill: true;
      readonly width?: undefined;
      readonly height?: undefined;
    }
);

/** A bar that shows how much is done. */
export type WidgetProgress = {
  readonly type: 'progress';
  /**
   * Whether the bar takes the space its row has left, as it does by default.
   * Where it doesn't, and in a column or row that's only as wide as what's in
   * it, it's 100 points or dp wide.
   */
  readonly fill?: boolean;
  /** From 0 to 1. */
  readonly value: number;
  /** The phone's own color by default. */
  readonly color?: WidgetColor;
  /** What a screen reader says before the percentage, such as "Steps". */
  readonly label?: string;
};

/** What a widget is made of. */
export type WidgetBlock =
  | WidgetColumn
  | WidgetRow
  | WidgetText
  | WidgetImage
  | WidgetProgress;

/** What a widget shows, as {@link LynxWidgets.show} takes it. */
export type WidgetView = {
  /** What it shows in every size that `sizes` doesn't have. */
  readonly content: WidgetBlock;
  /** What it shows in one size, in place of `content`. */
  readonly sizes?: Readonly<Partial<Record<WidgetSize, WidgetBlock>>>;
  /** White in light mode and dark gray in dark mode by default. */
  readonly background?: WidgetColor;
  /** The space around the content, in points or dp. 16 by default. */
  readonly padding?: number;
  /**
   * The route a tap on the widget opens, such as `/walks/today`. Without one,
   * a tap opens the app where it was.
   */
  readonly route?: string;
};

/** A {@link WidgetView} for later: what the widget shows from `at`. */
export type LaterWidgetView = WidgetView & { readonly at: Date };

/** An image the shells scale and save beside the view. */
export type ImageRequest = {
  readonly source: Blob | string;
  /** Where it's in the view, for errors. */
  readonly place: string;
  /** The largest box it's drawn in, in points or dp. */
  readonly width: number;
  readonly height: number;
};

/** What the shells save and draw. */
export type SavedWidget = {
  /** The versions, from the one shown now. */
  readonly entries: readonly Fields[];
  readonly images: readonly ImageRequest[];
};

type Fields = Readonly<Record<string, unknown>>;

/** The sizes, from the smallest. */
export const WIDGET_SIZES: readonly WidgetSize[] = ['small', 'medium', 'large'];

/**
 * About how large each size is on the largest phones, in points or dp: how
 * sharp an image that fills it needs to be.
 */
const DIMENSIONS: Readonly<Record<WidgetSize, readonly [number, number]>> = {
  small: [170, 220],
  medium: [380, 220],
  large: [380, 460],
};

/** The most of each thing a widget takes. The shells' readers know them too. */
const MOST = {
  blocks: 50,
  depth: 4,
  images: 8,
  characters: 500,
  later: 24,
} as const;

/**
 * The least time between two versions. iOS draws them no closer, and
 * Android's inexact alarms can't keep to less.
 */
const MINUTES_APART = 5;

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The fields of the object at `place`, which may have no others. A field
 * this version doesn't know would otherwise be left out without a word.
 */
const fieldsOf = (
  value: unknown,
  place: string,
  names: readonly string[],
): Fields => {
  if (!isObject(value)) {
    throw new TypeError(`${place} has to be an object.`);
  }
  for (const name of Object.keys(value)) {
    if (value[name] !== undefined && !names.includes(name)) {
      throw new TypeError(
        `${place}.${name} is not something it can have. It has ${names.join(', ')}.`,
      );
    }
  }
  return value;
};

const numberAt = (
  value: unknown,
  place: string,
  least: number,
  most: number,
): number => {
  if (typeof value !== 'number') {
    throw new TypeError(`${place} has to be a number.`);
  }
  if (!(value >= least && value <= most)) {
    throw new RangeError(
      `${place} has to be from ${least} to ${most}, not ${value}.`,
    );
  }
  return value;
};

const textAt = (value: unknown, place: string): string => {
  if (typeof value !== 'string') {
    throw new TypeError(`${place} has to be text.`);
  }
  if (value.length > MOST.characters) {
    throw new RangeError(
      `${place} has ${value.length} characters. A text in a widget has ${MOST.characters} at most.`,
    );
  }
  return value;
};

const oneOf = <T extends string>(
  value: unknown,
  place: string,
  values: readonly T[],
): T => {
  if (!values.includes(value as T)) {
    throw new TypeError(
      `${place} has to be ${values.map((each) => `'${each}'`).join(' or ')}, not ${JSON.stringify(value)}.`,
    );
  }
  return value as T;
};

const flagAt = (value: unknown, place: string): boolean => {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new TypeError(`${place} has to be true or false.`);
  }
  return value === true;
};

const colorAt = (value: unknown, place: string) => {
  const hex = (color: unknown, at: string): string => {
    const read = typeof color === 'string' ? hexColor(color) : undefined;
    if (read === undefined) {
      throw new TypeError(
        `${at} ${JSON.stringify(color)} is not a color. Give a hex color, such as '#1e3a8a', rgb() or rgba() with commas, or { light, dark }.`,
      );
    }
    return read;
  };
  if (!isObject(value)) {
    const color = hex(value, place);
    return { light: color, dark: color };
  }
  const { light, dark } = fieldsOf(value, place, ['light', 'dark']);
  return {
    light: hex(light, `${place}.light`),
    dark: hex(dark, `${place}.dark`),
  };
};

/**
 * A route is a path in the app. One that starts with two slashes is another
 * site's address, and what follows a control character is easy to miss.
 */
const routeAt = (value: unknown, place: string): string => {
  const route = textAt(value, place);
  if (!/^\/(?![/\\])[^\p{Cc}]*$/u.test(route)) {
    throw new TypeError(
      `${place} ${JSON.stringify(route)} is not a route. Give a path in the app that starts with one slash, such as '/walks/today'.`,
    );
  }
  return route;
};

/** The space a block is in: whether it's as large as its parent allows. */
type Space = {
  readonly parent: 'widget' | 'column' | 'row';
  readonly fillWidth: boolean;
  readonly fillHeight: boolean;
  /** Whether the parent leaves where its children are across to them. */
  readonly stretches: boolean;
};

/** What's counted in one size's blocks. */
type Count = {
  blocks: number;
  /** The images' boxes, no larger than the widget. */
  readonly images: {
    readonly index: number;
    readonly width: number;
    readonly height: number;
  }[];
};

/**
 * Reads the views into what the shells draw, and throws at a mistake, naming
 * its place.
 *
 * Whether each block is as large as its content or as its parent is worked
 * out here, once, and not by each platform's layout: SwiftUI's stacks and
 * Android's LinearLayout disagree about a block that wants all of the space
 * of a parent that has only as much as its children need.
 */
class ViewReader {
  /** The images, each file once however often it's drawn. */
  readonly images: ImageRequest[] = [];
  readonly #indexes = new Map<unknown, number>();

  view(value: unknown, place: string, more: readonly string[] = []): Fields {
    const view = fieldsOf(value, place || 'The view', [
      'content',
      'sizes',
      'background',
      'padding',
      'route',
      ...more,
    ]);
    const at = (name: string) => (place ? `${place}.${name}` : name);
    const sizes =
      view['sizes'] === undefined
        ? {}
        : fieldsOf(view['sizes'], at('sizes'), WIDGET_SIZES);
    const own = WIDGET_SIZES.filter((size) => sizes[size] !== undefined);
    // The largest size that shows the shared content, for the images that
    // fill it.
    const shared = WIDGET_SIZES.filter((size) => !own.includes(size)).at(-1);
    return {
      content: this.#root(view['content'], at('content'), shared ?? 'small'),
      sizes: Object.fromEntries(
        own.map((size) => [
          size,
          this.#root(sizes[size], at(`sizes.${size}`), size),
        ]),
      ),
      padding: numberAt(view['padding'] ?? 16, at('padding'), 0, 100),
      ...(view['background'] !== undefined && {
        background: colorAt(view['background'], at('background')),
      }),
      ...(view['route'] !== undefined && {
        route: routeAt(view['route'], at('route')),
      }),
    };
  }

  /**
   * The block that's all of a widget.
   */
  #root(value: unknown, place: string, size: WidgetSize): Fields {
    const count: Count = { blocks: 0, images: [] };
    const block = this.#block(value, place, {
      size,
      depth: 1,
      count,
      inRoute: false,
      space: {
        parent: 'widget',
        fillWidth: true,
        fillHeight: true,
        stretches: true,
      },
    });
    this.#measure(count.images, size);
    return block;
  }

  /**
   * Makes each image large enough for its box here. Nothing in a widget
   * overlaps, so the boxes can't cover more than the widget: images that ask
   * for more, such as several that each fill it, are scaled down until they
   * don't. That bounds the memory they take in the widget's own process, which
   * the phone ends for taking too much.
   */
  #measure(boxes: Count['images'], size: WidgetSize): void {
    const [width, height] = DIMENSIONS[size];
    const area = boxes.reduce((sum, box) => sum + box.width * box.height, 0);
    const scale = Math.min(1, Math.sqrt((width * height) / area));
    for (const box of boxes) {
      const image = this.images[box.index]!;
      this.images[box.index] = {
        ...image,
        width: Math.max(image.width, Math.ceil(box.width * scale)),
        height: Math.max(image.height, Math.ceil(box.height * scale)),
      };
    }
  }

  #block(value: unknown, place: string, context: Context): Fields {
    const { count } = context;
    if (context.depth > MOST.depth) {
      throw new RangeError(
        `${place} is inside too many others. A widget's blocks go ${MOST.depth} deep at most.`,
      );
    }
    if (++count.blocks > MOST.blocks) {
      throw new RangeError(
        `${place} is one block too many. A widget has ${MOST.blocks} in each size at most.`,
      );
    }
    if (!isObject(value)) {
      throw new TypeError(`${place} has to be a block, such as a column.`);
    }
    const type = oneOf(value['type'], `${place}.type`, [
      'column',
      'row',
      'text',
      'image',
      'progress',
    ]);
    switch (type) {
      case 'column':
      case 'row':
        return this.#box(type, value, place, context);
      case 'text':
        return this.#text(value, place, context);
      case 'image':
        return this.#image(value, place, context);
      case 'progress':
        return this.#progress(value, place, context);
    }
  }

  #box(
    type: 'column' | 'row',
    value: Fields,
    place: string,
    context: Context,
  ): Fields {
    const box = fieldsOf(value, place, [
      'type',
      'children',
      'spacing',
      'padding',
      'align',
      'justify',
      'route',
      'fill',
    ]);
    const { children, align, route } = box;
    if (!Array.isArray(children)) {
      throw new TypeError(`${place}.children has to be a list of blocks.`);
    }
    const fills = fillsOf(context.space, {
      along: flagAt(box['fill'], `${place}.fill`),
      across: context.space.stretches,
    });
    if (route !== undefined && context.inRoute) {
      throw new TypeError(
        `${place}.route is inside another block with a route. A tap can only open one.`,
      );
    }
    const blocks = (children as unknown[]).map((child, index) =>
      this.#block(child, `${place}.children[${index}]`, {
        ...context,
        depth: context.depth + 1,
        inRoute: context.inRoute || route !== undefined,
        space: { parent: type, ...fills, stretches: align === undefined },
      }),
    );
    const along = type === 'column' ? 'fillHeight' : 'fillWidth';
    const justify =
      box['justify'] === undefined
        ? 'start'
        : oneOf(box['justify'], `${place}.justify`, [
            'start',
            'center',
            'end',
            'between',
          ]);
    return {
      type,
      ...fills,
      spacing: numberAt(box['spacing'] ?? 0, `${place}.spacing`, 0, 100),
      padding: numberAt(box['padding'] ?? 0, `${place}.padding`, 0, 100),
      align:
        align === undefined
          ? type === 'column'
            ? 'start'
            : 'center'
          : oneOf(align, `${place}.align`, ['start', 'center', 'end']),
      // With no space left over there's nothing to justify.
      justify:
        fills[along] && !blocks.some((block) => block[along] === true)
          ? justify
          : 'start',
      ...(route !== undefined && { route: routeAt(route, `${place}.route`) }),
      children: blocks,
    };
  }

  #text(value: Fields, place: string, { space }: Context): Fields {
    const text = fieldsOf(value, place, [
      'type',
      'text',
      'fontSize',
      'fontWeight',
      'color',
      'align',
      'maxLines',
      'fill',
    ]);
    const { maxLines } = text;
    if (maxLines !== undefined && !Number.isInteger(maxLines)) {
      throw new TypeError(`${place}.maxLines has to be a whole number.`);
    }
    return {
      type: 'text',
      ...fillsOf(space, {
        along: flagAt(text['fill'], `${place}.fill`),
        across: space.parent !== 'row' && space.stretches,
      }),
      text: textAt(text['text'], `${place}.text`),
      fontSize: numberAt(text['fontSize'] ?? 14, `${place}.fontSize`, 1, 200),
      fontWeight: oneOf(text['fontWeight'] ?? 'normal', `${place}.fontWeight`, [
        'normal',
        'medium',
        'bold',
      ]),
      align: oneOf(text['align'] ?? 'start', `${place}.align`, [
        'start',
        'center',
        'end',
      ]),
      ...(maxLines !== undefined && {
        maxLines: numberAt(maxLines, `${place}.maxLines`, 1, 100),
      }),
      ...(text['color'] !== undefined && {
        color: colorAt(text['color'], `${place}.color`),
      }),
    };
  }

  #image(value: Fields, place: string, context: Context): Fields {
    const image = fieldsOf(value, place, [
      'type',
      'source',
      'width',
      'height',
      'fill',
      'tint',
      'label',
    ]);
    const { images } = context.count;
    if (images.length === MOST.images) {
      throw new RangeError(
        `${place} is one image too many. A widget has ${MOST.images} in each size at most.`,
      );
    }
    const { source, width, height } = image;
    if (!isBlob(source) && !isOwnFile(source)) {
      throw new TypeError(
        `${place}.source has to be a Blob, or a file the app imports. For an image on the web, download it and give its Blob.`,
      );
    }
    const fill = flagAt(image['fill'], `${place}.fill`);
    if (fill === (width !== undefined || height !== undefined)) {
      throw new TypeError(
        `${place} needs a width and a height, or fill: true, and not both.`,
      );
    }
    // One with a size of its own has it as the whole widget too.
    const fills = fill
      ? fillsOf(context.space, { along: true, across: true })
      : { fillWidth: false, fillHeight: false };
    if (fill && !(fills.fillWidth && fills.fillHeight)) {
      throw new TypeError(
        `${place} can't fill a ${context.space.parent} that's only as large as what's in it. Give the image a width and a height, or the ${context.space.parent} fill: true.`,
      );
    }
    const size = fill
      ? undefined
      : {
          width: numberAt(width, `${place}.width`, 1, 500),
          height: numberAt(height, `${place}.height`, 1, 500),
        };
    const index = this.#index(source, `${place}.source`);
    const [most, tallest] = DIMENSIONS[context.size];
    images.push({
      index,
      width: Math.min(size?.width ?? most, most),
      height: Math.min(size?.height ?? tallest, tallest),
    });
    return {
      type: 'image',
      ...fills,
      image: index,
      ...size,
      ...(image['tint'] !== undefined && {
        tint: colorAt(image['tint'], `${place}.tint`),
      }),
      ...(image['label'] !== undefined && {
        label: textAt(image['label'], `${place}.label`),
      }),
    };
  }

  #progress(value: Fields, place: string, { space }: Context): Fields {
    const progress = fieldsOf(value, place, [
      'type',
      'value',
      'color',
      'label',
      'fill',
    ]);
    const fill = flagAt(progress['fill'], `${place}.fill`);
    return {
      type: 'progress',
      ...fillsOf(space, {
        along: space.parent === 'row' ? progress['fill'] !== false : fill,
        across: space.parent !== 'row',
      }),
      value: numberAt(progress['value'], `${place}.value`, 0, 1),
      ...(progress['color'] !== undefined && {
        color: colorAt(progress['color'], `${place}.color`),
      }),
      ...(progress['label'] !== undefined && {
        label: textAt(progress['label'], `${place}.label`),
      }),
    };
  }

  /**
   * The file's index in {@link images}, the same wherever it's drawn.
   */
  #index(source: Blob | string, place: string): number {
    let index = this.#indexes.get(source);
    if (index === undefined) {
      index = this.images.push({ source, place, width: 0, height: 0 }) - 1;
      this.#indexes.set(source, index);
    }
    return index;
  }
}

/** What a block's place in the view says of it. */
type Context = {
  readonly size: WidgetSize;
  readonly depth: number;
  readonly count: Count;
  readonly inRoute: boolean;
  readonly space: Space;
};

/**
 * Whether a block fills its parent each way: along it for one with `fill`,
 * and across it. A parent that's only as large as its children has nothing to
 * fill.
 */
const fillsOf = (
  { parent, fillWidth, fillHeight }: Space,
  { along, across }: { readonly along: boolean; readonly across: boolean },
): { readonly fillWidth: boolean; readonly fillHeight: boolean } => {
  if (parent === 'widget') return { fillWidth, fillHeight };
  return parent === 'column'
    ? { fillWidth: fillWidth && across, fillHeight: fillHeight && along }
    : { fillWidth: fillWidth && along, fillHeight: fillHeight && across };
};

/**
 * Whether it's a Blob: Lynx has none of its own, so the app's may be the
 * runtime's or a library's.
 */
const isBlob = (value: unknown): value is Blob =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Blob).arrayBuffer === 'function';

/** Where the app's own files are: the bundler puts its address here. */
declare const __webpack_public_path__: string;

/**
 * Whether it's the address importing a file gives: in the app, on the dev
 * server or where the app's build puts its files, or the file itself as a
 * `data:` URL, as the build makes of a small one.
 */
const isOwnFile = (source: unknown): source is string => {
  if (typeof source !== 'string' || source === '') return false;
  if (!/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(source)) return true;
  return (
    /^data:/i.test(source) ||
    (typeof __webpack_public_path__ === 'string' &&
      /^https?:/i.test(__webpack_public_path__) &&
      source.startsWith(__webpack_public_path__))
  );
};

/**
 * Reads what the app gives {@link LynxWidgets.show}: the view it shows now,
 * and the ones for later in the order they're due.
 */
export const readViews = (view: unknown, later: unknown): SavedWidget => {
  const reader = new ViewReader();
  const now = { at: 0, ...reader.view(view, '') };
  if (!Array.isArray(later)) {
    throw new TypeError('later has to be a list of views.');
  }
  if (later.length > MOST.later) {
    throw new RangeError(
      `later has ${later.length} views. A widget takes ${MOST.later} at most.`,
    );
  }
  const entries = (later as unknown[])
    .map((each, index) => {
      const place = `later[${index}]`;
      const entry = reader.view(each, place, ['at']);
      const { at } = each as { readonly at?: unknown };
      if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
        throw new TypeError(`${place}.at has to be a valid Date.`);
      }
      return { place, entry: { at: at.getTime(), ...entry } };
    })
    .sort((a, b) => a.entry.at - b.entry.at);
  entries.forEach(({ place, entry }, index) => {
    const before = entries[index - 1];
    if (before && entry.at - before.entry.at < MINUTES_APART * 60_000) {
      throw new RangeError(
        `${place}.at is less than ${MINUTES_APART} minutes after ${before.place}.at. The phone doesn't redraw a widget more often.`,
      );
    }
  });
  return {
    entries: [now, ...entries.map(({ entry }) => entry)],
    images: reader.images,
  };
};
