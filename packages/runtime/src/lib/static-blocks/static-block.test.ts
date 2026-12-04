// @vitest-environment jsdom
// cspell:ignoreRegExp /_ngattr_[A-Za-z0-9_-]+/g
// cspell:words ɵɵdefineComponent ɵɵelementStart ɵɵelement ɵɵelementEnd
//
// The runtime's half of the build plugin's static blocks (its
// static-blocks.ts): Angular hands the renderer a block as its root's static
// attribute, and the native tree must be the one Angular would have built
// from the elements themselves. The folded component is written the way the
// plugin writes it, with Angular's instructions; the reference is the same
// template compiled by Angular.
import '@angular/compiler';
import {
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  provideZonelessChangeDetection,
  RendererFactory2,
  ViewEncapsulation,
  ɵɵdefineComponent,
  ɵɵelement,
  ɵɵelementEnd,
  ɵɵelementStart,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { globalEvents } from '../global-events';
import { LynxDocument } from '../lynx-document';
import { getPageId, setPageElementRef } from '../lynx-document/page-ref';
import { LynxElement } from '../lynx-element';
import { MainThreadElement } from '../main-thread/main-thread-element';
import { resetAttributeSelectors } from '../lynx-element/attribute-selectors';
import { markFirstRenderComplete } from '../lynx-render-lifecycle';
import { LynxRendererFactory2 } from '../renderer/lynx-renderer-factory2';
import { LYNX_DOCUMENT } from '../renderer/token';
import { LynxHydrateDocument } from '../ssr/hydrate-document';
import type { FakeNativeGlobal } from '../testing/fake-native-global';
import { staticBlockOwner } from './owner';
import {
  STATIC_BLOCK_ATTRIBUTE,
  type StaticBlock,
  buildStaticBlock,
  staticBlockSize,
} from './static-block';

type FakeEl = {
  id: number;
  tag: string;
  parent: FakeEl | null;
  children: FakeEl[];
  text?: string;
  attrs: Map<string, unknown>;
  classes: string[];
  style: string;
};

let nextId = 1;
let pageRoot: FakeEl;
const byId = new Map<number, FakeEl>();

const makeEl = (tag: string, text?: string): FakeEl => {
  const el: FakeEl = {
    id: nextId++,
    tag,
    parent: null,
    children: [],
    text,
    attrs: new Map(),
    classes: [],
    style: '',
  };
  byId.set(el.id, el);
  return el;
};

const detach = (child: FakeEl): void => {
  const p = child.parent;
  if (!p) return;
  p.children.splice(p.children.indexOf(child), 1);
  child.parent = null;
};

const installNativeFakes = (): void => {
  // Ids keep counting across tests: the element registry is the process's,
  // and a test's id must not name an earlier test's element.
  byId.clear();
  pageRoot = makeEl('page');
  const g = globalThis as unknown as FakeNativeGlobal<FakeEl> & {
    __GetElementByUniqueID: (id: number) => FakeEl | undefined;
  };
  g.__CreatePage = () => pageRoot;
  g.__CreateView = () => makeEl('view');
  g.__CreateText = () => makeEl('text');
  g.__CreateScrollView = () => makeEl('scroll-view');
  g.__CreateImage = () => makeEl('image');
  g.__CreateRawText = (text: string) => makeEl('raw-text', text);
  g.__CreateElement = (tag: string) => makeEl(tag);
  g.__CreateWrapperElement = () => makeEl('wrapper');
  g.__GetElementUniqueID = (n: FakeEl) => n.id;
  g.__GetElementByUniqueID = (id: number) => byId.get(id);
  g.__GetTag = (n: FakeEl) => n.tag;
  g.__AppendElement = (parent: FakeEl, child: FakeEl) => {
    detach(child);
    parent.children.push(child);
    child.parent = parent;
    return child;
  };
  g.__InsertElementBefore = (parent: FakeEl, child: FakeEl, ref: FakeEl) => {
    detach(child);
    const i = parent.children.indexOf(ref);
    parent.children.splice(i < 0 ? parent.children.length : i, 0, child);
    child.parent = parent;
    return child;
  };
  g.__RemoveElement = (parent: FakeEl, child: FakeEl) => {
    detach(child);
    return child;
  };
  g.__GetParent = (n: FakeEl) => n.parent ?? null;
  g.__GetChildren = (n: FakeEl) => n.children.slice();
  g.__FirstElement = (n: FakeEl) => n.children[0] ?? null;
  g.__LastElement = (n: FakeEl) => n.children[n.children.length - 1] ?? null;
  g.__NextElement = (n: FakeEl) => {
    const p = n.parent;
    return p ? (p.children[p.children.indexOf(n) + 1] ?? null) : null;
  };
  g.__SetClasses = (n: FakeEl, s: string | undefined) => {
    n.classes = (s ?? '').split(/\s+/).filter(Boolean);
  };
  g.__GetClasses = (n: FakeEl) => n.classes;
  g.__AddClass = (n: FakeEl, name: string) => {
    n.classes.push(name);
  };
  g.__SetAttribute = (n: FakeEl, name: string, value: unknown) =>
    n.attrs.set(name, value);
  g.__GetAttributeByName = (n: FakeEl, name: string) => n.attrs.get(name);
  g.__SetID = (n: FakeEl, id: string) => n.attrs.set('id', id);
  g.__SetDataset = () => {};
  g.__SetConfig = () => {};
  g.__AddInlineStyle = () => {};
  g.__SetInlineStyles = (n: FakeEl, value: unknown) => {
    n.style = String(value ?? '');
  };
  g.__AddEvent = () => {};
  g.__FlushElementTree = () => {};
  g.__ElementAnimate = () => {};
  setPageElementRef(pageRoot as unknown as never);
};

/**
 * The native tree under `el` as text, with each component's scope ID (which
 * differs between two components) written as `*`.
 */
const tree = (el: FakeEl, depth = 0): string[] => [
  `${'  '.repeat(depth)}${el.tag} [${[...el.classes]
    .map((name) => name.replace(/^(_ng(?:content|host))-.*/, '$1-*'))
    .sort()
    .join(' ')}]${el.style ? ` style="${el.style}"` : ''}${[...el.attrs]
    .filter(([name]) => name !== 'ng-version')
    .map(([name, value]) => ` ${name}=${JSON.stringify(value)}`)
    .join('')}${el.text !== undefined ? ` "${el.text}"` : ''}`,
  ...el.children.flatMap((child) => tree(child, depth + 1)),
];

/**
 * What a raw-text shows: what the runtime last set, or what it was made with.
 */
const shown = (el: FakeEl): FakeEl => {
  if (el.tag === 'raw-text' && el.attrs.has('text')) {
    return { ...el, text: el.attrs.get('text') as string, attrs: new Map() };
  }
  return { ...el, children: el.children.map(shown) };
};

const BLOCK: StaticBlock = [
  [
    'view',
    'dot',
    'height: 8px; width: 2px;',
    ['accessibility-label', 'Dot'],
    [],
  ],
  ['text', 'label', '', ['flatten', 'false'], ['Hello there']],
  ['image', '', '', ['src', 'a.png', 'mode', 'aspectFit'], []],
];

@Component({
  selector: 'compiled-card',
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<view class="list"
    ><view class="card"
      ><view
        class="dot"
        style="height: 8px; width: 2px"
        accessibility-label="Dot"
      ></view
      ><text class="label" flatten="false"> Hello there </text
      ><image src="a.png" mode="aspectFit" /></view
  ></view>`,
  styles: '.card { width: 1px; }',
})
class CompiledCard {}

/**
 * CompiledCard as the build plugin folds it.
 */
class FoldedCard {
  static ɵfac = () => new FoldedCard();
  static ɵcmp = ɵɵdefineComponent({
    type: FoldedCard,
    selectors: [['folded-card']],
    decls: 6,
    vars: 0,
    consts: [
      [1, 'list'],
      [STATIC_BLOCK_ATTRIBUTE, BLOCK, 1, 'card'],
    ],
    template: (rf: number) => {
      if (rf & 1) {
        ɵɵelementStart(0, 'view', 0);
        ɵɵelement(1, 'view', 1);
        ɵɵelementEnd();
      }
    },
    styles: ['.card[_ngcontent-%COMP%] { width: 1px; }'],
    encapsulation: ViewEncapsulation.Emulated,
  });
}

@Component({
  selector: 'compiled-plain',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<view class="card"><text>Hi</text></view>`,
})
class CompiledPlain {}

class FoldedPlain {
  static ɵfac = () => new FoldedPlain();
  static ɵcmp = ɵɵdefineComponent({
    type: FoldedPlain,
    selectors: [['folded-plain']],
    decls: 3,
    vars: 0,
    consts: [
      [STATIC_BLOCK_ATTRIBUTE, [['text', '', '', [], ['Hi']]], 1, 'card'],
    ],
    template: (rf: number) => {
      if (rf & 1) ɵɵelement(0, 'view', 0);
    },
    encapsulation: ViewEncapsulation.None,
  });
}

describe('static blocks', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  const setUp = () => {
    vi.stubGlobal('__MAIN_THREAD__', true);
    installNativeFakes();
    markFirstRenderComplete();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: LYNX_DOCUMENT, useValue: new LynxDocument() },
        LynxRendererFactory2,
        { provide: RendererFactory2, useExisting: LynxRendererFactory2 },
      ],
    });
  };
  beforeEach(setUp);

  /**
   * The page a component renders, on a page of its own.
   */
  const render = (component: new () => unknown): string[] => {
    setUp();
    TestBed.createComponent(component).detectChanges();
    return tree(shown(pageRoot));
  };

  it('builds the tree Angular builds from the elements themselves', () => {
    const compiled = render(CompiledCard);
    const folded = render(FoldedCard);
    expect(folded).toEqual(compiled);
    // A text alone in its <text> is the <text>'s `text` attribute, as
    // LynxElement draws one (see its #folded).
    expect(folded.join('\n')).toMatch(
      /text \[.*label\].* text="Hello there"$/m,
    );
    expect(folded.join('\n')).not.toContain('raw-text');
  });

  it('builds it without scope classes for an unscoped component', () => {
    expect(render(FoldedPlain)).toEqual(render(CompiledPlain));
  });

  it('builds every element once, and counts them', () => {
    const root = makeEl('view');
    buildStaticBlock(root as never, BLOCK, '');
    buildStaticBlock(makeEl('view') as never, BLOCK, 's');
    expect(root.children.map((child) => child.tag)).toEqual([
      'view',
      'text',
      'image',
    ]);
    expect(root.children[1]!.children).toEqual([]);
    expect(root.children[1]!.attrs.get('text')).toBe('Hello there');
    expect(staticBlockSize(BLOCK)).toBe(4);
  });

  it('gives an element the classes of the attribute selectors it matches', () => {
    // As the build plugin's style index lists `.btn[disabled]` and
    // `[aria-expanded='true']` (see lynx-element/attribute-selectors.ts):
    // a static element's attributes never reach LynxElement.setAttribute.
    (
      globalThis as { __angularLynxStyleIndex?: unknown }
    ).__angularLynxStyleIndex = {
      rules: [],
      attributes: {
        disabled: [['_ngattr_disabled']],
        'aria-expanded': [['_ngattr_aria-expanded_Etrue', '=', 'true']],
      },
    };
    resetAttributeSelectors();
    try {
      const block: StaticBlock = [
        ['view', 'btn', '', ['disabled', '', 'aria-expanded', 'true'], []],
        ['view', '', '', ['aria-expanded', 'false'], []],
        ['view', '', '', ['disabled', ''], []],
      ];
      const root = makeEl('view');
      buildStaticBlock(root as never, block, 's');
      expect(root.children.map((child) => child.classes)).toEqual([
        ['btn', '_ngattr_disabled', '_ngattr_aria-expanded_Etrue', 's'],
        ['s'],
        ['_ngattr_disabled', 's'],
      ]);
      expect(root.children[0]!.attrs.get('disabled')).toBe('');
    } finally {
      delete (globalThis as { __angularLynxStyleIndex?: unknown })
        .__angularLynxStyleIndex;
      resetAttributeSelectors();
    }
  });

  it('makes a raw-text for a text in a <text> that is in a text', () => {
    const block: StaticBlock = [['text', 'inner', '', [], ['Hi']]];
    const inText = makeEl('text');
    buildStaticBlock(inText as never, block, '', true);
    expect(tree(inText).slice(1)).toEqual([
      '  text [inner]',
      '    raw-text [] "Hi"',
    ]);
    // And on its own, the same block built in a view folds it.
    const inView = makeEl('view');
    buildStaticBlock(inView as never, block, '');
    expect(tree(inView).slice(1)).toEqual(['  text [inner] text="Hi"']);
  });

  it('folds a text in a nested <view>, and not one in a nested <text>', () => {
    const block: StaticBlock = [
      ['view', 'box', '', [], [['text', 'a', '', [], ['A']]]],
      ['text', 'outer', '', [], [['text', 'b', '', [], ['B']], ' and']],
    ];
    const root = makeEl('view');
    buildStaticBlock(root as never, block, '');
    expect(tree(root).slice(1)).toEqual([
      '  view [box]',
      '    text [a] text="A"',
      '  text [outer]',
      '    text [b]',
      '      raw-text [] "B"',
      '    raw-text [] " and"',
    ]);
  });

  it.each(['__WEB__', '__ENABLE_SSR__'])(
    'makes a raw-text for each text with %s',
    (define) => {
      vi.stubGlobal(define, true);
      try {
        const block: StaticBlock = [['text', 'web', '', [], ['Hi']]];
        const root = makeEl('view');
        buildStaticBlock(root as never, block, '');
        expect(tree(root).slice(1)).toEqual([
          '  text [web]',
          '    raw-text [] "Hi"',
        ]);
      } finally {
        vi.stubGlobal(define, false);
      }
    },
  );

  it('builds the block again when its root is recreated', () => {
    const document = new LynxDocument();
    document.createRootElement();
    const parent = document.createElement('view') as LynxElement;
    document.appendChild(parent);
    const root = document.createElement('view') as LynxElement;
    document.buildStaticBlock(root, BLOCK, '_ngcontent-x');
    parent.appendChild(root);
    const before = root.element as unknown as FakeEl;
    expect(before.children).toHaveLength(3);

    // Removed in one flush and put back in a later one: Lynx has destroyed
    // its painting nodes, so the runtime makes a new native element.
    root.remove();
    LynxElement.commitPendingRemovals();
    parent.appendChild(root);
    const after = root.element as unknown as FakeEl;
    expect(after).not.toBe(before);
    expect(tree(after).slice(1)).toEqual(tree(before).slice(1));
  });

  it('takes a server render’s elements while hydrating', () => {
    const page = makeEl('page');
    const root = makeEl('view');
    const dot = makeEl('view');
    const text = makeEl('text');
    const raw = makeEl('raw-text', 'Hello there');
    const image = makeEl('image');
    const next = makeEl('view');
    const document = new LynxHydrateDocument(
      page as never,
      [root, dot, text, raw, image, next] as never,
    );
    document.createRootElement();
    // A block built after hydration names the hydrated page.
    expect(getPageId()).toBe(page.id);
    const first = document.createElement('view') as LynxElement;
    document.buildStaticBlock(first, BLOCK, '');
    expect(first.element).toBe(root);
    // Nothing built: the snapshot's elements are the block's.
    expect(root.children).toHaveLength(0);
    expect((document.createElement('view') as LynxElement).element).toBe(next);
    // Past the snapshot, a block is built.
    const later = document.createElement('view') as LynxElement;
    document.buildStaticBlock(later, BLOCK, '');
    expect((later.element as unknown as FakeEl).children).toHaveLength(3);
  });

  /**
   * A card of a view, a `<text>` that draws its text as its own attribute,
   * and a `<text>` with a raw-text and an inline `<text>` in it.
   */
  const CARD: StaticBlock = [
    [
      'view',
      'card',
      'padding: 4px;',
      ['accessibility-label', 'Card'],
      [
        ['text', 'title', '', [], ['Title']],
        [
          'text',
          '',
          '',
          ['flatten', 'false'],
          ['Body ', ['text', 'em', '', [], ['bold']]],
        ],
      ],
    ],
    ['image', '', '', ['src', 'a.png'], []],
  ];

  /**
   * A block root in a parent on the page, with the native element of each of
   * its elements, as querySelector() would find it.
   */
  const mountCard = (scope = '_ngcontent-x', block = CARD) => {
    const document = new LynxDocument();
    document.createRootElement();
    const parent = document.createElement('view') as LynxElement;
    document.appendChild(parent);
    const root = document.createElement('view') as LynxElement;
    document.buildStaticBlock(root, block, scope);
    parent.appendChild(root);
    const native = root.element as unknown as FakeEl;
    return { document, parent, root, native };
  };

  /**
   * What `root.querySelector()` finds when native matches `found`.
   */
  const lookUp = (root: LynxElement, found: FakeEl): LynxElement => {
    vi.stubGlobal('__QuerySelector', () => found);
    return root.querySelector('.any')!;
  };

  /**
   * Removed in one flush and put back in a later one, in `parent`: Lynx has
   * destroyed its painting nodes, so the runtime makes a new native element.
   */
  const removeAndPutBack = (el: LynxElement, parent: LynxElement): void => {
    el.remove();
    LynxElement.commitPendingRemovals();
    parent.appendChild(el);
    // The end of the cycle writes a lone text (see LynxElement's #loneText).
    LynxElement.commitPendingTextNormalization();
  };

  it('gives each element of a block a wrapper when one of them is looked up', () => {
    const { root, native } = mountCard();
    const [card, image] = native.children;
    const body = card!.children[1]!;

    const found = lookUp(root, body);

    expect(found.element).toBe(body);
    expect(found.tagName).toBe('text');
    expect(found.parentNode()!.element).toBe(card);
    expect(found.parentNode()!.parentNode()).toBe(root);
    // The others have theirs, the same each time.
    expect(lookUp(root, card!).nextSibling()!.element).toBe(image);
    expect(lookUp(root, image!)).toBe(lookUp(root, card!).nextSibling());
    expect(lookUp(root, body.children[0]!).tagName).toBe('raw-text');
  });

  it('puts a block’s element back, with what it was built with, after it was taken out', () => {
    const { parent, root, native } = mountCard();
    const card = native.children[0]!;
    const before = tree(card);
    const found = lookUp(root, card);
    const body = lookUp(root, card.children[1]!);

    removeAndPutBack(found, parent);

    const after = found.element as unknown as FakeEl;
    expect(after).not.toBe(card);
    expect(after.parent).toBe(parent.element);
    expect(tree(after)).toEqual(before);
    // An element found in it before is the one drawn.
    expect(after.children[1]).toBe(body.element);
  });

  it('puts an element of an unscoped block back with its classes', () => {
    const { parent, root, native } = mountCard('');
    const card = native.children[0]!;
    const before = tree(card);

    removeAndPutBack(lookUp(root, card), parent);

    expect(
      tree(lookUp(root, card.children[0]!).parentNode()!.element as never),
    ).toEqual(before);
  });

  it('keeps the scope class when a block’s element gets a class string', () => {
    const { root, native } = mountCard();
    const title = lookUp(root, native.children[0]!.children[0]!);

    title.setAttribute('class', 'heading');

    expect(native.children[0]!.children[0]!.classes).toEqual([
      'heading',
      '_ngcontent-x',
    ]);
  });

  it('puts the root back with the block’s elements before its own children', () => {
    const { document, parent, root, native } = mountCard();
    const own = document.createElement('view') as LynxElement;
    root.appendChild(own);
    const before = tree(native);
    lookUp(root, native.children[1]!);

    removeAndPutBack(root, parent);

    const after = root.element as unknown as FakeEl;
    expect(after).not.toBe(native);
    expect(tree(after)).toEqual(before);
    expect(after.children[2]).toBe(own.element);
  });

  it('gives a block’s element rooted in a <text> its raw-texts back', () => {
    const document = new LynxDocument();
    document.createRootElement();
    const parent = document.createElement('view') as LynxElement;
    document.appendChild(parent);
    const root = document.createElement('text') as LynxElement;
    document.buildStaticBlock(
      root,
      ['Hi ', ['text', 'em', '', [], ['there']]],
      '',
    );
    parent.appendChild(root);
    const em = (root.element as unknown as FakeEl).children[1]!;
    const before = tree(em);

    removeAndPutBack(lookUp(root, em), parent);

    expect(tree(lookUp(root, em).element as never)).toEqual(before);
  });

  it('labels with the text of a block whose elements got wrappers', () => {
    const { document, root, native } = mountCard();
    root.setAttribute('id', 'card');
    // The label finds the root by its id.
    vi.stubGlobal('__QuerySelector', () => root.element);
    const label = document.createElement('view') as LynxElement;
    document.appendChild(label);
    label.setAttribute('aria-labelledby', 'card');
    // The cycle's end puts them in the page, and then reads the label.
    LynxElement.commitPendingRemovals();
    LynxElement.commitPendingLabels();
    const read = () =>
      (label.element as unknown as FakeEl).attrs.get('accessibility-label');
    const before = read();
    expect(before).toBe('Title Body bold');

    lookUp(root, native.children[0]!).setAttribute('aria-label', 'Note');
    vi.stubGlobal('__QuerySelector', () => root.element);
    LynxElement.commitPendingLabels();

    // Read from the wrappers now, the card's own label first.
    expect(read()).toBe('Note');
  });

  it('gives an element under a block root that the block didn’t build a bare wrapper', () => {
    const { root, native } = mountCard();
    const stranger = makeEl('view');
    native.children.push(stranger);
    stranger.parent = native;

    const found = lookUp(root, stranger);

    expect(found.element).toBe(stranger);
    expect(found.tagName).toBe('');
  });

  it('gives an element with no block above it a bare wrapper', () => {
    const { parent } = mountCard();
    const plain = makeEl('view');
    (parent.element as unknown as FakeEl).children.push(plain);
    plain.parent = parent.element as unknown as FakeEl;
    expect(lookUp(parent, plain).tagName).toBe('');
    // Nor in the tree at all.
    const loose = makeEl('view');
    const child = makeEl('view');
    loose.children.push(child);
    child.parent = loose;
    expect(lookUp(parent, child).tagName).toBe('');
  });

  // Through the element's wrapper, which keeps it for the native element put
  // back, as on an element Angular made (issue #1204).
  it('keeps what a main-thread script writes to a block’s element after it was taken out', () => {
    const { parent, root, native } = mountCard();
    const card = native.children[0]!;
    const title = card.children[0]!;
    const script = new MainThreadElement(title as never);

    script.setAttribute('accessibility-label', 'Tapped');
    script.setStyleProperty('opacity', '0.5');

    // What the rebuilt element is given its styles with.
    const addInlineStyle = vi.fn();
    vi.stubGlobal('__AddInlineStyle', addInlineStyle);
    const found = lookUp(root, card);
    // The block's elements got their wrappers from the script's write.
    expect(lookUp(root, title).tagName).toBe('text');
    removeAndPutBack(found, parent);

    const after = (found.element as unknown as FakeEl).children[0]!;
    expect(after).not.toBe(title);
    expect(after.attrs.get('accessibility-label')).toBe('Tapped');
    expect(addInlineStyle).toHaveBeenCalledWith(after, 'opacity', '0.5');
  });

  // Its `text` is the text it draws as its lone text (see LynxElement's
  // #loneText), which the rebuilt element is given.
  it('keeps the text a main-thread script sets on a block’s <text> after it was taken out', () => {
    const { parent, root, native } = mountCard();
    const card = native.children[0]!;
    const found = lookUp(root, card);
    const rebuiltTitle = () =>
      (found.element as unknown as FakeEl).children[0]!.attrs.get('text');

    new MainThreadElement(card.children[0]! as never).setAttribute(
      'text',
      'Updated',
    );
    removeAndPutBack(found, parent);
    expect(rebuiltTitle()).toBe('Updated');

    // As written, edge spaces and all: only an interpolation's lone text is
    // trimmed as the whole line.
    new MainThreadElement(
      (found.element as unknown as FakeEl).children[0]! as never,
    ).setAttribute('text', ' Spaced ');
    removeAndPutBack(found, parent);
    expect(rebuiltTitle()).toBe(' Spaced ');

    // And with none, none.
    new MainThreadElement(
      (found.element as unknown as FakeEl).children[0]! as never,
    ).setAttribute('text', null);
    removeAndPutBack(found, parent);
    expect(rebuiltTitle()).toBe('');
  });

  // The block's root was taken out before the script reached the element:
  // the wrappers made for its block then are of elements whose painting
  // nodes went with it, and are rebuilt with it.
  it('puts a block back whole when a main-thread script wrote to it while it was out', () => {
    const { parent, root, native } = mountCard();
    const card = native.children[0]!;
    const before = tree(card);
    root.remove();
    LynxElement.commitPendingRemovals();

    new MainThreadElement(card as never).setAttribute(
      'accessibility-hint',
      'Tapped',
    );
    parent.appendChild(root);
    // The end of the cycle writes a lone text (see LynxElement's #loneText).
    LynxElement.commitPendingTextNormalization();

    const after = (root.element as unknown as FakeEl).children[0]!;
    expect(root.element).not.toBe(native);
    expect(after).not.toBe(card);
    expect(after.attrs.get('accessibility-hint')).toBe('Tapped');
    after.attrs.delete('accessibility-hint');
    expect(tree(after)).toEqual(before);
  });

  it('writes a main-thread script’s attribute on an element with no wrapper and no block above it to native', () => {
    const { parent } = mountCard();
    const plain = makeEl('view');
    (parent.element as unknown as FakeEl).children.push(plain);
    plain.parent = parent.element as unknown as FakeEl;

    new MainThreadElement(plain as never).setAttribute(
      'accessibility-label',
      'Hi',
    );

    expect(plain.attrs.get('accessibility-label')).toBe('Hi');
    // And left it without one.
    expect(lookUp(parent, plain).tagName).toBe('');
  });

  it('gives a touch on a static element to the nearest element with a wrapper', () => {
    const document = new LynxDocument();
    document.createRootElement();
    const root = document.createElement('view') as LynxElement;
    document.appendChild(root);
    document.buildStaticBlock(root, BLOCK, '');
    const raw = (root.element as unknown as FakeEl).children[1]!;
    expect(staticBlockOwner(raw.id)?.element).toBe(root.element);
    // The document's events find it the same way.
    expect((globalEvents().targetFor(raw.id) as LynxElement).element).toBe(
      root.element,
    );
    expect(staticBlockOwner(999_999)).toBeUndefined();
    // A block whose root no wrapper owns, out of the tree.
    const loose = makeEl('view');
    buildStaticBlock(loose as never, BLOCK, '');
    expect(staticBlockOwner(loose.children[0]!.id)).toBeUndefined();
    vi.stubGlobal('__GetElementByUniqueID', undefined);
    expect(staticBlockOwner(raw.id)).toBeUndefined();
  });
});
