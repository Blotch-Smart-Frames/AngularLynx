import { Component, ElementRef, signal, viewChild } from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';

/** How many of these pages the app has opened. */
let pages = 0;

/**
 * E2E fixture for a screen reader that starts with a page open (issue
 * #1740). On Android the harness opens it with the app's own link,
 * `angularlynx-e2e://screen-reader`, and reads it with a stand-in for
 * TalkBack (src/native/late-screen-reader.ts, which says what it checks).
 *
 * Only what the harness has to find with no screen reader on has
 * `flatten="false"`: the page's and the sheet's names, and "Open reader
 * sheet", which it taps. The rest is as an app writes it, so Lynx draws it
 * into the view around it, where a screen reader finds nothing. Giving any of
 * it `flatten="false"` would leave the check with nothing to prove.
 *
 * It covers the screen, like fonts.ts.
 */
@Component({
  selector: 'app-screen-reader',
  imports: [LYNX_ELEMENTS],
  template: `
    <view
      style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 999; display: flex; flex-direction: column; background-color: white; padding-top: calc(env(safe-area-inset-top) + 16px); padding-left: 16px; padding-right: 16px;"
    >
      <text flatten="false">Reader page {{ page }}</text>
      <view style="margin-top: 16px;">
        <text>Read {{ count() }} times</text>
        <text [accessibility-element]="false">Not for the reader</text>
      </view>
      <view style="display: flex; flex-direction: row; margin-top: 16px;">
        <view
          [accessibility-element]="true"
          accessibility-label="Read again"
          accessibility-traits="button"
          style="padding: 12px; background-color: #e0e0e0;"
          (bindtap)="count.set(count() + 1)"
        >
          <text>Again</text>
        </view>
        <view
          [accessibility-element]="true"
          accessibility-label="Last row"
          accessibility-traits="button"
          style="margin-left: 8px; padding: 12px; background-color: #e0e0e0;"
          (bindtap)="toLastRow()"
        >
          <text>Last</text>
        </view>
      </view>
      <list
        #list
        list-type="single"
        style="width: 100%; height: 120px; margin-top: 16px;"
      >
        @for (row of rows; track row) {
          <list-item
            [item-key]="'row-' + row"
            [estimated-main-axis-size-px]="40"
          >
            <view style="height: 40px;">
              <text>Reader row {{ row }}</text>
            </view>
          </list-item>
        }
      </list>
      <view
        [flatten]="false"
        [accessibility-element]="true"
        accessibility-label="Open reader sheet"
        accessibility-traits="button"
        style="margin-top: 16px; padding: 12px; background-color: #e0e0e0;"
        (bindtap)="sheetOpen.set(true)"
      >
        <text>Sheet</text>
      </view>
      <view>
        <overlay
          [attr.visible]="sheetOpen()"
          style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;"
          (bindrequestclose)="sheetOpen.set(false)"
        >
          <view
            style="width: 100%; height: 100%; justify-content: flex-end; background-color: rgba(0, 0, 0, 0.4);"
          >
            <view style="padding: 24px; background-color: #ffffff;">
              <text flatten="false">Reader sheet</text>
              <text>In the sheet</text>
              <view
                [accessibility-element]="true"
                accessibility-label="Close reader sheet"
                accessibility-traits="button"
                style="margin-top: 8px; padding: 12px; background-color: #e0e0e0;"
                (bindtap)="sheetOpen.set(false)"
              >
                <text>Close</text>
              </view>
            </view>
          </view>
        </overlay>
      </view>
    </view>
  `,
})
export class ScreenReaderRoute {
  protected readonly page = ++pages;
  protected readonly rows = Array.from({ length: 30 }, (_, i) => i + 1);
  readonly count = signal(0);
  readonly sheetOpen = signal(false);
  readonly list = viewChild.required('list', { read: ElementRef });

  toLastRow(): void {
    this.list().nativeElement.invoke?.('scrollToPosition', {
      position: this.rows.length - 1,
    });
  }
}
