// A text field's `value` (LynxElement's setProperty), and UI methods called
// before native has made the element's UI (LynxElement's invoke), issue #339.
//
// firstRenderPending is module-global, starts true and flips once (see
// settle-flush.test.ts), and Vitest isolates module state per file: the
// first-render cases come first, then a test flips it for the rest.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  markFirstRenderComplete,
  markRenderingPage,
  setInsideChangeDetection,
} from '../lynx-render-lifecycle';
import type { ElementRef } from '../types/lynx';
import { MainThreadElement } from '../main-thread/main-thread-element';
import { LynxElement } from './lynx-element';

/**
 * What iOS and Android answer a UI method on an element with no UI yet.
 */
const NO_UI_FOR_NODE = 6;

type InvokeCallback = (result: { code: number; data?: unknown }) => void;

/**
 * The native handler the element registered for `name` (see __AddEvent).
 */
const handlerFor = (name: string): ((event: unknown) => unknown) => {
  const calls = (globalThis.__AddEvent as ReturnType<typeof vi.fn>).mock.calls;
  const call = calls.findLast(([, , eventName]) => eventName === name);
  if (!call) throw new Error(`no handler for ${name}`);
  return (call[3] as { value: (event: unknown) => unknown }).value;
};

/**
 * Answers every UI method with `code`, at once, as iOS and Android do.
 */
const answerWith = (code: number): void => {
  (globalThis.__InvokeUIMethod as ReturnType<typeof vi.fn>).mockImplementation(
    (_el: unknown, _method: string, _params: unknown, cb: InvokeCallback) =>
      cb({ code }),
  );
};

let uid = 0;
const field = (tagName = 'input'): LynxElement => {
  const el = new LynxElement({ uid: ++uid } as unknown as ElementRef);
  el.tagName = tagName;
  return el;
};

const flushMicrotasks = (): Promise<void> =>
  new Promise((resolve) => queueMicrotask(() => resolve()));

beforeEach(() => {
  vi.stubGlobal('__WEB__', false);
  vi.stubGlobal('__PROFILE__', false);
  vi.stubGlobal(
    '__GetElementUniqueID',
    vi.fn((ref: { uid: number }) => ref.uid),
  );
  vi.stubGlobal('__SetAttribute', vi.fn());
  vi.stubGlobal('__SetDataset', vi.fn());
  vi.stubGlobal('__AddEvent', vi.fn());
  vi.stubGlobal('__InvokeUIMethod', vi.fn());
  vi.stubGlobal('__FlushElementTree', vi.fn());
  setInsideChangeDetection(false);
});

afterEach(async () => {
  // A settle flush scheduled by a test runs before the next one starts.
  await flushMicrotasks();
  vi.unstubAllGlobals();
});

describe('LynxElement invoke during the first render', () => {
  // Issue #1316: a test builds its app with no renderPage() call, so its
  // first render never completes.
  it('calls a UI method again after the next flush while no page is being rendered, as in a test', () => {
    answerWith(NO_UI_FOR_NODE);
    const el = field();

    el.invoke('focus');
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(1);

    // LynxRendererFactory2.end(), right after its flush.
    answerWith(0);
    LynxElement.commitPendingInvokes();

    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(2);
    expect(globalThis.__InvokeUIMethod).toHaveBeenLastCalledWith(
      el.element,
      'focus',
      {},
      expect.any(Function),
    );
  });

  it('calls a UI method again once the first render is flushed', async () => {
    vi.useFakeTimers();
    try {
      markRenderingPage();
      answerWith(NO_UI_FOR_NODE);
      const el = field();

      el.invoke('focus');
      expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(1);

      // Native flushes the first render once renderPage returns, and the
      // runtime goes on after it in a macrotask (see lynx-render-lifecycle).
      answerWith(0);
      markFirstRenderComplete();
      vi.runAllTimers();

      expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(2);
      expect(globalThis.__InvokeUIMethod).toHaveBeenLastCalledWith(
        el.element,
        'focus',
        {},
        expect.any(Function),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a text field's value", () => {
  it('goes to a UI made already with setValue, and to one made later as its default-value', () => {
    const el = field();

    el.setProperty('value', 'Ada');

    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledWith(
      el.element,
      'setValue',
      { value: 'Ada' },
      expect.any(Function),
    );
    expect(globalThis.__SetAttribute).toHaveBeenCalledWith(
      el.element,
      'default-value',
      'Ada',
    );
    // Not as an attribute: Lynx's fields have none for their text.
    expect(globalThis.__SetAttribute).not.toHaveBeenCalledWith(
      el.element,
      'value',
      expect.anything(),
    );
  });

  it("goes to a <textarea>'s text too", () => {
    const el = field('textarea');

    el.setProperty('value', 'Leeds');

    expect(globalThis.__SetAttribute).toHaveBeenCalledWith(
      el.element,
      'default-value',
      'Leeds',
    );
  });

  it('takes no answer from setValue, whether native made the UI or not', () => {
    // A field with no UI yet gets its text as its default-value, so setValue
    // isn't called again after the flush, as another UI method would be.
    answerWith(NO_UI_FOR_NODE);
    const el = field();

    el.setProperty('value', 'Ada');
    LynxElement.commitPendingInvokes();

    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(1);
  });

  it('is no text for null or undefined, and text for anything else', () => {
    const el = field();

    el.setProperty('value', 42);
    el.setProperty('value', null);

    expect(globalThis.__SetAttribute).toHaveBeenCalledWith(
      el.element,
      'default-value',
      '42',
    );
    expect(globalThis.__SetAttribute).toHaveBeenLastCalledWith(
      el.element,
      'default-value',
      '',
    );
  });

  it('leaves the field alone when it has the text already', () => {
    const el = field();
    el.setProperty('value', 'Ada');
    vi.clearAllMocks();

    el.setProperty('value', 'Ada');

    expect(globalThis.__InvokeUIMethod).not.toHaveBeenCalled();
    expect(globalThis.__SetAttribute).not.toHaveBeenCalled();
  });

  it('leaves the field alone when it is set to what the user typed, and sets it after', () => {
    const el = field();
    el.setProperty('value', 'Ada');
    const input = handlerFor('input');
    vi.clearAllMocks();

    // A model bound to the field gets what's typed, and hands it back.
    input({ detail: { value: 'Ada L' } });
    el.setProperty('value', 'Ada L');
    expect(globalThis.__InvokeUIMethod).not.toHaveBeenCalled();

    // The app taking the field back to its old text.
    el.setProperty('value', 'Ada');
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledWith(
      el.element,
      'setValue',
      { value: 'Ada' },
      expect.any(Function),
    );
  });

  it('hears what the user types in a field the app has no listener on', () => {
    const el = field();

    el.setProperty('value', 'Ada');
    el.setProperty('value', 'Grace');

    // The runtime's own, once.
    const inputs = (
      globalThis.__AddEvent as ReturnType<typeof vi.fn>
    ).mock.calls.filter(([, , name]) => name === 'input');
    expect(inputs).toHaveLength(1);
    expect(handlerFor('input')({ detail: { value: 'x' } })).toBeUndefined();
  });

  it("doesn't take an input event without text for what's typed", () => {
    const el = field();
    el.setProperty('value', 'Ada');
    handlerFor('input')({});
    vi.clearAllMocks();

    el.setProperty('value', 'Ada');

    expect(globalThis.__InvokeUIMethod).not.toHaveBeenCalled();
  });

  it('counts a setValue the app calls itself as the text the field has', () => {
    const el = field();
    el.setProperty('value', 'Ada');

    el.invoke('setValue', { value: 'Grace' });
    vi.clearAllMocks();
    el.setProperty('value', 'Grace');
    expect(globalThis.__InvokeUIMethod).not.toHaveBeenCalled();

    el.invoke('setValue', {});
    vi.clearAllMocks();
    el.setProperty('value', '');
    expect(globalThis.__InvokeUIMethod).not.toHaveBeenCalled();
  });

  it('counts the text a main-thread script sets on the field as the text it has', () => {
    // A script on the field's input reformats what was typed (a card
    // number in fours, say). The app's [value] then sets the typed text,
    // which the field no longer shows, so it must go to native.
    vi.stubGlobal('__FlushElementTree', vi.fn());
    const el = field();
    el.setProperty('value', '');
    handlerFor('input')({ detail: { value: '42424242' } });
    void new MainThreadElement(el.element).invoke('setValue', {
      value: '4242 4242',
    });
    vi.clearAllMocks();

    el.setProperty('value', '42424242');
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledWith(
      el.element,
      'setValue',
      { value: '42424242' },
      expect.any(Function),
    );

    // And text a script set, set again by the app, changes nothing.
    void new MainThreadElement(el.element).invoke('setValue', {});
    vi.clearAllMocks();
    el.setProperty('value', '');
    expect(globalThis.__InvokeUIMethod).not.toHaveBeenCalled();
  });

  it("lets a script set the text of an element Angular didn't make", () => {
    vi.stubGlobal('__FlushElementTree', vi.fn());
    field();
    const made = { uid: ++uid } as unknown as ElementRef;

    void new MainThreadElement(made).invoke('setValue', { value: 'Ada' });

    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledWith(
      made,
      'setValue',
      { value: 'Ada' },
      expect.any(Function),
    );
  });

  it('is only setValue on Lynx for Web, whose fields take it at once', () => {
    vi.stubGlobal('__WEB__', true);
    const el = field();

    el.setProperty('value', 'Ada');

    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledWith(
      el.element,
      'setValue',
      { value: 'Ada' },
      expect.any(Function),
    );
    expect(globalThis.__SetAttribute).not.toHaveBeenCalled();
  });

  it("is an attribute on an element that isn't a text field", () => {
    const el = field('view');

    el.setProperty('value', 'x');

    expect(globalThis.__SetAttribute).toHaveBeenCalledWith(
      el.element,
      'value',
      'x',
    );
    expect(globalThis.__InvokeUIMethod).not.toHaveBeenCalled();
  });
});

describe('LynxElement invoke on an element native has no UI for yet', () => {
  it('calls it again after the change detection flush', () => {
    answerWith(NO_UI_FOR_NODE);
    const el = field();
    setInsideChangeDetection(true);

    el.invoke('scrollTo', { offset: 40 });
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(1);

    // LynxRendererFactory2.end(), right after its flush.
    answerWith(0);
    LynxElement.commitPendingInvokes();

    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(2);
    expect(globalThis.__InvokeUIMethod).toHaveBeenLastCalledWith(
      el.element,
      'scrollTo',
      { offset: 40 },
      expect.any(Function),
    );
    // Not again at the next one.
    LynxElement.commitPendingInvokes();
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(2);
  });

  it('flushes outside change detection, and calls it again after', async () => {
    answerWith(NO_UI_FOR_NODE);
    const el = field();

    el.invoke('focus');
    answerWith(0);
    await flushMicrotasks();

    expect(globalThis.__FlushElementTree).toHaveBeenCalledTimes(1);
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(2);
  });

  it('calls it again only once', () => {
    answerWith(NO_UI_FOR_NODE);
    const el = field();
    setInsideChangeDetection(true);

    el.invoke('focus');
    LynxElement.commitPendingInvokes();
    LynxElement.commitPendingInvokes();

    // Still no UI after the flush: the element isn't on the page.
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(2);
  });

  it("doesn't call a method native ran, or answered otherwise", () => {
    answerWith(0);
    const el = field();
    setInsideChangeDetection(true);

    el.invoke('focus');
    answerWith(1);
    el.invoke('blur');
    LynxElement.commitPendingInvokes();

    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(2);
  });
});

describe('LynxElement invoke with Lynx’s pending invokes', () => {
  // With enableElementInvokeUIMethodPendingTask, which the build plugin turns
  // on, native keeps the call on its element and answers only after the
  // element's next flush: __InvokeUIMethod's stub never calls back.

  it('flushes outside change detection, and calls it once', async () => {
    const el = field();

    el.invoke('focus');
    await flushMicrotasks();

    expect(globalThis.__FlushElementTree).toHaveBeenCalledTimes(1);
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(1);
  });

  it('leaves the flush to change detection inside it', async () => {
    const el = field();
    setInsideChangeDetection(true);

    el.invoke('scrollTo');
    LynxElement.commitPendingInvokes();
    await flushMicrotasks();

    expect(globalThis.__FlushElementTree).not.toHaveBeenCalled();
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(1);
  });

  it('flushes for the box a layout read asks native for', async () => {
    const el = field('view');

    el.getBoundingClientRect();
    await flushMicrotasks();

    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledWith(
      el.element,
      'boundingClientRect',
      {},
      expect.any(Function),
    );
    expect(globalThis.__FlushElementTree).toHaveBeenCalledTimes(1);
  });

  it("flushes a field's text set outside change detection", async () => {
    const el = field();

    el.setProperty('value', 'Ada');
    await flushMicrotasks();

    expect(globalThis.__FlushElementTree).toHaveBeenCalledTimes(1);
  });
});

describe('LynxElement scrollIntoView', () => {
  // It scrolls to where the element is once what the app changed with it is
  // laid out (issue #1304): after the next flush, then a frame.
  let frames: Array<() => void>;

  beforeEach(() => {
    vi.useFakeTimers();
    frames = [];
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((frame: () => void) => frames.push(frame)),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const OPTIONS = {
    scrollIntoViewOptions: { behavior: 'smooth', block: 'end' },
  };

  it('calls it a frame after the next flush', () => {
    const el = field('view');
    setInsideChangeDetection(true);

    el.invoke('scrollIntoView', OPTIONS);
    expect(globalThis.__InvokeUIMethod).not.toHaveBeenCalled();

    // LynxRendererFactory2.end(), right after its flush.
    LynxElement.commitPendingInvokes();
    expect(globalThis.__InvokeUIMethod).not.toHaveBeenCalled();

    // The frame, then the turn after it.
    frames.shift()!();
    vi.advanceTimersByTime(0);
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(1);
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledWith(
      el.element,
      'scrollIntoView',
      OPTIONS,
      expect.any(Function),
    );
  });

  it('flushes outside change detection, and calls it after', async () => {
    const el = field('view');

    el.invoke('scrollIntoView', OPTIONS);
    await flushMicrotasks();
    expect(globalThis.__FlushElementTree).toHaveBeenCalledTimes(1);
    expect(globalThis.__InvokeUIMethod).not.toHaveBeenCalled();

    frames.shift()!();
    vi.advanceTimersByTime(0);
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(1);
  });

  it('calls other UI methods at once', () => {
    const el = field('scroll-view');
    setInsideChangeDetection(true);

    el.invoke('scrollTo', { offset: 40 });

    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(1);
  });
});

describe('LynxElement scrollIntoView on Android', () => {
  // Android's scroll view measures its content in the UI thread's layout
  // pass, which a busy UI thread runs after the call, so the call is made
  // again when the content is measured at a new size, for a second.
  let frames: Array<() => void>;

  beforeEach(() => {
    vi.useFakeTimers();
    frames = [];
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((frame: () => void) => frames.push(frame)),
    );
    vi.stubGlobal('SystemInfo', { platform: 'Android' });
    vi.stubGlobal('__AppendElement', vi.fn());
    vi.stubGlobal('__GetParent', vi.fn());
    vi.stubGlobal('__FirstElement', vi.fn());
    setInsideChangeDetection(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * A `<view>` in a `<scroll-view>`, with `count` more beside it, in a view
   * of their own, as a chat's messages are.
   */
  const inScrollView = (count = 0): LynxElement[] => {
    const scrollView = field('scroll-view');
    const content = field('view');
    scrollView.appendChild(content);
    const children = Array.from({ length: count + 1 }, () => field('view'));
    for (const child of children) content.appendChild(child);
    return children;
  };

  /**
   * The flush, then the frame and the turn after it.
   */
  const callMade = (): void => {
    LynxElement.commitPendingInvokes();
    frames.shift()!();
    vi.advanceTimersByTime(0);
  };

  const measured = (): unknown =>
    handlerFor('contentsizechanged')({ detail: { scrollHeight: 210 } });

  const scrollsTo = (el: LynxElement): unknown[] => [
    el.element,
    'scrollIntoView',
    {},
    expect.any(Function),
  ];

  it('calls it again when its scroll view measures its content at a new size after the call', () => {
    const [el] = inScrollView();

    el.invoke('scrollIntoView');
    callMade();
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(1);

    measured();
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(2);
    expect(globalThis.__InvokeUIMethod).toHaveBeenLastCalledWith(
      ...scrollsTo(el),
    );
  });

  it('listens before the flush that has the change, so the UI has the listener first', () => {
    const [el] = inScrollView();

    el.invoke('scrollIntoView');

    expect(globalThis.__AddEvent).toHaveBeenCalledWith(
      expect.anything(),
      'bindEvent',
      'contentsizechanged',
      expect.anything(),
    );
  });

  it('ignores a size measured before the call, which the call scrolls with', () => {
    const [el] = inScrollView();

    el.invoke('scrollIntoView');
    LynxElement.commitPendingInvokes();
    measured();
    frames.shift()!();
    vi.advanceTimersByTime(0);

    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(1);
  });

  it('stops listening a second after the call', () => {
    const [el] = inScrollView();

    el.invoke('scrollIntoView');
    callMade();
    const handler = handlerFor('contentsizechanged');
    vi.advanceTimersByTime(1000);

    // Taken off the UI, and an event already on its way finds no listener.
    expect(handlerFor('contentsizechanged')).not.toBe(handler);
    handler({ detail: { scrollHeight: 210 } });
    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(1);
  });

  it("ends the watch when another element is scrolled into view, so the view doesn't go back", () => {
    const [first, second] = inScrollView(1);

    first.invoke('scrollIntoView');
    callMade();
    second.invoke('scrollIntoView');
    callMade();
    measured();

    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(3);
    expect(globalThis.__InvokeUIMethod).toHaveBeenLastCalledWith(
      ...scrollsTo(second),
    );
  });

  it("doesn't start the watch of a call a newer one ended before it was made", () => {
    const [first, second] = inScrollView(1);

    first.invoke('scrollIntoView');
    second.invoke('scrollIntoView');
    LynxElement.commitPendingInvokes();
    frames.shift()!();
    frames.shift()!();
    vi.advanceTimersByTime(0);
    measured();

    expect(globalThis.__InvokeUIMethod).toHaveBeenCalledTimes(3);
    expect(globalThis.__InvokeUIMethod).toHaveBeenLastCalledWith(
      ...scrollsTo(second),
    );
  });

  it('watches nothing outside a scroll view, or on iOS', () => {
    field('view').invoke('scrollIntoView');
    vi.stubGlobal('SystemInfo', { platform: 'iOS' });
    inScrollView()[0].invoke('scrollIntoView');

    expect(globalThis.__AddEvent).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'contentsizechanged',
      expect.anything(),
    );
  });
});
