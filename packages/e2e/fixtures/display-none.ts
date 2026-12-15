import { Component, signal } from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';

/**
 * The colors of the labels to hide and of those to keep, which nothing else
 * on the screen has: native/display-none.yaml's screenshot check
 * (`DISPLAY_NONE_LABEL` and `DISPLAY_NONE_KEPT` in src/native/maestro.ts)
 * counts their pixels. Keep the two the same, and the folded label's
 * color, written out in the template, as a binding would keep it out of
 * its static block.
 */
const LABEL = '#ff00ff';
const KEPT = '#00ffff';

/**
 * E2E fixture for text inside a `display: none` element, opened from the
 * log page's "Open hidden": on iOS, Lynx drew it at the top left of the
 * element's container (Flock's tab bar, hidden while a sheet covered it,
 * left its "Home" over the status bar). Lynx lays a hidden element and
 * everything in it out at 0, 0 with no size, and its iOS text view draws its
 * last text past a frame that small, where nothing clips it. On iOS the
 * runtime gives an element whose inline style or winning rule is `display:
 * none` a `visibility: hidden` that hides its views (see DISPLAY_NONE_STYLE
 * in the runtime's lynx-element.ts).
 *
 * The page has each way of hiding the flow found drawing: a row of labeled
 * buttons, positioned as a tab bar is, hidden by a class in the component's
 * styles; a label hidden by a `[style.display]` binding; a label under a
 * class that hides it from the start, and one whose child sets its own
 * `visibility: visible`; one under that class with nothing bound, which
 * the build folds into its parent's static block, so it has no element of
 * Angular's; and a label under that class with a `[class.kept]`
 * binding, whose later rule wins while it's bound. "Hide" hides the bound
 * ones. A label under the class and `kept` both, as `hidden md:flex` is,
 * stays shown in its own color. Accessibility leaves a view with no size
 * out, so Maestro can't tell whether a label is drawn: the flow takes a
 * screenshot with the labels shown and one with them hidden, and the
 * harness counts the two colors in each.
 */
@Component({
  selector: 'app-display-none',
  imports: [LYNX_ELEMENTS],
  styles: `
    .bar {
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      display: flex;
      flex-direction: row;
    }
    .gone {
      display: none;
    }
    .kept {
      display: flex;
    }
  `,
  template: `
    <view style="position: relative; height: 96px; margin-top: 16px;">
      <view class="bar" [class.gone]="hidden()">
        <view style="padding: 8px 16px; background-color: #e0e0e0;">
          <text [style.color]="label" style="font-size: 20px;">Tab one</text>
        </view>
        <view
          style="margin-left: 8px; padding: 8px 16px; background-color: #e0e0e0;"
        >
          <text [style.color]="label" style="font-size: 20px;">Tab two</text>
        </view>
      </view>
      <view
        style="position: absolute; top: 0; right: 0; padding: 8px;"
        [style.display]="hidden() ? 'none' : 'flex'"
      >
        <text [style.color]="label" style="font-size: 20px;">Inline</text>
      </view>
      <view class="gone" style="position: absolute; top: 0; left: 0;">
        <text [style.color]="label" style="font-size: 20px;">Never shown</text>
      </view>
    </view>
    <view style="display: flex; flex-direction: row; margin-top: 8px;">
      <view class="gone" [class.kept]="!hidden()" style="padding: 8px;">
        <text [style.color]="label" style="font-size: 20px;">Bound</text>
      </view>
      <view class="gone kept" style="padding: 8px;">
        <text [style.color]="kept" style="font-size: 20px;">Kept</text>
      </view>
      <view style="padding: 8px;">
        <view class="gone">
          <text style="color: #ff00ff; font-size: 20px;">Folded</text>
        </view>
      </view>
      <view class="gone" style="padding: 8px;">
        <view style="visibility: visible;">
          <text [style.color]="label" style="font-size: 20px;">Visible</text>
        </view>
      </view>
    </view>
    <view
      style="display: flex; flex-direction: row; align-items: center; margin-top: 8px;"
    >
      <text flatten="false">Labels: {{ hidden() ? 'hidden' : 'shown' }}</text>
      <view
        [flatten]="false"
        [accessibility-element]="true"
        accessibility-label="Hide"
        accessibility-traits="button"
        style="margin-left: 8px; padding: 12px; background-color: #e0e0e0;"
        (bindtap)="hidden.set(true)"
      >
        <text>Hide</text>
      </view>
    </view>
  `,
})
export class DisplayNoneRoute {
  protected readonly label = LABEL;
  protected readonly kept = KEPT;
  readonly hidden = signal(false);
}
