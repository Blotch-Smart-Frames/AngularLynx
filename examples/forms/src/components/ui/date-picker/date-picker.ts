import { formatDate } from '@angular/common';
import {
  Component,
  LOCALE_ID,
  ViewEncapsulation,
  booleanAttribute,
  computed,
  inject,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';

import { cn } from '@blotch/dolan/utils/cn';
import { UiBottomSheet } from '../bottom-sheet/bottom-sheet';
import { UiButton } from '../button/button';
import { type Weekday, UiCalendar } from '../calendar/calendar';
import { UiIcon } from '../icon/icon';
import { calendarIcon } from '../icon/icon-set';
import { provideIcons } from '../icon/icons';

/**
 * A field that shows a day and opens a bottom sheet with a calendar to pick
 * another, as ui-select opens one with its options.
 *
 * The host is the field's column, its label above the field, as ui-select's
 * is, and takes the app's class: Angular gives a component's host every
 * static attribute the app writes on it, so a class passed on to an element
 * inside as well would apply twice. The placeholder is shown in a text and
 * the accessibility label belongs to the trigger, so the host drops its
 * copies of both: an element with the attribute is a second match for
 * getByPlaceholderText or getByLabelText.
 *
 * `value` is a `model()`, so it works with `[(value)]`, with Signal Forms'
 * `[formField]`, which also gives it the field's `minDate()` and `maxDate()`
 * as `min` and `max`, and with reactive forms' `[formControl]` and
 * `formControlName` and `[(ngModel)]`. The sheet closing marks the field
 * touched. Its `min` and `max` take `undefined` for no limit, as Signal
 * Forms gives a field without `minDate()` or `maxDate()`, and `null`, which
 * an app can bind. It doesn't declare FormValueControl, whose `min` and `max`
 * can't be `null`.
 */
@Component({
  selector: 'ui-date-picker',
  imports: [LYNX_ELEMENTS, UiBottomSheet, UiButton, UiCalendar, UiIcon],
  // The icons its own template draws, registered here so an app that doesn't
  // draw them itself needn't. viewProviders, not providers: content an app
  // projects in finds only the icons the app registered, as it would
  // anywhere else.
  viewProviders: [provideIcons({ calendarIcon })],
  encapsulation: ViewEncapsulation.None,
  host: {
    '[class]': 'hostClass()',
    '[attr.placeholder]': 'null',
    '[attr.accessibility-label]': 'null',
  },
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
      <!-- One accessibility element, a button, as ui-select's trigger: named
           by the label, with the day it shows as its value, so VoiceOver
           says "Ends on, Nov 20, 2026, button". The sheet sits beside it
           rather than inside, so a tap in the sheet doesn't reach it. The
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
        <text [class]="valueTextClass()">{{ displayText() }}</text>
        <ui-icon name="calendar" size="sm" color="var(--muted-foreground)" />
      </view>
      <!-- The calendar is made as the sheet opens and dropped once it has
           closed, so each opening starts at the chosen day's month, among
           the days, wherever it was left. -->
      <ui-bottom-sheet
        [open]="sheetOpen()"
        (openChange)="setOpen($event)"
        (closed)="calendarShown.set(false)"
      >
        @if (calendarShown()) {
          <!-- 12px either side leaves the calendar 336px on a 360px-wide
               phone, the narrowest common width: seven 48px days. -->
          <view class="flex-col gap-2 px-[12px] pb-4 flex">
            <ui-calendar
              [value]="value()"
              [min]="min()"
              [max]="max()"
              [weekStartsOn]="weekStartsOn()"
              [previousMonthLabel]="previousMonthLabel()"
              [nextMonthLabel]="nextMonthLabel()"
              [previousYearLabel]="previousYearLabel()"
              [nextYearLabel]="nextYearLabel()"
              (changed)="pick($event)"
            />
            @if (clearable() && value()) {
              <!-- Ghost, so the box doesn't show. -->
              <ui-button
                variant="ghost"
                class="w-full"
                (pressed)="pick(null)"
                >{{ clearLabel() }}</ui-button
              >
            }
          </view>
        }
      </ui-bottom-sheet>
    </view>
  `,
})
export class UiDatePicker {
  /** The chosen day, or null while none is. Supports `[(value)]`. */
  readonly value = model<Date | null>(null);
  /**
   * The field's name, shown above it and read by screen readers as the
   * trigger's label.
   */
  readonly label = input<string>('');
  /** Shown in the field while no day is chosen. */
  readonly placeholder = input('Select date');
  /**
   * What a screen reader calls the field when it's shown without a label,
   * such as beside a label of the app's own. `label` wins when both are set.
   */
  readonly accessibilityLabel = input<string>('', {
    alias: 'accessibility-label',
  });
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly userClass = input<string>('', { alias: 'class' });
  /** The first day that can be picked. */
  readonly min = input<Date | null | undefined>(null);
  /** The last day that can be picked. */
  readonly max = input<Date | null | undefined>(null);
  /** The weekday in the calendar's first column; the locale's without one. */
  readonly weekStartsOn = input<Weekday | undefined>(undefined);
  /**
   * How the field writes the day: an Angular date format (`'mediumDate'`,
   * `'fullDate'`, `'d MMM'`…), in the app's `LOCALE_ID`.
   */
  readonly format = input('mediumDate');
  readonly previousMonthLabel = input('Previous month');
  readonly nextMonthLabel = input('Next month');
  readonly previousYearLabel = input('Previous year');
  readonly nextYearLabel = input('Next year');
  /** Offers a button in the sheet that clears the day, while one is chosen. */
  readonly clearable = input(false, { transform: booleanAttribute });
  readonly clearLabel = input('Clear');

  /** Emits the day the user picked, or null when they cleared it. */
  readonly changed = output<Date | null>();
  /**
   * The sheet closed, for forms, which mark the field as touched
   * (FormUiControl's `touch`), as a web date field is once it loses focus.
   */
  readonly touch = output<void>();

  readonly #locale = inject(LOCALE_ID);

  // Drives the bottom sheet's `open` model. Bound both ways by hand rather
  // than with `[(open)]`: for a two-way binding Angular also compiles a
  // fallback that assigns the field, which never runs for a signal and so
  // shows as an uncovered branch in an app's coverage report.
  protected readonly sheetOpen = signal(false);

  /** Whether the sheet holds its calendar: from opening until it has closed. */
  protected readonly calendarShown = signal(false);

  protected readonly displayText = computed(() => {
    const value = this.value();
    return value
      ? formatDate(value, this.format(), this.#locale)
      : this.placeholder();
  });

  /**
   * The field's name for screen readers: the label, the accessibility label,
   * or, with neither, the text the field shows, so the button still says
   * what it holds.
   */
  protected readonly triggerLabel = computed(
    () => this.label() || this.accessibilityLabel() || this.displayText(),
  );

  /**
   * What the field shows, read after its name. Left out when the name is
   * that text already, or a screen reader would say it twice.
   */
  protected readonly triggerValue = computed(() =>
    this.label() || this.accessibilityLabel() ? this.displayText() : null,
  );

  protected readonly hostClass = computed(() =>
    // 8px between the label and the field, as ui-input.
    cn('flex-col gap-2 flex', this.userClass()),
  );

  protected readonly fieldClass = computed(() =>
    // 48px tall, a full touch target on Android (48dp) and iOS (44pt), as
    // the other form fields are.
    cn('h-12 flex-row flex', this.disabled() && 'opacity-50'),
  );

  /**
   * The field as ui-select and ui-input draw theirs: the same fill, corners
   * and 16px sides. It dims under a finger while it can be opened.
   */
  protected readonly triggerClass = computed(() =>
    cn(
      'flex-1 flex-row items-center gap-2 rounded-lg bg-muted px-4 flex justify-between',
      this.pressing() && !this.disabled() && 'opacity-70',
    ),
  );

  protected readonly valueTextClass = computed(() =>
    cn(
      'flex-1 text-base',
      this.value() ? 'text-foreground' : 'text-muted-foreground',
    ),
  );

  /** A finger (or the mouse) is down on the trigger. */
  protected readonly pressing = signal(false);

  protected press(down: boolean): void {
    this.pressing.set(down);
  }

  /**
   * Opens the sheet, or closes it while it's open.
   */
  toggle(): void {
    if (this.sheetOpen()) this.close();
    else this.open();
  }

  /**
   * Opens the sheet, unless the field is disabled.
   */
  open(): void {
    if (this.disabled()) return;
    this.calendarShown.set(true);
    this.setOpen(true);
  }

  /**
   * Closes the sheet without changing the day.
   */
  close(): void {
    this.setOpen(false);
  }

  /**
   * Opens or closes the sheet. The sheet closing, however it closes, is the
   * user done with the field, as a web date field loses its focus once its
   * picker closes: forms mark the field touched on `touch`.
   */
  protected setOpen(open: boolean): void {
    const wasOpen = this.sheetOpen();
    this.sheetOpen.set(open);
    if (wasOpen && !open) this.touch.emit();
  }

  /**
   * Sets the day (null clears it), tells the app, and closes the sheet.
   */
  protected pick(day: Date | null): void {
    this.value.set(day);
    this.changed.emit(day);
    this.close();
  }
}
