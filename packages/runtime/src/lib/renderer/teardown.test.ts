// @vitest-environment jsdom
// cspell:words reproj bkinner rawtext regs relinks tappy
//
// Integration harness that drives the REAL main-thread renderer path
// (LynxDocument + LynxElement) against an in-memory fake of the native element
// tree that models BOTH Lynx layers — the fiber tree AND the painting layer
// (see the FakeEl model note below). This lets Angular's actual view-teardown
// sequence exercise LynxElement.remove()/appendChild() so we can regression-test:
//
//   1. Destroying an @if block that contains a native <overlay> fully removes
//      that subtree from the native tree (no orphaned overlay window, no leak).
//   2. A bare <ng-content> inside an @if re-RENDERS its content on re-show: the
//      projected root's painting node died while hidden, so LynxElement rebuilds
//      it (and its nested children) from cache (the LynxTransition shape).
//   3. A component whose @if wraps its OWN element around <ng-content>
//      (`@if{ <view><ng-content/></view> }`, the tabs/accordion shape) ALSO
//      re-renders on re-show — including across repeated collapse/expand cycles.
//      This is the "empty wrapper on the 2nd expand" device bug: the consumer's
//      projected content is recycled with the removed wrapper, its painting node
//      is destroyed at flush, and re-attaching the stale ref renders nothing.
//      recreate-on-remount (LynxElement.#recreateSubtree) fixes it.
//   4. Reordering an @for list MOVES item views (Angular detach-then-reinsert)
//      without gutting them — a move must be reparented intact, never torn down
//      or recreated (see #pendingRemovals in lynx-element.ts). This is the
//      regression that broke examples/transitions.
//
// remove() queues native teardown so it can distinguish a move (remove-then-
// reinsert in the same cycle) from a destroy; genuine removals are committed by
// processPendingRemovals() from the renderer factory's end(), then
// __FlushElementTree() runs (which is where a non-move removal's painting node
// dies). detectChanges() drives that end(), so the native tree reflects removals
// right after it — every test still awaits a macrotask (flush()) for good measure
// before asserting. `findRenderedByClass()` (not `findByClass()`) is used for the
// re-show assertions: it prunes dead-painting-node subtrees, so a bug that
// re-attaches a stale ref shows up as MISSING content, matching device.
import '@angular/compiler';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import {
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  Directive,
  ElementRef,
  HostAttributeToken,
  inject,
  Injector,
  type OnDestroy,
  type OnInit,
  provideZonelessChangeDetection,
  Renderer2,
  RendererFactory2,
  signal,
  ViewContainerRef,
  ViewEncapsulation,
  type WritableSignal,
} from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  type BaseLynxElement,
  LynxElement,
  processPendingFlow,
  processPendingListUpdates,
  processPendingRemovals,
} from '../lynx-element';
import { LynxDocument } from '../lynx-document';
import { setPageElementRef } from '../lynx-document/page-ref';
import { markFirstRenderComplete } from '../lynx-render-lifecycle';
import type { FakeNativeGlobal } from '../testing/fake-native-global';
import { LynxRendererFactory2 } from './lynx-renderer-factory2';
import { LYNX_DOCUMENT } from './token';
import { LynxHydrateDocument } from '../ssr/hydrate-document';
import { LynxKeyboard } from '../keyboard';

// What LynxElement tells the full collections (see collect-garbage.ts), to
// check that destroying a view counts what it releases and then asks.
const collections = vi.hoisted(() => ({
  noteReleased: vi.fn(),
  scheduleCollection: vi.fn(),
}));
vi.mock('../lynx-element/collect-garbage', () => collections);

// --- Fake native element tree -------------------------------------------------
// Each node is a plain object standing in for a Lynx ElementRef. The __* PAPI
// globals below mutate these objects to mimic how the native engine maintains
// the element tree.
type FakeEl = {
  id: number;
  tag: string;
  parent: FakeEl | null;
  children: FakeEl[];
  text?: string;
  attrs: Map<string, unknown>;
  classes: Set<string>;
  styles: Map<string, unknown>;
  // The handler the element holds for each event, as Lynx 4.1's
  // AttributeHolder keeps them (see __AddEvent below).
  events: Map<string, unknown>;
  // The DOM listeners on it, as on Lynx for Web, where it's a DOM element.
  domListeners: Map<string, unknown[]>;
  addEventListener(name: string, listener: unknown): void;
  removeEventListener(name: string, listener: unknown): void;
  // Whether this node still has a live native painting node (a rendered UI
  // view). Cleared by __FlushElementTree for a node removed and not reinserted
  // in the same flush — see the two-layer model below.
  hasPaintingNode: boolean;
};

// This fake models BOTH Lynx element layers, because the accordion/collapsible
// bug lives in the split between them:
//
//  - FIBER layer: __RemoveElement is a pure DETACH — it unlinks the node from its
//    parent and clears the parent pointer, nothing more (confirmed in the core:
//    FiberElement::RemoveNodeInternal just erases from scoped_children_ and calls
//    set_parent(nullptr)). The node and its whole subtree stay valid JS objects.
//
//  - PAINTING layer: at flush, a node removed and NOT reinserted in that SAME
//    flush has is_move=false, and its native painting node (the rendered view) is
//    destroyed. There is NO API to re-create a painting node on a later re-insert,
//    so re-attaching such a node in a later flush renders EMPTY. (ElementContainer
//    ::RemoveSelf / PaintingContext::RemovePaintingNode in the core.)
//
// We model the painting layer with `hasPaintingNode` + `pendingRemovedSinceFlush`:
// __RemoveElement enqueues the node, a same-flush re-insert dequeues it (a MOVE,
// is_move=true → painting preserved), and __FlushElementTree kills the painting
// node of anything still enqueued. `findRenderedByClass()` then ignores dead
// subtrees, so a bug where a remounted element re-attaches its old (dead) ref
// shows up as missing content — exactly the on-device symptom. The fix
// (recreate-on-remount in LynxElement) swaps in a fresh ref whose painting node
// is alive, so the content renders again.
let nextId = 1;
let pageRoot: FakeEl;
// Nodes __RemoveElement'd since the last __FlushElementTree. Anything still here
// at flush time was not reinserted → its painting node dies (is_move=false).
const pendingRemovedSinceFlush = new Set<FakeEl>();
// Every __AddEvent call, so a test can prove a rebuilt element re-binds its
// template handlers (native events don't survive a painting-node teardown).
const addEventCalls: {
  id: number;
  type: string;
  name: string;
}[] = [];
// Every element inserted while it still had a parent, which Lynx 4.1 logs as
// an error ("FiberElement re-insert node") with three elements' details, each
// an NSLog on iOS, before it moves it (InsertNodeBeforeInternal in
// fiber_element.cc; issue #876).
const reinserted: FakeEl[] = [];

// Every fake element made, in or out of the tree: a list keeps its items out
// of the native tree until the list asks for them, and a released subtree is
// out of it too.
const created: FakeEl[] = [];

// Each fake list's componentAtIndex, which native calls for the item at an
// index once it's been told about it (see create-list-element.ts).
type ComponentAtIndex = (
  list: FakeEl,
  listId: number,
  index: number,
  operationId: number,
) => number | undefined;
const listItemCallbacks = new Map<FakeEl, ComponentAtIndex>();

const makeEl = (tag: string, text?: string): FakeEl => {
  const el: FakeEl = {
    id: nextId++,
    tag,
    parent: null,
    children: [],
    text,
    attrs: new Map(),
    classes: new Set(),
    styles: new Map(),
    events: new Map(),
    domListeners: new Map(),
    addEventListener(name, listener) {
      this.domListeners.set(name, [
        ...(this.domListeners.get(name) ?? []),
        listener,
      ]);
    },
    removeEventListener(name, listener) {
      this.domListeners.set(
        name,
        (this.domListeners.get(name) ?? []).filter(
          (other) => other !== listener,
        ),
      );
    },
    hasPaintingNode: true,
  };
  created.push(el);
  return el;
};

const detach = (child: FakeEl): void => {
  const p = child.parent;
  if (!p) return;
  const i = p.children.indexOf(child);
  if (i >= 0) p.children.splice(i, 1);
  child.parent = null;
};

const installNativeFakes = (): void => {
  nextId = 1;
  created.length = 0;
  listItemCallbacks.clear();
  pageRoot = makeEl('page');
  pendingRemovedSinceFlush.clear();
  addEventCalls.length = 0;
  reinserted.length = 0;

  const g = globalThis as unknown as FakeNativeGlobal<FakeEl>;

  g.__CreatePage = () => pageRoot;
  g.__CreateView = () => makeEl('view');
  g.__CreateText = () => makeEl('text');
  g.__CreateScrollView = () => makeEl('scroll-view');
  g.__CreateImage = () => makeEl('image');
  g.__CreateRawText = (text: string) => makeEl('raw-text', text);
  g.__CreateElement = (tag: string) => makeEl(tag);
  // Real <block> creation calls __CreateWrapperElement, whose native tag is
  // "wrapper" — LynxElement.tagName is separately tracked as 'block' by
  // LynxDocument (see lynx-document.ts), which is what remove() keys off.
  g.__CreateWrapperElement = () => makeEl('wrapper');

  g.__GetElementUniqueID = (n: FakeEl) => n.id;
  g.__GetTag = (n: FakeEl) => n.tag;

  g.__AppendElement = (parent: FakeEl, child: FakeEl) => {
    if (child.parent) reinserted.push(child);
    detach(child);
    parent.children.push(child);
    child.parent = parent;
    // Reinserted before the next flush → this was a MOVE (is_move=true), so the
    // painting node is preserved.
    pendingRemovedSinceFlush.delete(child);
    return child;
  };
  g.__InsertElementBefore = (parent: FakeEl, child: FakeEl, ref: FakeEl) => {
    // As Lynx 4.1 does, the reference node's index is found before a child
    // that still has a parent is taken out of it, so one moved forward within
    // its parent lands one place past `ref`, and a reference that isn't a
    // child inserts nothing ("can not find the ref node").
    const i = parent.children.indexOf(ref);
    if (ref && i < 0) return child;
    if (child.parent) reinserted.push(child);
    detach(child);
    parent.children.splice(i < 0 ? parent.children.length : i, 0, child);
    child.parent = parent;
    pendingRemovedSinceFlush.delete(child);
    return child;
  };
  g.__RemoveElement = (parent: FakeEl, child: FakeEl) => {
    const i = parent.children.indexOf(child);
    if (i >= 0) parent.children.splice(i, 1);
    child.parent = null;
    // Fiber layer: pure detach — `child` keeps its own children and stays a valid
    // JS object. Painting layer: enqueue it; if it is not reinserted before the
    // next __FlushElementTree, its painting node dies there (is_move=false).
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
  g.__AddInlineStyle = (n: FakeEl, key: string, value: unknown) => {
    if (value == null) n.styles.delete(key);
    else n.styles.set(key, value);
  };
  g.__SetInlineStyles = (n: FakeEl, value: unknown) =>
    n.styles.set('__inline', value);
  g.__AddEvent = (
    el: FakeEl,
    type: string,
    name: string,
    handler?: unknown,
  ) => {
    addEventCalls.push({ id: el.id, type, name });
    // One handler per name, a global-bind one apart. `undefined` erases only
    // a global-bind one: a worklet stays in `lepus_events_` until another
    // replaces it (AttributeHolder::RemoveEvent in attribute_holder.cc).
    const key = type === 'global-bindEvent' ? `global:${name}` : name;
    if (handler != null) el.events.set(key, handler);
    else if (type === 'global-bindEvent') el.events.delete(key);
  };
  // <list>: the list itself, and the callbacks it registers on each update.
  const lists = globalThis as unknown as Record<string, unknown>;
  // componentAtIndex is kept, so a test can ask for an item as native does.
  lists.__CreateList = (_pageId: number, componentAtIndex: unknown) => {
    const list = makeEl('list');
    listItemCallbacks.set(list, componentAtIndex as ComponentAtIndex);
    return list;
  };
  lists.__UpdateListCallbacks = () => {};
  g.__FlushElementTree = () => {
    const killSubtree = (n: FakeEl): void => {
      n.hasPaintingNode = false;
      for (const c of n.children) killSubtree(c);
    };
    // Anything removed and not reinserted since the last flush was not a move —
    // destroy its painting node and its whole subtree's (native cascade).
    for (const node of pendingRemovedSinceFlush) killSubtree(node);
    pendingRemovedSinceFlush.clear();
  };
  g.__ElementAnimate = () => {};
  // A field's setValue lands on its UI, as on device, while it has one.
  lists.__InvokeUIMethod = (
    el: FakeEl,
    method: string,
    params: { value?: string },
    callback: (result: { code: number }) => void,
  ) => {
    if (method === 'setValue' && el.hasPaintingNode) {
      el.attrs.set('text', params.value);
    }
    callback({ code: 0 });
  };

  setPageElementRef(pageRoot as unknown as never);
};

/**
 * Every node reachable from the page root (excluding the root itself).
 */
const descendants = (): FakeEl[] => {
  const out: FakeEl[] = [];
  const walk = (n: FakeEl): void => {
    for (const c of n.children) {
      out.push(c);
      walk(c);
    }
  };
  walk(pageRoot);
  return out;
};

const tagsUnderRoot = (): string[] => descendants().map((n) => n.tag);
const findByClass = (cls: string): FakeEl[] =>
  descendants().filter((n) => n.classes.has(cls));

/**
 * Every node reachable from the page root through a chain of LIVE painting
 * nodes — i.e. what the user would actually see. A subtree rooted at a node
 * whose painting node was destroyed (re-attached stale ref) is pruned, matching
 * the on-device "empty wrapper" symptom.
 */
const renderedDescendants = (): FakeEl[] => {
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
const findRenderedByClass = (cls: string): FakeEl[] =>
  renderedDescendants().filter((n) => n.classes.has(cls));

/**
 * Every fake element ever made with the class, whether in the tree or not.
 */
const createdByClass = (cls: string): FakeEl[] =>
  created.filter((n) => n.classes.has(cls));

/**
 * Whether each native element still has a wrapper in LynxElement's registry,
 * which keeps the wrapper, and through it the native element, alive.
 */
const registered = (elements: FakeEl[]): boolean[] =>
  elements.map((el) => LynxElement.byUniqueId(el.id) !== undefined);

/**
 * Does `ancestor` sit somewhere above `node` in the tree?
 */
const isAncestorOf = (ancestor: FakeEl, node: FakeEl | null): boolean => {
  for (let cur = node?.parent ?? null; cur; cur = cur.parent) {
    if (cur === ancestor) return true;
  }
  return false;
};

/**
 * LynxElement.remove() only QUEUES a removal (so it can tell an Angular move from
 * a destroy); genuine removals are committed by processPendingRemovals() from the
 * renderer factory's end(), which detectChanges() drives. Awaiting a macrotask
 * afterwards lets any remaining scheduled work settle before we assert.
 */
const flush = (): Promise<void> =>
  new Promise<void>((resolve) => setTimeout(resolve));

// --- Test components ----------------------------------------------------------

/**
 * Mirrors ui-select → ui-bottom-sheet: a child component whose template renders a
 * native <overlay> wrapping projected <ng-content>, placed inside an @if in the
 * parent so toggling the flag destroys the whole subtree (overlay included).
 */
@Component({
  selector: 'sheet-like',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<overlay
    ><view class="backdrop"><ng-content /></view
  ></overlay>`,
})
class SheetLike {}

@Component({
  selector: 'overlay-host',
  imports: [SheetLike],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    @if (show()) {
      <view class="wrapper">
        <sheet-like><text>projected</text></sheet-like>
      </view>
    }
  `,
})
class OverlayHost {
  readonly show = signal(true);
}

/**
 * Component-wrapped projection: an @if wrapping the component's OWN <view slot>
 * around <ng-content>. Toggling `open` destroys and re-creates the slot. The
 * consumer's projected content is detached along with the removed wrapper, then
 * re-attached (alive) to the fresh wrapper on re-show — `__RemoveElement` is a
 * pure detach, so it survives without parking (the tabs/accordion shape).
 */
// Captured on construction so the test can toggle the child's own signal without
// relying on debugElement/viewChild, neither of which resolves in this
// jsdom + Lynx-renderer TestBed setup.
let lastSlot: ReprojSlot;

@Component({
  selector: 'reproj-slot',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `@if (open()) {
    <view class="slot"><ng-content /></view>
  }`,
})
class ReprojSlot {
  readonly open = signal(true);
  constructor() {
    // Deliberately capture the instance so the test can toggle its own signal.
    // eslint-disable-next-line no-this-alias, @typescript-eslint/no-this-alias
    lastSlot = this;
  }
}

@Component({
  selector: 'reproj-host',
  imports: [ReprojSlot],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<reproj-slot><text class="projected">hi</text></reproj-slot>`,
})
class ReprojHost {}

/**
 * Nested-projection scenario, mirroring LynxTransition exactly: a bare
 * `<ng-content>` directly inside an @if (no component-owned wrapper), and the
 * projected content is a `<view>` that OWNS a nested `<text>` child. Toggling
 * `open` removes the projected `<view>`; on re-show Angular re-inserts that same
 * `<view>` ROOT, which brings its inner `<text>` back with it — the child was
 * never separated from its parent, so no parking is needed to keep it alive.
 */
let lastNestedSlot: ReprojNestedSlot;

@Component({
  selector: 'reproj-nested-slot',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `@if (open()) {
    <ng-content />
  }`,
})
class ReprojNestedSlot {
  readonly open = signal(true);
  constructor() {
    // eslint-disable-next-line no-this-alias, @typescript-eslint/no-this-alias
    lastNestedSlot = this;
  }
}

@Component({
  selector: 'reproj-nested-host',
  imports: [ReprojNestedSlot],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<reproj-nested-slot
    ><view class="outer"
      ><text class="inner">deep</text></view
    ></reproj-nested-slot
  >`,
})
class ReprojNestedHost {}

/**
 * The accordion scenario precisely: component-wrapped projection that starts
 * COLLAPSED (open=false), so the content is never projected into a slot until the
 * first expand — then it's toggled repeatedly. On device the FIRST expand worked
 * but the SECOND showed an empty wrapper, so this drives several full cycles and
 * asserts the projected content is re-attached after EVERY expand.
 */
let lastCycleSlot: ReprojCycleSlot;

@Component({
  selector: 'reproj-cycle-slot',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `@if (open()) {
    <view class="cyc-slot"><ng-content /></view>
  }`,
})
class ReprojCycleSlot {
  readonly open = signal(false);
  constructor() {
    // eslint-disable-next-line no-this-alias, @typescript-eslint/no-this-alias
    lastCycleSlot = this;
  }
}

@Component({
  selector: 'reproj-cycle-host',
  imports: [ReprojCycleSlot],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<reproj-cycle-slot
    ><text class="cyc-content">body</text></reproj-cycle-slot
  >`,
})
class ReprojCycleHost {}

/**
 * <block> is a layout-only flattening container (backed by
 * __CreateWrapperElement) whose children have no native UI subtree of their
 * own. Destroying it removes the whole subtree in one shot — the same as every
 * other element under the no-parking model.
 */
@Component({
  selector: 'block-host',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    @if (show()) {
      <block>
        <text class="a">one</text>
        <text class="b">two</text>
      </block>
    }
  `,
})
class BlockHost {
  readonly show = signal(true);
}

/**
 * Reorderable @for list: each item is a <view> owning a <text> child. Reordering
 * the source array makes Angular MOVE the item views (detach-then-reinsert). The
 * move must carry each item's <text> child along — the deferred remove/reinsert
 * split (see #pendingRemovals) recognizes the move and reparents it intact
 * (this is exactly what broke examples/transitions when deleting a non-last item).
 */
@Component({
  selector: 'reorder-host',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `@for (item of items(); track item.id) {
    <view class="item" [id]="item.id">
      <text class="label">{{ item.label }}</text>
    </view>
  }`,
})
class ReorderHost {
  readonly items = signal([
    { id: 1, label: 'one' },
    { id: 2, label: 'two' },
    { id: 3, label: 'three' },
  ]);
}

/**
 * Projected content carrying a template `(bindtap)` handler, inside a wrapping
 * @if. On remount the handler must be re-registered on the rebuilt native ref —
 * native events don't survive a painting-node teardown and can't be read back,
 * so #recreateSubtree replays the cached listener.
 */
@Component({
  selector: 'reproj-event-host',
  imports: [ReprojSlot],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<reproj-slot
    ><view class="tappy" (bindtap)="onTap()"
      ><text class="lbl">x</text></view
    ></reproj-slot
  >`,
})
class ReprojEventHost {
  taps = 0;
  onTap(): void {
    this.taps++;
  }
}

/**
 * Projected content with a static class, a plain attribute and a per-key inline
 * style, inside a wrapping @if. On remount all three must be replayed onto the
 * fresh native ref from the recreation caches.
 */
@Component({
  selector: 'reproj-attr-host',
  imports: [ReprojSlot],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<reproj-slot
    ><view class="styled" aria-label="hi" [style.color]="'rgb(1, 2, 3)'"></view
  ></reproj-slot>`,
})
class ReprojAttrHost {}

/**
 * A projected text field bound one way, inside a wrapping @if. A field's text
 * isn't an attribute (see LynxElement's setProperty), so it's not in the
 * attributes replayed on remount, yet the rebuilt field must show it.
 */
@Component({
  selector: 'reproj-field-host',
  imports: [ReprojSlot],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<reproj-slot><input class="field" [value]="name" /></reproj-slot>`,
})
class ReprojFieldHost {
  name = 'Ada';
}

/**
 * Projected content whose ROOT is a layout-only <block> (backed by
 * __CreateWrapperElement), inside a bare-<ng-content> @if. On remount the block
 * wrapper itself must be rebuilt and its child relinked — the child has the
 * painting node, the block just needs a valid fiber node to parent it.
 */
@Component({
  selector: 'reproj-block-host',
  imports: [ReprojNestedSlot],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<reproj-nested-slot
    ><block><text class="bkinner">deep</text></block></reproj-nested-slot
  >`,
})
class ReprojBlockHost {}

/**
 * Projected content whose text is an INTERPOLATION (`{{ label() }}`), inside a
 * wrapping @if. On remount the raw-text must be rebuilt via __CreateRawText with
 * the current text (proves the #text seed + setAttribute('text') sync path).
 */
@Component({
  selector: 'reproj-rawtext-host',
  imports: [ReprojSlot],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<reproj-slot><text class="rt">{{ label() }}</text></reproj-slot>`,
})
class ReprojRawTextHost {
  readonly label = signal('dynamic');
}

/**
 * Route re-entry scenario (LynxRouteReuseStrategy). The strategy DETACHES a route
 * view on navigate-away and re-INSERTS the same view on return — it never
 * re-evaluates the route's `@if`/`@for`, whose conditions are unchanged. Angular
 * re-attaches a detached view by re-inserting only its TOP-LEVEL native node
 * (applyNodes doesn't walk children of plain elements); the nested embedded
 * content rides that node's native subtree. On Lynx that subtree's painting nodes
 * were destroyed on detach, so recreate-on-remount must rebuild the WHOLE subtree
 * — including the nested `@if`/`@for` content — from cache. This component is a
 * stand-in "route page" with nested embedded views whose conditions never change.
 */
@Component({
  selector: 'route-page',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <view class="page">
      <view class="card">
        @if (cond) {
          <image class="cond-img" src="x" />
        }
        @for (n of rows; track n) {
          <text class="row">{{ n }}</text>
        }
      </view>
    </view>
  `,
})
class RoutePage {
  // Never toggled — the route-reuse path re-attaches WITHOUT re-running these.
  readonly cond = true;
  readonly rows = [1, 2, 3];
}

/**
 * Captures the ViewContainerRef anchored at an <ng-container>, exactly as
 * RouterOutlet does. viewChild does not resolve in this jsdom + Lynx-renderer
 * TestBed (see the note by ReprojSlot), so a directive grabs it on construction.
 */
let lastOutletVcr: ViewContainerRef;

@Directive({ selector: '[outletAnchor]' })
class OutletAnchor {
  constructor() {
    lastOutletVcr = inject(ViewContainerRef);
  }
}

/**
 * Stands in for the RouterOutlet's ViewContainerRef: the anchor a route view is
 * created in, then detached from and re-inserted into (the reuse-strategy path).
 */
@Component({
  selector: 'route-outlet-host',
  imports: [OutletAnchor],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<view class="outlet"><ng-container outletAnchor /></view>`,
})
class RouteOutletHost {}

/**
 * @boundary (Angular 22.2+) wrapping projected content plus a child that can
 * throw mid-update. A failure detaches the whole primary view — projected
 * content included — and swaps in the @error fallback; $reset re-creates a
 * fresh primary view and re-attaches the consumer's projected content. That
 * re-attach is the remount case (the projected root's painting node died at the
 * flush that committed its removal), so it must be rebuilt, not re-used stale.
 */
const boundaryBroken = signal(false);
let lastBoundaryReset: (() => void) | null = null;

@Component({
  selector: 'boundary-bomb',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<text class="bomb">{{ label() }}</text>`,
})
class BoundaryBomb {
  label(): string {
    if (boundaryBroken()) throw new Error('bomb');
    return 'armed';
  }
}

@Component({
  selector: 'boundary-card',
  imports: [BoundaryBomb],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    @boundary {
      <view class="card-body"><ng-content /><boundary-bomb /></view>
    } @error (retry = $reset) {
      <view class="card-fallback">{{ capture(retry) }}</view>
    }
  `,
})
class BoundaryCard {
  /**
   * Captured from the template so the test can call $reset without a tap.
   */
  capture(retry: () => void): string {
    lastBoundaryReset = retry;
    return 'failed';
  }
}

@Component({
  selector: 'boundary-host',
  imports: [BoundaryCard],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <view class="before"></view>
    <boundary-card
      ><view class="boundary-projected"><text>hi</text></view></boundary-card
    >
    <view class="after"></view>
  `,
})
class BoundaryHost {}

/**
 * A destroyed view's nested elements, the issue #237 shape: Angular calls
 * destroyNode only for `outer`, the view's top-level node, never `inner` or
 * `leaf` under it.
 */
@Component({
  selector: 'leak-host',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `@if (show()) {
    <view class="outer"
      ><view class="inner"><text class="leaf">hi</text></view></view
    >
  }`,
})
class LeakHost {
  readonly show = signal(true);
}

@Component({
  selector: 'leak-child',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<view class="child-view"><text class="child-text">c</text></view>`,
})
class LeakChild {}

/**
 * A listener added the way a library adds one, straight on the element, and
 * never removed: Angular removes its template listeners when it destroys a
 * view, but knows nothing of this one.
 */
@Directive({ selector: '[libraryListener]' })
class LibraryListener {
  constructor() {
    const element: BaseLynxElement = inject(ElementRef).nativeElement;
    element.addEventListener('bindlayoutchange', () => {});
  }
}

/**
 * Views nested in the destroyed one: a child component's view, an @if and
 * an @for, all cleaned up by Angular's destroyViewTree without the renderer,
 * and elements with listeners, whose native handlers must come off them: one
 * Angular removes, and one it doesn't know of.
 */
@Component({
  selector: 'nested-views-host',
  imports: [LeakChild, LibraryListener],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `@if (show()) {
    <view class="screen">
      <leak-child />
      @if (true) {
        <text class="nested-if">if</text>
      }
      @for (n of rows; track n) {
        <text class="nested-row">{{ n }}</text>
      }
      <view class="listened" libraryListener></view>
      <view class="tapped" (bindtap)="taps = taps + 1"></view>
    </view>
  }`,
})
class NestedViewsHost {
  readonly show = signal(true);
  readonly rows = [1, 2];
  taps = 0;
}

/**
 * A <list> in the destroyed view: its items live in the list's own linked
 * list, not in the element's children, and aren't in the native tree until
 * the list asks for them.
 */
@Component({
  selector: 'list-leak-host',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `@if (show()) {
    <view class="list-screen">
      <list>
        @for (n of rows; track n) {
          <list-item class="item"
            ><text class="item-text">{{ n }}</text></list-item
          >
        }
      </list>
    </view>
  }`,
})
class ListLeakHost {
  readonly show = signal(true);
  readonly rows = [1, 2, 3];
}

/**
 * A field in each of a <list>'s rows. A row leaves through the list
 * (removeVirtualChild), and its field is released with it.
 */
@Component({
  selector: 'list-field-host',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<list>
    @for (row of rows(); track row) {
      <list-item [attr.item-key]="row"><input [class]="row" /></list-item>
    }
  </list>`,
})
class ListFieldHost {
  readonly rows = signal(['first', 'second']);
}

/**
 * CDK DomPortal's shape: a component moves an element from a surviving view
 * into its own on init, and hands it back on destroy. Angular has already
 * called destroyNode on the destroyed view's root by then, so the release
 * must see the tree as the cycle leaves it.
 */
let portalSource: BaseLynxElement;

@Directive({ selector: '[portalSource]' })
class PortalSource {
  constructor() {
    portalSource = inject(ElementRef).nativeElement;
  }
}

@Component({
  selector: 'portal-borrower',
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<view class="borrowed-slot"></view>`,
})
class PortalBorrower implements OnInit, OnDestroy {
  readonly #renderer = inject(Renderer2);
  readonly #host: BaseLynxElement = inject(ElementRef).nativeElement;
  #home: BaseLynxElement | null = null;

  ngOnInit(): void {
    this.#home = this.#renderer.parentNode(portalSource);
    this.#renderer.appendChild(this.#host, portalSource);
  }

  ngOnDestroy(): void {
    this.#renderer.appendChild(this.#home, portalSource);
  }
}

@Component({
  selector: 'portal-host',
  imports: [PortalSource, PortalBorrower],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  // .home after .away, so handing the element back is a native move that
  // keeps its native element (see LynxElement.#removeIfMoveWouldBeLost):
  // released by mistake, nothing would register it again.
  template: `
    @if (show()) {
      <view class="away"><portal-borrower /></view>
    }
    <view class="home"><view class="portal" portalSource></view></view>
  `,
})
class PortalHost {
  readonly show = signal(true);
}

/**
 * An element moved into a `<list>` from another parent, with remove-then-
 * insert in one cycle, as a ViewContainerRef.move() or CDK's DomPortal does
 * it (issue #863): the list shown with the component moves the item in.
 */
let listItemSource: BaseLynxElement;

@Directive({ selector: '[listItemSource]' })
class ListItemSource {
  constructor() {
    listItemSource = inject(ElementRef).nativeElement;
  }
}

@Directive({ selector: '[listBorrower]' })
class ListBorrower {
  constructor() {
    const renderer = inject(Renderer2);
    renderer.removeChild(renderer.parentNode(listItemSource), listItemSource);
    renderer.appendChild(inject(ElementRef).nativeElement, listItemSource);
  }
}

@Component({
  selector: 'list-move-host',
  imports: [ListItemSource, ListBorrower],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <view class="home">
      <list-item class="moved" item-key="moved" listItemSource
        ><text class="moved-text">Moved</text></list-item
      >
    </view>
    @if (show()) {
      <list class="borrowing-list" listBorrower></list>
    }
  `,
})
class ListMoveHost {
  readonly show = signal(false);
}

/**
 * Elements moved to another parent with remove-then-insert in one cycle, as
 * CDK's DomPortal or a ViewContainerRef.move() between containers does it
 * (issue #876). The directives hand the test each element, as viewChild
 * doesn't resolve in this harness.
 */
const movable = new Map<string, BaseLynxElement>();

@Directive({ selector: '[movable]' })
class Movable {
  constructor() {
    movable.set(
      inject(new HostAttributeToken('movable')),
      inject(ElementRef).nativeElement,
    );
  }
}

@Component({
  selector: 'cross-parent-move-host',
  imports: [Movable],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <view class="before" movable="before"
      ><view class="before-anchor" movable="before-anchor"></view
    ></view>
    <view class="from" movable="from"
      ><view class="moving" movable="moving"
        ><text class="moving-text">Moving</text></view
      ></view
    >
    <view class="after" movable="after"
      ><view class="after-anchor" movable="after-anchor"></view
    ></view>
  `,
})
class CrossParentMoveHost {}

/**
 * angular-three's shape (issues #279 and #280): a renderer wrapping this one
 * makes elements with it that it never inserts into the tree or destroys
 * through it, so neither Angular's destroyNode nor the release reaches them.
 * It sets aside the element made for each `ngt-*` tag, and an `*args`
 * (NgtArgs) hangs its directive's injector on its anchor comment, which it
 * keeps to itself. The injector leads to the view, and so to the screen.
 */
@Directive({ selector: '[keptOutOfTree]' })
class KeptOutOfTree {
  constructor() {
    const renderer = inject(Renderer2);
    renderer.createElement('ngt-mesh');
    const anchor = renderer.createComment('args');
    Object.assign(anchor, { anchor: { injector: inject(Injector) } });
  }
}

/** Every KeptOutScreen made, held weakly. */
const keptOutScreens: WeakRef<object>[] = [];

@Component({
  selector: 'kept-out-screen',
  imports: [KeptOutOfTree],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<view class="kept-out" keptOutOfTree></view>`,
})
class KeptOutScreen {
  constructor() {
    keptOutScreens.push(new WeakRef(this));
  }
}

@Component({
  selector: 'kept-out-host',
  imports: [KeptOutScreen],
  encapsulation: ViewEncapsulation.None,
  template: `@if (show()) {
    <kept-out-screen />
  }`,
})
class KeptOutHost {
  readonly show = signal(true);
}

/**
 * Collects garbage, as the engine would. A WeakRef's target stays alive
 * until the task that made or read it ends, so it waits a task first.
 */
const collectGarbage = async (): Promise<void> => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  await flush();
  gc();
};

describe('renderer teardown', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  beforeEach(() => {
    vi.stubGlobal('__MAIN_THREAD__', true);
    installNativeFakes();
    // On device the first render happens nested inside native's renderPage(), so
    // end() SKIPS __FlushElementTree() until markFirstRenderComplete() flips the
    // latch (see lynx-render-lifecycle). TestBed never calls renderPage, so we
    // flip it here — otherwise end() never flushes and the painting-layer model
    // (which kills a removed node's painting node at flush) would never fire, and
    // these remount tests would pass vacuously.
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

  it('fully removes an <overlay> subtree when its @if block is destroyed', async () => {
    const fixture = TestBed.createComponent(OverlayHost);
    fixture.detectChanges();

    // Sanity: the overlay is present while the @if is truthy.
    expect(tagsUnderRoot()).toContain('overlay');

    fixture.componentInstance.show.set(false);
    fixture.detectChanges();
    await flush();

    // The whole subtree — overlay included — must be gone from the native tree.
    // A lingering overlay is a live iOS window with no owning Angular view, and
    // the orphaned subtree leaks native element-pool slots.
    expect(tagsUnderRoot()).not.toContain('overlay');
    expect(tagsUnderRoot()).not.toContain('backdrop');
    expect(findByClass('wrapper')).toHaveLength(0);
    expect(findByClass('backdrop')).toHaveLength(0);
  });

  it("fully removes a <block>'s children when destroyed", async () => {
    const fixture = TestBed.createComponent(BlockHost);
    fixture.detectChanges();

    // Sanity: the block and its children are present while the @if is truthy.
    expect(tagsUnderRoot()).toContain('wrapper');
    expect(findByClass('a')).toHaveLength(1);
    expect(findByClass('b')).toHaveLength(1);

    fixture.componentInstance.show.set(false);
    fixture.detectChanges();
    await flush();

    // The whole subtree must be gone — <block> is a layout-only flatten
    // container, so its children have no independent native subtree to preserve.
    expect(tagsUnderRoot()).not.toContain('wrapper');
    expect(findByClass('a')).toHaveLength(0);
    expect(findByClass('b')).toHaveLength(0);
  });

  it('re-projects component-wrapped <ng-content> when a wrapping @if toggles off and on', async () => {
    const fixture = TestBed.createComponent(ReprojHost);
    fixture.detectChanges();
    const slot = lastSlot;

    // Projected content starts inside the component's own <view slot>.
    expect(findByClass('projected')).toHaveLength(1);
    expect(findByClass('slot')).toHaveLength(1);
    expect(
      isAncestorOf(findByClass('slot')[0], findByClass('projected')[0]),
    ).toBe(true);

    // Toggle the slot off and back on.
    slot.open.set(false);
    fixture.detectChanges();
    await flush();
    slot.open.set(true);
    fixture.detectChanges();
    await flush();

    // The wrapper <view slot> is re-created, and the consumer's projected content
    // is RENDERED again (live painting node) inside it — on re-show its painting
    // node was dead, so LynxElement recreated a fresh native ref from cache and
    // re-attached that. Asserting via findRenderedByClass (not findByClass) is the
    // point: a stale re-attached ref would still be in the tree but not rendered.
    const projected = findRenderedByClass('projected');
    const newSlot = findRenderedByClass('slot');
    expect(projected).toHaveLength(1);
    expect(newSlot).toHaveLength(1);
    expect(isAncestorOf(newSlot[0], projected[0])).toBe(true);
    // And its text child rode along (rebuilt from the cached raw-text).
    expect(projected[0].children.map((c) => c.text)).toContain('hi');
  });

  it('re-projects component-wrapped content across repeated cycles when it starts collapsed (accordion)', async () => {
    const fixture = TestBed.createComponent(ReprojCycleHost);
    fixture.detectChanges();
    await flush();
    const slot = lastCycleSlot;

    // Starts collapsed — no slot rendered, content not yet projected anywhere.
    expect(findByClass('cyc-slot')).toHaveLength(0);

    const expand = async (): Promise<void> => {
      slot.open.set(true);
      fixture.detectChanges();
      await flush();
    };
    const collapse = async (): Promise<void> => {
      slot.open.set(false);
      fixture.detectChanges();
      await flush();
    };

    // The device symptom: expand #1 shows content, expand #2 shows an empty
    // wrapper. Drive several full cycles and require RENDERED content after EVERY
    // expand — findRenderedByClass prunes dead-painting-node subtrees, so without
    // recreate-on-remount this fails from expand #2 (the stale ref re-attaches but
    // renders nothing).
    for (let cycle = 1; cycle <= 3; cycle++) {
      await expand();
      const slotEls = findRenderedByClass('cyc-slot');
      const content = findRenderedByClass('cyc-content');
      expect(slotEls, `expand #${cycle}: wrapper present`).toHaveLength(1);
      expect(content, `expand #${cycle}: content present`).toHaveLength(1);
      expect(
        isAncestorOf(slotEls[0], content[0]),
        `expand #${cycle}: content nested in wrapper`,
      ).toBe(true);

      await collapse();
      expect(
        findRenderedByClass('cyc-slot'),
        `collapse #${cycle}`,
      ).toHaveLength(0);
    }
  });

  it("restores a projected root's NESTED child when a bare <ng-content> @if toggles", async () => {
    const fixture = TestBed.createComponent(ReprojNestedHost);
    fixture.detectChanges();
    await flush();
    const slot = lastNestedSlot;

    // The inner <text> starts nested inside the outer <view>.
    expect(findByClass('outer')).toHaveLength(1);
    expect(findByClass('inner')).toHaveLength(1);
    expect(isAncestorOf(findByClass('outer')[0], findByClass('inner')[0])).toBe(
      true,
    );

    // Hide then re-show (the LynxTransition panel scenario).
    slot.open.set(false);
    fixture.detectChanges();
    await flush();
    slot.open.set(true);
    fixture.detectChanges();
    await flush();

    const outer = findRenderedByClass('outer');
    const inner = findRenderedByClass('inner');
    expect(outer).toHaveLength(1);
    expect(inner).toHaveLength(1);
    // The inner child must be back INSIDE the outer view and RENDERED — Angular
    // re-inserts the outer projected root, whose painting node was dead, so
    // LynxElement rebuilds it and its nested child from cache.
    expect(inner[0].parent).toBe(outer[0]);
    expect(isAncestorOf(outer[0], inner[0])).toBe(true);
  });

  it('preserves item subtrees when @for reorders (a move must be reparented intact)', async () => {
    const fixture = TestBed.createComponent(ReorderHost);
    fixture.detectChanges();
    await flush();

    // Sanity: three items, each owning its <text> label.
    expect(findByClass('item')).toHaveLength(3);
    expect(findByClass('label')).toHaveLength(3);
    const idOf = (el: FakeEl): unknown => el.attrs.get('id');
    // Capture each item's FakeEl by id so we can prove the MOVE reuses the same
    // native object rather than recreating it (recreate-on-remount would mint a
    // fresh FakeEl with a new id).
    const before = new Map(findByClass('item').map((el) => [idOf(el), el]));

    // Move the first item to the end — forces Angular to MOVE the surviving
    // item views (detach-then-reinsert), the operation that gutted them.
    fixture.componentInstance.items.set([
      { id: 2, label: 'two' },
      { id: 3, label: 'three' },
      { id: 1, label: 'one' },
    ]);
    fixture.detectChanges();
    await flush();

    const items = findByClass('item');
    const labels = findByClass('label');
    // Nothing gutted or lost: still 3 items and 3 labels…
    expect(items).toHaveLength(3);
    expect(labels).toHaveLength(3);
    // …and every label is still nested inside an <item>, NOT torn off during
    // the move (the failure mode: a move committed as a destroy would gut it).
    for (const label of labels) {
      expect(label.parent?.classes.has('item')).toBe(true);
    }
    // The views were moved (not recreated) into the new order.
    expect(items.map((i) => i.attrs.get('id'))).toEqual([2, 3, 1]);
    // A move is canceled before it becomes a genuine removal, so it is NEVER
    // painting-dead and NEVER recreated: each surviving item is the SAME FakeEl
    // instance, not a rebuilt one. This guards recreate-on-remount from firing on
    // the hot reorder path.
    for (const item of items) {
      expect(item).toBe(before.get(idOf(item)));
    }
  });

  describe('moving an element that is still in a parent (issue #876)', () => {
    it('reorders @for items without inserting one that still has a parent', async () => {
      const fixture = TestBed.createComponent(ReorderHost);
      fixture.detectChanges();
      await flush();
      const idOf = (el: FakeEl): unknown => el.attrs.get('id');
      const before = new Map(findByClass('item').map((el) => [idOf(el), el]));

      // To the end, back to the front, forward by one and a rotation: a
      // move forward within one parent is where Lynx's own removal put the
      // item one place past its reference node.
      for (const order of [
        [2, 3, 1],
        [1, 2, 3],
        [2, 1, 3],
        [3, 1, 2],
      ]) {
        fixture.componentInstance.items.set(
          order.map((id) => ({ id, label: String(id) })),
        );
        fixture.detectChanges();
        await flush();

        const items = findByClass('item');
        expect(items.map(idOf)).toEqual(order);
        // Still moves: the same native elements, drawn with their labels.
        for (const item of items) expect(item).toBe(before.get(idOf(item)));
        expect(findRenderedByClass('label')).toHaveLength(3);
      }
      expect(reinserted).toEqual([]);
    });

    it('leaves an element inserted before itself where it is', () => {
      const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
      const page = document.createRootElement();
      const row = document.createElement('view');
      const [a, b, c] = ['a', 'b', 'c'].map((name) => {
        const child = document.createElement('view');
        child.setAttribute('class', name);
        row.appendChild(child);
        return child;
      });
      page.appendChild(row);

      row.insertBefore(b!, b!);

      expect((row.element as unknown as FakeEl).children).toEqual(
        [a, b, c].map((child) => (child as LynxElement).element),
      );
      expect(b!.nextSibling()).toBe(c);
      expect(reinserted).toEqual([]);
    });

    /**
     * Moves `moving` into `to`, before `ref`, in one renderer cycle.
     */
    const move = (
      fixture: ReturnType<typeof TestBed.createComponent>,
      to: string,
      ref: string | null,
    ): void => {
      const factory = TestBed.inject(LynxRendererFactory2);
      const renderer = fixture.componentRef.injector.get(Renderer2);
      const moving = movable.get('moving')!;
      factory.begin();
      renderer.removeChild(renderer.parentNode(moving), moving);
      if (ref) {
        renderer.insertBefore(movable.get(to), moving, movable.get(ref));
      } else {
        renderer.appendChild(movable.get(to), moving);
      }
      factory.end();
    };

    it('takes an element moved to a later parent out of the old one first', async () => {
      const fixture = TestBed.createComponent(CrossParentMoveHost);
      fixture.detectChanges();
      await flush();
      const moving = (movable.get('moving') as LynxElement)
        .element as unknown as FakeEl;

      move(fixture, 'after', 'after-anchor');
      await flush();

      const [after] = findByClass('after');
      const [anchor] = findByClass('after-anchor');
      expect(after!.children).toEqual([moving, anchor]);
      expect(findByClass('from')[0]!.children).toEqual([]);
      // A native move: the same element, still drawn, with its text.
      expect(findRenderedByClass('moving')).toEqual([moving]);
      expect(findRenderedByClass('moving-text')).toHaveLength(1);
      expect(reinserted).toEqual([]);

      // Back to `from`, which comes first: a rebuild (see the next test).
      move(fixture, 'from', null);
      await flush();

      expect(findByClass('from')[0]!.children).toEqual(
        findRenderedByClass('moving'),
      );
      expect(findRenderedByClass('moving-text')).toHaveLength(1);
      expect(reinserted).toEqual([]);
    });

    it('moves an element to an earlier parent without inserting it while it still has a parent', async () => {
      const fixture = TestBed.createComponent(CrossParentMoveHost);
      fixture.detectChanges();
      await flush();

      // Lynx 4.1 would lose this move (see #removeIfMoveWouldBeLost), so it's
      // a removal and a rebuild, and neither inserts it with a parent.
      move(fixture, 'before', 'before-anchor');
      await flush();

      const [before] = findByClass('before');
      const [anchor] = findByClass('before-anchor');
      const [moved] = findRenderedByClass('moving');
      expect(before!.children).toEqual([moved, anchor]);
      expect(findRenderedByClass('moving-text')).toHaveLength(1);
      expect(reinserted).toEqual([]);
    });
  });

  it("re-registers a projected element's event handler after remount", async () => {
    const fixture = TestBed.createComponent(ReprojEventHost);
    fixture.detectChanges();
    await flush();
    const slot = lastSlot;

    const tapRegs = (): { id: number }[] =>
      addEventCalls.filter((c) => c.type === 'bindEvent' && c.name === 'tap');
    expect(tapRegs()).toHaveLength(1);
    const firstId = tapRegs()[0]!.id;

    // Hide then re-show — the tappy view's painting node dies while hidden.
    slot.open.set(false);
    fixture.detectChanges();
    await flush();
    slot.open.set(true);
    fixture.detectChanges();
    await flush();

    // The rebuilt element re-registered its handler on a FRESH native ref (new
    // id). Without the replay, the remounted view would be inert on tap.
    const regs = tapRegs();
    expect(regs.length).toBeGreaterThanOrEqual(2);
    expect(regs.at(-1)!.id).not.toBe(firstId);
  });

  it('replays class, attribute and inline style onto a remounted projected element', async () => {
    const fixture = TestBed.createComponent(ReprojAttrHost);
    fixture.detectChanges();
    await flush();
    const slot = lastSlot;

    slot.open.set(false);
    fixture.detectChanges();
    await flush();
    slot.open.set(true);
    fixture.detectChanges();
    await flush();

    // The rebuilt element is a fresh FakeEl, yet carries every cached property.
    const styled = findRenderedByClass('styled');
    expect(styled).toHaveLength(1);
    expect(styled[0].classes.has('styled')).toBe(true);
    expect(styled[0].attrs.get('aria-label')).toBe('hi');
    expect(styled[0].styles.get('color')).toBe('rgb(1, 2, 3)');
  });

  it('gives a remounted projected field the text it had, the text the user typed', async () => {
    const fixture = TestBed.createComponent(ReprojFieldHost);
    fixture.detectChanges();
    await flush();
    const slot = lastSlot;
    const [first] = findRenderedByClass('field');
    expect(first.attrs.get('default-value')).toBe('Ada');

    // The user types; the one-way binding keeps 'Ada'.
    const input = first.events.get('input') as {
      value: (event: unknown) => void;
    };
    input.value({ detail: { value: 'Ada Lovelace' } });

    slot.open.set(false);
    fixture.detectChanges();
    await flush();
    slot.open.set(true);
    fixture.detectChanges();
    await flush();

    // A fresh native field, made with what the old one showed, not with the
    // binding's stale 'Ada'.
    const [rebuilt] = findRenderedByClass('field');
    expect(rebuilt).not.toBe(first);
    expect(rebuilt.attrs.get('default-value')).toBe('Ada Lovelace');
  });

  it('rebuilds a projected layout-only <block> root and relinks its child on remount', async () => {
    const fixture = TestBed.createComponent(ReprojBlockHost);
    fixture.detectChanges();
    await flush();
    const slot = lastNestedSlot;

    expect(findRenderedByClass('bkinner')).toHaveLength(1);

    slot.open.set(false);
    fixture.detectChanges();
    await flush();
    slot.open.set(true);
    fixture.detectChanges();
    await flush();

    // The block wrapper (native tag 'wrapper') is rebuilt and its <text> child is
    // rendered again inside it.
    const inner = findRenderedByClass('bkinner');
    expect(inner).toHaveLength(1);
    expect(inner[0].parent?.tag).toBe('wrapper');
    expect(inner[0].parent?.hasPaintingNode).toBe(true);
  });

  it('rebuilds interpolated raw-text with its current value on remount', async () => {
    const fixture = TestBed.createComponent(ReprojRawTextHost);
    fixture.detectChanges();
    await flush();
    const slot = lastSlot;

    slot.open.set(false);
    fixture.detectChanges();
    await flush();
    slot.open.set(true);
    fixture.detectChanges();
    await flush();

    // The <text class="rt"> is rebuilt with a fresh raw-text child carrying the
    // interpolated value — proves #text is rebuilt via __CreateRawText.
    const rt = findRenderedByClass('rt');
    expect(rt).toHaveLength(1);
    expect(rt[0].children.map((c) => c.text)).toContain('dynamic');
  });

  it('leaks projected content moved outside a component subtree on destroy (why "parking" is unsafe)', async () => {
    // Historical guard. Recreate-on-remount (LynxElement.#recreateSubtree) is now
    // how projected content survives an @if toggle — a removed element's painting
    // node is rebuilt from cache on re-insert, so nothing is relocated. This test
    // locks in WHY we did NOT instead keep the old ref alive by relocating
    // ("parking") it: once content is moved OUT of its component subtree, Angular
    // can no longer clean it up. An earlier renderer parked a collapsed wrapper's
    // projected children into a holder; over a session that holder grew without
    // bound and blew the 5s teardown watchdog. This proves the leak is real and
    // unfixable via the renderer's remove hooks — so the renderer must never
    // relocate content, which recreate-on-remount is careful not to do.
    const g = globalThis as unknown as FakeNativeGlobal<FakeEl>;
    const fixture = TestBed.createComponent(ReprojHost);
    fixture.detectChanges();
    await flush();

    const content = findByClass('projected')[0];
    expect(content).toBeTruthy();

    // Move the projected content OUT of the component's subtree into a standalone
    // holder — exactly what "parking" did on a collapse.
    const holder = makeEl('view');
    g.__AppendElement(pageRoot, holder);
    g.__AppendElement(holder, content);
    expect(holder.children).toContain(content);

    // Destroy the whole component tree (navigate away / app teardown).
    fixture.destroy();
    processPendingRemovals();
    await flush();

    // Angular removed the component's own subtree but issued NO removal for the
    // relocated content (removeChild is never called on it, and destroyNode is
    // called only on an anchor node, never this one). So it is stranded in the
    // holder forever — the unbounded leak that hung teardown.
    expect(holder.children).toContain(content);
  });

  it('restores nested @if/@for content when a detached route view is re-attached (route reuse)', async () => {
    const fixture = TestBed.createComponent(RouteOutletHost);
    fixture.detectChanges();
    await flush();
    const vcr = lastOutletVcr;

    // "Activate route": create the page component inside the outlet's container,
    // exactly as RouterOutlet.activateWith does.
    const ref = vcr.createComponent(RoutePage);
    fixture.detectChanges();
    await flush();

    // Nested @if image and @for rows are rendered on first activation.
    expect(findRenderedByClass('cond-img')).toHaveLength(1);
    expect(findRenderedByClass('row')).toHaveLength(3);

    // "Navigate away": LynxRouteReuseStrategy detaches (keeps the ComponentRef);
    // Angular removes only the top-level route node from the native tree.
    vcr.detach(0);
    // Intervening flush — in the app this is the settle-flush armed by the next
    // lazy route's element creation. It commits the queued removal, so the whole
    // detached subtree's painting nodes die (is_move=false) BEFORE re-attach.
    fixture.detectChanges();
    await flush();

    // "Navigate back": re-insert the SAME view. The route's @if/@for are NOT
    // re-evaluated (conditions unchanged), so recreate-on-remount is the only
    // thing that can bring the nested embedded content back.
    vcr.insert(ref.hostView);
    fixture.detectChanges();
    await flush();

    // The nested @if image and @for rows must be RENDERED again (live painting
    // nodes) — findRenderedByClass prunes dead-ref subtrees, so a remount that
    // fails to rebuild the embedded content shows up as missing here, matching
    // the on-device "blank after returning to the route" symptom. This regressed
    // because @if/@for content was adopted into a throwaway parentNode() wrapper
    // instead of the canonical #children (fixed via LynxElement.#byNativeId).
    expect(findRenderedByClass('cond-img')).toHaveLength(1);
    expect(findRenderedByClass('row')).toHaveLength(3);
  });

  it('detaches a failed @boundary primary view and renders its @error fallback in place', async () => {
    // Boundary-caught errors are still reported to the ErrorHandler (the
    // default one console.errors) — silence it, the routing is tested elsewhere.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    boundaryBroken.set(false);
    const fixture = TestBed.createComponent(BoundaryHost);
    fixture.detectChanges();
    expect(findRenderedByClass('card-body')).toHaveLength(1);

    boundaryBroken.set(true);
    fixture.detectChanges();
    await flush();

    // The whole primary view (projected content and the bomb included) must be
    // gone from the native tree — not just hidden — and the fallback rendered.
    expect(findByClass('card-body')).toHaveLength(0);
    expect(findByClass('boundary-projected')).toHaveLength(0);
    expect(findByClass('bomb')).toHaveLength(0);
    const fallback = findRenderedByClass('card-fallback');
    expect(fallback).toHaveLength(1);
    // Inserted at the boundary's anchor, between its siblings.
    const order = descendants()
      .filter((n) =>
        ['before', 'card-fallback', 'after'].some((c) => n.classes.has(c)),
      )
      .map((n) => [...n.classes][0]);
    expect(order).toEqual(['before', 'card-fallback', 'after']);
    errorSpy.mockRestore();
  });

  it('re-renders projected content after a @boundary $reset', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    boundaryBroken.set(false);
    const fixture = TestBed.createComponent(BoundaryHost);
    fixture.detectChanges();

    boundaryBroken.set(true);
    fixture.detectChanges();
    await flush();
    expect(findRenderedByClass('card-fallback')).toHaveLength(1);

    boundaryBroken.set(false);
    lastBoundaryReset!();
    fixture.detectChanges();
    await flush();

    // The fresh primary view is rendered, and the consumer's projected content —
    // whose painting node died while the fallback was up — is RENDERED again
    // inside it (findRenderedByClass prunes stale, dead-painting-node refs).
    expect(findByClass('card-fallback')).toHaveLength(0);
    const body = findRenderedByClass('card-body');
    const projected = findRenderedByClass('boundary-projected');
    expect(body).toHaveLength(1);
    expect(projected).toHaveLength(1);
    expect(isAncestorOf(body[0], projected[0])).toBe(true);
    // And its nested <text> rode along with the rebuilt raw-text inside it.
    const [textEl] = projected[0].children;
    expect(textEl.tag).toBe('text');
    expect(textEl.children.map((c) => c.text)).toContain('hi');
    expect(findRenderedByClass('bomb')).toHaveLength(1);
    errorSpy.mockRestore();
  });

  describe('releasing a destroyed view (issue #237)', () => {
    it('drops nested elements from the registry when their view is destroyed', async () => {
      const fixture = TestBed.createComponent(LeakHost);
      fixture.detectChanges();
      const ids = ['outer', 'inner', 'leaf'].map(
        (name) => findByClass(name)[0].id,
      );

      fixture.componentInstance.show.set(false);
      fixture.detectChanges();
      await flush();

      expect(ids.map((id) => LynxElement.byUniqueId(id))).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
    });

    it('releases the elements of the views nested in it: child components, @if and @for', async () => {
      const fixture = TestBed.createComponent(NestedViewsHost);
      fixture.detectChanges();
      const classes = [
        'screen',
        'child-view',
        'child-text',
        'nested-if',
        'nested-row',
        'listened',
      ];
      const elements = classes.flatMap((name) => findByClass(name));
      // The two rows, and the raw text in each <text>, are in there too.
      expect(elements).toHaveLength(7);
      const withText = elements.flatMap((el) => [el, ...el.children]);
      expect(registered(withText).every(Boolean)).toBe(true);

      fixture.componentInstance.show.set(false);
      fixture.detectChanges();
      await flush();

      expect(registered(withText).some(Boolean)).toBe(false);
    });

    it('takes the native event handlers off the elements it releases', async () => {
      const fixture = TestBed.createComponent(NestedViewsHost);
      fixture.detectChanges();
      const [listened] = findByClass('listened');
      const [tapped] = findByClass('tapped');
      /**
       * Whether the element still holds a function for the event.
       */
      const holdsFunction = (el: FakeEl, name: string): boolean =>
        typeof (el.events.get(name) as { value?: unknown })?.value ===
        'function';
      expect(holdsFunction(listened, 'layoutchange')).toBe(true);
      expect(holdsFunction(tapped, 'tap')).toBe(true);

      fixture.componentInstance.show.set(false);
      fixture.detectChanges();
      await flush();

      // The native element held the handler, and the handler held the
      // wrapper, and with a template listener, the view's LView (#261).
      expect(holdsFunction(listened, 'layoutchange')).toBe(false);
      expect(holdsFunction(tapped, 'tap')).toBe(false);
    });

    it('counts each element it releases towards a full collection, then asks for one', async () => {
      const fixture = TestBed.createComponent(NestedViewsHost);
      fixture.detectChanges();
      const classes = ['screen', 'child-view', 'nested-if', 'nested-row'];
      const elements = classes.flatMap((name) => findByClass(name));
      // Each, and the raw text in each <text>; some are another's children.
      const withText = [
        ...new Set(elements.flatMap((el) => [el, ...el.children])),
      ];
      collections.noteReleased.mockClear();
      collections.scheduleCollection.mockClear();

      fixture.componentInstance.show.set(false);
      fixture.detectChanges();
      await flush();

      expect(registered(withText).some(Boolean)).toBe(false);
      expect(collections.noteReleased.mock.calls.length).toBeGreaterThanOrEqual(
        withText.length,
      );
      const lastRelease = Math.max(
        ...collections.noteReleased.mock.invocationCallOrder,
      );
      expect(
        collections.scheduleCollection.mock.invocationCallOrder.some(
          (order) => order > lastRelease,
        ),
      ).toBe(true);
    });

    it("releases a <list>'s items, which aren't in the element's children", async () => {
      const fixture = TestBed.createComponent(ListLeakHost);
      fixture.detectChanges();
      await flush();
      const items = createdByClass('item');
      const texts = createdByClass('item-text');
      expect(items).toHaveLength(3);
      expect(registered([...items, ...texts]).every(Boolean)).toBe(true);

      fixture.componentInstance.show.set(false);
      fixture.detectChanges();
      await flush();

      expect(registered([...items, ...texts]).some(Boolean)).toBe(false);
    });

    it("lets go of the keyboard with a list's row whose field had it", async () => {
      const fixture = TestBed.createComponent(ListFieldHost);
      fixture.detectChanges();
      await flush();
      const keyboard = TestBed.inject(LynxKeyboard);
      const [field] = createdByClass('first');
      const report = field.events.get('keyboardheightchange') as {
        value: (event: unknown) => void;
      };
      report.value({ detail: { height: 336 } });
      expect(keyboard.height()).toBe(336);

      fixture.componentInstance.rows.set(['second']);
      fixture.detectChanges();
      await flush();

      expect(keyboard.height()).toBe(0);
    });

    it('keeps a detached route view registered, and releases it when it is destroyed', async () => {
      const fixture = TestBed.createComponent(RouteOutletHost);
      fixture.detectChanges();
      await flush();
      const vcr = lastOutletVcr;
      const ref = vcr.createComponent(RoutePage);
      fixture.detectChanges();
      await flush();

      // Detached, not destroyed: the reuse strategy will put it back.
      vcr.detach(0);
      fixture.detectChanges();
      await flush();
      const detached = ['page', 'card', 'cond-img', 'row'].flatMap((name) =>
        createdByClass(name),
      );
      expect(registered(detached).every(Boolean)).toBe(true);

      // Put back: its elements are rebuilt, under new native ids, and those
      // are registered.
      vcr.insert(ref.hostView);
      fixture.detectChanges();
      await flush();
      const rebuilt = ['page', 'card', 'cond-img', 'row'].flatMap((name) =>
        findRenderedByClass(name),
      );
      expect(rebuilt).toHaveLength(6);
      expect(registered(rebuilt).every(Boolean)).toBe(true);

      // Detached again, then dropped from the reuse cache: Angular destroys
      // the view outside change detection, with nothing left to remove.
      vcr.detach(0);
      fixture.detectChanges();
      await flush();
      ref.destroy();
      await flush();

      expect(registered(rebuilt).some(Boolean)).toBe(false);
    });

    it("releases a surviving view's projected content with the slot it's in, and registers it again when it's shown", async () => {
      const fixture = TestBed.createComponent(ReprojHost);
      fixture.detectChanges();
      await flush();
      const slot = lastSlot;
      const [first] = findByClass('projected');
      expect(registered([first])).toEqual([true]);

      slot.open.set(false);
      fixture.detectChanges();
      await flush();
      expect(registered([first])).toEqual([false]);

      slot.open.set(true);
      fixture.detectChanges();
      await flush();
      const [shown] = findRenderedByClass('projected');
      expect(shown.id).not.toBe(first.id);
      expect(registered([shown, ...shown.children])).toEqual([true, true]);
    });

    it('keeps an element moved out of the destroyed view before the cycle ends', async () => {
      const fixture = TestBed.createComponent(PortalHost);
      fixture.detectChanges();
      await flush();
      const [portal] = findRenderedByClass('portal');
      expect(isAncestorOf(findByClass('away')[0], portal)).toBe(true);

      fixture.componentInstance.show.set(false);
      fixture.detectChanges();
      await flush();

      // Handed back home by the borrower's ngOnDestroy, after Angular's
      // destroyNode on .away: still on screen and still registered.
      expect(isAncestorOf(findByClass('home')[0], portal)).toBe(true);
      expect(findRenderedByClass('portal')).toEqual([portal]);
      expect(registered([portal])).toEqual([true]);
      expect(registered(createdByClass('borrowed-slot'))).toEqual([false]);
    });

    it('lets a screen go when another renderer kept some of its elements out of the tree', async () => {
      const fixture = TestBed.createComponent(KeptOutHost);
      fixture.detectChanges();
      await flush();
      const { show } = fixture.componentInstance;
      show.set(false);
      fixture.detectChanges();
      show.set(true);
      fixture.detectChanges();
      await flush();
      expect(keptOutScreens.filter((screen) => screen.deref())).toHaveLength(2);

      show.set(false);
      fixture.detectChanges();
      await flush();
      await collectGarbage();

      // The registry finds wrappers; it doesn't keep them. Held strongly,
      // the anchor kept each screen for the app's life (#279), and with
      // angular-three, a scene's canvas and its native UI (#280).
      expect(keptOutScreens.filter((screen) => screen.deref())).toHaveLength(0);
    });
  });

  // The registry holds an element in the page as it is, since the page holds
  // it already, and any other through a WeakRef (issue #912). Every way out
  // of the page must hold it weakly again, or it brings back #279 and #280.
  describe('its registry of wrappers', () => {
    const doc = (): LynxDocument =>
      TestBed.inject(LYNX_DOCUMENT) as LynxDocument;

    /**
     * Counts the WeakRefs made while `fn` runs.
     */
    const weakRefsMadeBy = (fn: () => void): number => {
      const Native = WeakRef;
      let count = 0;
      vi.stubGlobal(
        'WeakRef',
        class<T extends WeakKey> extends Native<T> {
          constructor(target: T) {
            super(target);
            count++;
          }
        },
      );
      try {
        fn();
      } finally {
        vi.unstubAllGlobals();
      }
      return count;
    };

    /**
     * Weak references to `elements`, for a test to see them collected.
     */
    const watch = (...elements: LynxElement[]): WeakRef<LynxElement>[] =>
      elements.map((el) => new WeakRef(el));

    const alive = (refs: WeakRef<LynxElement>[]): boolean[] =>
      refs.map((ref) => ref.deref() !== undefined);

    it('makes no WeakRef for what goes in the page, and one for what goes nowhere', () => {
      const document = doc();
      const page = document.createRootElement();
      let inPage!: LynxElement;
      let loose!: LynxElement;
      const made = weakRefsMadeBy(() => {
        inPage = document.createElement('view');
        inPage.appendChild(document.createElement('text'));
        page.appendChild(inPage);
        loose = document.createElement('view');
        processPendingRemovals();
      });

      expect(made).toBe(1);
      expect(LynxElement.byUniqueId(inPage.uniqueId)).toBe(inPage);
      expect(LynxElement.byUniqueId(loose.uniqueId)).toBe(loose);
    });

    it('holds weakly what goes in an element that never goes in the page', () => {
      const document = doc();
      document.createRootElement();
      let child!: LynxElement;
      const made = weakRefsMadeBy(() => {
        // Made before the element it goes in, as #regroup's anonymous texts
        // are: it's settled first, while that element is held strongly.
        child = document.createElement('view');
        const parent = document.createElement('view');
        parent.appendChild(child);
        processPendingRemovals();
      });

      expect(made).toBe(2);
      expect(LynxElement.byUniqueId(child.uniqueId)).toBe(child);
    });

    it('lets go of a subtree removed from the page without being destroyed', async () => {
      const document = doc();
      const page = document.createRootElement();
      const refs = ((): WeakRef<LynxElement>[] => {
        const outer = document.createElement('view');
        const inner = document.createElement('view');
        outer.appendChild(inner);
        page.appendChild(outer);
        processPendingRemovals();
        // A view Angular detached, which nothing keeps then.
        outer.remove();
        processPendingRemovals();
        return watch(outer, inner);
      })();
      await collectGarbage();

      expect(alive(refs)).toEqual([false, false]);
    });

    it('lets go of a subtree moved out of the page', async () => {
      const document = doc();
      const page = document.createRootElement();
      const refs = ((): WeakRef<LynxElement>[] => {
        const outer = document.createElement('view');
        const inner = document.createElement('view');
        const elsewhere = document.createElement('view');
        outer.appendChild(inner);
        page.appendChild(outer);
        processPendingRemovals();
        // Into a parent held weakly already, which its own settling can't
        // reach the move from.
        elsewhere.appendChild(outer);
        processPendingRemovals();
        return watch(elsewhere, outer, inner);
      })();
      await collectGarbage();

      expect(alive(refs)).toEqual([false, false, false]);
    });

    it('holds an element moved within the page as it is', () => {
      const document = doc();
      const page = document.createRootElement();
      const first = document.createElement('view');
      const second = document.createElement('view');
      const moved = document.createElement('view');
      page.appendChild(first);
      page.appendChild(second);
      first.appendChild(moved);
      processPendingRemovals();

      const made = weakRefsMadeBy(() => {
        moved.remove();
        second.appendChild(moved);
        processPendingRemovals();
      });

      expect(made).toBe(0);
      expect(LynxElement.byUniqueId(moved.uniqueId)).toBe(moved);
    });

    it('holds an element strongly again once it is back in the page', () => {
      const document = doc();
      const page = document.createRootElement();
      const moved = document.createElement('view');
      const outside = document.createElement('view');
      outside.appendChild(moved);
      processPendingRemovals();

      const made = weakRefsMadeBy(() => {
        page.appendChild(moved);
        processPendingRemovals();
        // In the page, it's held as it is: moving it out makes a WeakRef.
        outside.appendChild(moved);
        processPendingRemovals();
      });

      expect(made).toBe(1);
    });

    it('lets go of a list item the list let go of', async () => {
      const document = doc();
      const page = document.createRootElement();
      const refs = ((): WeakRef<LynxElement>[] => {
        const list = document.createElement('list');
        const item = document.createElement('list-item');
        const content = document.createElement('view');
        item.appendChild(content);
        list.appendChild(item);
        page.appendChild(list);
        processPendingRemovals();
        item.remove();
        processPendingRemovals();
        processPendingListUpdates();
        return watch(item, content);
      })();
      await collectGarbage();

      expect(alive(refs)).toEqual([false, false]);
    });

    it("holds a list's items weakly when the list is removed without being destroyed", () => {
      const document = doc();
      const page = document.createRootElement();
      const list = document.createElement('list');
      const item = document.createElement('list-item');
      list.appendChild(item);
      page.appendChild(list);
      processPendingRemovals();
      processPendingListUpdates();

      // A list's native element holds its callbacks, and they hold the list,
      // until it's released: so the list isn't collected while removed, but
      // its items mustn't be the registry's to keep.
      const made = weakRefsMadeBy(() => {
        list.remove();
        processPendingRemovals();
      });

      expect(made).toBe(2);
    });

    it("holds a *lynxListFor item weakly, with what's in it, as its list doesn't hold it", () => {
      const document = doc();
      const page = document.createRootElement();
      const list = document.createElement('list');
      page.appendChild(list);
      processPendingRemovals();

      const made = weakRefsMadeBy(() => {
        const item = document.createElement('list-item');
        item.appendChild(document.createElement('view'));
        // What LynxListItemViews marks the root of each view it builds.
        item._ownedByListSource = true;
        list.appendChild(item);
        processPendingRemovals();
      });

      expect(made).toBe(2);
    });

    it('holds weakly an item moved from a list in the page to one out of it', () => {
      const document = doc();
      const page = document.createRootElement();
      const shown = document.createElement('list');
      const elsewhere = document.createElement('list');
      const item = document.createElement('list-item');
      shown.appendChild(item);
      page.appendChild(shown);
      processPendingRemovals();

      // Straight into the other list, with no removal from the first.
      const made = weakRefsMadeBy(() => {
        elsewhere.appendChild(item);
        processPendingRemovals();
      });

      expect(made).toBe(1);
    });

    it('lets go of a wrapper a query made, without waiting for a cycle to end', async () => {
      const document = doc();
      const page = document.createRootElement();
      const view = document.createElement('view');
      page.appendChild(view);
      processPendingRemovals();
      // Whatever flush was coming has come: none is after the query.
      await flush();
      // A native element no wrapper was made for, after the view.
      const g = globalThis as unknown as FakeNativeGlobal<FakeEl>;
      g.__AppendElement(
        page.element as unknown as FakeEl,
        g.__CreateView() as FakeEl,
      );
      const ref = ((): WeakRef<LynxElement> => {
        const found = view.nextSibling()!;
        expect(LynxElement.byUniqueId(found.uniqueId)).toBe(found);
        return new WeakRef(found);
      })();
      await collectGarbage();

      expect(ref.deref()).toBeUndefined();
    });

    it("lets go of the old page's elements when a new app takes the page", async () => {
      const refs = ((): WeakRef<LynxElement>[] => {
        const old = new LynxDocument();
        const page = old.createRootElement();
        const child = old.createElement('view');
        page.appendChild(child);
        processPendingRemovals();
        return watch(page, child);
      })();
      // A re-bootstrap's document, which takes the page over.
      new LynxDocument().createRootElement();
      await collectGarbage();

      expect(alive(refs)).toEqual([false, false]);
    });

    it("finds an element before its cycle's end", () => {
      const document = doc();
      const page = document.createRootElement();
      const view = document.createElement('view');
      page.appendChild(view);

      expect(LynxElement.byUniqueId(view.uniqueId)).toBe(view);
    });
  });

  describe('LynxElement.markDestroyed', () => {
    const doc = (): LynxDocument =>
      TestBed.inject(LYNX_DOCUMENT) as LynxDocument;

    it("doesn't register a parent again when a child's removal commits after the parent's", () => {
      const document = doc();
      const page = document.createRootElement();
      const outer = document.createElement('view');
      const inner = document.createElement('view');
      const leaf = document.createElement('text');
      page.appendChild(outer);
      outer.appendChild(inner);
      inner.appendChild(leaf);
      const refs = [outer, inner, leaf].map(
        (el) => el.element as unknown as FakeEl,
      );

      // Both removals are queued, the outer one first: committing it
      // releases inner too, before inner's own removal commits.
      outer.markDestroyed();
      outer.remove();
      leaf.markDestroyed();
      leaf.remove();
      processPendingRemovals();

      // Looking the parent up by its native ref would have made it a new
      // wrapper, registered for good.
      expect(registered(refs)).toEqual([false, false, false]);
    });

    it('waits for an element still in the tree to be removed', () => {
      const document = doc();
      const page = document.createRootElement();
      const el = document.createElement('view');
      page.appendChild(el);
      const ref = el.element as unknown as FakeEl;

      // As when a leave animation holds Angular's removal back.
      el.markDestroyed();
      processPendingRemovals();
      expect(registered([ref])).toEqual([true]);

      el.remove();
      processPendingRemovals();
      expect(registered([ref])).toEqual([false]);
    });

    it('keeps an element put back in the tree in the same cycle', () => {
      const document = doc();
      const page = document.createRootElement();
      const el = document.createElement('view');
      page.appendChild(el);
      const ref = el.element as unknown as FakeEl;

      el.markDestroyed();
      el.remove();
      page.appendChild(el);
      processPendingRemovals();

      expect(registered([ref])).toEqual([true]);
      expect(ref.parent).toBe(pageRoot);
    });

    it('releases a detached element destroyed outside change detection, on its own', async () => {
      const document = doc();
      const page = document.createRootElement();
      const el = document.createElement('view');
      page.appendChild(el);
      el.remove();
      processPendingRemovals();
      const ref = el.element as unknown as FakeEl;
      expect(registered([ref])).toEqual([true]);

      el.markDestroyed();
      await flush();

      expect(registered([ref])).toEqual([false]);
    });

    it('never releases the page', () => {
      const document = doc();
      const page = document.createRootElement();
      page.markDestroyed();
      processPendingRemovals();

      expect(registered([pageRoot])).toEqual([true]);
    });
  });

  describe("turning a removed modal's exclusive focus off", () => {
    // What reached native, in order: each element's removal from its parent,
    // and each write of accessibility-exclusive-focus. Android's Lynx takes
    // an element out of its exclusive map only when the attribute goes off
    // or its native view is destroyed, never when it leaves the tree: while
    // the map holds one, a screen reader reaches only what's under it, so
    // after a confirm dialog closed, TalkBack reached nothing on the page.
    let writes: string[];
    /**
     * An element's id, else its first class, else its tag: a rebuilt element
     * gets its attributes before its classes.
     */
    const label = (n: FakeEl) =>
      (n.attrs.get('id') as string | undefined) ?? [...n.classes][0] ?? n.tag;
    beforeEach(() => {
      writes = [];
      const g = globalThis as unknown as FakeNativeGlobal<FakeEl>;
      const remove = g.__RemoveElement;
      const set = g.__SetAttribute;
      g.__RemoveElement = (parent: FakeEl, child: FakeEl) => {
        writes.push(`remove ${label(child)}`);
        return remove(parent, child);
      };
      const flushTree = g.__FlushElementTree;
      g.__FlushElementTree = (n?: FakeEl, ...rest: unknown[]) => {
        if (n) writes.push(`flush ${label(n)}`);
        return (flushTree as (...args: unknown[]) => unknown)(n, ...rest);
      };
      g.__SetAttribute = (n: FakeEl, name: string, value: unknown) => {
        if (name === 'accessibility-exclusive-focus') {
          writes.push(`${label(n)} exclusive: ${value}`);
        }
        set(n, name, value);
      };
    });

    /**
     * A confirm dialog: a scrim, and in it the modal.
     */
    @Component({
      selector: 'confirm-host',
      schemas: [CUSTOM_ELEMENTS_SCHEMA],
      encapsulation: ViewEncapsulation.None,
      template: `
        @if (open()) {
          <view class="scrim">
            <view class="modal" accessibility-exclusive-focus="true">
              <text>Delete it?</text>
            </view>
          </view>
        }
        @if (sheet()) {
          <view class="sheet" aria-modal="true"></view>
        }
        <view class="kept" accessibility-exclusive-focus="true"></view>
      `,
    })
    class ConfirmHost {
      readonly open = signal(true);
      readonly sheet = signal(true);
    }

    it('turns it off before the modal leaves the tree, and leaves every other element alone', async () => {
      const fixture = TestBed.createComponent(ConfirmHost);
      fixture.detectChanges();
      writes.length = 0;

      fixture.componentInstance.open.set(false);
      fixture.detectChanges();
      await flush();

      expect(writes).toEqual([
        'modal exclusive: false',
        'flush modal',
        'remove scrim',
      ]);
      expect(
        findByClass('kept')[0]!.attrs.get('accessibility-exclusive-focus'),
      ).toBe(true);
    });

    it('turns off the one aria-modal gives', async () => {
      const fixture = TestBed.createComponent(ConfirmHost);
      fixture.detectChanges();
      writes.length = 0;

      fixture.componentInstance.sheet.set(false);
      fixture.detectChanges();
      await flush();

      expect(writes).toEqual([
        'sheet exclusive: false',
        'flush sheet',
        'remove sheet',
      ]);
    });

    it('writes nothing more for a modal whose exclusive focus went off before it left', async () => {
      @Component({
        selector: 'toggled-modal-host',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        encapsulation: ViewEncapsulation.None,
        template: `
          @if (open()) {
            <view
              class="modal"
              [attr.accessibility-exclusive-focus]="held() ? 'true' : null"
            ></view>
          }
        `,
      })
      class ToggledModalHost {
        readonly open = signal(true);
        readonly held = signal(true);
      }
      const fixture = TestBed.createComponent(ToggledModalHost);
      fixture.detectChanges();
      fixture.componentInstance.held.set(false);
      fixture.detectChanges();
      writes.length = 0;

      fixture.componentInstance.open.set(false);
      fixture.detectChanges();
      await flush();

      expect(writes).toEqual(['remove modal']);
    });

    it('turns it off in a static <list-item> the list takes out', async () => {
      @Component({
        selector: 'list-modal-host',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        encapsulation: ViewEncapsulation.None,
        template: `
          <list>
            @if (open()) {
              <list-item class="row" item-key="row">
                <view class="modal" accessibility-exclusive-focus="true"></view>
              </list-item>
            }
          </list>
        `,
      })
      class ListModalHost {
        readonly open = signal(true);
      }
      const fixture = TestBed.createComponent(ListModalHost);
      fixture.detectChanges();
      writes.length = 0;

      fixture.componentInstance.open.set(false);
      fixture.detectChanges();
      await flush();

      // Native keeps a list's item after the list's update says it's gone.
      expect(writes).toEqual(['modal exclusive: false']);
    });

    it('has it on again when the modal comes back, rebuilt', async () => {
      // Whether the frame shows its content.
      const frameOpen = signal(true);
      @Component({
        selector: 'modal-frame',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        encapsulation: ViewEncapsulation.None,
        template: `@if (open()) {
          <view class="frame"><ng-content /></view>
        }`,
      })
      class ModalFrame {
        readonly open = frameOpen;
      }
      @Component({
        selector: 'projected-modal-host',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        encapsulation: ViewEncapsulation.None,
        imports: [ModalFrame],
        template: `<modal-frame
          ><view id="modal" accessibility-exclusive-focus="true"></view
        ></modal-frame>`,
      })
      class ProjectedModalHost {}
      const fixture = TestBed.createComponent(ProjectedModalHost);
      fixture.detectChanges();

      frameOpen.set(false);
      fixture.detectChanges();
      await flush();
      writes.length = 0;
      frameOpen.set(true);
      fixture.detectChanges();
      await flush();

      // The projected modal outlived its frame, and comes back in a new
      // native element, with its attributes.
      expect(writes).toContain('modal exclusive: true');
      writes.length = 0;

      frameOpen.set(false);
      fixture.detectChanges();
      await flush();

      expect(writes).toEqual([
        'modal exclusive: false',
        'flush modal',
        'remove frame',
      ]);
    });
  });

  describe('hiding the fields behind an open modal on Android', () => {
    // What reached native: each write of accessibility-elements-hidden, by
    // the field's id. Lynx keeps a screen reader in a modal only for its
    // <view>s and <text>s: TalkBack still reached a page's <input>s behind
    // an open sheet.
    let writes: string[];
    // Destroyed after each test: a modal left open would hide the next
    // test's fields.
    let fixtures: ComponentFixture<{
      readonly open: WritableSignal<boolean>;
    }>[];
    beforeEach(() => {
      fixtures = [];
      vi.stubGlobal('SystemInfo', { platform: 'Android' });
      writes = [];
      const g = globalThis as unknown as FakeNativeGlobal<FakeEl>;
      const set = g.__SetAttribute;
      g.__SetAttribute = (n: FakeEl, name: string, value: unknown) => {
        if (name === 'accessibility-elements-hidden') {
          writes.push(`${String(n.attrs.get('id'))} hidden: ${String(value)}`);
        }
        set(n, name, value);
      };
    });
    afterEach(async () => {
      for (const fixture of fixtures) {
        fixture.componentInstance.open.set(false);
        fixture.detectChanges();
        await flush();
        fixture.destroy();
      }
      vi.unstubAllGlobals();
      vi.stubGlobal('__MAIN_THREAD__', true);
    });

    /**
     * A log in page, with a sheet over it whose own field stays reachable.
     */
    @Component({
      selector: 'sheet-host',
      schemas: [CUSTOM_ELEMENTS_SCHEMA],
      encapsulation: ViewEncapsulation.None,
      template: `
        <input id="email" />
        <textarea id="note" [attr.aria-hidden]="noteHidden()"></textarea>
        @if (later()) {
          <input id="later" />
        }
        @if (open()) {
          <view class="scrim">
            <view accessibility-exclusive-focus="true">
              <input id="code" />
            </view>
          </view>
        }
      `,
    })
    class SheetHost {
      readonly open = signal(false);
      readonly later = signal(false);
      readonly noteHidden = signal<string | null>(null);
    }

    const opened = async () => {
      const fixture = TestBed.createComponent(SheetHost);
      fixtures.push(fixture);
      fixture.detectChanges();
      await flush();
      writes.length = 0;
      fixture.componentInstance.open.set(true);
      fixture.detectChanges();
      await flush();
      return fixture;
    };

    it("hides the page's fields while it's open, not its own, and shows them once it's gone", async () => {
      const fixture = await opened();

      expect(writes.sort()).toEqual([
        'email hidden: true',
        'note hidden: true',
      ]);
      writes.length = 0;

      fixture.componentInstance.open.set(false);
      fixture.detectChanges();
      await flush();

      expect(writes.sort()).toEqual([
        'email hidden: false',
        'note hidden: false',
      ]);
    });

    it('hides a field that goes in the page while the modal is open', async () => {
      const fixture = await opened();
      writes.length = 0;

      fixture.componentInstance.later.set(true);
      fixture.detectChanges();
      await flush();

      // The fields hidden already aren't written again.
      expect(writes).toEqual(['later hidden: true']);
    });

    it('hides a field again that comes back rebuilt while the modal is open', async () => {
      /**
       * A log in form, which the test takes out of the page and puts back,
       * as the router does with a route it keeps.
       */
      @Component({
        selector: 'kept-form',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        encapsulation: ViewEncapsulation.None,
        template: `<input id="email" />`,
      })
      class KeptForm {}
      /**
       * An outlet for the form, and a sheet.
       */
      @Component({
        selector: 'kept-form-host',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        encapsulation: ViewEncapsulation.None,
        imports: [OutletAnchor],
        template: `
          <ng-container outletAnchor />
          @if (open()) {
            <view accessibility-exclusive-focus="true"></view>
          }
        `,
      })
      class KeptFormHost {
        readonly open = signal(false);
      }
      const fixture = TestBed.createComponent(KeptFormHost);
      fixtures.push(fixture);
      fixture.detectChanges();
      const outlet = lastOutletVcr;
      outlet.createComponent(KeptForm);
      fixture.detectChanges();
      await flush();
      fixture.componentInstance.open.set(true);
      fixture.detectChanges();
      await flush();
      const kept = outlet.detach()!;
      fixture.detectChanges();
      await flush();
      writes.length = 0;

      // Out of the page for a flush, so it comes back in a new native
      // element, which has none of the old one's attributes.
      outlet.insert(kept);
      fixture.detectChanges();
      await flush();

      expect(writes).toEqual(['email hidden: true']);
    });

    it('hides a field in an item that moves into a <list> while the modal is open', () => {
      const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
      const page = document.createRootElement();
      const modal = document.createElement('view');
      modal.setAttribute('accessibility-exclusive-focus', 'true');
      page.appendChild(modal);
      const list = document.createElement('list');
      page.appendChild(list);
      // Built out of the page, as a portal's content is.
      const item = document.createElement('list-item');
      const field = document.createElement('input');
      field.setAttribute('id', 'moved');
      item.appendChild(field);
      processPendingRemovals();

      try {
        list.appendChild(item);
        processPendingRemovals();

        expect(writes).toEqual(['moved hidden: true']);
      } finally {
        modal.setAttribute('accessibility-exclusive-focus', 'false');
        processPendingRemovals();
      }
    });

    it("hides a field in a <list>'s item, which isn't in the list's children", async () => {
      /**
       * A list with a search field in its header item, and a sheet.
       */
      @Component({
        selector: 'list-sheet-host',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        encapsulation: ViewEncapsulation.None,
        template: `
          <list>
            <list-item item-key="header"><input id="search" /></list-item>
            @if (later()) {
              <list-item item-key="later"><input id="later" /></list-item>
            }
          </list>
          @if (open()) {
            <view accessibility-exclusive-focus="true"></view>
          }
        `,
      })
      class ListSheetHost {
        readonly open = signal(false);
        readonly later = signal(false);
      }
      const fixture = TestBed.createComponent(ListSheetHost);
      fixtures.push(fixture);
      fixture.detectChanges();
      await flush();

      fixture.componentInstance.open.set(true);
      fixture.detectChanges();
      await flush();

      expect(writes).toEqual(['search hidden: true']);
      writes.length = 0;

      // An item that goes in the list while the sheet is open.
      fixture.componentInstance.later.set(true);
      fixture.detectChanges();
      await flush();

      expect(writes).toEqual(['later hidden: true']);
      writes.length = 0;

      fixture.componentInstance.open.set(false);
      fixture.detectChanges();
      await flush();

      expect(writes.sort()).toEqual([
        'later hidden: false',
        'search hidden: false',
      ]);
    });

    it("keeps a field hidden that the app hides itself, and gives it back the app's own value", async () => {
      const fixture = TestBed.createComponent(SheetHost);
      fixtures.push(fixture);
      fixture.componentInstance.noteHidden.set('true');
      fixture.detectChanges();
      await flush();
      writes.length = 0;

      // The app shows the field in the cycle the modal opens, as an error
      // handler that ends a busy state and opens a sheet does: its removal
      // waits for the end of the cycle, after the modal hid the field, and
      // Lynx applies a flush's removals after its sets.
      fixture.componentInstance.noteHidden.set(null);
      fixture.componentInstance.open.set(true);
      fixture.detectChanges();
      await flush();

      expect(writes.filter((write) => write.startsWith('note'))).toEqual([
        'note hidden: true',
      ]);

      // The app's own value, kept while the modal hides the field.
      fixture.componentInstance.noteHidden.set('true');
      fixture.detectChanges();
      await flush();
      fixture.componentInstance.noteHidden.set(null);
      fixture.detectChanges();
      await flush();
      fixture.componentInstance.noteHidden.set('true');
      fixture.detectChanges();
      await flush();

      expect(writes.filter((write) => write.startsWith('note'))).toEqual([
        'note hidden: true',
      ]);
      writes.length = 0;

      fixture.componentInstance.open.set(false);
      fixture.detectChanges();
      await flush();

      expect(writes.sort()).toEqual([
        'email hidden: false',
        'note hidden: true',
      ]);
    });

    it('hides nothing for a modal that is not in the page', async () => {
      /**
       * A frame that shows what it's given only when open.
       */
      @Component({
        selector: 'closed-frame',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        encapsulation: ViewEncapsulation.None,
        template: `@if (open()) {
          <view><ng-content /></view>
        }`,
      })
      class ClosedFrame {
        readonly open = signal(false);
      }
      /**
       * A field, and a modal its frame doesn't show yet.
       */
      @Component({
        selector: 'closed-modal-host',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        encapsulation: ViewEncapsulation.None,
        imports: [ClosedFrame],
        template: `<input id="email" /><closed-frame
            ><view accessibility-exclusive-focus="true"></view
          ></closed-frame>`,
      })
      class ClosedModalHost {}
      const fixture = TestBed.createComponent(ClosedModalHost);
      fixture.detectChanges();
      await flush();

      expect(writes).toEqual([]);
      fixture.destroy();
    });

    it('leaves the fields alone on iOS, where Lynx hides what is beside the modal', async () => {
      vi.stubGlobal('SystemInfo', { platform: 'iOS' });
      await opened();

      expect(writes).toEqual([]);
    });
  });

  describe("ending the platform's animations of a destroyed view (issue #841)", () => {
    // What reached native, in order: each element's removal from its parent,
    // and each inline style written. On iOS the platform's animator puts a
    // stopped animation back every frame even once its view is gone, so the
    // animation has to end while the element is still in the tree.
    let writes: string[];
    beforeEach(() => {
      writes = [];
      const g = globalThis as unknown as FakeNativeGlobal<FakeEl>;
      const remove = g.__RemoveElement;
      const style = g.__AddInlineStyle;
      g.__RemoveElement = (parent: FakeEl, child: FakeEl) => {
        writes.push(
          `remove ${child.classes.values().next().value ?? child.tag}`,
        );
        return remove(parent, child);
      };
      g.__AddInlineStyle = (n: FakeEl, key: string, value: unknown) => {
        if (key === 'animation') {
          writes.push(`${[...n.classes][0] ?? n.tag} animation: ${value}`);
        }
        style(n, key, value);
      };
    });

    @Component({
      selector: 'spinner-host',
      schemas: [CUSTOM_ELEMENTS_SCHEMA],
      encapsulation: ViewEncapsulation.None,
      template: `
        @if (show()) {
          <view class="box">
            <view
              class="turn"
              enable-new-animator="false"
              style="animation: turn 1600ms linear infinite;"
            ></view>
            <view class="pulse" style="animation: pulse 1s infinite;"></view>
          </view>
        }
        <view
          class="kept"
          enable-new-animator="false"
          style="animation: turn 1600ms linear infinite;"
        ></view>
      `,
    })
    class SpinnerHost {
      readonly show = signal(true);
    }

    it('ends them before the view leaves the tree, and leaves every other element alone', async () => {
      const fixture = TestBed.createComponent(SpinnerHost);
      fixture.detectChanges();
      expect(writes).toEqual([]);

      fixture.componentInstance.show.set(false);
      fixture.detectChanges();
      await flush();

      // The turning view's animation ends, then the box goes. The pulse is
      // on Lynx's own animator, which stops with its element, and the kept
      // spinner is still shown.
      expect(writes).toEqual(['turn animation: none', 'remove box']);
      expect(findByClass('kept')[0]!.styles.has('animation')).toBe(false);
    });

    it('ends them in a static <list-item> the list takes out', async () => {
      @Component({
        selector: 'list-spinner-host',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        encapsulation: ViewEncapsulation.None,
        template: `
          <list>
            @if (loading()) {
              <list-item class="empty" item-key="empty">
                <view class="turn" enable-new-animator="false"></view>
                <view class="turn-too" enable-new-animator="false"></view>
              </list-item>
            }
          </list>
        `,
      })
      class ListSpinnerHost {
        readonly loading = signal(true);
      }
      const fixture = TestBed.createComponent(ListSpinnerHost);
      fixture.detectChanges();

      fixture.componentInstance.loading.set(false);
      fixture.detectChanges();
      await flush();

      // Native keeps a list's item after the list's update says it's gone,
      // so nothing else would have stopped them.
      expect(writes).toEqual([
        'turn animation: none',
        'turn-too animation: none',
      ]);
    });

    it('only for the elements that asked for the platform’s animators', async () => {
      @Component({
        selector: 'toggled-host',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        encapsulation: ViewEncapsulation.None,
        template: `
          @if (show()) {
            <view
              class="turn"
              [attr.enable-new-animator]="platform() ? 'false' : 'true'"
            ></view>
          }
        `,
      })
      class ToggledHost {
        readonly show = signal(true);
        readonly platform = signal(true);
      }
      const fixture = TestBed.createComponent(ToggledHost);
      fixture.detectChanges();
      fixture.componentInstance.platform.set(false);
      fixture.detectChanges();
      // Only what the removal writes: the first render moved the `@if`'s
      // anchor back after the view appended before it (see LynxElement's
      // #appendsBeforeTail).
      writes.length = 0;

      fixture.componentInstance.show.set(false);
      fixture.detectChanges();
      await flush();

      expect(writes).toEqual(['remove turn']);
    });

    // Issue #864: an element a server render's snapshot hydrates is the
    // snapshot's own native element (see LynxHydrateDocument), already in its
    // parent with the attributes the server wrote.
    describe('hydrated from a server render', () => {
      /**
       * Renders `type` as the server would, and returns a copy of the native
       * tree it built, with the elements Angular asked for in the order it
       * asked: the page and the queue LynxHydrateDocument takes.
       */
      const serverRender = (
        type: new () => unknown,
      ): { page: FakeEl; queue: FakeEl[] } => {
        const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
        const made: FakeEl[] = [];
        for (const name of [
          'createElement',
          'createText',
          'createComment',
        ] as const) {
          const original = document[name].bind(document) as (
            ...args: unknown[]
          ) => BaseLynxElement;
          vi.spyOn(document, name).mockImplementation(((...args: unknown[]) => {
            const el = original(...args);
            made.push(el.element as unknown as FakeEl);
            return el;
          }) as never);
        }
        TestBed.createComponent(type).detectChanges();
        const copies = new Map<FakeEl, FakeEl>();
        const copy = (n: FakeEl): FakeEl => {
          const c = makeEl(n.tag, n.text);
          c.attrs = new Map(n.attrs);
          c.classes = new Set(n.classes);
          c.styles = new Map(n.styles);
          copies.set(n, c);
          for (const child of n.children) {
            const cc = copy(child);
            cc.parent = c;
            c.children.push(cc);
          }
          return c;
        };
        const page = copy(pageRoot);
        return { page, queue: made.map((n) => copies.get(n)!) };
      };

      const hydrate = <T>(type: new () => T) => {
        const { page, queue } = serverRender(type);
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
          providers: [
            provideZonelessChangeDetection(),
            {
              provide: LYNX_DOCUMENT,
              useValue: new LynxHydrateDocument(page as never, queue as never),
            },
            LynxRendererFactory2,
            { provide: RendererFactory2, useExisting: LynxRendererFactory2 },
          ],
        });
        const fixture = TestBed.createComponent(type);
        fixture.detectChanges();
        // The server's copy went with its test module.
        writes.length = 0;
        return { fixture, page, queue };
      };

      it('ends them before the view leaves the tree', async () => {
        const { fixture, queue } = hydrate(SpinnerHost);
        // Hydrated, not built again.
        expect(created.filter((n) => n.classes.has('turn'))).toHaveLength(2);
        expect(queue.some((n) => n.classes.has('turn'))).toBe(true);

        fixture.componentInstance.show.set(false);
        fixture.detectChanges();
        await flush();

        expect(writes).toEqual(['turn animation: none', 'remove box']);
      });

      it('ends them in a child component, with the attribute bound', async () => {
        @Component({
          selector: 'turning-spinner',
          schemas: [CUSTOM_ELEMENTS_SCHEMA],
          encapsulation: ViewEncapsulation.None,
          template: `<view
            class="turn"
            [attr.enable-new-animator]="'false'"
          ></view>`,
        })
        class TurningSpinner {}
        @Component({
          selector: 'nested-host',
          imports: [TurningSpinner],
          schemas: [CUSTOM_ELEMENTS_SCHEMA],
          encapsulation: ViewEncapsulation.None,
          template: `
            @if (show()) {
              <view class="box"
                ><view class="inner"><turning-spinner /></view
              ></view>
            }
          `,
        })
        class NestedHost {
          readonly show = signal(true);
        }
        const { fixture } = hydrate(NestedHost);

        fixture.componentInstance.show.set(false);
        fixture.detectChanges();
        await flush();

        expect(writes).toEqual(['turn animation: none', 'remove box']);
      });
    });

    /**
     * A view holding a platform-animated element, and another view beside
     * it. The tests below drive LynxElement directly, as Angular's renderer
     * does: a destroyed view's top node is marked destroyed (destroyNode) and
     * removed, and the cycle's end commits the removals.
     */
    const make = (): {
      page: LynxElement;
      view: LynxElement;
      other: LynxElement;
      el: LynxElement;
      ref: FakeEl;
    } => {
      const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
      const page = document.createRootElement() as LynxElement;
      const view = document.createElement('view') as LynxElement;
      const other = document.createElement('view') as LynxElement;
      const el = document.createElement('view') as LynxElement;
      el.setAttribute('enable-new-animator', 'false');
      el.setAttribute('style', 'animation: turn 1600ms linear infinite;');
      page.appendChild(view);
      page.appendChild(other);
      view.appendChild(el);
      return { page, view, other, el, ref: el.element as unknown as FakeEl };
    };
    const ended = (): string[] => writes.filter((w) => w.endsWith('none'));

    it('ends nothing while a destroyed view is still in the tree', () => {
      const { view } = make();

      // As when a leave animation holds Angular's removal back.
      view.markDestroyed();
      processPendingRemovals();

      expect(writes).toEqual([]);
    });

    it('ends nothing in an element put back in the tree', () => {
      const { page, view, other, el } = make();

      // Angular took the view out and put it back (a move), and moved the
      // element out of it before the view went (CDK's DomPortal).
      view.markDestroyed();
      view.remove();
      page.appendChild(view);
      processPendingRemovals();
      el.remove();
      other.appendChild(el);
      view.markDestroyed();
      view.remove();
      processPendingRemovals();

      // The move into `other`, before the view now, was rebuilt (see
      // #removeIfMoveWouldBeLost): only the old native element's animation
      // ended, and the new one turns.
      expect(ended()).toEqual(['view animation: none']);
      expect((el.element as unknown as FakeEl).styles.has('animation')).toBe(
        false,
      );
      // Still noted: it ends with the view it's in now.
      other.markDestroyed();
      other.remove();
      processPendingRemovals();
      expect(writes.slice(-2)).toEqual(['view animation: none', 'remove view']);
    });

    it('ends it in an element moved into a view destroyed already', () => {
      const { other, el } = make();

      other.markDestroyed();
      el.remove();
      other.appendChild(el);
      other.remove();
      processPendingRemovals();

      expect(ended()).toEqual(['view animation: none']);
    });

    it('ends it in a destroyed element put into another destroyed view', () => {
      const { other, el } = make();

      el.markDestroyed();
      other.markDestroyed();
      el.remove();
      other.appendChild(el);
      other.remove();
      processPendingRemovals();

      expect(ended()).toEqual(['view animation: none']);
    });

    it('ends it in the old native element of a rebuilt move, and in the new one when its view goes', () => {
      const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
      const page = document.createRootElement();
      const other = document.createElement('view');
      const view = document.createElement('view');
      const el = document.createElement('view');
      el.setAttribute('enable-new-animator', 'false');
      page.appendChild(other);
      page.appendChild(view);
      view.appendChild(el);
      const old = el.element as unknown as FakeEl;

      // The destination comes first in the tree, so the move is rebuilt
      // (see #removeIfMoveWouldBeLost): the old native element leaves the
      // tree, and a new one takes its place.
      view.markDestroyed();
      other.markDestroyed();
      el.remove();
      other.appendChild(el);
      const rebuilt = el.element as unknown as FakeEl;
      expect(rebuilt).not.toBe(old);
      expect(old.styles.get('animation')).toBe('none');
      expect(rebuilt.styles.has('animation')).toBe(false);

      // The new one turns while the destination is shown, and ends with it.
      view.remove();
      processPendingRemovals();
      expect(rebuilt.styles.has('animation')).toBe(false);
      other.remove();
      processPendingRemovals();
      expect(rebuilt.styles.get('animation')).toBe('none');
    });

    it('ends it in a detached view, and starts it again in the view put back', () => {
      const { page, view, el, ref } = make();

      // Taken out to be put back in a later cycle, as a ViewContainerRef's
      // detach() does: its native elements go, and come back rebuilt.
      view.remove();
      processPendingRemovals();
      expect(ref.styles.get('animation')).toBe('none');
      page.appendChild(view);
      processPendingRemovals();

      const rebuilt = el.element as unknown as FakeEl;
      expect(rebuilt).not.toBe(ref);
      expect(rebuilt.styles.has('animation')).toBe(false);
      expect(rebuilt.styles.get('__inline')).toContain('animation: turn');
    });

    it('ends it again in an element rebuilt after its release', () => {
      const { page, view, el } = make();
      view.markDestroyed();
      view.remove();
      processPendingRemovals();

      // Shown again after all (content a surviving view projected): rebuilt
      // from its caches, with a new native element, and destroyed again.
      page.appendChild(el);
      el.markDestroyed();
      el.remove();
      processPendingRemovals();

      expect(ended()).toEqual(['view animation: none', 'view animation: none']);
    });

    it('ends it in a list item moved into a list, as its native element leaves the view', () => {
      const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
      const page = document.createRootElement();
      const view = document.createElement('view');
      const list = document.createElement('list');
      const item = document.createElement('list-item');
      item.setAttribute('enable-new-animator', 'false');
      page.appendChild(view);
      page.appendChild(list);
      view.appendChild(item);
      const ref = item.element as unknown as FakeEl;

      // Moved into the list in the cycle its old parent is destroyed, before
      // or after Angular marks it: the old parent's children still name it
      // until its removal from them commits.
      view.markDestroyed();
      item.remove();
      list.appendChild(item);
      view.remove();
      processPendingRemovals();

      // Its removal from the view reached native, as the list appends it
      // only when native asks for it, so its old native element left the
      // tree, and its animation ended with it. The list shows a rebuilt one,
      // whose animation runs, and ends with the list.
      const rebuilt = item.element as unknown as FakeEl;
      expect(rebuilt).not.toBe(ref);
      expect(registered([ref, rebuilt])).toEqual([false, true]);
      expect(ended()).toEqual(['list-item animation: none']);
      expect(rebuilt.styles.has('animation')).toBe(false);
      list.markDestroyed();
      list.remove();
      processPendingRemovals();
      expect(ended()).toEqual([
        'list-item animation: none',
        'list-item animation: none',
      ]);
      expect(rebuilt.styles.get('animation')).toBe('none');
    });

    it('keeps a list item that left a view destroyed after it moved', () => {
      const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
      const page = document.createRootElement();
      const view = document.createElement('view');
      const list = document.createElement('list');
      const item = document.createElement('list-item');
      page.appendChild(view);
      page.appendChild(list);
      view.appendChild(item);
      const ref = item.element as unknown as FakeEl;

      item.remove();
      list.appendChild(item);
      view.markDestroyed();
      view.remove();
      processPendingRemovals();

      // Rebuilt, as its native element went with the view (see the test
      // above), and kept.
      const rebuilt = item.element as unknown as FakeEl;
      expect(rebuilt).not.toBe(ref);
      expect(registered([rebuilt])).toEqual([true]);
    });
  });

  describe('an element moved into a <list> (issue #863)', () => {
    /**
     * Asks `list` for its item at `index` as native does once the list's
     * update has told it about the item, after the cycle's flush, and returns
     * the native element the list appended.
     */
    const askForItem = (list: FakeEl, index: number): FakeEl | undefined => {
      const id = listItemCallbacks.get(list)!(list, list.id, index, 1);
      return list.children.find((child) => child.id === id);
    };

    it('shows it after a remove-then-insert from another parent in one cycle', async () => {
      const fixture = TestBed.createComponent(ListMoveHost);
      fixture.detectChanges();
      await flush();
      expect(findRenderedByClass('moved-text')).toHaveLength(1);

      fixture.componentInstance.show.set(true);
      fixture.detectChanges();
      await flush();

      // Not drawn in the view it left while the list waits for native.
      const [home] = findByClass('home');
      expect(home!.children).toEqual([]);
      const [list] = findByClass('borrowing-list');
      const item = askForItem(list!, 0);
      expect(item).toBe(
        (listItemSource as LynxElement).element as unknown as FakeEl,
      );
      // Drawn in the list, its children with it, on a live native element.
      const [text] = findRenderedByClass('moved-text');
      expect(isAncestorOf(list!, text!)).toBe(true);
      expect(isAncestorOf(item!, text!)).toBe(true);
    });

    it('rebuilds one removed in an earlier cycle as the list takes it', () => {
      const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
      const page = document.createRootElement();
      const view = document.createElement('view');
      const list = document.createElement('list');
      const item = document.createElement('list-item');
      item.setAttribute('class', 'later');
      page.appendChild(view);
      page.appendChild(list);
      view.appendChild(item);
      const ref = item.element as unknown as FakeEl;

      // Taken out, and its removal flushed (a detached view).
      item.remove();
      processPendingRemovals();
      (globalThis as unknown as FakeNativeGlobal<FakeEl>).__FlushElementTree();
      expect(ref.hasPaintingNode).toBe(false);

      list.appendChild(item);
      const rebuilt = item.element as unknown as FakeEl;
      expect(rebuilt).not.toBe(ref);
      expect(rebuilt.hasPaintingNode).toBe(true);
      expect(registered([rebuilt])).toEqual([true]);
    });

    it('keeps one Angular destroyed before a list took it', () => {
      const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
      const page = document.createRootElement();
      const view = document.createElement('view');
      const list = document.createElement('list');
      const item = document.createElement('list-item');
      page.appendChild(view);
      page.appendChild(list);
      view.appendChild(item);

      // Whoever puts it back still uses it, as with any other parent.
      item.markDestroyed();
      item.remove();
      list.appendChild(item);
      processPendingRemovals();

      expect(registered([item.element as unknown as FakeEl])).toEqual([true]);
    });

    it("doesn't rebuild one whose list goes in the same cycle", () => {
      const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
      const page = document.createRootElement();
      const view = document.createElement('view');
      const list = document.createElement('list');
      const item = document.createElement('list-item');
      page.appendChild(view);
      page.appendChild(list);
      view.appendChild(item);
      const ref = item.element as unknown as FakeEl;

      item.remove();
      list.appendChild(item);
      list.markDestroyed();
      list.remove();
      processPendingRemovals();

      // Released with the list, on the native element it had.
      expect(item.element as unknown as FakeEl).toBe(ref);
      expect(registered([ref])).toEqual([false]);
    });

    /**
     * A page holding `view`, which holds `item`, and a `<list>` in `holder`
     * after it.
     */
    const makeMove = () => {
      const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
      const page = document.createRootElement();
      const view = document.createElement('view');
      const holder = document.createElement('view');
      const list = document.createElement('list');
      const item = document.createElement('list-item');
      page.appendChild(view);
      page.appendChild(holder);
      holder.appendChild(list);
      view.appendChild(item);
      return {
        page,
        view,
        holder,
        list,
        item,
        ref: item.element as unknown as FakeEl,
      };
    };

    it('rebuilds one moved in with no removal when its old parent goes', () => {
      const { view, list, item, ref } = makeMove();

      // A DomPortal's move: an insert alone. The view still holds its native
      // element, and takes it when Angular destroys the view.
      list.appendChild(item);
      view.markDestroyed();
      view.remove();
      processPendingRemovals();
      (globalThis as unknown as FakeNativeGlobal<FakeEl>).__FlushElementTree();

      const rebuilt = item.element as unknown as FakeEl;
      expect(rebuilt).not.toBe(ref);
      expect(rebuilt.hasPaintingNode).toBe(true);
      expect(registered([rebuilt])).toEqual([true]);
    });

    it("leaves a detached old parent's children when it's rebuilt", () => {
      const { page, view, list, item } = makeMove();

      list.appendChild(item);
      view.remove();
      processPendingRemovals();
      const rebuilt = item.element as unknown as FakeEl;

      // Shown again, the view is rebuilt without the item, which stays the
      // list's.
      page.appendChild(view);
      const children = (view.element as unknown as FakeEl).children;
      expect(children).not.toContain(rebuilt);
      expect(item.element as unknown as FakeEl).toBe(rebuilt);
      expect(item.parentNode()).toBe(list);
    });

    it("doesn't rebuild one when something around its list goes in the same cycle", () => {
      const { holder, list, item, ref } = makeMove();

      // Angular marks only the top of what it destroys: not the list.
      item.remove();
      list.appendChild(item);
      holder.markDestroyed();
      holder.remove();
      processPendingRemovals();

      expect(item.element as unknown as FakeEl).toBe(ref);
      expect(registered([ref])).toEqual([false]);
    });

    /**
     * A page holding `first` and then `second`, which holds `view`, which
     * holds `item`, moved into a `<list>` with no removal. Moving `view`
     * into `first` rebuilds it in the cycle (see
     * LynxElement.#removeIfMoveWouldBeLost), and the item's native element
     * goes with the old one.
     */
    const moveOldParent = () => {
      const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
      const page = document.createRootElement();
      const first = document.createElement('view');
      const second = document.createElement('view');
      const view = document.createElement('view');
      const list = document.createElement('list');
      const item = document.createElement('list-item');
      page.appendChild(first);
      page.appendChild(second);
      page.appendChild(list);
      second.appendChild(view);
      view.appendChild(item);
      const ref = item.element as unknown as FakeEl;
      list.appendChild(item);
      view.remove();
      first.appendChild(view);
      return { first, view, list, item, ref };
    };

    it('rebuilds one whose old parent is rebuilt in the cycle, for the list, not the parent', () => {
      const { view, list, item, ref } = moveOldParent();
      expect(
        (view.element as unknown as FakeEl).children.map((c) => c.tag),
      ).toEqual([]);

      processPendingRemovals();

      const rebuilt = item.element as unknown as FakeEl;
      expect(rebuilt).not.toBe(ref);
      expect(rebuilt.parent).toBeNull();
      expect(item.parentNode()).toBe(list);
    });

    it('leaves one put somewhere else after its old parent was rebuilt', () => {
      const { first, item } = moveOldParent();

      item.remove();
      first.appendChild(item);
      const rebuilt = item.element as unknown as FakeEl;
      processPendingRemovals();

      expect(item.element as unknown as FakeEl).toBe(rebuilt);
      expect(rebuilt.parent).toBe(first.element as unknown as FakeEl);
      expect(item.parentNode()).toBe(first);
    });

    it('leaves one taken out of the list after its old parent was rebuilt', () => {
      const { item, ref } = moveOldParent();

      item.remove();
      processPendingRemovals();

      // Out of the tree: nothing shows it, so it isn't rebuilt.
      expect(item.element as unknown as FakeEl).toBe(ref);
      expect(registered([ref])).toEqual([true]);
    });

    it('takes one inserted alone out of its old parent at the end of the cycle', () => {
      const { page, view, list, item, ref } = makeMove();

      // A DomPortal's move: an insert alone. Native hasn't asked for the
      // item, and may never (it's out of view).
      list.appendChild(item);
      processPendingRemovals();

      // Not drawn in the view any more, and rebuilt for the list.
      expect(ref.parent).toBeNull();
      const rebuilt = item.element as unknown as FakeEl;
      expect(rebuilt).not.toBe(ref);
      // Out of the view's children: the view, removed and shown again,
      // doesn't take it back, nor does its removal reach it.
      view.remove();
      processPendingRemovals();
      page.appendChild(view);
      expect((view.element as unknown as FakeEl).children).toEqual([]);
      expect(item.element as unknown as FakeEl).toBe(rebuilt);
      expect(item.parentNode()).toBe(list);
    });

    it('leaves one native already put in the list where it is', () => {
      const { view, list, item, ref } = makeMove();
      const listRef = list.element as unknown as FakeEl;

      // An insert alone, and native asked for the item before the cycle's
      // removals committed: it's in the native list, out of the view.
      list.appendChild(item);
      processPendingListUpdates();
      expect(askForItem(listRef, 0)).toBe(ref);
      processPendingRemovals();
      expect(ref.parent).toBe(listRef);

      // And the view's removal doesn't reach it.
      view.markDestroyed();
      view.remove();
      processPendingRemovals();
      (globalThis as unknown as FakeNativeGlobal<FakeEl>).__FlushElementTree();

      expect(item.element as unknown as FakeEl).toBe(ref);
      expect(ref.parent).toBe(listRef);
      expect(ref.hasPaintingNode).toBe(true);
      expect(registered([ref])).toEqual([true]);
    });

    it('leaves one native put in the list in the cycle its old parent goes', () => {
      const { view, list, item, ref } = makeMove();
      const listRef = list.element as unknown as FakeEl;

      list.appendChild(item);
      processPendingListUpdates();
      expect(askForItem(listRef, 0)).toBe(ref);
      // The view goes before the item's own removal commits, and its
      // removal reaches the item through its children.
      view.markDestroyed();
      view.remove();
      processPendingRemovals();
      (globalThis as unknown as FakeNativeGlobal<FakeEl>).__FlushElementTree();

      expect(item.element as unknown as FakeEl).toBe(ref);
      expect(ref.parent).toBe(listRef);
      expect(ref.hasPaintingNode).toBe(true);
      expect(registered([ref])).toEqual([true]);
    });

    it('tells native about one rebuilt after it was told about the old one', () => {
      const { list, item, ref } = makeMove();
      const listRef = list.element as unknown as FakeEl;

      // Native was told about the item (a list changed outside a cycle sends
      // its update from a microtask), but hasn't asked for it yet.
      list.appendChild(item);
      processPendingListUpdates();

      processPendingRemovals();
      const rebuilt = item.element as unknown as FakeEl;
      expect(rebuilt).not.toBe(ref);

      // The list's next update gives native the new one.
      expect(processPendingListUpdates()).toBe(true);
      expect(askForItem(listRef, 0)).toBe(rebuilt);
    });

    it('joins the text around one native already put in the list', () => {
      const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
      const page = document.createRootElement();
      const view = document.createElement('view');
      const list = document.createElement('list');
      const item = document.createElement('list-item');
      page.appendChild(view);
      page.appendChild(list);
      view.appendChild(document.createText('a'));
      view.appendChild(item);
      view.appendChild(document.createText('b'));
      processPendingFlow();
      const texts = () => (view.element as unknown as FakeEl).children;
      expect(texts().map((child) => child.tag)).toEqual([
        'text',
        'list-item',
        'text',
      ]);

      list.appendChild(item);
      processPendingListUpdates();
      askForItem(list.element as unknown as FakeEl, 0);
      processPendingRemovals();
      processPendingFlow();

      // One run of text, in one anonymous <text>, as the item has gone.
      expect(texts().map((child) => child.tag)).toEqual(['text']);
    });

    it('keeps its web pointer listeners on one rebuilt', () => {
      vi.stubGlobal('__WEB__', true);
      const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
      const page = document.createRootElement();
      const view = document.createElement('view');
      const list = document.createElement('list');
      const item = document.createElement('list-item');
      page.appendChild(view);
      page.appendChild(list);
      view.appendChild(item);
      const down = vi.fn();
      const remove = item.addEventListener('pointerdown', down) as () => void;

      // An insert alone: rebuilt for the list (see above).
      list.appendChild(item);
      processPendingRemovals();
      const rebuilt = item.element as unknown as FakeEl;
      expect(rebuilt.domListeners.get('pointerdown')).toContain(down);
      expect(rebuilt.domListeners.get('pointerup')).toHaveLength(1);

      // And removed from it, not the old one.
      remove();
      expect(rebuilt.domListeners.get('pointerdown')).not.toContain(down);
      vi.unstubAllGlobals();
      vi.stubGlobal('__MAIN_THREAD__', true);
    });

    it("doesn't put back a web pointer listener added twice and removed once", () => {
      vi.stubGlobal('__WEB__', true);
      const document = TestBed.inject(LYNX_DOCUMENT) as LynxDocument;
      const page = document.createRootElement();
      const view = document.createElement('view');
      const list = document.createElement('list');
      const item = document.createElement('list-item');
      page.appendChild(view);
      page.appendChild(list);
      view.appendChild(item);
      const down = vi.fn();

      // The DOM keeps one listener for both, and one removal takes it.
      item.addEventListener('pointerdown', down);
      item.addEventListener('pointerdown', down);
      item.removeEventListener('pointerdown', down);
      list.appendChild(item);
      processPendingRemovals();

      const rebuilt = item.element as unknown as FakeEl;
      expect(rebuilt).not.toBe(view.element);
      expect(rebuilt.domListeners.get('pointerdown')).not.toContain(down);
      vi.unstubAllGlobals();
      vi.stubGlobal('__MAIN_THREAD__', true);
    });
  });
});
