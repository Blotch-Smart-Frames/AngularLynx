// An element inserted before anchors that end its parent's children is
// appended natively, and the anchors go back to the end before anything
// reads the order and at the end of the cycle (see LynxElement's
// #appendsBeforeTail). Lynx searches the parent's children from the first
// for an insert's reference element, so `@for` building N rows before its
// anchor searched about N² children (issue #444).
//
// The fake keeps one native tree and fails a test on what Lynx would log as
// an error: removing an element from a parent it isn't in, inserting before
// an element that isn't a child, or inserting an element that has a parent.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setInsideChangeDetection } from '../lynx-render-lifecycle';
import type { ElementRef } from '../types/lynx';
import { LynxElement } from './lynx-element';

type FakeEl = {
  id: number;
  tag: string;
  parent: FakeEl | null;
  children: FakeEl[];
  name: string;
};

let nextId = 1;
/**
 * Every structural call, as `insert`, `append` or `remove` and a name.
 */
let calls: string[];

const makeEl = (tag: string, name: string): FakeEl => ({
  id: nextId++,
  tag,
  parent: null,
  children: [],
  name,
});

const take = (parent: FakeEl, child: FakeEl): void => {
  const i = parent.children.indexOf(child);
  if (i < 0) throw new Error(`${child.name} isn't in ${parent.name}`);
  parent.children.splice(i, 1);
  child.parent = null;
};

const place = (parent: FakeEl, child: FakeEl, index: number): FakeEl => {
  if (child.parent) throw new Error(`${child.name} is in ${child.parent.name}`);
  parent.children.splice(index, 0, child);
  child.parent = parent;
  return child;
};

const installNativeFakes = (): void => {
  nextId = 1;
  calls = [];
  const g = globalThis as Record<string, unknown>;
  g['__GetElementUniqueID'] = (n: FakeEl) => n.id;
  g['__GetTag'] = (n: FakeEl) => n.tag;
  g['__GetParent'] = (n: FakeEl) => n.parent;
  g['__GetChildren'] = (n: FakeEl) => n.children.slice();
  g['__FirstElement'] = (n: FakeEl) => n.children[0] ?? null;
  g['__NextElement'] = (n: FakeEl) =>
    n.parent?.children[n.parent.children.indexOf(n) + 1] ?? null;
  g['__CreateView'] = () => makeEl('view', 'view');
  g['__CreateRawText'] = () => makeEl('raw-text', 'raw-text');
  g['__AppendElement'] = (parent: FakeEl, child: FakeEl) => {
    calls.push(`append ${child.name}`);
    return place(parent, child, parent.children.length);
  };
  g['__InsertElementBefore'] = (parent: FakeEl, child: FakeEl, ref: FakeEl) => {
    calls.push(`insert ${child.name}`);
    const i = parent.children.indexOf(ref);
    if (i < 0) throw new Error(`${ref.name} isn't in ${parent.name}`);
    return place(parent, child, i);
  };
  g['__RemoveElement'] = (parent: FakeEl, child: FakeEl) => {
    calls.push(`remove ${child.name}`);
    take(parent, child);
    return child;
  };
  g['__SetClasses'] = () => {};
  g['__AddInlineStyle'] = () => {};
  g['__SetInlineStyles'] = () => {};
  g['__AddEvent'] = () => {};
};

const element = (tag: string, name: string): LynxElement => {
  const el = new LynxElement(makeEl(tag, name) as unknown as ElementRef);
  el.tagName = tag;
  el.markNew();
  return el;
};

/**
 * An `@if`/`@for` anchor: a hidden view, as LynxDocument makes one.
 */
const anchor = (name: string): LynxElement => {
  const el = new LynxElement(makeEl('view', name) as unknown as ElementRef);
  el.tagName = 'comment';
  el.markUnplaced();
  return el;
};

const fake = (el: LynxElement): FakeEl => el.element as unknown as FakeEl;

/**
 * The names of `el`'s native children, in native order.
 */
const native = (el: LynxElement): string[] =>
  fake(el).children.map((child) => child.name);

/**
 * The end of a change detection cycle, as end() runs it before its flush.
 */
const endCycle = (): void => {
  setInsideChangeDetection(false);
  LynxElement.commitPendingClasses();
  LynxElement.commitPendingRemovals();
};

describe('inserts before the anchors that end a parent (issue #444)', () => {
  let parent: LynxElement;
  let forAnchor: LynxElement;
  let caseAnchor: LynxElement;

  beforeEach(() => {
    installNativeFakes();
    // A container holding a `@switch` case's `@for`: the `@for`'s anchor,
    // then the `@switch`'s, as Angular puts them in.
    parent = element('view', 'container');
    caseAnchor = anchor('case-anchor');
    forAnchor = anchor('for-anchor');
    parent.appendChild(caseAnchor);
    parent.insertBefore(forAnchor, caseAnchor);
    calls = [];
    setInsideChangeDetection(true);
  });

  afterEach(() => {
    setInsideChangeDetection(false);
  });

  const rows = (count: number, from = 1): LynxElement[] =>
    Array.from({ length: count }, (_, i) => {
      const row = element('view', `row${from + i}`);
      parent.insertBefore(row, forAnchor);
      return row;
    });

  it('appends each row, and puts the anchors back at the end once', () => {
    rows(3);

    expect(calls).toEqual(['append row1', 'append row2', 'append row3']);
    endCycle();

    expect(native(parent)).toEqual([
      'row1',
      'row2',
      'row3',
      'for-anchor',
      'case-anchor',
    ]);
    expect(calls.slice(3)).toEqual([
      'remove for-anchor',
      'append for-anchor',
      'remove case-anchor',
      'append case-anchor',
    ]);
  });

  it('appends the rows of a later cycle too, after the ones there', () => {
    rows(2);
    endCycle();
    setInsideChangeDetection(true);
    calls = [];

    rows(2, 3);
    endCycle();

    expect(calls.filter((call) => call.startsWith('insert'))).toEqual([]);
    expect(native(parent)).toEqual([
      'row1',
      'row2',
      'row3',
      'row4',
      'for-anchor',
      'case-anchor',
    ]);
  });

  it('inserts before the anchor outside change detection', () => {
    setInsideChangeDetection(false);

    rows(2);

    expect(calls).toEqual(['insert row1', 'insert row2']);
    expect(native(parent)).toEqual([
      'row1',
      'row2',
      'for-anchor',
      'case-anchor',
    ]);
  });

  it('inserts before an anchor that an element follows', () => {
    const footer = element('view', 'footer');
    parent.appendChild(footer);
    calls = [];

    rows(1);

    expect(calls).toEqual(['insert row1']);
    expect(native(parent)).toEqual([
      'row1',
      'for-anchor',
      'case-anchor',
      'footer',
    ]);
  });

  describe('with elements after the anchors (issue #908)', () => {
    it('appends the rows after the first, and puts the anchors and a new footer back at the end once', () => {
      const footer = element('view', 'footer');
      parent.appendChild(footer);
      calls = [];

      rows(3);

      // The first goes in before the anchor, as an `@if`'s one element does.
      expect(calls).toEqual(['insert row1', 'append row2', 'append row3']);
      endCycle();

      expect(native(parent)).toEqual([
        'row1',
        'row2',
        'row3',
        'for-anchor',
        'case-anchor',
        'footer',
      ]);
      expect(calls.slice(3)).toEqual([
        'remove for-anchor',
        'append for-anchor',
        'remove case-anchor',
        'append case-anchor',
        'remove footer',
        'append footer',
      ]);
    });

    describe('a footer on the screen (issue #913)', () => {
      let footer: LynxElement;

      beforeEach(() => {
        footer = element('view', 'footer');
        parent.appendChild(footer);
        // A label in it, as native holds it.
        place(fake(footer), makeEl('text', 'label'), 0);
        // The cycle that made it ends, and its flush draws the footer.
        endCycle();
        setInsideChangeDetection(true);
        calls = [];
      });

      const names = (from: number, to: number, call: string): string[] =>
        Array.from(
          { length: to - from + 1 },
          (_, i) => `${call} row${from + i}`,
        );

      it('inserts 32 rows, appends the rest, and puts the footer back at the end once', () => {
        rows(40);
        endCycle();

        expect(calls).toEqual([
          ...names(1, 32, 'insert'),
          ...names(33, 40, 'append'),
          'remove for-anchor',
          'append for-anchor',
          'remove case-anchor',
          'append case-anchor',
          'remove footer',
          'append footer',
        ]);
        expect(native(parent)).toEqual([
          ...Array.from({ length: 40 }, (_, i) => `row${i + 1}`),
          'for-anchor',
          'case-anchor',
          'footer',
        ]);
      });

      it('counts the rows of each cycle on their own', () => {
        rows(20);
        endCycle();
        setInsideChangeDetection(true);
        calls = [];

        rows(20, 21);

        expect(calls).toEqual(names(21, 40, 'insert'));
      });

      it('inserts every row when the footer holds a field, whose focus a move would take', () => {
        place(fake(footer), makeEl('input', 'field'), 1);

        rows(40);
        endCycle();

        expect(calls).toEqual(names(1, 40, 'insert'));
        expect(native(parent).slice(-3)).toEqual([
          'for-anchor',
          'case-anchor',
          'footer',
        ]);
      });

      it('inserts every row when the footer holds more than it searches', () => {
        for (let i = 0; i < 64; i++) {
          place(fake(footer), makeEl('view', `item${i}`), 0);
        }

        rows(40);

        expect(calls).toEqual(names(1, 40, 'insert'));
      });

      it('appends the rows under a footer of 64 elements, as many as it searches', () => {
        // The footer and its label are two.
        for (let i = 0; i < 62; i++) {
          place(fake(footer), makeEl('view', `item${i}`), 0);
        }

        rows(40);

        expect(calls.slice(32, 40)).toEqual(names(33, 40, 'append'));
      });

      it('stops reading a footer of many children at the limit', () => {
        for (let i = 0; i < 10_000; i++) {
          place(fake(footer), makeEl('view', `item${i}`), 0);
        }
        const g = globalThis as Record<string, unknown>;
        const next = g['__NextElement'] as (n: FakeEl) => FakeEl | null;
        let reads = 0;
        g['__NextElement'] = (n: FakeEl) => {
          if (n.parent === fake(footer)) reads++;
          return next(n);
        };

        rows(40);

        expect(calls).toEqual(names(1, 40, 'insert'));
        expect(reads).toBeLessThan(64);
      });
    });

    it('inserts a few rows before an anchor that a flushed footer follows', () => {
      const footer = element('view', 'footer');
      parent.appendChild(footer);
      // The cycle that made it ends, and its flush draws the footer.
      endCycle();
      setInsideChangeDetection(true);
      calls = [];

      rows(3);
      endCycle();

      expect(calls).toEqual(['insert row1', 'insert row2', 'insert row3']);
      expect(native(parent)).toEqual([
        'row1',
        'row2',
        'row3',
        'for-anchor',
        'case-anchor',
        'footer',
      ]);
    });

    it('inserts every row before an anchor that more than four elements follow', () => {
      for (let i = 1; i <= 5; i++) {
        parent.appendChild(element('view', `after${i}`));
      }
      calls = [];

      rows(3);

      expect(calls).toEqual(['insert row1', 'insert row2', 'insert row3']);
    });

    it('appends the rows before an anchor that four elements follow', () => {
      for (let i = 1; i <= 4; i++) {
        parent.appendChild(element('view', `after${i}`));
      }
      calls = [];

      rows(3);
      endCycle();

      expect(calls.slice(0, 3)).toEqual([
        'insert row1',
        'append row2',
        'append row3',
      ]);
      expect(native(parent)).toEqual([
        'row1',
        'row2',
        'row3',
        'for-anchor',
        'case-anchor',
        'after1',
        'after2',
        'after3',
        'after4',
      ]);
    });

    it('inserts every row before an anchor that an element made elsewhere follows', () => {
      // A wrapper of a native element LynxDocument didn't make, such as a
      // query's hit: nothing says it hasn't been flushed.
      const found = new LynxElement(
        makeEl('view', 'found') as unknown as ElementRef,
      );
      found.tagName = 'view';
      parent.appendChild(found);
      calls = [];

      rows(2);

      expect(calls).toEqual(['insert row1', 'insert row2']);
    });

    it("answers nextSibling() in Angular's order", () => {
      const footer = element('view', 'footer');
      parent.appendChild(footer);
      const [, , row3] = rows(3);

      expect(row3!.nextSibling()).toBe(forAnchor);
      expect(caseAnchor.nextSibling()).toBe(footer);
      expect(footer.nextSibling()).toBeNull();
    });

    it('moves a footer of the tail before the anchor, where it stays', () => {
      const footer = element('view', 'footer');
      parent.appendChild(footer);
      rows(1);

      // The footer is the tail's own, so appending it would leave it in the
      // tail, which goes back after the anchors.
      parent.insertBefore(footer, forAnchor);
      rows(1, 2);
      endCycle();

      expect(native(parent)).toEqual([
        'row1',
        'footer',
        'row2',
        'for-anchor',
        'case-anchor',
      ]);
    });

    it('moves an anchor of the tail before the first, where it stays', () => {
      rows(1);

      parent.insertBefore(caseAnchor, forAnchor);
      endCycle();

      expect(native(parent)).toEqual(['row1', 'case-anchor', 'for-anchor']);
    });

    it('puts the footer back before a child of it moves into a row', () => {
      const footer = element('view', 'footer');
      const button = element('view', 'button');
      footer.appendChild(button);
      parent.appendChild(footer);
      const [, row2] = rows(2);
      calls = [];

      // The row comes before the footer in the tree the flush walks, so
      // native would lose the move (see LynxElement's
      // #removeIfMoveWouldBeLost): the button is removed and rebuilt, as it
      // is with the footer in its place. Read with the footer still before
      // the rows, the move would have been kept.
      row2!.appendChild(button);
      endCycle();

      expect(calls).toEqual([
        'remove for-anchor',
        'append for-anchor',
        'remove case-anchor',
        'append case-anchor',
        'remove footer',
        'append footer',
        'remove button',
        'append view',
      ]);
      expect(native(parent)).toEqual([
        'row1',
        'row2',
        'for-anchor',
        'case-anchor',
        'footer',
      ]);
    });
  });

  it('inserts before an element, which is no anchor', () => {
    const [row1] = rows(1);
    const row0 = element('view', 'row0');
    calls = [];

    parent.insertBefore(row0, row1!);

    // The anchors go back first, as for any insert but one before them.
    expect(calls).toEqual([
      'remove for-anchor',
      'append for-anchor',
      'remove case-anchor',
      'append case-anchor',
      'insert row0',
    ]);
    expect(native(parent)).toEqual([
      'row0',
      'row1',
      'for-anchor',
      'case-anchor',
    ]);
  });

  it('puts the anchors back before an insert between them', () => {
    rows(1);
    // Another case's first element, before the `@switch`'s anchor.
    const other = element('view', 'other');

    parent.insertBefore(other, caseAnchor);
    endCycle();

    expect(native(parent)).toEqual([
      'row1',
      'for-anchor',
      'other',
      'case-anchor',
    ]);
  });

  it('puts the anchors back before an element is appended after them', () => {
    rows(1);
    const footer = element('view', 'footer');

    parent.appendChild(footer);
    endCycle();

    expect(native(parent)).toEqual([
      'row1',
      'for-anchor',
      'case-anchor',
      'footer',
    ]);
  });

  it('puts the anchors back before one of them is removed', () => {
    rows(2);

    forAnchor.remove();
    endCycle();

    expect(native(parent)).toEqual(['row1', 'row2', 'case-anchor']);
  });

  it('keeps a row removed in the same cycle out', () => {
    const [row1] = rows(2);

    row1!.remove();
    endCycle();

    expect(native(parent)).toEqual(['row2', 'for-anchor', 'case-anchor']);
  });

  it('puts the anchors back before one of them moves to another parent', () => {
    rows(1);
    const other = element('view', 'other-parent');

    other.appendChild(forAnchor);
    endCycle();

    expect(native(parent)).toEqual(['row1', 'case-anchor']);
    expect(native(other)).toEqual(['for-anchor']);
  });

  it('moves a row to the end before the anchors', () => {
    const [row1] = rows(3);
    endCycle();
    setInsideChangeDetection(true);

    // An `@for` reorder that makes the first row the last.
    parent.insertBefore(row1!, forAnchor);
    endCycle();

    expect(native(parent)).toEqual([
      'row2',
      'row3',
      'row1',
      'for-anchor',
      'case-anchor',
    ]);
  });

  it("answers nextSibling() in Angular's order", () => {
    const [, row2] = rows(2);

    expect(row2!.nextSibling()).toBe(forAnchor);
    expect(forAnchor.nextSibling()).toBe(caseAnchor);
  });

  it("inserts before an anchor a hydrated parent's snapshot holds", () => {
    // The snapshot's elements are in the native tree, and in no wrapper's
    // children (hydration inserts nothing).
    const hydrated = new LynxElement(
      makeEl('view', 'hydrated') as unknown as ElementRef,
    );
    hydrated.tagName = 'view';
    const snapshotAnchor = new LynxElement(
      makeEl('view', 'snapshot-anchor') as unknown as ElementRef,
    );
    snapshotAnchor.tagName = 'comment';
    place(fake(hydrated), fake(snapshotAnchor), 0);

    hydrated.insertBefore(element('view', 'row'), snapshotAnchor);
    // And once the parent has children of its own.
    hydrated.insertBefore(anchor('new-anchor'), snapshotAnchor);
    hydrated.insertBefore(element('view', 'row2'), snapshotAnchor);

    expect(calls).toEqual(['insert row', 'insert new-anchor', 'insert row2']);
    expect(native(hydrated)).toEqual([
      'row',
      'new-anchor',
      'row2',
      'snapshot-anchor',
    ]);
  });

  /**
   * A parent the snapshot hydrated, holding `names` natively, none of them
   * in its #children (hydration inserts nothing).
   */
  const hydratedParent = (...names: string[]): LynxElement[] => {
    const hydrated = new LynxElement(
      makeEl('view', 'hydrated') as unknown as ElementRef,
    );
    hydrated.tagName = 'view';
    const children = names.map((name) => {
      const child = new LynxElement(
        makeEl('view', name) as unknown as ElementRef,
      );
      child.tagName = name.endsWith('anchor') ? 'comment' : 'view';
      place(fake(hydrated), fake(child), fake(hydrated).children.length);
      return child;
    });
    return [hydrated, ...children];
  };

  it("inserts before an anchor that a hydrated parent's snapshot children follow", () => {
    const [hydrated, snapshotAnchor] = hydratedParent('snapshot-anchor');
    const newAnchor = anchor('new-anchor');
    hydrated!.insertBefore(newAnchor, snapshotAnchor!);
    calls = [];

    // newAnchor ends the parent's #children, but not its native children.
    hydrated!.insertBefore(element('view', 'row'), newAnchor);
    endCycle();

    expect(calls).toEqual(['insert row']);
    expect(native(hydrated!)).toEqual(['row', 'new-anchor', 'snapshot-anchor']);
  });

  it("inserts before anchors that a hydrated parent's snapshot child is among", () => {
    const [hydrated, snapshotRow] = hydratedParent('snapshot-row');
    const firstAnchor = anchor('first-anchor');
    hydrated!.insertBefore(firstAnchor, snapshotRow!);
    hydrated!.appendChild(anchor('last-anchor'));
    calls = [];

    // The anchors end #children, and the last of them ends the native
    // children, but the snapshot's child is between them natively.
    hydrated!.insertBefore(element('view', 'row'), firstAnchor);
    endCycle();

    expect(calls).toEqual(['insert row']);
    expect(native(hydrated!)).toEqual([
      'row',
      'first-anchor',
      'snapshot-row',
      'last-anchor',
    ]);
  });

  it("answers nextSibling() of a hydrated parent's snapshot child in Angular's order", () => {
    const [hydrated, snapshotRow] = hydratedParent('snapshot-row');
    const newAnchor = anchor('new-anchor');
    hydrated!.appendChild(newAnchor);
    const row = element('view', 'row');

    hydrated!.insertBefore(row, newAnchor);

    // The snapshot's child has no parent the runtime put it in, so it's
    // native that knows what follows it.
    expect(snapshotRow!.nextSibling()).toBe(row);
  });

  it('inserts before the anchors in a <text>, which keeps its order', () => {
    const text = element('text', 'text');
    const textAnchor = anchor('text-anchor');
    text.appendChild(textAnchor);
    calls = [];

    text.insertBefore(element('raw-text', 'run'), textAnchor);

    expect(calls).toEqual(['insert run']);
  });
});

// A new element going in before a displaced tail's anchor takes a shorter
// path than other inserts (see LynxElement's #appendRow): every row of a
// screen an `@for` builds does, and the calls of the general path cost the
// main thread more than the insert itself (issue #1012).
describe("a new row's insert before the anchors (issue #1012)", () => {
  let parent: LynxElement;
  let forAnchor: LynxElement;
  let caseAnchor: LynxElement;

  beforeEach(() => {
    installNativeFakes();
    // The anonymous <text> loose text is regrouped into (see #regroup).
    const g = globalThis as Record<string, unknown>;
    g['__CreateText'] = () => makeEl('text', 'anonymous-text');
    g['__SetAttribute'] = () => {};
    parent = element('view', 'container');
    caseAnchor = anchor('case-anchor');
    forAnchor = anchor('for-anchor');
    parent.appendChild(caseAnchor);
    parent.insertBefore(forAnchor, caseAnchor);
    calls = [];
    setInsideChangeDetection(true);
  });

  afterEach(() => {
    setInsideChangeDetection(false);
  });

  const row = (name: string): LynxElement => {
    const el = element('view', name);
    parent.insertBefore(el, forAnchor);
    return el;
  };

  it("keeps Angular's order of the rows and the anchors", () => {
    const rows = ['row1', 'row2', 'row3'].map(row);

    expect(calls).toEqual(['append row1', 'append row2', 'append row3']);
    expect(rows.map((el) => el.parentNode())).toEqual([parent, parent, parent]);
    expect(rows.map((el) => el.nextSibling())).toEqual([
      rows[1],
      rows[2],
      forAnchor,
    ]);
    expect(forAnchor.nextSibling()).toBe(caseAnchor);
    endCycle();

    expect(native(parent)).toEqual([
      'row1',
      'row2',
      'row3',
      'for-anchor',
      'case-anchor',
    ]);
  });

  it('puts in a row whose removal Angular asked for before', () => {
    row('row1');
    const row2 = element('view', 'row2');
    row2.remove();

    parent.insertBefore(row2, forAnchor);
    endCycle();

    expect(native(parent)).toEqual([
      'row1',
      'row2',
      'for-anchor',
      'case-anchor',
    ]);
  });

  it('puts in a row with an element in it as any insert does', () => {
    row('row1');
    const row2 = element('view', 'row2');
    row2.appendChild(element('view', 'cell'));

    parent.insertBefore(row2, forAnchor);
    endCycle();

    expect(native(parent)).toEqual([
      'row1',
      'row2',
      'for-anchor',
      'case-anchor',
    ]);
    expect(native(row2)).toEqual(['cell']);
  });

  describe('a <text> row', () => {
    /**
     * The `text` attribute each native element was last given.
     */
    let texts: Map<FakeEl, unknown>;

    beforeEach(() => {
      texts = new Map();
      const g = globalThis as Record<string, unknown>;
      g['__SetAttribute'] = (n: FakeEl, name: string, value: unknown) => {
        if (name === 'text') texts.set(n, value);
      };
    });

    /**
     * The end of the cycle with the text passes, as end() runs them.
     */
    const endTextCycle = (): void => {
      endCycle();
      LynxElement.commitPendingTextNormalization();
    };

    const textRow = (name: string): LynxElement => {
      const el = element('text', name);
      parent.insertBefore(el, forAnchor);
      return el;
    };

    it('is appended as a view is, and drawn with its own text (`<text>{{ i }}</text>`)', () => {
      const rows = ['text1', 'text2', 'text3'].map(textRow);
      // Its text is set after it's in (see renderer.setValue).
      rows.forEach((el, i) => el.setLoneText(` #${i} `));

      expect(calls).toEqual(['append text1', 'append text2', 'append text3']);
      expect(rows.map((el) => el.nextSibling())).toEqual([
        rows[1],
        rows[2],
        forAnchor,
      ]);
      endTextCycle();

      expect(native(parent)).toEqual([
        'text1',
        'text2',
        'text3',
        'for-anchor',
        'case-anchor',
      ]);
      expect(rows.map((el) => texts.get(fake(el)))).toEqual(['#0', '#1', '#2']);
    });

    it('trims the text put in it after it went in', () => {
      textRow('text1');
      const row = textRow('text2');
      // Angular's text nodes, as `<text> {{ a }} {{ b }} </text>` makes.
      const first = LynxElement.rawText(' a ');
      const second = LynxElement.rawText(' b ');
      row.appendChild(first);
      row.appendChild(second);
      endTextCycle();

      expect(native(row)).toEqual(['raw-text', 'raw-text']);
      expect([
        texts.get(fake(first)) ?? fake(first),
        texts.get(fake(second)) ?? fake(second),
      ]).toEqual(['a ', 'b']);
    });

    it('puts in a <text> with text in it, an HTML text tag or an inline one as any insert does', () => {
      textRow('text1');
      const full = element('text', 'full');
      full.appendChild(LynxElement.rawText(' x '));
      const span = element('text', 'span');
      span.markWebText(true);
      const p = element('text', 'p');
      p.markWebText(false);
      calls = [];

      for (const el of [full, span, p]) parent.insertBefore(el, forAnchor);
      endTextCycle();
      expect(native(parent)).toEqual([
        'text1',
        'full',
        'span',
        'p',
        'for-anchor',
        'case-anchor',
      ]);
      expect(texts.get(fake(full))).toBe('x');
    });
  });

  it('puts in an inline text tag after a row as any insert does', () => {
    // A <span> is as new as any row, and only what it is (see #unusual)
    // keeps it off the row's path (see #appendRow), which leaves out the
    // checks of its flow and text styles that the general insert makes.
    row('row1');
    const span = element('text', 'span');
    span.markWebText(true);

    parent.insertBefore(span, forAnchor);
    LynxElement.commitPendingFlow();
    endCycle();

    expect(native(parent)).toEqual([
      'row1',
      'span',
      'for-anchor',
      'case-anchor',
    ]);
    expect(span.parentNode()).toBe(parent);
    expect(span.nextSibling()).toBe(forAnchor);
  });

  it("puts in a row that's had a static block on the row's path", () => {
    // Its #unusual stays set once the block is gone (see removeChildren),
    // and the row's path then reads each field it stands for, all at their
    // start again.
    row('row1');
    const row2 = element('view', 'row2');
    row2.setStaticBlock({} as never, '', false);
    row2.removeChildren();

    parent.insertBefore(row2, forAnchor);

    expect(calls).toEqual(['append row1', 'append row2']);
    endCycle();
    expect(native(parent)).toEqual([
      'row1',
      'row2',
      'for-anchor',
      'case-anchor',
    ]);
  });

  it('regroups the loose text beside the rows at the end of the cycle', () => {
    row('row1');
    parent.insertBefore(LynxElement.rawText('note'), forAnchor);

    row('row2');
    LynxElement.commitPendingFlow();
    endCycle();

    expect(native(parent)).toEqual([
      'row1',
      'anonymous-text',
      'row2',
      'for-anchor',
      'case-anchor',
    ]);
    expect(fake(parent).children[1]!.children.map((c) => c.name)).toEqual([
      'raw-text',
    ]);
  });
});
