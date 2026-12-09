import {
  afterEveryRender,
  booleanAttribute,
  computed,
  DestroyRef,
  Directive,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { LynxAccessibilitySettings } from '../accessibility';
import { afterFrame } from '../animation/after-frame';
import type { ScrollDetail } from '../types/element-events';
import type { LayoutChangeDetail, LynxEvent } from '../types/lynx-event';
import type { BaseLynxElement } from '../lynx-element/types';

/**
 * How close to its end, in px, a scroll view still counts as at its end.
 * Scroll positions come in fractions of a px that the platforms round
 * differently (Android lays out in whole device pixels), and iOS bounces a
 * little past the end, so an exact match would miss.
 */
export const STICK_TO_END_SLOP = 4;

/**
 * Where the web preview scrolls to for the end. Lynx for Web's scroll view
 * reports neither its own height (no `layoutchange`) nor its content's when
 * it changes (no `contentsizechanged`), so the directive can't work the end
 * out there. The browser stops a scroll at the end, the way `scrollTop` does
 * when set past it.
 */
const WEB_END = Number.MAX_SAFE_INTEGER;

/**
 * Keeps a vertical `<scroll-view>` at its end as its content grows, for a
 * conversation, a log or replies that arrive a line at a time.
 *
 * - When the content first arrives, the scroll view goes to its end at once.
 * - When the content grows, or the scroll view gets shorter (the keyboard
 *   comes out under it), it glides to its new end, or goes at once when the
 *   person has turned on Reduce Motion.
 * - When the person scrolls back to read, it's left where they put it, until
 *   they scroll back to the end or the app calls `rejoin()`.
 *
 * Bind `lynxStickToEnd` to whether the content is there yet, so a loading
 * placeholder doesn't count as the content arriving; leave it empty when the
 * content is there from the start.
 *
 * ```html
 * <scroll-view
 *   scroll-orientation="vertical"
 *   [lynxStickToEnd]="!loading()"
 *   #end="lynxStickToEnd"
 * >
 *   @for (message of messages(); track message.id) {
 *     <app-message [message]="message" />
 *   }
 * </scroll-view>
 * @if (!end.atEnd()) {
 *   <view role="button" aria-label="Latest" (click)="end.rejoin()">
 *     <text accessibility-element="false">Latest</text>
 *   </view>
 * }
 * ```
 */
@Directive({
  selector: 'scroll-view[lynxStickToEnd]',
  exportAs: 'lynxStickToEnd',
})
export class LynxStickToEnd {
  /**
   * Whether the content is there. While it's `false` the scroll view is left
   * alone. Each time it turns `true`, the scroll view goes to its end at once,
   * as on the first arrival, and follows it again. An empty attribute counts
   * as `true`. @default true
   */
  readonly arrived = input(true, {
    alias: 'lynxStickToEnd',
    transform: booleanAttribute,
  });

  readonly #element: BaseLynxElement = inject(ElementRef).nativeElement;
  readonly #settings = inject(LynxAccessibilitySettings);

  /** The person has scrolled back from the end, so it isn't followed. */
  readonly #away = signal(false);

  /**
   * Whether the scroll view is at its end, or on its way there: `false` once
   * the person scrolls back to read, and `true` again once they scroll back
   * to the end or `rejoin()` is called. Show a "jump to latest" button while
   * it's `false`.
   */
  readonly atEnd = computed(() => !this.#away());

  /** The scroll view's height, from its last `layoutchange`. */
  #height = 0;
  /** Its content's height, from its last `contentsizechanged` or `scroll`. */
  #contentHeight = 0;
  /**
   * How far the content reaches below the top of the view, at the last
   * scroll: from it and a new height, a `layoutchange` can tell whether the
   * view is at its end.
   */
  #toEnd = 0;
  /**
   * Whether the scroll view has gone to its end since the content arrived,
   * after which it glides rather than jumps.
   */
  #landed = false;
  #cancelFrame: (() => void) | null = null;

  constructor() {
    const listeners = [
      this.#element.addEventListener(
        'bindlayoutchange',
        (event: LynxEvent<LayoutChangeDetail>) =>
          this.#resized(event.detail.height),
      ),
      this.#element.addEventListener(
        'bindcontentsizechanged',
        (event: LynxEvent<ScrollDetail>) => {
          this.#contentHeight = event.detail.scrollHeight;
          this.#follow();
        },
      ),
      this.#element.addEventListener(
        'bindscroll',
        (event: LynxEvent<ScrollDetail>) => this.#scrolled(event.detail),
      ),
    ];
    // The web preview can't measure the view, so it takes `scrolltolower`
    // for the person scrolling back down to the end. That's the end itself
    // only with the default `lower-threshold` of 0: an app's own threshold
    // counts as the end there. iOS and Android work the end out from the
    // sizes instead, where a threshold would make it early.
    if (__WEB__) {
      listeners.push(
        this.#element.addEventListener('bindscrolltolower', () =>
          this.#away.set(false),
        ),
      );
    }

    // Content that arrives, or arrives again (a new conversation opening in
    // the same view), goes to its end at once and is followed from there,
    // whatever the person did with what was there before. The content may
    // already be laid out, and then no event comes to scroll it.
    effect(() => {
      if (!this.arrived()) return;
      untracked(() => {
        this.#landed = false;
        this.#away.set(false);
        this.#follow();
      });
    });

    // Lynx for Web's scroll view says nothing when its content grows, so the
    // web preview follows after each render instead, a frame later, once the
    // browser has laid the new content out.
    if (__WEB__) {
      afterEveryRender(() => this.#followAfterFrame());
    }

    inject(DestroyRef).onDestroy(() => {
      for (const remove of listeners) remove();
      this.#cancelFrame?.();
    });
  }

  /**
   * Follows the end again after the person scrolled away from it, and goes
   * there now: call it when the person sends a message, or taps a "jump to
   * latest" button.
   */
  rejoin(): void {
    this.#away.set(false);
    this.#follow();
  }

  #resized(height: number): void {
    this.#height = height;
    // iOS moves a scroll view that grows while at its end to its new end,
    // and sends the `scroll` for that move (upward) before this
    // `layoutchange`. Measured against the old height, that scroll looked
    // like the person leaving the end; against the new one it's at the end.
    if (this.#isAtEnd()) this.#away.set(false);
    // Android sends the new height before the view has taken it, and a
    // scroll made now stops at the end of the old size: wait for the frame
    // that resizes it.
    this.#followAfterFrame();
  }

  #scrolled(detail: ScrollDetail): void {
    this.#contentHeight = detail.scrollHeight;
    this.#toEnd = detail.scrollHeight - detail.scrollTop;
    if (this.#isAtEnd()) {
      this.#away.set(false);
    } else if (detail.deltaY < 0) {
      // Only a move up leaves the end. The directive's own glides go down,
      // and so does content shrinking under the view.
      this.#away.set(true);
    }
  }

  #isAtEnd(): boolean {
    return this.#toEnd <= this.#height + STICK_TO_END_SLOP;
  }

  #followAfterFrame(): void {
    this.#cancelFrame?.();
    this.#cancelFrame = afterFrame(() => {
      this.#cancelFrame = null;
      this.#follow();
    });
  }

  #follow(): void {
    if (!this.arrived() || this.#away()) return;
    // Native waits until it has measured the view and its content, so the
    // first arrival's jump goes to where the content ends. The web preview
    // measures neither, and scrolls past the end instead (see WEB_END).
    if (!__WEB__ && (this.#height === 0 || this.#contentHeight === 0)) {
      return;
    }
    this.#element.invoke('scrollTo', {
      offset: __WEB__
        ? WEB_END
        : Math.max(0, this.#contentHeight - this.#height),
      smooth: this.#landed && !this.#settings.reduceMotion(),
    });
    this.#landed = true;
  }
}
