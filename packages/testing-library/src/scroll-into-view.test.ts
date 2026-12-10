/**
 * scrollIntoView from an element's nativeElement in a rendered app (issue
 * #1316). LynxElement's invoke() calls it a frame after the next flush, and a
 * spec builds its app with no renderPage() call, so its first render never
 * completes: the call still has to come, after the flush of the cycle that
 * made it.
 */

import { Component } from '@angular/core';
import { LYNX_ELEMENTS, type BaseLynxElement } from '@blotch/angular-lynx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from './index.js';

@Component({
  selector: 'test-feed',
  imports: [LYNX_ELEMENTS],
  template: `
    <scroll-view scroll-orientation="vertical">
      <view
        accessibility-label="Wednesday"
        accessibility-element
        (bindtap)="reveal(day)"
      >
        <text>Wednesday</text>
      </view>
      <view #day accessibility-label="Wednesday's events">
        <text>Breakfast</text>
      </view>
    </scroll-view>
  `,
})
class Feed {
  reveal(day: BaseLynxElement): void {
    day.invoke('scrollIntoView', {
      scrollIntoViewOptions: { behavior: 'smooth', block: 'start' },
    });
  }
}

type InvokeUIMethod = { __InvokeUIMethod: (...args: unknown[]) => void };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('scrollIntoView in a spec', () => {
  it('scrolls once the cycle that asked for it is flushed', async () => {
    const invoke = vi.spyOn(
      globalThis as unknown as InvokeUIMethod,
      '__InvokeUIMethod',
    );
    await render(Feed);

    fireEvent.tap(screen.getByAccessibilityLabel('Wednesday'));

    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        screen.getByAccessibilityLabel("Wednesday's events"),
        'scrollIntoView',
        { scrollIntoViewOptions: { behavior: 'smooth', block: 'start' } },
        expect.any(Function),
      );
    });
  });
});
