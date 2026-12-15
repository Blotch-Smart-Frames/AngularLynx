// An element laid out as `display: none` gets `visibility: hidden` on iOS,
// where Lynx still draws the text inside one at its container's top left
// (see DISPLAY_NONE_STYLE in lynx-element.ts). Its `display` is its inline
// one or the app's winning rule, from the build's style index.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElementRef } from '../types/lynx';
import { setInsideChangeDetection } from '../lynx-render-lifecycle';
import { LynxElement } from './lynx-element';
import { LynxListElement } from './lynx-list-element';
import { IMPORTANT_RANK, resetStyleIndex } from './text-flow';

type FakeEl = {
  id: number;
  parent: FakeEl | null;
  children: FakeEl[];
  classes: string[];
};

let nextId = 1;
/** The inline style calls native got, by element id. */
let styles: Map<number, string[]>;

const makeEl = (): FakeEl => ({
  id: nextId++,
  parent: null,
  children: [],
  classes: [],
});

const installNativeFakes = (): void => {
  nextId = 1;
  styles = new Map();
  const log = (n: FakeEl, call: string): void => {
    styles.set(n.id, [...(styles.get(n.id) ?? []), call]);
  };
  const detach = (child: FakeEl): void => {
    const parent = child.parent;
    if (!parent) return;
    parent.children.splice(parent.children.indexOf(child), 1);
    child.parent = null;
  };
  vi.stubGlobal('__PROFILE__', false);
  vi.stubGlobal('__GetElementUniqueID', (n: FakeEl) => n.id);
  vi.stubGlobal('__GetParent', (n: FakeEl) => n.parent);
  vi.stubGlobal('__FirstElement', (n: FakeEl) => n.children[0] ?? null);
  vi.stubGlobal('__NextElement', (n: FakeEl) => {
    const siblings = n.parent?.children ?? [];
    return siblings[siblings.indexOf(n) + 1] ?? null;
  });
  // A static block's elements (see static-blocks/static-block.ts).
  vi.stubGlobal('__CreateView', makeEl);
  vi.stubGlobal('__CreateText', makeEl);
  vi.stubGlobal('__CreateRawText', makeEl);
  vi.stubGlobal('__SetAttribute', vi.fn());
  vi.stubGlobal('__AppendElement', (parent: FakeEl, child: FakeEl) => {
    detach(child);
    parent.children.push(child);
    child.parent = parent;
  });
  vi.stubGlobal('__RemoveElement', (_: FakeEl, child: FakeEl) => detach(child));
  vi.stubGlobal('__AddClass', (n: FakeEl, name: string) => {
    if (!n.classes.includes(name)) n.classes.push(name);
  });
  vi.stubGlobal('__SetClasses', (n: FakeEl, classes: string) => {
    n.classes = classes.split(/\s+/).filter(Boolean);
  });
  vi.stubGlobal('__GetClasses', (n: FakeEl) => n.classes.slice());
  vi.stubGlobal('__SetID', vi.fn());
  vi.stubGlobal('__SetInlineStyles', (n: FakeEl, style: unknown) =>
    log(n, `set ${String(style)}`),
  );
  vi.stubGlobal('__AddInlineStyle', (n: FakeEl, key: string, value: unknown) =>
    log(n, `add ${key}: ${String(value)}`),
  );
};

const view = (): LynxElement => {
  const el = new LynxElement(makeEl() as unknown as ElementRef);
  el.tagName = 'view';
  return el;
};

/**
 * The inline style calls `el` got since the last read.
 */
const written = (el: LynxElement | FakeEl): string[] => {
  const id = (
    el instanceof LynxElement ? (el.element as unknown as FakeEl) : el
  ).id;
  const calls = styles.get(id) ?? [];
  styles.delete(id);
  return calls;
};

type IndexRule = readonly unknown[];

const setIndex = (index: {
  displays?: IndexRule[];
  visibilities?: IndexRule[];
}): void => {
  vi.stubGlobal('__angularLynxStyleIndex', { rules: [], ...index });
  resetStyleIndex();
};

/**
 * The end of a cycle: what the runtime reads of the rules then.
 */
const endCycle = (): void => LynxElement.commitPendingFlow();

describe('display: none on iOS', () => {
  beforeEach(() => {
    installNativeFakes();
    vi.stubGlobal('SystemInfo', { platform: 'iOS' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetStyleIndex();
    setInsideChangeDetection(false);
    endCycle();
  });

  describe('from the inline style', () => {
    it('hides the element too, until display is something else', () => {
      const el = view();
      el.setStyle('display', 'none');
      expect(written(el)).toEqual([
        'set visibility: hidden',
        'add display: none',
      ]);

      el.setStyle('display', 'none !important');
      // Already hidden: nothing to write again.
      expect(written(el)).toEqual(['add display: none !important']);

      el.setStyle('display', 'flex');
      expect(written(el)).toEqual(['set ', 'add display: flex']);
    });

    it('shows it again when the binding goes', () => {
      const el = view();
      el.setStyle('display', 'none');
      written(el);

      el.removeStyle('display');

      expect(written(el)).toEqual(['set ']);
    });

    it("lets the app's own [style.visibility] win, as it comes after", () => {
      const el = view();
      el.setStyle('visibility', 'visible');
      written(el);

      el.setStyle('display', 'none');

      expect(written(el)).toEqual([
        'set visibility: hidden',
        'add visibility: visible',
        'add display: none',
      ]);
    });

    it('leaves an element whose display is any other value alone', () => {
      const el = view();
      el.setStyle('display', 'var(--display)');
      el.setStyle('display', '');
      el.setStyle('opacity', 0);

      expect(written(el)).toEqual([
        'add display: var(--display)',
        'add display: ',
        'add opacity: 0',
      ]);
    });

    it('hides a display: none style string, ahead of the app’s own style', () => {
      const el = view();
      el.setInlineStyles('display: none; color: red');
      el.setInlineStyles('display: NONE !important');
      el.setInlineStyles('display: none; visibility: visible');
      el.setInlineStyles('color: red');

      expect(written(el)).toEqual([
        'set visibility: hidden; display: none; color: red',
        'set visibility: hidden; display: NONE !important',
        'set visibility: hidden; display: none; visibility: visible',
        'set color: red',
      ]);
    });

    it('takes the [style.display] binding over the string', () => {
      const el = view();
      el.setStyle('display', 'flex');
      el.setInlineStyles('display: none');

      expect(written(el)).toEqual([
        'add display: flex',
        'set display: none',
        'add display: flex',
      ]);
    });
  });

  // Lynx's testing environment, which an app's unit tests run in, takes a
  // style string as the whole inline style and ignores anything else, null
  // included, where native drops every inline style for it. A dialog's
  // `[style]` string lost its `display: none` there and still read as
  // `visibility: hidden; display: none; …` once it was shown.
  describe("in Lynx's testing environment", () => {
    let native: Map<string, string>;

    beforeEach(() => {
      native = new Map();
      vi.stubGlobal('__SetInlineStyles', (_: FakeEl, style: unknown) => {
        if (typeof style !== 'string') return;
        native = new Map();
        for (const declaration of style.split(';')) {
          const [key, value] = declaration.split(':');
          if (value !== undefined) native.set(key!.trim(), value.trim());
        }
      });
      vi.stubGlobal(
        '__AddInlineStyle',
        (_: FakeEl, key: string, value: unknown) => {
          if (value == null) native.delete(key);
          else native.set(key, String(value));
        },
      );
    });

    it.each([
      [
        'removes the [style] string’s display',
        (el: LynxElement) => el.removeStyle('display'),
      ],
      [
        'sets display: flex',
        (el: LynxElement) => el.setStyle('display', 'flex'),
      ],
    ])('clears display: none and the visibility once it %s', (_, show) => {
      const el = view();
      el.setStyle('position', 'fixed');
      el.setStyle('display', 'none');
      expect(Object.fromEntries(native)).toEqual({
        visibility: 'hidden',
        position: 'fixed',
        display: 'none',
      });

      show(el);

      expect(native.get('visibility')).toBeUndefined();
      expect(native.get('display')).not.toBe('none');
      expect(native.get('position')).toBe('fixed');
    });
  });

  describe("from the app's rules", () => {
    beforeEach(() => {
      setIndex({
        displays: [
          [['hidden'], [], 1, 1000, 0, 0],
          [['flex'], [], 0, 1000, 0, 1],
          [['gone'], [], 1, 1000, 0, 2],
          [['shown'], [], 0, 1000 + IMPORTANT_RANK, 0, 3],
          [['#off'], [], 1, 1000000, 0, 4],
          [['menu'], [], 1, 1000, 0, 5],
          [['menu'], [[' ', ['open']]], 0, 2000, 0, 6],
          [['maybe'], [], null, 1000, 0, 7],
          [['split'], [], 1, 1000, 0, 8],
          [['split'], [], 0, 1000, 1, 9],
        ],
        visibilities: [[['keep'], [], 1000, 0, 0]],
      });
    });

    it('hides an element a rule lays out as none, at the end of the cycle', () => {
      const el = view();
      el.setAttribute('class', 'hidden');
      expect(written(el)).toEqual([]);

      endCycle();
      expect(written(el)).toEqual(['set visibility: hidden']);

      el.removeClass('hidden');
      endCycle();
      expect(written(el)).toEqual(['set ']);
    });

    it('leaves it shown where a later rule wins with another display', () => {
      // `hidden data-[open]:flex`, or [class.flex] beside a static `hidden`.
      const el = view();
      el.setAttribute('class', 'hidden flex');
      endCycle();
      expect(written(el)).toEqual([]);

      el.removeClass('flex');
      endCycle();
      expect(written(el)).toEqual(['set visibility: hidden']);

      el.addClass('flex');
      endCycle();
      expect(written(el)).toEqual(['set ']);
    });

    it('takes an !important rule over the inline display, and an !important inline one over it', () => {
      const el = view();
      el.setAttribute('class', 'shown');
      endCycle();
      el.setStyle('display', 'none');
      expect(written(el)).toEqual(['add display: none']);

      el.setStyle('display', 'none !important');
      expect(written(el)).toEqual([
        'set visibility: hidden',
        'add display: none !important',
      ]);
    });

    it("takes the inline display over a rule's", () => {
      const el = view();
      el.setStyle('display', 'flex');
      el.setAttribute('class', 'hidden');
      endCycle();
      expect(written(el)).toEqual(['add display: flex']);

      el.removeStyle('display');
      expect(written(el)).toEqual(['set visibility: hidden']);
    });

    it('matches an id', () => {
      const el = view();
      el.setAttribute('id', 'off');
      endCycle();
      expect(written(el)).toEqual(['set visibility: hidden']);

      el.setAttribute('id', 'on');
      endCycle();
      expect(written(el)).toEqual(['set ']);
    });

    it('reads a rule that requires an ancestor again when the ancestor’s classes change', () => {
      const page = view();
      const parent = view();
      const menu = view();
      page.appendChild(parent);
      parent.appendChild(menu);
      menu.setAttribute('class', 'menu');
      endCycle();
      expect(written(menu)).toEqual(['set visibility: hidden']);

      page.addClass('open');
      endCycle();
      expect(written(menu)).toEqual(['set ']);

      page.setAttribute('class', '');
      endCycle();
      expect(written(menu)).toEqual(['set visibility: hidden']);

      // A class no rule requires of an ancestor reads nothing below.
      page.addClass('other');
      endCycle();
      expect(written(menu)).toEqual([]);
    });

    it('reads a rule that requires an ancestor again when the element moves', () => {
      const open = view();
      open.setAttribute('class', 'open');
      const closed = view();
      const menu = view();
      const item = view();
      open.appendChild(menu);
      menu.appendChild(item);
      menu.setAttribute('class', 'menu');
      item.setAttribute('class', 'menu');
      endCycle();
      expect([menu, item].map(written)).toEqual([[], []]);

      closed.appendChild(menu);
      endCycle();
      expect([menu, item].map(written)).toEqual([
        ['set visibility: hidden'],
        // Under `.menu`, but not under `.open`.
        ['set visibility: hidden'],
      ]);

      // Taken out, and put back in another place.
      menu.remove();
      open.appendChild(menu);
      endCycle();
      expect([menu, item].map(written)).toEqual([['set '], ['set ']]);
    });

    it('reads a subtree read while detached again when it is first placed', () => {
      // Made and read in one cycle, as `createComponent()` makes a
      // component, and placed in a later one.
      const open = view();
      open.setAttribute('class', 'open');
      const box = view();
      box.markNew();
      const menu = view();
      menu.markNew();
      box.appendChild(menu);
      menu.setAttribute('class', 'menu');
      LynxElement.commitPendingClasses();
      endCycle();
      expect(written(menu)).toEqual(['set visibility: hidden']);

      open.appendChild(box);
      endCycle();
      expect(written(menu)).toEqual(['set ']);
    });

    it('reads a subtree made and placed in one cycle once, in its place', () => {
      const open = view();
      open.setAttribute('class', 'open');
      endCycle();
      const box = view();
      box.markNew();
      const menu = view();
      menu.markNew();
      menu.setAttribute('class', 'menu');
      box.appendChild(menu);
      open.appendChild(box);
      endCycle();

      expect(written(menu)).toEqual([]);
    });

    it('reads a rule that requires an ancestor again when a list takes the element', () => {
      const open = view();
      open.setAttribute('class', 'open');
      const list = new LynxListElement(makeEl() as unknown as ElementRef);
      list.tagName = 'list';
      open.appendChild(list);
      const closed = view();
      const item = view();
      const menu = view();
      closed.appendChild(item);
      item.appendChild(menu);
      menu.setAttribute('class', 'menu');
      endCycle();
      expect(written(menu)).toEqual(['set visibility: hidden']);

      // Moved into the list with no removal, as a DomPortal moves one.
      list.appendChild(item);
      endCycle();
      expect(written(menu)).toEqual(['set ']);
    });

    it('reads an item read while detached again when a list first takes it', () => {
      const open = view();
      open.setAttribute('class', 'open');
      const list = new LynxListElement(makeEl() as unknown as ElementRef);
      list.tagName = 'list';
      open.appendChild(list);
      const item = view();
      item.markNew();
      const menu = view();
      menu.markNew();
      item.appendChild(menu);
      menu.setAttribute('class', 'menu');
      LynxElement.commitPendingClasses();
      endCycle();
      expect(written(menu)).toEqual(['set visibility: hidden']);

      list.appendChild(item);
      endCycle();
      expect(written(menu)).toEqual(['set ']);
    });

    it('reads an item made and taken by a list in one cycle once, in the list', () => {
      const open = view();
      open.setAttribute('class', 'open');
      const list = new LynxListElement(makeEl() as unknown as ElementRef);
      list.tagName = 'list';
      open.appendChild(list);
      endCycle();
      const item = view();
      item.markNew();
      const menu = view();
      menu.markNew();
      menu.setAttribute('class', 'menu');
      item.appendChild(menu);
      list.appendChild(item);
      endCycle();

      expect(written(menu)).toEqual([]);
    });

    it("adds nothing where the app's rule may set the visibility", () => {
      const el = view();
      el.setAttribute('class', 'hidden keep');
      endCycle();
      el.setStyle('display', 'none');

      expect(written(el)).toEqual(['add display: none']);
    });

    it("adds nothing where it can't tell the rule's display", () => {
      const maybe = view();
      maybe.setAttribute('class', 'hidden maybe');
      const split = view();
      split.setAttribute('class', 'split');
      endCycle();

      expect(written(maybe)).toEqual([]);
      expect(written(split)).toEqual([]);
    });

    it('reads no rules for a class no hiding rule requires', () => {
      const el = view();
      el.setAttribute('class', 'flex');
      el.addClass('other');
      el.setAttribute('class', 'a b');
      endCycle();

      expect(written(el)).toEqual([]);
    });

    it('hides each row of a @for given the same class', () => {
      setInsideChangeDetection(true);
      const rows = [view(), view()];
      for (const row of rows) {
        row.addScopeClass('_ngcontent-x');
        row.setAttribute('class', 'gone');
      }
      setInsideChangeDetection(false);
      LynxElement.commitPendingClasses();
      endCycle();

      expect(rows.map(written)).toEqual([
        ['set visibility: hidden'],
        ['set visibility: hidden'],
      ]);
    });

    it('skips an element destroyed before the end of the cycle', () => {
      const el = view();
      el.setAttribute('class', 'hidden');
      el.markDestroyed();
      endCycle();

      expect(written(el)).toEqual([]);
    });

    it("reads a new element's rules where one requires none of its classes", () => {
      // `view { display: none }`, `[hidden] { … }` or a scoped `:host`'s:
      // no class change of its own may come to read them.
      setIndex({ displays: [[['<view>'], [], 1, 1, 0, 0]] });
      const el = view();
      endCycle();

      expect(written(el)).toEqual(['set visibility: hidden']);
    });

    it("lets a rule for every element keep the visibility of a new one's display: none", () => {
      // `* { visibility: visible }`
      setIndex({ visibilities: [[[], [], 0, 0, 0]] });
      setInsideChangeDetection(true);
      // As the renderer makes it, whose scope class then only waits for the
      // end of the cycle (see addScopeClass).
      const el = view();
      el.markNew();
      el.addScopeClass('_ngcontent-x');
      el.setStyle('display', 'none');
      setInsideChangeDetection(false);
      LynxElement.commitPendingClasses();
      endCycle();

      // Written as the binding came, then again without it once read.
      expect(written(el)).toEqual([
        'set visibility: hidden',
        'add display: none',
        'set ',
        'add display: none',
      ]);
    });

    it('reads no new element where every rule requires a class of its own', () => {
      const el = view();
      el.setStyle('display', 'flex');
      endCycle();

      expect(written(el)).toEqual(['add display: flex']);
    });

    it("hides a static block's element a rule lays out as none", () => {
      // `<view><view class="gone"><text>Hidden</text></view></view>`, which
      // the build folds into its outer view (see static-blocks/).
      const root = view();
      root.setStaticBlock(
        [['view', 'gone', '', [], [['text', '', '', [], ['Hidden']]]]],
        '',
      );
      const [gone] = (root.element as unknown as FakeEl).children;
      endCycle();

      expect(written(gone!)).toEqual(['set visibility: hidden']);
      expect(written(root)).toEqual([]);
    });

    it("reads a static block's element again when its ancestor's classes change", () => {
      const page = view();
      const root = view();
      page.appendChild(root);
      root.setStaticBlock([['view', 'menu', '', [], []]], '');
      const [menu] = (root.element as unknown as FakeEl).children;
      endCycle();
      expect(written(menu!)).toEqual(['set visibility: hidden']);

      page.addClass('open');
      endCycle();
      expect(written(menu!)).toEqual(['set ']);
    });

    it("reads a static block's every element where a rule requires no class, its texts aside", () => {
      // `* { display: none }`, which no text node takes.
      setIndex({ displays: [[[], [], 1, 0, 0, 0]] });
      const root = view();
      root.setStaticBlock(
        [['text', '', '', [], ['a', ['text', '', '', [], ['b']]]]],
        '',
      );
      const [text] = (root.element as unknown as FakeEl).children;
      const [raw, inner] = text!.children;
      endCycle();

      expect(written(text!)).toEqual(['set visibility: hidden']);
      expect(written(inner!)).toEqual(['set visibility: hidden']);
      expect(written(raw!)).toEqual([]);
    });

    it('leaves a static block alone where none of its classes can hide it', () => {
      const root = view();
      root.setStaticBlock([['view', 'flex', '', [], []]], '');
      endCycle();

      expect((root.element as unknown as FakeEl).children.map(written)).toEqual(
        [[]],
      );
    });

    it("reads every class change where a rule requires none of the app's", () => {
      setIndex({ displays: [[['_ngtag-dialog'], [], 1, 1, 0, 0]] });
      const el = view();
      el.addScopeClass('_ngtag-dialog');
      el.setAttribute('class', 'a');
      endCycle();

      expect(written(el)).toEqual(['set visibility: hidden']);
    });
  });
});

describe('display: none elsewhere', () => {
  beforeEach(() => {
    installNativeFakes();
    setIndex({ displays: [[['hidden'], [], 1, 1000, 0, 0]] });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetStyleIndex();
  });

  it.each([
    ['on Android', { platform: 'Android' }, undefined],
    // lynx.SystemInfo is read first: on Android, Lynx Explorer and the
    // app's own build both say Android there.
    ['on Android, from lynx.SystemInfo', { platform: 'iOS' }, 'Android'],
    ['where nothing says the platform', undefined, undefined],
  ])('adds nothing %s', (_, info, lynxPlatform) => {
    vi.stubGlobal('SystemInfo', info);
    if (lynxPlatform !== undefined) {
      vi.stubGlobal('lynx', { SystemInfo: { platform: lynxPlatform } });
    }
    const el = view();
    el.setStyle('display', 'none');
    el.setInlineStyles('display: none');
    el.setAttribute('class', 'hidden');
    endCycle();

    expect(written(el)).toEqual([
      'add display: none',
      'set display: none',
      'add display: none',
    ]);
  });

  it.each([
    ['on Android', () => vi.stubGlobal('SystemInfo', { platform: 'Android' })],
    ['on the web', () => vi.stubGlobal('__WEB__', true)],
  ])("leaves a static block's elements to native %s", (_, platform) => {
    platform();
    const root = view();
    root.setStaticBlock([['view', 'hidden', '', [], []]], '');
    endCycle();

    expect((root.element as unknown as FakeEl).children.map(written)).toEqual([
      [],
    ]);
  });

  it('reads no rules without a style index', () => {
    vi.stubGlobal('SystemInfo', { platform: 'iOS' });
    vi.stubGlobal('__angularLynxStyleIndex', undefined);
    resetStyleIndex();
    const el = view();
    el.setAttribute('class', 'hidden');
    endCycle();

    expect(written(el)).toEqual([]);
  });
});
