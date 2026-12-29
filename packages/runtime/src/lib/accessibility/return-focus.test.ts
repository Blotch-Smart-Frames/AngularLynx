import '@angular/compiler';
import {
  ApplicationRef,
  ElementRef,
  Injector,
  runInInjectionContext,
} from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LynxElement } from '../lynx-element';
import { MainThreadElement } from '../main-thread/main-thread-element';
import { CURRENT_PAGE, noteScreenLeft, noteScreenShown } from './left-screens';
import { injectReturnFocus } from './return-focus';

/** A native element: what the runtime reads of one to find its way. */
type Native = {
  readonly id: number;
  readonly tag: string;
  parent: Native | null;
  children: Native[];
  readonly attrs: Record<string, unknown>;
  readonly styles: Record<string, string>;
  readonly handlers: Map<string, (event: unknown) => unknown>;
};

let nextId = 1;
let clock = Date.now();
let page: Native;
/** Ends each modal a test made, so none is open in the next. */
const endModals: (() => void)[] = [];
/** The elements the reader was sent to, in order. */
let sentTo: Native[];
/** Native's answers still to come, while it's set to answer late. */
let lateAnswers: (() => void)[] | undefined;
/** An element native has no UI for. */
let noUi: Native | undefined;
/** The router's page. */
let route: object;
/** The app the modals are in. */
let app: { destroyed: boolean };

const native = (
  tag: string,
  attrs: Record<string, unknown> = {},
  children: Native[] = [],
): Native => {
  const el: Native = {
    id: nextId++,
    tag,
    parent: null,
    children,
    attrs,
    styles: {},
    handlers: new Map(),
  };
  for (const child of children) child.parent = el;
  return el;
};

const append = (parent: Native, ...children: Native[]): void => {
  for (const child of children) {
    child.parent = parent;
    parent.children.push(child);
  }
};

const detach = (el: Native): void => {
  const siblings = el.parent!.children;
  siblings.splice(siblings.indexOf(el), 1);
  el.parent = null;
};

const descendants = (el: Native): Native[] =>
  el.children.flatMap((child) => [child, ...descendants(child)]);

/**
 * The runtime's wrapper of `el`, as the renderer makes one.
 */
const wrap = (el: Native): LynxElement =>
  LynxElement.byUniqueId(el.id) ?? new LynxElement(el as never);

/**
 * Taps `el`: the event goes to its listeners, then up to the page's.
 */
const activate = (
  el: Native,
  name = 'tap',
  target: unknown = { uid: el.id },
) => {
  for (let at: Native | null = el; at; at = at.parent) {
    at.handlers.get(name)?.({ target });
  }
};

const listen = (el: Native, event = 'bindtap'): void => {
  wrap(el).addEventListener(event, () => {});
};

/**
 * A modal in the page, whose panel is in its host, as `ui-dialog`'s is.
 */
const modal = (target?: () => string | null | undefined, parent = page) => {
  const cancel = native('view', { 'accessibility-element': 'true' });
  const overlay = native('overlay', { visible: true }, [cancel]);
  const host = native('view', {}, [overlay]);
  append(parent, host);
  listen(cancel);
  const injector = Injector.create({
    providers: [
      { provide: ElementRef, useValue: new ElementRef(wrap(host)) },
      {
        provide: CURRENT_PAGE,
        useValue: () => {
          // As the router can't be had from an injector that's gone.
          if (app.destroyed) throw new Error('NG0205');
          return route;
        },
      },
      { provide: ApplicationRef, useValue: app },
    ],
  });
  const focus = runInInjectionContext(injector, () =>
    injectReturnFocus(target),
  );
  let ended = false;
  const end = () => {
    if (!ended) injector.destroy();
    ended = true;
  };
  endModals.push(end);
  return {
    host,
    cancel,
    focus,
    open: (presenter?: ElementRef | null) => {
      overlay.attrs['visible'] = true;
      focus.opened(presenter);
      wrap(cancel).invoke('requestAccessibilityFocus');
      sentTo = [];
    },
    close: () => {
      overlay.attrs['visible'] = false;
      focus.closed();
    },
    destroy: () => {
      detach(host);
      end();
    },
  };
};

const button = (attrs: Record<string, unknown> = {}): Native => {
  const el = native('view', { 'accessibility-element': true, ...attrs });
  append(page, el);
  listen(el);
  return el;
};

/**
 * The next frame, once the modal's closing has reached the screen.
 */
const nextFrame = () => vi.advanceTimersByTimeAsync(1);

describe('injectReturnFocus', () => {
  beforeEach(() => {
    // Each test a while after the last, whose taps are then long past.
    vi.useFakeTimers({ now: (clock += 60_000) });
    vi.stubGlobal('__WEB__', false);
    vi.stubGlobal('__MAIN_THREAD__', true);
    sentTo = [];
    lateAnswers = undefined;
    noUi = undefined;
    route = {};
    app = { destroyed: false };
    page = native('page');
    const natives = {
      __GetPageElement: () => page,
      __GetElementUniqueID: (el: Native) => el.id,
      __GetTag: (el: Native) => el.tag,
      __GetParent: (el: Native) => el.parent,
      __GetChildren: (el: Native) => el.children,
      __GetAttributeByName: (el: Native, name: string) => el.attrs[name],
      __GetComputedStyleByKey: (el: Native, key: string) =>
        el.styles[key] ?? '',
      __QuerySelectorAll: (el: Native, selector: string) =>
        descendants(el).filter((d) => `#${d.attrs['id']}` === selector),
      __SetDataset: () => {},
      __SetAttribute: (el: Native, name: string, value: unknown) =>
        void (el.attrs[name] = value),
      __FlushElementTree: () => {},
      __AddEvent: (
        el: Native,
        type: string,
        name: string,
        handler?: { value: (event: unknown) => unknown },
      ) => {
        if (handler) el.handlers.set(name, handler.value);
      },
      __InvokeUIMethod: (
        el: Native,
        method: string,
        _params: unknown,
        done: (result: { code: number }) => void,
      ) => {
        if (method !== 'requestAccessibilityFocus') return;
        sentTo.push(el);
        // Android refuses an element no reader stops on.
        const stops =
          el.tag === 'text' ||
          String(el.attrs['accessibility-element']) === 'true';
        const answer = () => done({ code: el === noUi ? 6 : stops ? 0 : 1 });
        if (lateAnswers) lateAnswers.push(answer);
        else answer();
      },
    };
    for (const [name, fn] of Object.entries(natives)) vi.stubGlobal(name, fn);
    LynxElement.forgetElements();
    const root = wrap(page);
    root.isRootPageElement = true;
  });

  afterEach(async () => {
    for (const end of endModals.splice(0)) end();
    await nextFrame();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('the control that opened the modal', () => {
    it('gets the reader back once the closing is on the screen', async () => {
      const opener = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      dialog.close();
      expect(sentTo).toEqual([]);
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });

    it.each(['longpress', 'accessibilityaction'])(
      'is the one a %s opened it from',
      async (name) => {
        const opener = button();
        listen(opener, `bind${name}`);
        const dialog = modal();
        activate(opener, name);
        dialog.open();
        dialog.close();
        await nextFrame();
        expect(sentTo).toEqual([opener]);
      },
    );

    it('is not one that only heard a touch', async () => {
      const el = button();
      listen(el, 'bindtouchstart');
      const dialog = modal();
      activate(el, 'touchstart');
      dialog.open();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([]);
    });

    it('is the innermost of those a tap goes through, not its card', async () => {
      const card = button();
      const inner = native('view', { 'accessibility-element': true });
      append(card, inner);
      listen(inner);
      const dialog = modal();
      activate(inner);
      dialog.open();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([inner]);
    });

    it('is the innermost when the card hears the tap first', async () => {
      const card = button();
      const inner = native('view', { 'accessibility-element': true });
      append(card, inner);
      listen(inner);
      const target = { uid: inner.id };
      card.handlers.get('tap')!({ target });
      inner.handlers.get('tap')!({ target });
      const dialog = modal();
      dialog.open();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([inner]);
    });

    it('is found where elements above the page share an id', async () => {
      // As in the testing library, whose page is in a document: its body and
      // root have no ids of Lynx's, so asking by id goes round in circles.
      const root = native('html');
      const body = { ...native('body'), id: root.id };
      append(root, body);
      append(body, page);
      const row = button();
      const other = button();
      const target = { uid: 'shared' };
      row.handlers.get('tap')!({ target });
      other.handlers.get('tap')!({ target });
      const dialog = modal();
      dialog.open();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([row]);
    });

    it('is found from events without a uid, or without a target', async () => {
      const opener = button();
      const dialog = modal();
      for (const event of [{ target: {} }, undefined]) {
        opener.handlers.get('tap')!(event);
        dialog.open();
        dialog.close();
        await nextFrame();
        expect(sentTo).toEqual([opener]);
      }
    });

    it('is the one a later event activated, not one inside it an earlier one did', async () => {
      // A row that opens on a tap, and something in it that takes a long
      // press: both land on the same element.
      const row = button();
      const inner = native('view', { 'accessibility-element': true });
      append(row, inner);
      listen(inner, 'bindlongpress');
      const dialog = modal();
      activate(inner, 'longpress');
      await vi.advanceTimersByTimeAsync(6_000);
      activate(inner);
      dialog.open();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([row]);
    });

    it('is not the page, nor one listening to taps anywhere', async () => {
      const watcher = native('view', { 'accessibility-element': true });
      append(page, watcher);
      listen(watcher, 'global-bindtap');
      listen(page);
      const dialog = modal();
      activate(watcher);
      dialog.open();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([]);
    });

    it('is still it when the modal opens after a short wait', async () => {
      const opener = button();
      const dialog = modal();
      activate(opener);
      await vi.advanceTimersByTimeAsync(4_900);
      dialog.open();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });

    it('is no longer it when the modal opens by itself, later', async () => {
      const tapped = button();
      const dialog = modal();
      activate(tapped);
      await vi.advanceTimersByTimeAsync(5_000);
      dialog.open();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([]);
    });

    it('is the presenter the modal names, when nothing was tapped', async () => {
      const presenter = button();
      const dialog = modal();
      dialog.open(new ElementRef(wrap(presenter)));
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([presenter]);
    });

    it('is nothing for a presenter that is no Lynx element', async () => {
      const dialog = modal();
      dialog.open(new ElementRef({}));
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([]);
    });
  });

  describe('where the reader stops for it', () => {
    const returnsTo = async (opener: Native) => {
      const dialog = modal();
      activate(opener);
      dialog.open();
      dialog.close();
      await nextFrame();
      return sentTo;
    };

    it('is the text in a control whose host hears the tap, as ui-button', async () => {
      const label = native('text');
      const opener = native('view', {}, [
        native('view', { 'accessibility-elements-hidden': 'true' }, [
          native('text'),
        ]),
        native('view'),
        native('text', { 'accessibility-element': 'false' }),
        label,
      ]);
      append(page, opener);
      listen(opener);
      expect(await returnsTo(opener)).toEqual([label]);
    });

    it('is the element around a control with no stop of its own', async () => {
      const opener = native('view');
      const row = native('view', { 'accessibility-element': 'true' }, [opener]);
      append(page, row);
      listen(opener);
      expect(await returnsTo(opener)).toEqual([row]);
    });

    it('is nowhere when nothing there can be focused', async () => {
      const opener = native('view');
      append(page, opener);
      listen(opener);
      expect(await returnsTo(opener)).toEqual([]);
    });
  });

  describe('a named target', () => {
    it('wins over the control, and may appear only as the modal closes', async () => {
      const opener = button();
      const dialog = modal(() => '#notice');
      activate(opener);
      dialog.open();
      dialog.close();
      const notice = native('text', { id: 'notice' });
      append(page, notice);
      await nextFrame();
      expect(sentTo).toEqual([notice]);
    });

    it('is not one on a page the app has gone to', async () => {
      const opener = button();
      const dialog = modal(() => '#notice');
      activate(opener);
      dialog.open();
      dialog.close();
      route = {};
      detach(opener);
      append(page, native('text', { id: 'notice' }));
      await nextFrame();
      expect(sentTo).toEqual([]);
    });

    it('is what still shows in it, not what is leaving', async () => {
      const leaving = native('text');
      const message = native('text');
      append(page, native('view', { id: 'notice' }, [leaving, message]));
      wrap(leaving).markDestroyed();
      const dialog = modal(() => '#notice');
      dialog.open();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([message]);
    });

    it('is the one showing, of several with the id', async () => {
      const hidden = native('text', { id: 'notice' });
      hidden.styles['display'] = 'none';
      const notice = native('text', { id: 'notice' });
      append(page, hidden, notice);
      const dialog = modal(() => '#notice');
      dialog.open();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([notice]);
    });

    it('is the one in the modal beneath, when another is under that', async () => {
      const covered = native('text', { id: 'notice' });
      append(page, covered);
      const opener = button();
      const first = modal();
      const second = modal(() => '#notice');
      const notice = native('text', { id: 'notice' });
      append(first.host, notice);
      activate(opener);
      first.open();
      activate(first.cancel);
      second.open();
      second.close();
      await nextFrame();
      expect(sentTo).toEqual([notice]);
    });

    it('leaves it to the control when none is on the screen', async () => {
      const opener = button();
      const dialog = modal(() => '#notice');
      activate(opener);
      dialog.open();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });
  });

  describe('a control that is gone', () => {
    const closesTo = async (leave: (opener: Native) => void) => {
      const opener = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      leave(opener);
      dialog.close();
      await nextFrame();
      return sentTo;
    };

    it('leaves the reader alone', async () => {
      expect(await closesTo(detach)).toEqual([]);
    });

    it.each([
      ['display', 'none'],
      ['visibility', 'hidden'],
    ])('counts as gone under %s: %s', async (key, value) => {
      expect(
        await closesTo((opener) => {
          const around = native('view');
          detach(opener);
          append(around, opener);
          append(page, around);
          around.styles[key] = value;
        }),
      ).toEqual([]);
    });

    it('counts as gone once Angular destroyed it, though it still shows', async () => {
      expect(await closesTo((opener) => wrap(opener).markDestroyed())).toEqual(
        [],
      );
    });

    it('counts as gone on a screen the router left, until it is back', async () => {
      const frame = native('view');
      append(page, frame);
      const opener = native('text');
      append(frame, opener);
      listen(opener);
      const dialog = modal();
      for (const [note, expected] of [
        [noteScreenLeft, []],
        [noteScreenShown, [opener]],
      ] as const) {
        activate(opener);
        dialog.open();
        note(wrap(frame));
        dialog.close();
        await nextFrame();
        expect(sentTo).toEqual(expected);
      }
    });

    it('works where the platform has no computed styles', async () => {
      vi.stubGlobal('__GetComputedStyleByKey', undefined);
      const opener = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });
  });

  describe('when the app moves the reader', () => {
    it('stays where the app sent it as the modal closed', async () => {
      const opener = button();
      const elsewhere = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      dialog.close();
      void new MainThreadElement(elsewhere as never).invoke(
        'requestAccessibilityFocus',
      );
      await nextFrame();
      expect(sentTo).toEqual([elsewhere]);
    });

    it('goes back all the same after a move inside the modal', async () => {
      const opener = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      wrap(dialog.cancel).invoke('requestAccessibilityFocus');
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([dialog.cancel, opener]);
    });

    it('goes back after a move to something that has gone since', async () => {
      const opener = button();
      const passing = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      wrap(passing).invoke('requestAccessibilityFocus');
      detach(passing);
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([passing, opener]);
    });

    it('goes back when native refused to move it', async () => {
      const opener = button();
      const refused = native('view');
      append(page, refused);
      const dialog = modal();
      activate(opener);
      dialog.open();
      wrap(refused).invoke('requestAccessibilityFocus');
      await expect(
        new MainThreadElement(refused as never).invoke(
          'requestAccessibilityFocus',
        ),
      ).rejects.toThrow('UI method invoke');
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([refused, refused, opener]);
    });

    describe.each<[string, (el: Native) => unknown]>([
      ['LynxElement', (el) => wrap(el).invoke('requestAccessibilityFocus')],
      [
        'MainThreadElement',
        (el) =>
          new MainThreadElement(el as never)
            .invoke('requestAccessibilityFocus')
            .catch(() => {}),
      ],
    ])('by %s, and native answers after the close', (_, send) => {
      const sendsThenCloses = async (elsewhere: Native) => {
        const opener = button();
        const dialog = modal();
        activate(opener);
        dialog.open();
        lateAnswers = [];
        send(elsewhere);
        dialog.close();
        await nextFrame();
        // Nothing moves the reader until then.
        expect(sentTo).toEqual([elsewhere]);
        return { opener, dialog };
      };

      it('stays where the app sent it', async () => {
        const elsewhere = button();
        await sendsThenCloses(elsewhere);
        lateAnswers![0]!();
        await nextFrame();
        expect(sentTo).toEqual([elsewhere]);
      });

      it('goes back if native refused', async () => {
        const refused = native('view');
        append(page, refused);
        // The runtime finds an element by its wrapper, as a template's has.
        wrap(refused);
        const { opener } = await sendsThenCloses(refused);
        lateAnswers![0]!();
        await nextFrame();
        expect(sentTo).toEqual([refused, opener]);
      });

      it('stays in the modal if it opened again meanwhile', async () => {
        const refused = native('view');
        append(page, refused);
        wrap(refused);
        const { dialog } = await sendsThenCloses(refused);
        dialog.open();
        lateAnswers![0]!();
        await nextFrame();
        expect(sentTo).toEqual([]);
      });
    });

    it('goes back when native has no UI for the element, asked twice', async () => {
      const opener = button();
      const elsewhere = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      noUi = elsewhere;
      wrap(elsewhere).invoke('requestAccessibilityFocus');
      // As the flush that would have made its UI does.
      LynxElement.commitPendingInvokes();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([elsewhere, elsewhere, opener]);
    });

    it('ignores other UI methods', async () => {
      const opener = button();
      const elsewhere = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      wrap(elsewhere).invoke('scrollTo');
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });
  });

  describe('with more than one modal', () => {
    it('goes back to the one beneath, then to what opened that', async () => {
      const opener = button();
      const first = modal();
      const second = modal();
      activate(opener);
      first.open();
      activate(first.cancel);
      second.open();
      second.close();
      await nextFrame();
      expect(sentTo).toEqual([first.cancel]);
      sentTo = [];
      first.close();
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });

    it('stays in one that opens as the first closes, then goes to what opened the first', async () => {
      const opener = button();
      const first = modal();
      const second = modal();
      activate(opener);
      first.open();
      activate(first.cancel);
      first.close();
      second.focus.opened();
      await nextFrame();
      expect(sentTo).toEqual([]);
      second.close();
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });

    /**
     * A control in the first modal's panel with no stop of its own opens the
     * second; the first sits in `around`, which a reader stops on.
     */
    const openedFromControlWithNoStop = (around: Native, inPanel?: Native) => {
      append(page, around);
      const first = modal(undefined, around);
      const second = modal();
      const opener = native('view');
      append(inPanel ?? first.cancel.parent!, opener);
      if (inPanel) append(first.cancel.parent!, inPanel);
      listen(opener);
      first.open();
      activate(opener);
      second.open();
      return second;
    };

    it('is not a stop around the one beneath, which that covers', async () => {
      const around = native('view', { 'accessibility-element': 'true' });
      const second = openedFromControlWithNoStop(around);
      second.close();
      await nextFrame();
      expect(sentTo).toEqual([]);
    });

    it('is a stop around the control inside the one beneath', async () => {
      const around = native('view', { 'accessibility-element': 'true' });
      const row = native('view', { 'accessibility-element': 'true' });
      const second = openedFromControlWithNoStop(around, row);
      second.close();
      await nextFrame();
      expect(sentTo).toEqual([row]);
    });

    it('goes back to the one beneath when that covers the named target', async () => {
      const opener = button();
      const notice = native('text', { id: 'notice' });
      append(page, notice);
      const first = modal();
      const second = modal(() => '#notice');
      activate(opener);
      first.open();
      activate(first.cancel);
      second.open();
      second.close();
      await nextFrame();
      expect(sentTo).toEqual([first.cancel]);
    });

    it('goes back to what opened the first after two open each other', async () => {
      const opener = button();
      const first = modal();
      const second = modal();
      activate(opener);
      first.open();
      let [from, to] = [first, second];
      for (let turn = 0; turn < 3; turn++) {
        activate(from.cancel);
        from.close();
        to.open();
        await nextFrame();
        expect(sentTo).toEqual([]);
        [from, to] = [to, from];
      }
      from.close();
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });

    it('goes back on this screen when one is still open on another', async () => {
      const frame = native('view');
      append(page, frame);
      const left = modal(undefined, frame);
      left.open();
      noteScreenLeft(wrap(frame));
      const opener = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });

    it('sends the reader once when both close together', async () => {
      const opener = button();
      const first = modal();
      const second = modal();
      activate(opener);
      first.open();
      activate(first.cancel);
      second.open();
      second.close();
      first.close();
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });
  });

  describe('opening and closing', () => {
    it('counts being destroyed as closing', async () => {
      const opener = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      dialog.destroy();
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });

    it('does nothing when destroyed closed, or closed twice', async () => {
      const opener = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      dialog.close();
      dialog.close();
      await nextFrame();
      dialog.destroy();
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });

    it('goes nowhere when it opens again before the closing shows', async () => {
      const opener = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      activate(dialog.cancel);
      dialog.close();
      dialog.open();
      await nextFrame();
      expect(sentTo).toEqual([]);
      // Opened again from inside: the reader came from the same control.
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });

    it('says nothing when no screen reader is on, as Android answers', async () => {
      vi.stubGlobal(
        '__InvokeUIMethod',
        (
          el: Native,
          _method: string,
          _params: unknown,
          done: (result: { code: number }) => void,
        ) => {
          sentTo.push(el);
          done({ code: 1 });
        },
      );
      const opener = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      dialog.close();
      // An unhandled rejection would fail the run.
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });
  });

  describe('when the app is destroyed', () => {
    /**
     * Destroys the app, which takes its page with it.
     */
    const destroyApp = () => {
      app.destroyed = true;
      vi.stubGlobal('__GetPageElement', () => undefined);
    };

    // An unhandled rejection would fail the run in each.
    it('goes nowhere, with the modal still open or just closed', async () => {
      const opener = button();
      const dialog = modal();
      const beneath = modal();
      activate(opener);
      beneath.open();
      activate(beneath.cancel);
      dialog.open();
      dialog.close();
      beneath.destroy();
      destroyApp();
      await nextFrame();
      expect(sentTo).toEqual([]);
    });

    it('goes nowhere when that comes before native answered', async () => {
      const opener = button();
      const elsewhere = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      noUi = elsewhere;
      lateAnswers = [];
      wrap(elsewhere).invoke('requestAccessibilityFocus');
      dialog.close();
      await nextFrame();
      destroyApp();
      for (const answer of lateAnswers.splice(0)) answer();
      await nextFrame();
      expect(sentTo).toEqual([elsewhere]);
    });

    it('leaves the next app free of its modals', async () => {
      const old = modal();
      activate(button());
      old.open();
      // Its host stays on the page: one that's gone would be passed over
      // whether or not the modal was still counted as open.
      old.close();
      destroyApp();
      await nextFrame();

      app = { destroyed: false };
      vi.stubGlobal('__GetPageElement', () => page);
      const opener = button();
      const dialog = modal();
      activate(opener);
      dialog.open();
      dialog.close();
      await nextFrame();
      expect(sentTo).toEqual([opener]);
    });
  });

  it('does nothing for a host that is no Lynx element', () => {
    const injector = Injector.create({
      providers: [{ provide: ElementRef, useValue: new ElementRef({}) }],
    });
    const focus = runInInjectionContext(injector, () => injectReturnFocus());
    expect(() => {
      focus.opened();
      focus.closed();
    }).not.toThrow();
  });
});
