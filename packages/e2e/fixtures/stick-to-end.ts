import { Component, computed, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LYNX_ELEMENTS, LynxStickToEnd } from '@blotch/angular-lynx';

/** A log line's height, and the log's, in px. */
const LINE = 30;
const LOG = 60;

/**
 * E2E fixture for `lynxStickToEnd` (issue #1285), opened from the list
 * page's "Open log": a log of eight lines that don't fit, and "Add line",
 * which adds one. native/stick-to-end.yaml checks that the log opens at its
 * end, and is at its end again after each of two more lines; the render
 * test does the same in the web preview, where the directive follows after
 * each render instead.
 *
 * The "Log" line works out how far from its end the log's last `bindscroll`
 * left it, from the lines it has now: a log that didn't follow a new line
 * shows how far it fell behind, and one that never moved, "not scrolled".
 * The log sits beside its button, as the page has a short screen's last
 * 140px or so on CI's 320x640 emulator, below the counter page.
 *
 * "Open hidden", below the "Log" line, opens display-none.ts, which has no
 * room anywhere else. It goes last, so it moves nothing above it: in Lynx
 * Explorer on CI's emulator, whose title bar takes another 56px, the "Log"
 * line is already half below the screen's bottom, and a button beside it
 * pushed it all the way under. Beside "Add line" it took the log's width,
 * and the log no longer followed new lines there. display-none.yaml only
 * runs on iOS, whose screen has room for it.
 */
@Component({
  selector: 'app-stick-to-end',
  imports: [LYNX_ELEMENTS, LynxStickToEnd, RouterLink],
  template: `
    <view
      style="display: flex; flex-direction: row; align-items: center; margin-top: 16px;"
    >
      <scroll-view
        lynxStickToEnd
        scroll-orientation="vertical"
        [style.height.px]="logHeight"
        style="flex: 1; background-color: #f0f0f0;"
        (bindscroll)="logTop.set($event.detail.scrollTop)"
      >
        @for (line of lines(); track line) {
          <text flatten="false" [style.height.px]="lineHeight"
            >Line {{ line }}</text
          >
        }
      </scroll-view>
      <view
        [flatten]="false"
        [accessibility-element]="true"
        accessibility-label="Add line"
        accessibility-traits="button"
        style="margin-left: 8px; padding: 12px; background-color: #e0e0e0;"
        (bindtap)="addLine()"
      >
        <text>Add line</text>
      </view>
    </view>
    <text flatten="false" style="margin-top: 8px;"
      >Log: {{ lines().length }} lines, {{ logEnd() }}</text
    >
    <view
      [flatten]="false"
      [accessibility-element]="true"
      accessibility-label="Open hidden"
      accessibility-traits="button"
      style="margin-top: 8px; padding: 12px; background-color: #e0e0e0;"
      routerLink="/display-none"
    >
      <text>Open hidden</text>
    </view>
  `,
})
export class StickToEndRoute {
  protected readonly lineHeight = LINE;
  protected readonly logHeight = LOG;
  readonly lines = signal(Array.from({ length: 8 }, (_, i) => i + 1));
  /** Where the log's last `bindscroll` left it, or null before one. */
  readonly logTop = signal<number | null>(null);
  readonly logEnd = computed(() => {
    const top = this.logTop();
    if (top === null) return 'not scrolled';
    const below = this.lines().length * LINE - LOG - top;
    // Within a px or two: platforms round a scroll to their own pixels.
    return below <= 2 ? 'at the end' : `${Math.round(below)} px above the end`;
  });

  addLine(): void {
    this.lines.update((lines) => [...lines, lines.length + 1]);
  }
}
