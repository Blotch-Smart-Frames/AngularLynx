/**
 * Angular's `@defer` triggers that watch an element: `on interaction`, `on
 * hover` and `on viewport` (issue #459). Each asserts in development builds
 * that its trigger is an `Element` before listening to it, which a Lynx
 * element wasn't, so every one of them kept its placeholder.
 */

import { Component, ErrorHandler } from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitForUpdate } from './index.js';

/** The errors Angular reported, which the assertion's was. */
const reported: unknown[] = [];

afterEach(() => {
  reported.length = 0;
  vi.restoreAllMocks();
});

const reportErrors = {
  providers: [
    {
      provide: ErrorHandler,
      useValue: { handleError: (error: unknown) => reported.push(error) },
    },
  ],
};

/**
 * Lets the deferred block render: Angular swaps the placeholder for it
 * after the trigger's callback, once its dependencies have loaded.
 */
const settle = async () => {
  await waitForUpdate();
  await new Promise((resolve) => setTimeout(resolve));
  await waitForUpdate();
};

/** The one finger a touch's events need to make pointer events. */
const finger = { changedTouches: [{ identifier: 0, x: 1, y: 1 }] };

@Component({
  selector: 'test-interaction',
  imports: [LYNX_ELEMENTS],
  template: `
    @defer (on interaction) {
      <text>Comments</text>
    } @placeholder {
      <view><text>Show comments</text></view>
    }
  `,
})
class OnInteraction {}

@Component({
  selector: 'test-interaction-target',
  imports: [LYNX_ELEMENTS],
  template: `
    <view #more><text>More</text></view>
    @defer (on interaction(more)) {
      <text>Details</text>
    } @placeholder {
      <text>Details hidden</text>
    }
  `,
})
class OnInteractionTarget {}

@Component({
  selector: 'test-hover',
  imports: [LYNX_ELEMENTS],
  template: `
    @defer (on hover) {
      <text>Preview</text>
    } @placeholder {
      <view><text>Hold for a preview</text></view>
    }
  `,
})
class OnHover {}

@Component({
  selector: 'test-viewport',
  imports: [LYNX_ELEMENTS],
  template: `
    @defer (on viewport) {
      <text>Related posts</text>
    } @placeholder {
      <view><text>Related</text></view>
    }
  `,
})
class OnViewport {}

/**
 * Related posts at the end of a feed's scroll-view, loaded 200px before they
 * scroll into view (Angular 22.3's `scrollMargin`).
 */
@Component({
  selector: 'test-viewport-ahead',
  imports: [LYNX_ELEMENTS],
  template: `
    <scroll-view class="feed" scroll-orientation="vertical">
      @defer (on viewport({ scrollMargin: '200px' })) {
        <text>Related posts</text>
      } @placeholder {
        <view class="related"><text>Related</text></view>
      }
    </scroll-view>
  `,
})
class OnViewportAhead {}

/**
 * The same feed, loading the related posts only once they're in view.
 */
@Component({
  selector: 'test-viewport-in-feed',
  imports: [LYNX_ELEMENTS],
  template: `
    <scroll-view class="feed" scroll-orientation="vertical">
      @defer (on viewport) {
        <text>Related posts</text>
      } @placeholder {
        <view class="related"><text>Related</text></view>
      }
    </scroll-view>
  `,
})
class OnViewportInFeed {}

type Box = { left: number; top: number; width: number; height: number };

/**
 * Lays the screen out: the testing environment has no layout, so the
 * `boundingClientRect` UI method, which IntersectionObserver measures with,
 * answers with the box of the first selector the element matches, as a
 * device would, and that it can't measure anything else.
 */
const layOut = (boxes: [selector: string, box: Box][]) => {
  const invoke = (globalThis as any).__InvokeUIMethod;
  vi.spyOn(globalThis as any, '__InvokeUIMethod').mockImplementation(((
    element: Element,
    method: string,
    params: unknown,
    callback?: (result: { code: number; data?: unknown }) => void,
  ) => {
    if (method !== 'boundingClientRect') {
      return invoke(element, method, params, callback);
    }
    const box = boxes.find(([selector]) => element.matches(selector))?.[1];
    callback?.(box ? { code: 0, data: box } : { code: 2 });
  }) as never);
};

/**
 * A 400 × 800 screen with the feed in its top half, and the related posts'
 * placeholder 100px below the feed's bottom.
 */
const feedLayout: [string, Box][] = [
  ['page', { left: 0, top: 0, width: 400, height: 800 }],
  ['.feed', { left: 0, top: 0, width: 400, height: 400 }],
  ['.related', { left: 0, top: 500, width: 400, height: 100 }],
];

describe('@defer triggers on an element', () => {
  it('on interaction renders the block when its placeholder is tapped', async () => {
    const { getByText, queryByText } = await render(
      OnInteraction,
      reportErrors,
    );
    await settle();
    expect(queryByText('Comments')).toBeNull();

    // On the text inside the placeholder: the tap bubbles to the trigger.
    fireEvent.tap(getByText('Show comments'));
    await settle();

    getByText('Comments');
    expect(queryByText('Show comments')).toBeNull();
    expect(reported).toEqual([]);
  });

  it('on interaction(ref) renders the block when the element named is tapped', async () => {
    const { getByText, queryByText } = await render(
      OnInteractionTarget,
      reportErrors,
    );
    await settle();
    fireEvent.tap(getByText('Details hidden'));
    await settle();
    expect(queryByText('Details')).toBeNull();

    fireEvent.tap(getByText('More').parentElement!);
    await settle();

    getByText('Details');
    expect(reported).toEqual([]);
  });

  // A phone's browser fires the mouse events Angular listens for when a
  // finger touches the element; Lynx's touch does the same.
  it('on hover renders the block when a finger touches its placeholder', async () => {
    const { getByText, queryByText } = await render(OnHover, reportErrors);
    await settle();
    expect(queryByText('Preview')).toBeNull();

    fireEvent.touchstart(getByText('Hold for a preview'), finger);
    await settle();

    getByText('Preview');
    expect(reported).toEqual([]);
  });

  it('on viewport renders the block when its placeholder comes into view', async () => {
    const { getByText, queryByText } = await render(OnViewport, reportErrors);
    await settle();
    expect(queryByText('Related posts')).toBeNull();

    fireEvent.uiappear(getByText('Related').parentElement!);
    await settle();

    getByText('Related posts');
    expect(reported).toEqual([]);
  });

  it('on viewport({ scrollMargin }) renders the block while its placeholder is still that far below a scroll-view’s bottom', async () => {
    layOut(feedLayout);
    const { getByText, queryByText } = await render(
      OnViewportAhead,
      reportErrors,
    );
    await settle();

    getByText('Related posts');
    expect(queryByText('Related')).toBeNull();
    expect(reported).toEqual([]);
  });

  it('on viewport keeps the placeholder while a scroll-view clips it', async () => {
    layOut(feedLayout);
    const { getByText, queryByText } = await render(
      OnViewportInFeed,
      reportErrors,
    );
    await settle();

    getByText('Related');
    expect(queryByText('Related posts')).toBeNull();
  });
});
