// @vitest-environment jsdom
// cspell:words interp Reproj
//
// Integration harness for the flush-time whitespace normalization pass. It
// drives the REAL main-thread renderer (LynxDocument + LynxElement) against an
// in-memory fake of the native tree — a trimmed clone of teardown.test.ts's
// harness — so Angular's actual create/attach/remove sequence exercises
// LynxElement's positional edge-trimming (processPendingTextNormalization).
//
// Why an integration harness and not renderer.test.ts: the pass needs a real
// text SUBTREE (nested <text> + raw-text leaves) and the end()/flush lifecycle,
// neither of which the InMemoryElement stand-in in renderer.test.ts has.
//
// Reading the displayed text: a raw-text is created via __CreateRawText (which
// seeds FakeEl.text with the collapsed value) and the pass writes the trimmed
// DISPLAY via __SetAttribute('text', …) (which lands in FakeEl.attrs) — but only
// when it differs from the current value. So the effective on-screen text is
// `attrs['text'] ?? text` (see leafText).
import '@angular/compiler';
import {
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  provideZonelessChangeDetection,
  RendererFactory2,
  signal,
  type Type,
  ViewEncapsulation,
  ɵɵadvance,
  ɵɵdefineComponent,
  ɵɵelementEnd,
  ɵɵelementStart,
  ɵɵtext,
  ɵɵtextInterpolate,
  ɵɵtextInterpolate1,
  ɵɵtextInterpolate2,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LynxDocument } from '../lynx-document';
import { setPageElementRef } from '../lynx-document/page-ref';
import {
  LynxElement,
  processPendingAttributeRemovals,
  processPendingRemovals,
  processPendingTextNormalization,
} from '../lynx-element';
import { markFirstRenderComplete } from '../lynx-render-lifecycle';
import type { FakeNativeGlobal } from '../testing/fake-native-global';
import { LynxRendererFactory2 } from './lynx-renderer-factory2';
import { LYNX_DOCUMENT } from './token';

type FakeEl = {
  id: number;
  tag: string;
  parent: FakeEl | null;
  children: FakeEl[];
  text?: string;
  attrs: Map<string, unknown>;
  classes: Set<string>;
  hasPaintingNode: boolean;
};

let nextId = 1;
let pageRoot: FakeEl;
let flushCount = 0;
const pendingRemovedSinceFlush = new Set<FakeEl>();

const makeEl = (tag: string, text?: string): FakeEl => ({
  id: nextId++,
  tag,
  parent: null,
  children: [],
  text,
  attrs: new Map(),
  classes: new Set(),
  hasPaintingNode: true,
});

const detach = (child: FakeEl): void => {
  const p = child.parent;
  if (!p) return;
  const i = p.children.indexOf(child);
  if (i >= 0) p.children.splice(i, 1);
  child.parent = null;
};

const installNativeFakes = (): void => {
  nextId = 1;
  flushCount = 0;
  pageRoot = makeEl('page');
  pendingRemovedSinceFlush.clear();

  const g = globalThis as unknown as FakeNativeGlobal<FakeEl>;

  g.__CreatePage = () => pageRoot;
  g.__CreateView = () => makeEl('view');
  g.__CreateText = () => makeEl('text');
  g.__CreateScrollView = () => makeEl('scroll-view');
  g.__CreateImage = () => makeEl('image');
  g.__CreateRawText = (text: string) => makeEl('raw-text', text);
  g.__CreateElement = (tag: string) => makeEl(tag);
  g.__CreateWrapperElement = () => makeEl('wrapper');

  g.__GetElementUniqueID = (n: FakeEl) => n.id;
  g.__GetTag = (n: FakeEl) => n.tag;

  g.__AppendElement = (parent: FakeEl, child: FakeEl) => {
    detach(child);
    parent.children.push(child);
    child.parent = parent;
    pendingRemovedSinceFlush.delete(child);
    return child;
  };
  g.__InsertElementBefore = (parent: FakeEl, child: FakeEl, ref: FakeEl) => {
    detach(child);
    const i = parent.children.indexOf(ref);
    parent.children.splice(i < 0 ? parent.children.length : i, 0, child);
    child.parent = parent;
    pendingRemovedSinceFlush.delete(child);
    return child;
  };
  g.__RemoveElement = (parent: FakeEl, child: FakeEl) => {
    const i = parent.children.indexOf(child);
    if (i >= 0) parent.children.splice(i, 1);
    child.parent = null;
    pendingRemovedSinceFlush.add(child);
    return child;
  };

  g.__GetParent = (n: FakeEl) => n.parent ?? null;
  g.__GetChildren = (n: FakeEl) => n.children.slice();
  g.__FirstElement = (n: FakeEl) => n.children[0] ?? null;
  g.__LastElement = (n: FakeEl) => n.children[n.children.length - 1] ?? null;
  g.__NextElement = (n: FakeEl) => {
    const p = n.parent;
    if (!p) return null;
    const i = p.children.indexOf(n);
    return p.children[i + 1] ?? null;
  };

  g.__SetClasses = (n: FakeEl, s: string | undefined) => {
    n.classes = new Set((s ?? '').split(/\s+/).filter(Boolean));
  };
  g.__GetClasses = (n: FakeEl) => [...n.classes];
  g.__AddClass = (n: FakeEl, name: string) => n.classes.add(name);
  g.__SetAttribute = (n: FakeEl, name: string, value: unknown) =>
    n.attrs.set(name, value);
  g.__GetAttributeByName = (n: FakeEl, name: string) => n.attrs.get(name);
  g.__SetID = (n: FakeEl, id: string) => n.attrs.set('id', id);
  g.__SetDataset = () => {};
  g.__AddInlineStyle = () => {};
  g.__SetInlineStyles = () => {};
  g.__AddEvent = () => {};
  g.__FlushElementTree = () => {
    flushCount++;
    const killSubtree = (n: FakeEl): void => {
      n.hasPaintingNode = false;
      for (const c of n.children) killSubtree(c);
    };
    for (const node of pendingRemovedSinceFlush) killSubtree(node);
    pendingRemovedSinceFlush.clear();
  };
  g.__ElementAnimate = () => {};

  setPageElementRef(pageRoot as unknown as never);
};

/**
 * A raw-text's displayed text: the pass writes trimmed display via
 * __SetAttribute (→ attrs) only when it changes, else the collapsed baked value
 * (→ text) stands — mirroring that both target the same native text property.
 */
const drawsOwnText = (el: FakeEl): boolean =>
  el.tag === 'text' && el.children.length === 0 && el.attrs.has('text');

const leafText = (el: FakeEl): string =>
  (el.attrs.has('text') ? (el.attrs.get('text') as string) : (el.text ?? '')) ??
  '';

/**
 * Raw-text leaves under `el`, in document order, through LIVE painting nodes
 * only (a dead subtree is invisible on-device). A `<text>` with no children
 * draws its own `text` attribute, as iOS and Android do, which a raw-text
 * alone in it folds into (see LynxElement's #folded).
 */
const rawTextLeaves = (el: FakeEl): FakeEl[] => {
  if (drawsOwnText(el)) return [el];
  const out: FakeEl[] = [];
  const walk = (n: FakeEl): void => {
    for (const c of n.children) {
      if (!c.hasPaintingNode) continue;
      if (c.tag === 'raw-text' || drawsOwnText(c)) out.push(c);
      else walk(c);
    }
  };
  walk(el);
  return out;
};

const descendants = (): FakeEl[] => {
  const out: FakeEl[] = [];
  const walk = (n: FakeEl): void => {
    for (const c of n.children) {
      if (!c.hasPaintingNode) continue;
      out.push(c);
      walk(c);
    }
  };
  walk(pageRoot);
  return out;
};

/**
 * The concatenated on-screen text of the single live <text> with `cls`.
 */
const renderedText = (cls: string): string => {
  const roots = descendants().filter((n) => n.classes.has(cls));
  if (roots.length !== 1) {
    throw new Error(`expected exactly one live .${cls}, got ${roots.length}`);
  }
  return rawTextLeaves(roots[0]).map(leafText).join('');
};

const flush = (): Promise<void> =>
  new Promise<void>((resolve) => setTimeout(resolve));

// --- Test components ----------------------------------------------------------

/**
 * Projects <ng-content> into a native <text>, mirroring @blotch/ui wrappers.
 */
@Component({
  selector: 'wrap-text',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<text class="wrap"><ng-content /></text>`,
})
class WrapText {}

/**
 * The flagship-demo regression: three styled runs projected into one <text>.
 */
@Component({
  selector: 'multi-run-host',
  imports: [WrapText],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<wrap-text
    ><text class="a">One </text><text class="b">two</text
    ><text class="c"> three</text></wrap-text
  >`,
})
class MultiRunHost {}

/**
 * A single plain string projected into a <text>.
 */
@Component({
  selector: 'single-run-host',
  imports: [WrapText],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<wrap-text>Hello from Angular</wrap-text>`,
})
class SingleRunHost {}

/**
 * Multi-line prose in a block <text> — the original leading-space bug.
 */
@Component({
  selector: 'prose-host',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: ` <text class="prose"> The quick brown fox </text> `,
})
class ProseHost {}

/**
 * Runs driven by a signal via @for — lets one component test every run combo.
 */
@Component({
  selector: 'dynamic-runs-host',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<text class="dyn">
    @for (r of runs(); track $index) {
      <text>{{ r }}</text>
    }
  </text>`,
})
class DynamicRunsHost {
  readonly runs = signal<string[]>([]);
}

/**
 * A single interpolated run — value carries edge whitespace at runtime.
 */
@Component({
  selector: 'interp-host',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<text class="interp">{{ label() }}</text>`,
})
class InterpHost {
  readonly label = signal('');
}

/**
 * The multi-run text wrapped in an @if, to exercise remount (recreate).
 */
@Component({
  selector: 'toggle-host',
  imports: [WrapText],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `@if (show()) {
    <wrap-text
      ><text class="a">One </text><text class="b">two</text
      ><text class="c"> three</text></wrap-text
    >
  }`,
})
class ToggleHost {
  readonly show = signal(true);
}

/**
 * Gives `type` the definition Angular's compiler writes for a component, with
 * its template function as the build plugin's lone-texts.ts leaves it: the
 * text node of a `<text>` holding only an interpolation taken out, and the
 * interpolation, as Angular compiled it, writing the `<text>`. These tests
 * compile their other templates with JIT, which the plugin never sees.
 */
const defineCompiled = <T>(
  type: Type<T>,
  definition: Omit<Parameters<typeof ɵɵdefineComponent<T>>[0], 'type'>,
): void => {
  Object.assign(type, {
    ɵfac: () => new type(),
    ɵcmp: ɵɵdefineComponent({ ...definition, type }),
  });
};

/**
 * `<text class="lone">{{ label() }}</text>`, as the build plugin compiles it.
 */
class LoneHost {
  readonly label = signal<string | null>('');
}
defineCompiled(LoneHost, {
  selectors: [['lone-host']],
  decls: 2,
  vars: 1,
  consts: [[1, 'lone']],
  template: (rf, ctx) => {
    if (rf & 1) {
      ɵɵelementStart(0, 'text', 0);
      ɵɵelementEnd();
    }
    if (rf & 2) {
      ɵɵtextInterpolate(ctx.label());
    }
  },
  encapsulation: ViewEncapsulation.None,
});

/**
 * `<text class="lone">Done: {{ done() }} of {{ total() }}</text>`, as the
 * build plugin compiles it: text around the values, and two of them (#1027).
 */
class LabelHost {
  readonly done = signal<number | null>(1);
  readonly total = signal(3);
}
defineCompiled(LabelHost, {
  selectors: [['label-host']],
  decls: 2,
  vars: 2,
  consts: [[1, 'lone']],
  template: (rf, ctx) => {
    if (rf & 1) {
      ɵɵelementStart(0, 'text', 0);
      ɵɵelementEnd();
    }
    if (rf & 2) {
      ɵɵtextInterpolate2('Done: ', ctx.done(), ' of ', ctx.total());
    }
  },
  encapsulation: ViewEncapsulation.None,
});

/**
 * `<wrap-text><text class="inner">{{ label() }}</text></wrap-text>`: a lone
 * text projected into another <text>, where it can't be the <text>'s
 * attribute.
 */
class ProjectedLoneHost {
  readonly label = signal('');
}
defineCompiled(ProjectedLoneHost, {
  selectors: [['projected-lone-host']],
  decls: 3,
  vars: 1,
  consts: [[1, 'inner']],
  template: (rf, ctx) => {
    if (rf & 1) {
      ɵɵelementStart(0, 'wrap-text');
      ɵɵelementStart(1, 'text', 0);
      ɵɵelementEnd();
      ɵɵelementEnd();
    }
    if (rf & 2) {
      ɵɵadvance();
      ɵɵtextInterpolate(ctx.label());
    }
  },
  dependencies: [WrapText],
  encapsulation: ViewEncapsulation.None,
});

/**
 * `<text class="outer">A<text class="inner"> {{ label() }} </text>C</text>`,
 * as the build plugin compiles it: the inner text's whitespace comes with
 * its value.
 */
class SpacedLoneHost {
  readonly label = signal<string | null>('B');
}
defineCompiled(SpacedLoneHost, {
  selectors: [['spaced-lone-host']],
  decls: 5,
  vars: 1,
  consts: [
    [1, 'outer'],
    [1, 'inner'],
  ],
  template: (rf, ctx) => {
    if (rf & 1) {
      ɵɵelementStart(0, 'text', 0);
      ɵɵtext(1, 'A');
      ɵɵelementStart(2, 'text', 1);
      ɵɵelementEnd();
      ɵɵtext(4, 'C');
      ɵɵelementEnd();
    }
    if (rf & 2) {
      ɵɵadvance(2);
      ɵɵtextInterpolate1(' ', ctx.label(), ' ');
    }
  },
  encapsulation: ViewEncapsulation.None,
});

describe('inline text whitespace normalization', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  beforeEach(() => {
    vi.stubGlobal('__MAIN_THREAD__', true);
    installNativeFakes();
    // Without this, end() skips __FlushElementTree() (first-render latch) and the
    // painting model never fires — see teardown.test.ts's note.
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
  });

  it('preserves the spaces between adjacent projected runs (One two three)', () => {
    // The regression: blanket per-node trimming rendered "Onetwothree".
    const fixture = TestBed.createComponent(MultiRunHost);
    fixture.detectChanges();
    expect(renderedText('wrap')).toBe('One two three');
  });

  it('collapses a space shared across a run boundary to one', () => {
    const fixture = TestBed.createComponent(DynamicRunsHost);
    fixture.componentInstance.runs.set(['One ', ' two']);
    fixture.detectChanges();
    expect(renderedText('dyn')).toBe('One two');
  });

  it('trims the leading edge of the first run and trailing edge of the last', () => {
    const fixture = TestBed.createComponent(DynamicRunsHost);
    fixture.componentInstance.runs.set([' One ', 'two ']);
    fixture.detectChanges();
    expect(renderedText('dyn')).toBe('One two');
  });

  // A run that collapses to '' (e.g. an interpolated/@for value that is only
  // whitespace, or a genuinely empty string) contributes no inline box. It must
  // not swallow the boundary-space state carried from the run before it, or
  // claim an edge trim in place of the real first/last run — regression coverage
  // for a bug where the pass derived that state from the (now-empty) leaf itself.
  it('carries the boundary space across a whitespace-only middle run', () => {
    const fixture = TestBed.createComponent(DynamicRunsHost);
    fixture.componentInstance.runs.set(['A ', ' ', ' B']);
    fixture.detectChanges();
    expect(renderedText('dyn')).toBe('A B');
  });

  it('carries the boundary space across a genuinely empty middle run', () => {
    const fixture = TestBed.createComponent(DynamicRunsHost);
    fixture.componentInstance.runs.set(['A ', '', ' B']);
    fixture.detectChanges();
    expect(renderedText('dyn')).toBe('A B');
  });

  it('trims the trailing edge past a whitespace-only trailing run', () => {
    const fixture = TestBed.createComponent(DynamicRunsHost);
    fixture.componentInstance.runs.set(['x ', ' ']);
    fixture.detectChanges();
    expect(renderedText('dyn')).toBe('x');
  });

  it('trims the leading edge past a whitespace-only leading run', () => {
    const fixture = TestBed.createComponent(DynamicRunsHost);
    fixture.componentInstance.runs.set([' ', ' x']);
    fixture.detectChanges();
    expect(renderedText('dyn')).toBe('x');
  });

  it('leaves a single clean projected run untouched', () => {
    const fixture = TestBed.createComponent(SingleRunHost);
    fixture.detectChanges();
    expect(renderedText('wrap')).toBe('Hello from Angular');
  });

  it('trims a single multi-line prose run (the original leading-space bug)', () => {
    const fixture = TestBed.createComponent(ProseHost);
    fixture.detectChanges();
    expect(renderedText('prose')).toBe('The quick brown fox');
  });

  it('re-normalizes an interpolated run when its value changes', () => {
    const fixture = TestBed.createComponent(InterpHost);
    fixture.componentInstance.label.set(' hi ');
    fixture.detectChanges();
    expect(renderedText('interp')).toBe('hi');

    fixture.componentInstance.label.set(' goodbye ');
    fixture.detectChanges();
    expect(renderedText('interp')).toBe('goodbye');
  });

  it('re-normalizes projected runs after an @if remount', async () => {
    const fixture = TestBed.createComponent(ToggleHost);
    fixture.detectChanges();
    expect(renderedText('wrap')).toBe('One two three');

    fixture.componentInstance.show.set(false);
    fixture.detectChanges();
    await flush();
    fixture.componentInstance.show.set(true);
    fixture.detectChanges();
    await flush();

    // The subtree's painting nodes died while hidden; recreate-on-remount rebuilds
    // them and the pass re-derives the display — still "One two three", not
    // "Onetwothree" and not blank.
    expect(renderedText('wrap')).toBe('One two three');
  });

  it('restores a trimmed trailing space when a run stops being last', () => {
    // Proves #rawText is load-bearing: "a " renders "a" while alone (trailing
    // trimmed as the last run), then its space must come BACK when "b" is added
    // after it — impossible from the trimmed display alone.
    const fixture = TestBed.createComponent(DynamicRunsHost);
    fixture.componentInstance.runs.set(['a ']);
    fixture.detectChanges();
    expect(renderedText('dyn')).toBe('a');

    fixture.componentInstance.runs.set(['a ', 'b']);
    fixture.detectChanges();
    expect(renderedText('dyn')).toBe('a b');
  });

  it('re-trims survivors when a middle run is removed', () => {
    const fixture = TestBed.createComponent(DynamicRunsHost);
    fixture.componentInstance.runs.set(['A ', 'B ', 'C ']);
    fixture.detectChanges();
    expect(renderedText('dyn')).toBe('A B C');

    fixture.componentInstance.runs.set(['A ', 'C ']);
    fixture.detectChanges();
    expect(renderedText('dyn')).toBe('A C');
  });

  it('normalizes within the same flush — correct after one detectChanges, no async', () => {
    const fixture = TestBed.createComponent(MultiRunHost);
    const before = flushCount;
    fixture.detectChanges();
    // No await: the pass runs inside end(), before __FlushElementTree, so the
    // display is already correct in the same paint (no second flush needed).
    expect(renderedText('wrap')).toBe('One two three');
    expect(flushCount).toBeGreaterThan(before);
  });

  it('writes a run alone in its text once, already trimmed, when its value changes', () => {
    const fixture = TestBed.createComponent(InterpHost);
    fixture.componentInstance.label.set(' hi ');
    fixture.detectChanges();
    const writes: unknown[] = [];
    const set = (globalThis as any).__SetAttribute;
    vi.stubGlobal(
      '__SetAttribute',
      (n: FakeEl, name: string, value: unknown) => {
        // The run's own, or its <text>'s, which it's folded into (see
        // LynxElement's #folded).
        if (name === 'text' && (n.tag === 'raw-text' || n.tag === 'text')) {
          writes.push(value);
        }
        set(n, name, value);
      },
    );

    fixture.componentInstance.label.set(' goodbye ');
    fixture.detectChanges();

    // Not the untrimmed text and then the pass's trimmed one (issue #878).
    expect(writes).toEqual(['goodbye']);
    expect(renderedText('interp')).toBe('goodbye');
  });

  describe('a run that was alone in its text when its value was set', () => {
    /**
     * A <text> on the page with one empty run in it. A run set while it's
     * the text's only child is trimmed as a whole context (see LynxElement's
     * #setRawText); whatever joins it or leaves it later in the cycle queues
     * the pass, which starts again from its raw value.
     */
    const build = () => {
      const doc = new LynxDocument();
      doc.createRootElement();
      const textRoot = doc.createElement('text') as any;
      textRoot.setAttribute('class', 'solo');
      const run = doc.createText('') as any;
      textRoot.appendChild(run);
      doc.page.appendChild(textRoot);
      processPendingTextNormalization();
      return { doc, textRoot, run };
    };

    it('gives back its trailing space when a run is put after it in the same cycle', () => {
      const { doc, textRoot, run } = build();

      // Trimmed as its whole line, written at the end of the cycle (see
      // LynxElement's #pendingFoldedText).
      run.setAttribute('text', ' a ');
      textRoot.appendChild(doc.createText(' b'));
      processPendingTextNormalization();

      expect(renderedText('solo')).toBe('a b');
    });

    it('is trimmed by the pass when it sits in a nested text', () => {
      const { doc, textRoot } = build();
      const inner = doc.createElement('text') as any;
      const run = doc.createText('') as any;
      inner.appendChild(run);
      textRoot.appendChild(inner);
      processPendingTextNormalization();

      run.setAttribute('text', ' c ');
      processPendingTextNormalization();

      expect(renderedText('solo')).toBe('c');
    });

    it('is taken off native when its text is removed', () => {
      const { textRoot, run } = build();
      run.setAttribute('text', ' a ');

      run.removeAttribute('text');
      // In end()'s order.
      processPendingAttributeRemovals();
      processPendingTextNormalization();

      // Alone in its <text>, the run is the <text>'s `text` attribute (see
      // LynxElement's #folded), which shows nothing, as a removed raw-text's
      // text did.
      expect((textRoot.element as FakeEl).attrs.get('text')).toBe('');
      expect(renderedText('solo')).toBe('');
    });

    it('is taken off native when its text is removed beside another run', () => {
      const { doc, textRoot, run } = build();
      textRoot.appendChild(doc.createText('b'));
      run.setAttribute('text', ' a ');

      run.removeAttribute('text');
      processPendingTextNormalization();
      processPendingAttributeRemovals();

      expect((run.element as FakeEl).attrs.get('text')).toBeNull();
    });
  });

  it('preserves a non-breaking space at the edge (escape hatch)', () => {
    const fixture = TestBed.createComponent(InterpHost);
    fixture.componentInstance.label.set('\u00A0hi');
    fixture.detectChanges();
    expect(renderedText('interp')).toBe('\u00A0hi');
  });

  describe('recreate-on-remount (created and destroyed in the same cycle)', () => {
    // Normalization is SKIPPED for a subtree that is #paintingDead this cycle
    // (see commitPendingTextNormalization) \u2014 necessarily, since its native refs
    // are gone. If a multi-run <text> is created AND torn down within the SAME
    // cycle, before it is ever normalized even once, its raw-text leaves keep
    // their raw, UNTRIMMED #text. #recreateSubtree bakes whatever #text
    // currently holds into the rebuilt native ref on a later re-show, so without
    // re-enqueueing each recreated leaf the remounted text stays wrong forever
    // (concretely: the untrimmed leading space on a middle/last run never gets a
    // chance to collapse against its predecessor, producing a double space).
    //
    // Driven at the LynxDocument/LynxElement level, not TestBed: reproducing
    // "created and removed in the exact same change-detection cycle" needs
    // finer control than per-tick TestBed cycles give (each signal .set() +
    // detectChanges() here is its own cycle, so content is always normalized at
    // least once before any removal \u2014 this scenario needs both to land in one).
    it('re-normalizes a multi-run text torn down before its first normalization', () => {
      const doc = new LynxDocument();
      doc.createRootElement();

      const textRoot = doc.createElement('text') as any;
      textRoot.setAttribute('class', 'wrap');
      const runA = doc.createText('One ') as any;
      const runB = doc.createText(' two') as any;
      textRoot.appendChild(runA);
      textRoot.appendChild(runB);

      const host = doc.createElement('view') as any;
      host.appendChild(textRoot);
      doc.page.appendChild(host);
      host.remove();

      // One end()-equivalent cycle: removals mark the whole host subtree
      // #paintingDead (host, textRoot, runA, runB) BEFORE normalization runs, so
      // the drain must skip it \u2014 runA/runB's #text stays raw and untrimmed.
      processPendingRemovals();
      processPendingTextNormalization();
      (globalThis as any).__FlushElementTree();

      // Later cycle: re-show the SAME host instance \u2014 the recreate-on-remount
      // path (see teardown.test.ts's ReprojSlot for the Angular-driven
      // equivalent of this same shape).
      doc.page.appendChild(host);
      processPendingRemovals();
      processPendingTextNormalization();
      (globalThis as any).__FlushElementTree();

      expect(renderedText('wrap')).toBe('One two');
    });
  });

  describe('a run alone in its <text> (folded into its text attribute)', () => {
    // A raw-text alone in a <text> is drawn as the <text>'s `text`
    // attribute, with no native raw-text (see LynxElement's #folded), as
    // React Lynx compiles `<text>{value}</text>`. It takes a native raw-text
    // as soon as it isn't alone: these check the native tree stays what
    // Angular's tree says it is through each way that happens.

    /**
     * A `<text>` on the page holding one run, ` hello `, folded into it.
     */
    const setup = () => {
      const doc = new LynxDocument();
      doc.createRootElement();
      const textRoot = doc.createElement('text') as any;
      textRoot.setAttribute('class', 'solo');
      const run = doc.createText(' hello ') as any;
      textRoot.appendChild(run);
      doc.page.appendChild(textRoot);
      processPendingTextNormalization();
      return { doc, textRoot, run, native: textRoot.element as FakeEl };
    };
    const cycle = () => {
      processPendingRemovals();
      processPendingAttributeRemovals();
      processPendingTextNormalization();
      (globalThis as any).__FlushElementTree();
    };
    const childTexts = (el: FakeEl) =>
      el.children.map((c) => `${c.tag}:${leafText(c)}`);

    it('makes no native raw-text, and gives the <text> the trimmed text', () => {
      const created = vi.fn(globalThis.__CreateRawText);
      vi.stubGlobal('__CreateRawText', created);
      const { native } = setup();

      expect(created).not.toHaveBeenCalled();
      expect(native.children).toEqual([]);
      expect(native.attrs.get('text')).toBe('hello');
      expect(renderedText('solo')).toBe('hello');
    });

    it('is folded by an insert before nothing too', () => {
      const doc = new LynxDocument();
      doc.createRootElement();
      const textRoot = doc.createElement('text') as any;
      textRoot.insertBefore(doc.createText(' end '), null);
      doc.page.appendChild(textRoot);
      cycle();
      const native = textRoot.element as FakeEl;
      expect(native.children).toEqual([]);
      expect(native.attrs.get('text')).toBe('end');
    });

    it('is folded again when Angular puts it back in the cycle it took it out', () => {
      const doc = new LynxDocument();
      doc.createRootElement();
      const textRoot = doc.createElement('text') as any;
      const run = doc.createText('back') as any;
      run.remove();
      textRoot.appendChild(run);
      doc.page.appendChild(textRoot);
      cycle();
      const native = textRoot.element as FakeEl;
      expect(native.children).toEqual([]);
      expect(native.attrs.get('text')).toBe('back');
    });

    it('writes a new value to the <text>', () => {
      const { run, native } = setup();
      run.setAttribute('text', ' bye ');
      cycle();
      expect(native.attrs.get('text')).toBe('bye');
      expect(native.children).toEqual([]);
    });

    it('takes a native raw-text, before it, when a run is appended after it', () => {
      const { doc, textRoot, native } = setup();
      textRoot.appendChild(doc.createText(' world'));
      cycle();
      expect(native.attrs.get('text')).toBeNull();
      // The pass moves the space between them to the first.
      expect(childTexts(native)).toEqual(['raw-text:hello ', 'raw-text:world']);
      expect(renderedText('solo')).toBe('hello world');
    });

    it('gives its <text> no text in a flush where it unfolds', () => {
      // Lynx keeps an element's attribute writes until the flush, a reset
      // doesn't take a value out, and at the flush a <text> with children
      // hands its `text` to its first raw-text: a value written while the
      // run was folded would overwrite the run put before it (see
      // LynxElement's #pendingFoldedText).
      const writes: unknown[] = [];
      const set = (globalThis as any).__SetAttribute;
      vi.stubGlobal(
        '__SetAttribute',
        (n: FakeEl, name: string, value: unknown) => {
          if (n.tag === 'text' && name === 'text') writes.push(value);
          set(n, name, value);
        },
      );
      const doc = new LynxDocument();
      doc.createRootElement();
      const textRoot = doc.createElement('text') as any;
      textRoot.setAttribute('class', 'solo');
      const run = doc.createText('hello') as any;
      textRoot.appendChild(run);
      run.setAttribute('text', 'hello');
      doc.page.appendChild(textRoot);
      textRoot.insertBefore(doc.createText('say '), run);
      cycle();

      expect(writes.filter((value) => value != null)).toEqual([]);
      expect(renderedText('solo')).toBe('say hello');
    });

    it('takes a native raw-text, after it, when a run is inserted before it', () => {
      const { doc, textRoot, run, native } = setup();
      textRoot.insertBefore(doc.createText('say '), run);
      cycle();
      expect(childTexts(native)).toEqual(['raw-text:say ', 'raw-text:hello']);
      expect(renderedText('solo')).toBe('say hello');
    });

    it('takes a native raw-text when its <text> goes in another text', () => {
      const { doc, textRoot, native } = setup();
      const outer = doc.createElement('text') as any;
      outer.setAttribute('class', 'outer');
      doc.page.appendChild(outer);
      outer.appendChild(textRoot);
      cycle();
      // An inline text draws its children, and not a `text` attribute, on
      // Android.
      expect(native.attrs.get('text')).toBeNull();
      expect(childTexts(native)).toEqual(['raw-text:hello']);
      expect(renderedText('outer')).toBe('hello');
    });

    it('stays folded in a <text> put in a <view>', () => {
      const { doc, textRoot, native } = setup();
      const box = doc.createElement('view') as any;
      doc.page.appendChild(box);
      box.appendChild(textRoot);
      cycle();
      expect(native.children).toEqual([]);
      expect(native.attrs.get('text')).toBe('hello');
    });

    it('moves to another <text> as a native raw-text', () => {
      const { doc, run, native } = setup();
      const other = doc.createElement('text') as any;
      other.setAttribute('class', 'other');
      doc.page.appendChild(other);
      other.appendChild(run);
      cycle();
      expect(native.attrs.get('text')).toBeNull();
      expect(native.children).toEqual([]);
      expect(renderedText('solo')).toBe('');
      expect(renderedText('other')).toBe('hello');
    });

    it('empties the <text> when it is removed, and is drawn again when it comes back', () => {
      const { textRoot, run, native } = setup();
      run.remove();
      cycle();
      expect(native.attrs.get('text')).toBeNull();
      expect(native.children).toEqual([]);

      textRoot.appendChild(run);
      cycle();
      expect(renderedText('solo')).toBe('hello');
    });

    it('is rebuilt as a native raw-text when its <text> comes back after a removal', () => {
      const { doc, textRoot } = setup();
      textRoot.remove();
      cycle();
      doc.page.appendChild(textRoot);
      cycle();
      const fresh = textRoot.element as FakeEl;
      expect(childTexts(fresh)).toEqual(['raw-text:hello']);
      expect(renderedText('solo')).toBe('hello');
    });

    it('takes a native raw-text when something reads its native element', () => {
      const { run, native } = setup();
      const ref = run.element as FakeEl;
      expect(ref.tag).toBe('raw-text');
      expect(native.attrs.get('text')).toBeNull();
      expect(native.children).toEqual([ref]);
      expect(run.uniqueId).toBe(ref.id);
      expect(renderedText('solo')).toBe('hello');
    });

    it('keeps a text set before it goes in a parent for the parent', () => {
      const doc = new LynxDocument();
      doc.createRootElement();
      const run = doc.createText('') as any;
      run.setAttribute('text', ' early ');
      const textRoot = doc.createElement('text') as any;
      textRoot.setAttribute('class', 'early');
      textRoot.appendChild(run);
      doc.page.appendChild(textRoot);
      cycle();
      expect((textRoot.element as FakeEl).attrs.get('text')).toBe('early');
    });

    it('takes a native raw-text when something asks for its unique id', () => {
      const { run, native } = setup();
      const id = run.uniqueId;
      expect(native.children.map((c) => c.id)).toEqual([id]);
    });

    it('folds and is made with no text once its text was removed', () => {
      const doc = new LynxDocument();
      doc.createRootElement();
      const textRoot = doc.createElement('text') as any;
      const run = doc.createText('gone') as any;
      run.setAttribute('text', null);
      textRoot.appendChild(run);
      doc.page.appendChild(textRoot);
      cycle();
      const native = textRoot.element as FakeEl;
      // Its removal reached the <text> at the end of the cycle, and the
      // normalization pass shows nothing for it.
      expect(native.attrs.get('text')).toBe('');
      expect((run.element as FakeEl).text).toBe('');
    });

    it('is made with no text in no tree once its text was removed', () => {
      const run = new LynxDocument().createText('gone') as any;
      run.setAttribute('text', null);
      expect((run.element as FakeEl).text).toBe('');
    });

    it('has no next sibling', () => {
      const { run } = setup();
      expect(run.nextSibling()).toBeNull();
      expect(run.parentNode()).not.toBeNull();
    });

    it('is not folded into a <text> that holds a run already', () => {
      const doc = new LynxDocument();
      doc.createRootElement();
      const textRoot = doc.createElement('text') as any;
      textRoot.setAttribute('class', 'two');
      textRoot.appendChild(doc.createText('a'));
      textRoot.appendChild(doc.createText('b'));
      doc.page.appendChild(textRoot);
      cycle();
      const native = textRoot.element as FakeEl;
      // The first was folded until the second came.
      expect(native.attrs.get('text')).toBeNull();
      expect(childTexts(native)).toEqual(['raw-text:a', 'raw-text:b']);
    });

    it('is taken out of no tree when it was never put in one', () => {
      const created = vi.fn(globalThis.__CreateRawText);
      vi.stubGlobal('__CreateRawText', created);
      const doc = new LynxDocument();
      doc.createRootElement();
      const run = doc.createText('loose') as any;
      run.remove();
      cycle();
      expect(created).not.toHaveBeenCalled();
    });

    it("draws an Angular interpolation as its <text>'s attribute", () => {
      const fixture = TestBed.createComponent(InterpHost);
      fixture.componentInstance.label.set(' hi ');
      fixture.detectChanges();
      const native = descendants().find((n) => n.classes.has('interp'))!;
      expect(native.children).toEqual([]);
      expect(native.attrs.get('text')).toBe('hi');
    });
  });

  describe("a <text>'s lone text (the build plugin's interpolation)", () => {
    /**
     * The build plugin compiles `<text>{{ value }}</text>` to an
     * interpolation writing its <text>, with no text node (its
     * lone-texts.ts). The
     * <text> draws it as its `text` attribute, with no child, and as the
     * folded run it would have been as soon as it can't (see LynxElement's
     * #loneText).
     */
    const cycle = () => {
      processPendingRemovals();
      processPendingAttributeRemovals();
      processPendingTextNormalization();
      (globalThis as any).__FlushElementTree();
    };
    const childTexts = (el: FakeEl) =>
      el.children.map((c) => `${c.tag}:${leafText(c)}`);
    const native = (cls: string) =>
      descendants().find((n) => n.classes.has(cls))!;

    it("is the <text>'s text attribute, collapsed and trimmed, with no child", () => {
      const created = vi.fn(globalThis.__CreateRawText);
      vi.stubGlobal('__CreateRawText', created);
      const fixture = TestBed.createComponent(LoneHost);
      fixture.componentInstance.label.set('  hello \n world ');
      fixture.detectChanges();

      expect(created).not.toHaveBeenCalled();
      expect(native('lone').children).toEqual([]);
      expect(native('lone').attrs.get('text')).toBe('hello world');
    });

    it('is text around values, and several values, with no child', () => {
      const created = vi.fn(globalThis.__CreateRawText);
      vi.stubGlobal('__CreateRawText', created);
      const fixture = TestBed.createComponent(LabelHost);
      fixture.detectChanges();
      expect(created).not.toHaveBeenCalled();
      expect(native('lone').children).toEqual([]);
      expect(native('lone').attrs.get('text')).toBe('Done: 1 of 3');

      fixture.componentInstance.done.set(2);
      fixture.detectChanges();
      expect(native('lone').attrs.get('text')).toBe('Done: 2 of 3');

      fixture.componentInstance.total.set(4);
      fixture.detectChanges();
      expect(native('lone').attrs.get('text')).toBe('Done: 2 of 4');

      // A null value shows nothing, between the text around it.
      fixture.componentInstance.done.set(null);
      fixture.detectChanges();
      expect(native('lone').attrs.get('text')).toBe('Done: of 4');
      expect(created).not.toHaveBeenCalled();
    });

    it('writes each new value, and nothing for null', () => {
      const fixture = TestBed.createComponent(LoneHost);
      fixture.componentInstance.label.set('one');
      fixture.detectChanges();
      fixture.componentInstance.label.set('two');
      fixture.detectChanges();
      expect(native('lone').attrs.get('text')).toBe('two');

      fixture.componentInstance.label.set(null);
      fixture.detectChanges();
      expect(native('lone').attrs.get('text')).toBe('');
    });

    it('becomes a run before a child put in its <text>, and is written there', () => {
      // Nothing in a compiled template puts a child beside it, but code can.
      const writes: unknown[] = [];
      const set = (globalThis as any).__SetAttribute;
      vi.stubGlobal(
        '__SetAttribute',
        (n: FakeEl, name: string, value: unknown) => {
          if (n.tag === 'text' && name === 'text' && n.classes.has('lone')) {
            writes.push(value);
          }
          set(n, name, value);
        },
      );
      const fixture = TestBed.createComponent(LoneHost);
      fixture.componentInstance.label.set('say ');
      fixture.detectChanges();
      const lone = LynxElement.byUniqueId(native('lone').id)!;
      fixture.componentInstance.label.set('say');
      fixture.detectChanges();
      writes.length = 0;
      fixture.componentInstance.label.set('said');
      lone.appendChild(
        TestBed.inject(LYNX_DOCUMENT).createText(' more') as LynxElement,
      );
      fixture.detectChanges();

      // Its new text never reached the <text> as its attribute, which a
      // child would have handed to its first raw-text at the flush (see
      // LynxElement's #pendingFoldedText).
      expect(writes.filter((value) => value != null)).toEqual([]);
      expect(childTexts(native('lone'))).toEqual([
        'raw-text:said',
        'raw-text: more',
      ]);
      expect(renderedText('lone')).toBe('said more');

      // And it goes on being the run's.
      fixture.componentInstance.label.set('says');
      fixture.detectChanges();
      expect(renderedText('lone')).toBe('says more');
    });

    // createComponent(…, { hostElement }) empties the <text> it's given, as
    // the web's `textContent = ''` takes its text node out.
    it('goes when its <text> is emptied, and its value with it', () => {
      const fixture = TestBed.createComponent(LoneHost);
      fixture.componentInstance.label.set('old');
      fixture.detectChanges();
      const lone = LynxElement.byUniqueId(native('lone').id)!;

      lone.removeChildren();
      cycle();
      expect(renderedText('lone')).toBe('');

      // Angular's binding goes on writing the text, which isn't drawn.
      fixture.componentInstance.label.set('new');
      fixture.detectChanges();
      expect(renderedText('lone')).toBe('');
    });

    it('is the first run when its <text> has a child already', () => {
      const doc = new LynxDocument();
      doc.createRootElement();
      const lone = doc.createElement('text') as any;
      lone.setAttribute('class', 'solo');
      doc.page.appendChild(lone);
      lone.appendChild(doc.createText(' after'));
      lone.setLoneText('first');
      cycle();
      expect(childTexts(lone.element as FakeEl)).toEqual([
        'raw-text:first',
        'raw-text: after',
      ]);
      expect(renderedText('solo')).toBe('first after');
    });

    it('is a run of the text its <text> is projected into', () => {
      const fixture = TestBed.createComponent(ProjectedLoneHost);
      fixture.componentInstance.label.set(' inside ');
      fixture.detectChanges();
      // An inline text draws its children, and not a `text` attribute, on
      // Android.
      expect(native('inner').attrs.get('text') ?? null).toBeNull();
      expect(childTexts(native('inner'))).toEqual(['raw-text:inside']);
      expect(renderedText('wrap')).toBe('inside');
    });

    it('keeps the spaces around its value beside the runs of another text', () => {
      const fixture = TestBed.createComponent(SpacedLoneHost);
      fixture.detectChanges();
      expect(renderedText('outer')).toBe('A B C');

      // An interpolation of null shows the spaces around it alone.
      fixture.componentInstance.label.set(null);
      fixture.detectChanges();
      expect(renderedText('outer')).toBe('A C');
    });

    it('loses the spaces around its value alone in its <text>', () => {
      const doc = new LynxDocument();
      doc.createRootElement();
      const renderer = TestBed.inject(RendererFactory2).createRenderer(
        null,
        null,
      );
      const lone = doc.createElement('text') as any;
      doc.page.appendChild(lone);
      renderer.setValue(lone, ' B ');
      cycle();
      expect((lone.element as FakeEl).attrs.get('text')).toBe('B');
    });

    it('becomes a run when its <text> goes in another text', () => {
      const doc = new LynxDocument();
      doc.createRootElement();
      const lone = doc.createElement('text') as any;
      lone.setAttribute('class', 'solo');
      doc.page.appendChild(lone);
      lone.setLoneText(' hi ');
      cycle();
      expect((lone.element as FakeEl).attrs.get('text')).toBe('hi');

      const outer = doc.createElement('text') as any;
      outer.setAttribute('class', 'outer');
      doc.page.appendChild(outer);
      outer.appendChild(lone);
      cycle();
      expect((lone.element as FakeEl).attrs.get('text')).toBeNull();
      expect(childTexts(lone.element as FakeEl)).toEqual(['raw-text:hi']);
      expect(renderedText('outer')).toBe('hi');
    });

    it('is a run from the start in a <text> that is in another text', () => {
      const doc = new LynxDocument();
      doc.createRootElement();
      const outer = doc.createElement('text') as any;
      outer.setAttribute('class', 'outer');
      doc.page.appendChild(outer);
      const lone = doc.createElement('text') as any;
      outer.appendChild(lone);
      lone.setLoneText('a ');
      lone.setLoneText('b ');
      cycle();
      expect(childTexts(lone.element as FakeEl)).toEqual(['raw-text:b']);
      expect(renderedText('outer')).toBe('b');
    });

    it('is drawn again on the <text> rebuilt after a removal', () => {
      const doc = new LynxDocument();
      doc.createRootElement();
      const lone = doc.createElement('text') as any;
      lone.setAttribute('class', 'solo');
      doc.page.appendChild(lone);
      lone.setLoneText('back');
      cycle();
      const old = lone.element as FakeEl;
      lone.remove();
      cycle();
      // Given while it's out, it's written to the rebuilt <text>.
      lone.setLoneText('back again');
      cycle();
      doc.page.appendChild(lone);
      cycle();
      const fresh = lone.element as FakeEl;
      expect(fresh).not.toBe(old);
      expect(fresh.children).toEqual([]);
      expect(fresh.attrs.get('text')).toBe('back again');
    });

    it('is trimmed again when an interpolation writes over a text set as it is', () => {
      const doc = new LynxDocument();
      doc.createRootElement();
      const lone = doc.createElement('text') as LynxElement;
      doc.page.appendChild(lone);
      lone.setLoneText(' a ');
      cycle();
      // A main-thread script's or Renderer2's `text`, drawn as written.
      lone.setAttribute('text', ' as written ');
      cycle();
      expect((lone.element as unknown as FakeEl).attrs.get('text')).toBe(
        ' as written ',
      );

      lone.setLoneText(' b ');
      cycle();
      expect((lone.element as unknown as FakeEl).attrs.get('text')).toBe('b');
    });

    it('needs no normalization pass when its <text> goes in a <view>', () => {
      const doc = new LynxDocument();
      doc.createRootElement();
      const box = doc.createElement('view') as any;
      doc.page.appendChild(box);
      const lone = doc.createElement('text') as any;
      lone.setLoneText(' x ');
      box.appendChild(lone);
      cycle();
      expect((lone.element as FakeEl).attrs.get('text')).toBe('x');
    });
  });
});
