import {
  Component,
  ElementRef,
  ViewEncapsulation,
  booleanAttribute,
  computed,
  contentChildren,
  effect,
  inject,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { type FormValueControl } from '@angular/forms/signals';
import { type BaseLynxElement, LYNX_ELEMENTS } from '@blotch/angular-lynx';

import { cn } from '@blotch/dolan/utils/cn';
import { UiBadge } from '../badge/badge';
import { UiButton } from '../button/button';
import { UiCheckbox } from '../checkbox/checkbox';
import { injectIconColor } from '../icon/icon-theme';
import { UiSelectSheet, matchesQuery } from '../select/select-sheet';

const CHEVRON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>`;

/**
 * `UiMultiSelectItem`, for `contentChildren()`. A call rather than the class
 * itself: for a class, Angular's test build keeps an arrow function that
 * nothing calls, which an app's coverage report would show as uncovered.
 */
const multiSelectItem = () => UiMultiSelectItem;

/**
 * A field that opens a sheet of options with a checkbox each, and shows the
 * chosen ones as chips.
 *
 * Built like `ui-select`: the host is the field's column, its label above
 * the field, and takes the app's class, so a class on <ui-multi-select>
 * lands once, on the host (Angular gives a component's host every static
 * attribute the app writes on it). The placeholder is shown in a text and the
 * accessibility label belongs to the trigger, so the host drops its copies.
 * The sheet, its search and its filtering are `ui-select`'s (see
 * UiSelectSheet), with a header that names the field and closes the sheet.
 *
 * `value` is a `model()` holding the chosen items' values, so it works with
 * `[(value)]`, with Signal Forms' `[formField]` (it implements
 * FormValueControl), and with reactive forms' `[formControl]` and
 * `formControlName` and `[(ngModel)]`. The sheet closing marks the field
 * touched.
 */
@Component({
  selector: 'ui-multi-select',
  imports: [LYNX_ELEMENTS, UiBadge, UiButton, UiSelectSheet],
  encapsulation: ViewEncapsulation.None,
  host: {
    '[class]': 'hostClass()',
    '[attr.placeholder]': 'null',
    '[attr.accessibility-label]': 'null',
  },
  // `sheetOpen` and `query` are bound both ways by hand rather than with
  // `[()]`: for a two-way binding Angular also compiles a fallback that
  // assigns the field, which never runs for a signal and so shows as an
  // uncovered branch in an app's coverage report.
  template: `
    <!-- The trigger carries the label as its accessibility-label, so screen
         readers read it with the field. Hidden here, or VoiceOver and
         TalkBack would stop on it a second time. -->
    @if (label()) {
      <text
        class="text-base font-medium text-foreground"
        accessibility-elements-hidden="true"
        >{{ label() }}</text
      >
    }
    <view [class]="fieldClass()">
      <!-- One accessibility element, a button, as ui-select's trigger is: its
           label names the field, and its value is the chosen items' labels,
           so VoiceOver says "Topics, News, Sport, button". The chips wrap
           onto more lines as they need, and the field grows with them. The
           trigger draws the field and dims under a finger, as ui-select's
           does. -->
      <view
        [class]="triggerClass()"
        accessibility-element="true"
        accessibility-traits="button"
        [accessibility-label]="triggerLabel()"
        [accessibility-value]="triggerValue()"
        [lynxAccessibilityTraits]="{ disabled: disabled() }"
        (bindtouchstart)="press(true)"
        (bindtouchend)="press(false)"
        (bindtouchcancel)="press(false)"
        (bindmousedown)="press(true)"
        (bindmouseup)="press(false)"
        (bindmouseleave)="press(false)"
        (bindtap)="toggle()"
      >
        @if (chosenLabels().length > 0) {
          <view class="flex-1 flex-row flex-wrap gap-1.5 flex">
            <!-- By index: a value the app sets may hold an item twice. -->
            <!-- On the background color: the field's fill is the secondary
                 badge's own, which left the chips with no edge. -->
            @for (chip of chosenLabels(); track $index) {
              <ui-badge
                variant="secondary"
                class="bg-background"
                [animated]="false"
                >{{ chip }}</ui-badge
              >
            }
          </view>
        } @else {
          <text class="flex-1 text-base text-muted-foreground">{{
            placeholder()
          }}</text>
        }
        <svg
          class="shrink-0"
          [attr.content]="chevronSvg()"
          style="width: 20px; height: 20px;"
        />
      </view>
      <ui-select-sheet
        [open]="sheetOpen()"
        (openChange)="setOpen($event)"
        [searchable]="searchable()"
        [query]="query()"
        (queryChange)="query.set($event)"
        [searchPlaceholder]="searchPlaceholder()"
        [emptyText]="emptyText()"
        [empty]="noneShown()"
      >
        <!-- The sheet stays open while items are toggled, so it says what's
             being chosen and has a button to finish. -->
        <view
          ui-select-sheet-header
          class="flex-row items-center gap-3 px-4 pb-3 flex"
        >
          <text
            class="flex-1 text-lg font-semibold text-foreground"
            accessibility-traits="header"
            >{{ sheetTitle() }}</text
          >
          <ui-button size="sm" (pressed)="close()">{{ doneLabel() }}</ui-button>
        </view>
        <ng-content />
      </ui-select-sheet>
    </view>
  `,
})
export class UiMultiSelect implements FormValueControl<readonly string[]> {
  /** The chosen items' values, in the order they were chosen. */
  readonly value = model<readonly string[]>([]);
  readonly placeholder = input('Select...');
  /**
   * The field's name, shown above it and as the sheet's title, and read by
   * screen readers as the trigger's label.
   */
  readonly label = input<string>('');
  /**
   * What a screen reader calls the field when it's shown without a label,
   * such as beside a label of the app's own. `label` wins when both are set.
   */
  readonly accessibilityLabel = input<string>('', {
    alias: 'accessibility-label',
  });
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly userClass = input<string>('', { alias: 'class' });
  /**
   * Shows a search field above the items. The sheet then opens at full
   * height, so the field sits clear of the keyboard, and the list fills it.
   */
  readonly searchable = input(false, { transform: booleanAttribute });
  /** The search field's text. Cleared when the sheet closes. */
  readonly query = model<string>('');
  /**
   * Hides the items whose label doesn't contain `query`, ignoring case.
   * Turn it off to show results of the app's own for `query` instead.
   */
  readonly filter = input(true, { transform: booleanAttribute });
  readonly searchPlaceholder = input('Search');
  /** Shown in a searchable sheet while no item is. */
  readonly emptyText = input('No results');
  /** The label of the button in the sheet's header that closes it. */
  readonly doneLabel = input('Done');

  /** Emits the new value every time an item is toggled. */
  readonly changed = output<readonly string[]>();
  /**
   * The sheet closed, for forms, which mark the field as touched
   * (FormUiControl's `touch`), as a web select is once it loses focus.
   */
  readonly touch = output<void>();

  /** A finger (or the mouse) is down on the trigger. */
  protected readonly pressing = signal(false);

  protected press(down: boolean): void {
    this.pressing.set(down);
  }

  readonly #resolveColor = injectIconColor();

  /**
   * The chevron in the muted foreground, resolved and written into the
   * markup, as ui-select's is: an SVG can't read a CSS variable.
   */
  protected readonly chevronSvg = computed(() =>
    // split/join, not replaceAll(), which PrimJS's ES2019 runtime lacks.
    CHEVRON_SVG.split('currentColor').join(
      this.#resolveColor('var(--muted-foreground)'),
    ),
  );

  protected readonly sheetOpen = signal(false);

  // The projected items, so the field can show the chosen ones' labels.
  readonly itemRefs = contentChildren(multiSelectItem());

  /**
   * The chosen items' labels, in `value`'s order. A value no item has shows
   * as it is, as `ui-select` shows one.
   */
  protected readonly chosenLabels = computed(() => {
    const items = this.itemRefs();
    return this.value().map(
      (value) => items.find((i) => i.itemValue() === value)?.label() ?? value,
    );
  });

  /** What the field holds, as words: the chosen labels, or the placeholder. */
  readonly #displayText = computed(
    () => this.chosenLabels().join(', ') || this.placeholder(),
  );

  /**
   * The field's name for screen readers: the label, the accessibility label,
   * or, with neither, what the field holds, so the button still says what
   * it holds.
   */
  protected readonly triggerLabel = computed(
    () => this.label() || this.accessibilityLabel() || this.#displayText(),
  );

  /**
   * What the field holds, read after its name. Left out when the name is
   * that text already, or a screen reader would say it twice.
   */
  protected readonly triggerValue = computed(() =>
    this.label() || this.accessibilityLabel() ? this.#displayText() : null,
  );

  protected readonly sheetTitle = computed(
    () => this.label() || this.accessibilityLabel(),
  );

  /** Whether the search hides every item, for the sheet's empty text. */
  protected readonly noneShown = computed(
    () => !this.itemRefs().some((item) => this.shows(item.label())),
  );

  protected readonly hostClass = computed(() =>
    // 8px between the label and the field, as ui-input.
    cn('flex-col gap-2 flex', this.userClass()),
  );

  /**
   * As tall as `ui-select`'s 48px field with one line of chips, and taller
   * with more. The trigger fills it and centers the chips.
   */
  protected readonly fieldClass = computed(() =>
    cn('min-h-12 flex-row flex', this.disabled() && 'opacity-50'),
  );

  /**
   * The field as ui-select and ui-input draw theirs, with room above and
   * below for chips that wrap.
   */
  protected readonly triggerClass = computed(() =>
    cn(
      'flex-1 flex-row items-center gap-2 rounded-lg bg-muted px-4 py-2.5 flex',
      this.pressing() && !this.disabled() && 'opacity-70',
    ),
  );

  /**
   * Whether an item with this label shows for the search text: always while
   * `filter` is off.
   */
  shows(label: string): boolean {
    return !this.filter() || matchesQuery(label, this.query());
  }

  /**
   * Chooses the value if it isn't chosen, adding it to the end of `value`,
   * and otherwise takes it out. The sheet stays open.
   */
  toggleValue(value: string): void {
    const current = this.value();
    const next = current.includes(value)
      ? current.filter((v) => v !== value)
      : [...current, value];
    this.value.set(next);
    this.changed.emit(next);
  }

  toggle(): void {
    if (this.disabled()) return;
    this.setOpen(!this.sheetOpen());
  }

  open(): void {
    if (this.disabled()) return;
    this.setOpen(true);
  }

  close(): void {
    this.setOpen(false);
  }

  /**
   * Opens or closes the sheet. The sheet closing, however it closes, is the
   * user done with the field, as a web select loses its focus once its list
   * closes: forms mark the field touched on `touch`.
   */
  protected setOpen(open: boolean): void {
    const wasOpen = this.sheetOpen();
    this.sheetOpen.set(open);
    if (wasOpen && !open) this.touch.emit();
  }
}

/**
 * Each item is its host, a row with a checkbox at its leading edge, then any
 * projected content (an icon), then its label. The host is one accessibility
 * element, a button named by its label, and `selected` while chosen, as
 * UiSelectItem is.
 *
 * The checkbox toggles itself when it's the part tapped, and the tap goes on
 * to the row, which toggles the value: the binding then sets the checkbox to
 * the state it already has. A tap beside it toggles the value alone, and the
 * binding moves the checkbox. Either way it shows its check popping in or out.
 *
 * An item the search hides takes no room and draws nothing, clipped as
 * UiSelectItem is: on iOS a `display: none` element's children still paint.
 */
@Component({
  selector: 'ui-multi-select-item',
  imports: [LYNX_ELEMENTS, UiCheckbox],
  encapsulation: ViewEncapsulation.None,
  host: {
    '[class]': 'containerClass()',
    '[attr.accessibility-element]': "'true'",
    '[attr.accessibility-traits]': "'button'",
    '[attr.accessibility-label]': 'label()',
    '[attr.accessibility-elements-hidden]': 'shown() ? null : true',
    // The row fills under a finger, from the touch's start, as
    // UiSelectItem's does.
    '(bindtouchstart)': 'press(true)',
    '(bindtouchend)': 'press(false)',
    '(bindtouchcancel)': 'press(false)',
    '(bindmousedown)': 'press(true)',
    '(bindmouseup)': 'press(false)',
    '(bindmouseleave)': 'press(false)',
    '(bindtap)': 'onTap()',
  },
  template: `
    <!-- The row is the accessibility element, named and marked selected:
         its checkbox, a button of its own elsewhere, is hidden from screen
         readers here, or they'd stop on it as a second, unnamed control. -->
    <ui-checkbox [checked]="isChosen()" accessibility-elements-hidden="true" />
    <ng-content />
    <text class="flex-1 py-3 text-base text-foreground">{{ label() }}</text>
  `,
})
export class UiMultiSelectItem {
  readonly #select = inject(UiMultiSelect);
  readonly #host: BaseLynxElement = inject(ElementRef).nativeElement;

  readonly itemValue = input.required<string>({ alias: 'value' });
  readonly label = input.required<string>();
  readonly userClass = input<string>('', { alias: 'class' });

  protected readonly isChosen = computed(() =>
    this.#select.value().includes(this.itemValue()),
  );

  /** A finger (or the mouse) is down on the row. */
  protected readonly pressing = signal(false);

  /** Whether the item shows for the search text (see UiMultiSelect.shows). */
  protected readonly shown = computed(() => this.#select.shows(this.label()));

  /**
   * A chosen item is `selected` to a screen reader, as its checkbox shows.
   * Added to the host's own `button` trait, as UiSelectItem does.
   */
  protected readonly markingSelected = effect(() => {
    this.#host.setAccessibilityTrait('selected', this.isChosen());
  });

  protected readonly containerClass = computed(() =>
    cn(
      // At least 48px tall, as UiSelectItem's rows are. The box lines up
      // with the search field and the header.
      'min-h-12 flex-row items-center gap-3 px-4 flex',
      this.pressing() && 'bg-muted',
      !this.shown() && 'hidden overflow-hidden',
      this.userClass(),
    ),
  );

  protected press(down: boolean): void {
    this.pressing.set(down);
  }

  protected onTap(): void {
    this.#select.toggleValue(this.itemValue());
  }
}
