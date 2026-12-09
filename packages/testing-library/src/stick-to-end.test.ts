/**
 * LynxStickToEnd in a rendered conversation (issue #1285): the scroll view
 * goes to its end once it's laid out, leaves the person where they scrolled
 * back to, and comes back when the app calls rejoin(), with the template's
 * own `bindscroll` beside the directive's.
 *
 * These specs compile just in time under plain Vitest, where Angular doesn't
 * register input() as an input (see render-inputs.test.ts), so the
 * conversation leaves `lynxStickToEnd` empty: the content is there from the
 * start. The runtime's own tests cover binding it to a loading flag.
 */

import { Component } from '@angular/core';
import { LYNX_ELEMENTS, LynxStickToEnd } from '@blotch/angular-lynx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitForUpdate } from './index.js';

const scrolls: number[] = [];

@Component({
  selector: 'test-conversation',
  imports: [LYNX_ELEMENTS, LynxStickToEnd],
  template: `
    <scroll-view
      scroll-orientation="vertical"
      lynxStickToEnd
      #end="lynxStickToEnd"
      (bindscroll)="scrolled($event.detail.scrollTop)"
    >
      <text>Messages</text>
    </scroll-view>
    @if (!end.atEnd()) {
      <view accessibility-label="Latest" (bindtap)="end.rejoin()">
        <text>Latest</text>
      </view>
    }
  `,
})
class Conversation {
  scrolled(top: number): void {
    scrolls.push(top);
  }
}

/**
 * Dispatches a Lynx event with its detail, as Lynx does.
 */
const fire = (element: Element, name: string, detail: object): void => {
  element.dispatchEvent(
    Object.assign(new Event(`bindEvent:${name}`), {
      eventType: 'bindEvent',
      eventName: name,
      detail,
    }),
  );
};

/**
 * A scroll detail for content `scrollHeight` tall, scrolled to `scrollTop`.
 */
const scroll = (scrollHeight: number, scrollTop: number, deltaY: number) => ({
  scrollTop,
  scrollLeft: 0,
  scrollHeight,
  scrollWidth: 0,
  deltaX: 0,
  deltaY,
});

/**
 * Waits for the frame a `layoutchange` makes the directive wait for, and the
 * turn after it, when it scrolls.
 */
const afterFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 1)));

/**
 * The `scrollTo` calls the scroll view received, by their params.
 */
const scrollTos = (invoke: ReturnType<typeof vi.fn>): unknown[] =>
  invoke.mock.calls
    .filter(([, method]) => method === 'scrollTo')
    .map(([, , params]) => params);

describe('LynxStickToEnd', () => {
  afterEach(() => {
    scrolls.length = 0;
    vi.restoreAllMocks();
  });

  it('goes to the end once laid out, and back to it with rejoin()', async () => {
    const invoke = vi.spyOn(globalThis as never, '__InvokeUIMethod');
    const { container, queryByText, getByText } = await render(Conversation);
    const view = container.querySelector('scroll-view')!;

    // Nothing to scroll to until the content has been measured, even after
    // the frame a new size waits for.
    fire(view, 'layoutchange', { height: 400 });
    await afterFrame();
    expect(scrollTos(invoke)).toEqual([]);

    fire(view, 'contentsizechanged', scroll(1000, 0, 0));
    expect(scrollTos(invoke)).toEqual([{ offset: 600, smooth: false }]);

    // The person scrolls back to read: the app's handler hears it too.
    fire(view, 'scroll', scroll(1000, 200, -400));
    await waitForUpdate();
    expect(scrolls).toEqual([200]);
    fire(view, 'contentsizechanged', scroll(1100, 200, 0));
    expect(scrollTos(invoke)).toHaveLength(1);

    fireEvent.tap(getByText('Latest'));
    await waitForUpdate();
    expect(scrollTos(invoke)).toEqual([
      { offset: 600, smooth: false },
      { offset: 700, smooth: true },
    ]);
    expect(queryByText('Latest')).toBeNull();
  });
});
