import { Component, DestroyRef, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';

type Row = { id: number; name: string };

const ROWS: Row[] = Array.from({ length: 500 }, (_, i) => ({
  id: i + 1,
  name: `Row ${i + 1}`,
}));

/**
 * How many row views have been built. A plain count rather than a signal:
 * rows are built while the page's change detection runs, which a signal its
 * template reads would have to run again. The page copies it on a timer.
 */
const rows = { built: 0 };

@Component({
  selector: 'app-recycled-row',
  imports: [LYNX_ELEMENTS],
  template: `<text>{{ row().name }} of {{ count() }}</text>`,
})
export class RecycledRow {
  readonly row = input.required<Row>();
  readonly count = input.required<number>();

  constructor() {
    rows.built++;
  }
}

/**
 * E2E fixture for an `@for` in a `<list recycle>` (issue #1081), opened from
 * the globals page's "Open list". The build compiles the `@for` as a
 * `*lynxListFor`, from a copy of this file: a check that the packed build
 * plugin rewrites it in an app made by `ng new`, whose tsconfig compiles
 * this file too, and that the packed runtime has what the copy imports
 * (LynxListFor, and for the `@empty` the `lynxListItems` pipe).
 *
 * On iOS and Android, native asks for the rows near the screen, so the list
 * builds a screen's worth of its 500 rows: native/recycled-list.yaml checks
 * that fewer than 100 were. An `@for` the build left alone builds all 500.
 * Lynx for Web's `<list>` asks for every row, so the web preview builds 500
 * either way, and the render test checks the rows show.
 *
 * "Open log", beside the count, opens stick-to-end.ts, which has no room
 * anywhere else.
 */
@Component({
  selector: 'app-recycled-list',
  imports: [LYNX_ELEMENTS, RouterLink, RecycledRow],
  template: `
    <view
      style="display: flex; flex-direction: row; align-items: center; margin-top: 16px;"
    >
      <text flatten="false"
        >Recycled rows: {{ built() }} of {{ items().length }}</text
      >
      <view
        [flatten]="false"
        [accessibility-element]="true"
        accessibility-label="Open log"
        accessibility-traits="button"
        style="margin-left: 8px; padding: 12px; background-color: #e0e0e0;"
        routerLink="/stick-to-end"
      >
        <text>Open log</text>
      </view>
    </view>
    <list recycle list-type="single" style="height: 200px; margin-top: 8px;">
      @for (row of items(); track row.id; let count = $count) {
        <list-item [estimated-main-axis-size-px]="40">
          <app-recycled-row [row]="row" [count]="count" />
        </list-item>
      } @empty {
        <list-item><text>No rows</text></list-item>
      }
    </list>
  `,
})
export class RecycledListRoute {
  readonly items = signal(ROWS);
  readonly built = signal(0);

  constructor() {
    rows.built = 0;
    const timer = setInterval(() => this.built.set(rows.built), 250);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }
}
