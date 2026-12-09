import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';

/** A line's height, and the scroll view's, in px. */
const LINE = 30;
const VIEW = 60;

/**
 * E2E fixture for `scrollIntoView` in a `<scroll-view>` (issue #1304),
 * opened from the counter page's "Scroll". Six 30px lines in a 60px scroll
 * view, then an empty `<view>`, as an app keeps after a conversation's last
 * message. Each button scrolls an element into view, and "Top" shows where
 * the last `bindscroll` left the scroll view, which native/scroll-into-view.yaml
 * checks:
 *
 * - "End": the empty view's bottom at the view's bottom, with the options
 *   the issue's report used: 6 × 30 - 60 = 120.
 * - "Center": line 4 (90 to 120) in the middle: 90 - (60 - 30) / 2 = 75.
 * - "Start": line 3's top at the view's top: 60.
 * - "Grow": adds a line, then scrolls to the end once Angular has rendered
 *   it, as a chat does with a new message: 7 × 30 - 60 = 150. Android
 *   stopped at the end from before the line, 120, until LynxElement's
 *   `invoke()` waited for the line to be laid out.
 *
 * Each call sends both shapes of the options: iOS and Android read them from
 * `scrollIntoViewOptions`, and Lynx for Web passes the call's params to the
 * DOM's `scrollIntoView()` (see investigations/lynx-vs-web-differences.md).
 * The page sits on one row of buttons and one of the view, as it has a
 * short screen's last 140px or so on CI's 320x640 emulator, below the
 * counter page.
 */
@Component({
  selector: 'app-scroll-into-view',
  imports: [LYNX_ELEMENTS],
  template: `
    <view style="display: flex; flex-direction: row; margin-top: 16px;">
      @for (button of buttons; track button.label) {
        <view
          [flatten]="false"
          [accessibility-element]="true"
          [accessibility-label]="button.label"
          accessibility-traits="button"
          style="margin-right: 8px; padding: 8px; background-color: #e0e0e0;"
          (bindtap)="button.run()"
        >
          <text>{{ button.label }}</text>
        </view>
      }
    </view>
    <view
      style="display: flex; flex-direction: row; align-items: center; margin-top: 8px;"
    >
      <scroll-view
        scroll-orientation="vertical"
        [style.height.px]="viewHeight"
        style="width: 120px; background-color: #f0f0f0;"
        (bindscroll)="top.set($event.detail.scrollTop)"
      >
        @for (line of lines(); track line) {
          <text #line flatten="false" [style.height.px]="lineHeight"
            >Line {{ line }}</text
          >
        }
        <view #end></view>
      </scroll-view>
      <text flatten="false" style="margin-left: 8px;"
        >Top: {{ top() === null ? 'not scrolled' : round(top()!) }}</text
      >
    </view>
  `,
})
export class ScrollIntoViewRoute {
  protected readonly lineHeight = LINE;
  protected readonly viewHeight = VIEW;
  readonly lines = signal(Array.from({ length: 6 }, (_, i) => i + 1));
  /** Where the scroll view's last `bindscroll` left it, or null before one. */
  readonly top = signal<number | null>(null);
  readonly lineRefs = viewChildren('line', { read: ElementRef });
  readonly end = viewChild.required('end', { read: ElementRef });

  readonly #injector = inject(Injector);

  protected readonly buttons = [
    { label: 'End', run: () => this.toEnd() },
    { label: 'Center', run: () => this.scroll(4, 'center') },
    { label: 'Start', run: () => this.scroll(3, 'start') },
    {
      label: 'Grow',
      run: () => {
        this.lines.update((lines) => [...lines, lines.length + 1]);
        afterNextRender(() => this.toEnd(), { injector: this.#injector });
      },
    },
  ];

  /**
   * Platforms round a scroll to their own pixels.
   */
  protected round(top: number): number {
    return Math.round(top);
  }

  /**
   * The issue's call, on the empty view after the last line.
   */
  toEnd(): void {
    this.end().nativeElement.invoke('scrollIntoView', {
      scrollIntoViewOptions: {
        behavior: 'smooth',
        block: 'end',
        inline: 'nearest',
      },
      behavior: 'smooth',
      block: 'end',
      inline: 'nearest',
    });
  }

  scroll(line: number, block: 'center' | 'start'): void {
    this.lineRefs()[line - 1].nativeElement.invoke('scrollIntoView', {
      scrollIntoViewOptions: { behavior: 'auto', block, inline: 'nearest' },
      behavior: 'auto',
      block,
      inline: 'nearest',
    });
  }
}
