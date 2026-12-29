import {
  ApplicationRef,
  DestroyRef,
  ElementRef as NgElementRef,
  inject,
} from '@angular/core';
import { afterFrame } from '../animation/after-frame';
import { LynxElement } from '../lynx-element';
import { writePendingClasses } from '../lynx-element/class-writes';
import { MainThreadElement } from '../main-thread/main-thread-element';
import type { ElementRef } from '../types/lynx';
import { recentActivation } from './activation';
import {
  REQUEST_FOCUS,
  forgetFocusRequest,
  lastFocusRequest,
} from './focus-requests';
import { CURRENT_PAGE, isLeftScreen } from './left-screens';
import { isWithin, upFrom } from './tree';

/**
 * What a modal tells of its opening and closing, so a screen reader goes back
 * where it was (see {@link injectReturnFocus}).
 */
export type ReturnFocus = {
  /**
   * Call it as the modal starts to open. `presenter` is the control that
   * opens it, for a modal that knows; otherwise it's the one the user
   * activated last, up to 5 seconds before.
   */
  opened(presenter?: NgElementRef | null): void;
  /**
   * Call it as the modal hides, in the same turn as the change that hides
   * it: the reader moves once that's on the screen.
   */
  closed(): void;
};

/** The elements a screen reader stops on without being told to. */
const STOPS = new Set(['text', 'image', 'input', 'textarea']);

/**
 * An attribute is `true` from a binding, and `'true'` written in a template.
 */
const reads = (element: ElementRef, name: string, value: boolean): boolean =>
  String(__GetAttributeByName(element, name)) === String(value);

const tagOf = (element: ElementRef): string => __GetTag(element).toLowerCase();

/**
 * A page that's leaving stays on the screen until its animation ends, though
 * Angular has destroyed it, or the router left it.
 */
const isLeaving = (element: ElementRef): boolean => {
  const wrapper = LynxElement.byUniqueId(__GetElementUniqueID(element));
  return !!wrapper && (wrapper.isDestroyed || isLeftScreen(wrapper));
};

const isHidden = (element: ElementRef): boolean =>
  isLeaving(element) ||
  reads(element, 'accessibility-elements-hidden', true) ||
  (tagOf(element) === 'overlay' && reads(element, 'visible', false)) ||
  // The testing library's environment has no computed styles of Lynx's.
  (typeof __GetComputedStyleByKey === 'function' &&
    (__GetComputedStyleByKey(element, 'display') === 'none' ||
      __GetComputedStyleByKey(element, 'visibility') === 'hidden'));

const isStop = (element: ElementRef): boolean =>
  reads(element, 'accessibility-element', true) ||
  (STOPS.has(tagOf(element)) &&
    !reads(element, 'accessibility-element', false));

/**
 * Whether the user can get to `element`: it's on the page, nothing hides it,
 * and it isn't leaving.
 */
const isShowing = (element: ElementRef): boolean => {
  const page = __GetElementUniqueID(__GetPageElement());
  for (const el of upFrom(element)) {
    if (isHidden(el)) return false;
    if (__GetElementUniqueID(el) === page) return true;
  }
  return false;
};

/**
 * The first element in `root`, itself included, that a reader stops on.
 */
const firstStop = (root: ElementRef): ElementRef | undefined => {
  if (isHidden(root)) return undefined;
  if (isStop(root)) return root;
  for (const child of __GetChildren(root)) {
    const stop = firstStop(child);
    if (stop) return stop;
  }
  return undefined;
};

/**
 * The element a reader stops on for `element`. A control's tap is often
 * handled beside its stop: `ui-button`'s host listens, and the `<text>` in it
 * is what TalkBack and VoiceOver focus. Android refuses any other element.
 *
 * A stop around `element` is looked for no higher than `boundary`, the modal
 * still open over the rest. One above it is under that modal on the screen:
 * an overlay's content is drawn in a window of its own, not inside the
 * elements around it, so sending the reader there would take it out of the
 * modal, to something the modal covers.
 */
const stopFor = (
  element: ElementRef,
  boundary?: LynxElement,
): ElementRef | undefined => {
  const inside = firstStop(element);
  if (inside) return inside;
  for (const el of upFrom(element)) {
    if (isStop(el)) return el;
    if (boundary && __GetElementUniqueID(el) === boundary.uniqueId) break;
  }
  return undefined;
};

const matches = (selector: string): ElementRef[] => {
  writePendingClasses();
  return __QuerySelectorAll(__GetPageElement(), selector, {});
};

/** The modals that are open, or closing, in the order they opened. */
const modals: ModalFocus[] = [];

class ModalFocus implements ReturnFocus {
  readonly #host: LynxElement;
  readonly #target: () => string | null | undefined;
  readonly #app = inject(ApplicationRef);
  readonly #currentPage = inject(CURRENT_PAGE, { optional: true });
  /**
   * The control that opened it, then the one that opened the modal that's in,
   * and so on down to the page's: the first still there gets the reader. A
   * list of its own for each opening, as the modals beneath can close, and
   * open again from elsewhere, before this one closes. Weak, as they can go.
   */
  #openers: readonly WeakRef<LynxElement>[] = [];
  /** The router's page as it opened. */
  #page: unknown;
  #cancel: (() => void) | undefined;

  constructor(host: LynxElement, target: () => string | null | undefined) {
    this.#host = host;
    this.#target = target;
  }

  openers(): readonly WeakRef<LynxElement>[] {
    return this.#openers;
  }

  opened(presenter?: NgElementRef | null): void {
    const element: unknown = presenter?.nativeElement;
    const opener =
      recentActivation() ??
      (element instanceof LynxElement ? element : undefined);
    // Opened again by a control inside it, as from a button that closed it:
    // the reader still came from where it first did.
    if (!opener) {
      this.#openers = [];
    } else if (!isWithin(this.#host, opener.element)) {
      const beneath =
        modals
          .filter((modal) => isWithin(modal.#host, opener.element))
          .at(-1)
          ?.openers() ?? [];
      // Once each, however often two modals open one another.
      this.#openers = [
        new WeakRef(opener),
        ...beneath.filter((other) => other.deref() !== opener),
      ];
    }
    this.#forget();
    modals.push(this);
    this.#page = this.#currentPage?.();
    forgetFocusRequest();
  }

  closed(): void {
    if (!modals.includes(this) || this.#cancel) return;
    // Until then the modal's window may still be up and its exclusive focus
    // on, and a reader sent elsewhere doesn't go. Both end in the flush this
    // waits for, and native runs a UI method after what the flush changed.
    const cancel = afterFrame(async () => {
      // Destroying the app destroys the modals in it, which counts as closing
      // them. There's no page left to look at by now then, nor a router to ask
      // for the current one, and nowhere to send the reader. The same goes for
      // an app destroyed as this waited for native's answer.
      const moved = !this.#app.destroyed && (await this.#appMovedReader());
      // Opened again as it waited.
      if (this.#cancel !== cancel) return;
      const target =
        moved || this.#app.destroyed ? undefined : this.#destination();
      this.#forget();
      // It only rejects when native refuses: with no screen reader on, as
      // Android answers. Nothing went wrong then, so nothing is reported.
      if (target) {
        new MainThreadElement(target).invoke(REQUEST_FOCUS).catch(() => {});
      }
    });
    this.#cancel = cancel;
  }

  /**
   * Ends this opening: nothing waits, and it's no longer an open modal.
   */
  #forget(): void {
    this.#cancel?.();
    this.#cancel = undefined;
    const index = modals.indexOf(this);
    if (index >= 0) modals.splice(index, 1);
  }

  #destination(): ElementRef | undefined {
    // A modal open over an element keeps the reader from it, unless the modal
    // is on a screen the app has left: another tab, say.
    const top = modals
      .filter(
        (modal) =>
          modal !== this && !modal.#cancel && isShowing(modal.#host.element),
      )
      .at(-1);
    // Another page can have an element the same selector finds.
    const selector = this.#page === this.#currentPage?.() && this.#target();
    const found = [
      ...(selector ? matches(selector) : []),
      ...this.#openers
        .map((opener) => opener.deref())
        .filter((opener) => opener !== undefined)
        .map((opener) => opener.element),
    ].find(
      (element) => isShowing(element) && (!top || isWithin(top.#host, element)),
    );
    return found && stopFor(found, top && top.#host);
  }

  /**
   * Whether the app sent the reader somewhere outside this modal that's still
   * there, since a modal last opened. If native hasn't answered yet, it waits.
   */
  async #appMovedReader(): Promise<boolean> {
    const request = lastFocusRequest();
    const to = request && LynxElement.byUniqueId(request.id)?.element;
    return (
      !!to &&
      !isWithin(this.#host, to) &&
      isShowing(to) &&
      (await request.moved)
    );
  }
}

/**
 * Sends a screen reader back where it was once a modal closes: to the element
 * that matches `target`, if it gives a selector and one is on the screen, and
 * otherwise to the control that opened the modal. `@blotch/ui`'s dialogs and
 * sheets have it built in, as their `returnFocus` input. Use it in a modal
 * of your own.
 *
 * Call it where you can call `inject()`, in the component or directive the
 * modal's content is in. Destroying that counts as closing it.
 *
 * It leaves the reader alone when the control is gone, or on a screen the
 * app has left, when the app has moved the reader itself with
 * `LynxAccessibility.requestFocus()` (not from the background thread, which
 * isn't seen), and when another modal has opened. With no screen reader on,
 * it does nothing: it's not the keyboard's focus.
 *
 * @usageNotes
 * ```ts
 * readonly returnFocus = input<string>();
 * readonly #focus = injectReturnFocus(this.returnFocus);
 *
 * show(): void {
 *   this.#focus.opened();
 *   this.visible.set(true);
 * }
 *
 * hide(): void {
 *   this.visible.set(false);
 *   this.#focus.closed();
 * }
 * ```
 */
export const injectReturnFocus = (
  target: () => string | null | undefined = () => undefined,
): ReturnFocus => {
  const host: unknown = inject(NgElementRef).nativeElement;
  // A server render and another renderer's elements have no reader to move.
  if (!(host instanceof LynxElement)) return { opened() {}, closed() {} };
  const focus = new ModalFocus(host, target);
  inject(DestroyRef).onDestroy(() => focus.closed());
  return focus;
};
