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
import { injectIconColor } from '../icon/icon-theme';
import { UiSelectSheet, matchesQuery } from './select-sheet';

const CHEVRON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>`;
const CHECK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>`;

/**
 * An SVG's markup drawn in `color`, a resolved one: an SVG can't read a text
 * class or a CSS variable, and Lynx's native `<svg>` reads only a literal
 * `current-color` (see icon-theme.ts).
 */
const drawnIn = (markup: string, color: string): string =>
  // split/join, not replaceAll(), which PrimJS's ES2019 runtime lacks.
  markup.split('currentColor').join(color);

/**
 * `UiSelectItem`, for `contentChildren()`. A call rather than the class
 * itself: for a class, Angular's test build keeps an arrow function that
 * nothing calls, which an app's coverage report would show as uncovered.
 */
const selectItem = () => UiSelectItem;

/**
 * The host is the field's column, its label above the field, as ui-input's
 * is, and takes the app's class. Angular gives a component's host every
 * static attribute the app writes on it, so a class on <ui-select> lands on
 * the host whatever the component does: passed on to an element inside it as
 * well, a margin applied twice. The trigger that takes the tap fills the
 * field, beside the sheet rather than around it, so a tap in the sheet
 * doesn't bubble to the trigger. The placeholder is shown in a text, and the
 * accessibility label belongs to the trigger, so the host drops its copies:
 * an element with the attribute is a second match for getByPlaceholderText
 * or getByLabelText.
 *
 * `value` is a `model()` holding the chosen item's `value`, so it works with
 * `[(value)]`, with Signal Forms' `[formField]` (it implements
 * FormValueControl), and with reactive forms' `[formControl]` and
 * `formControlName` and `[(ngModel)]`. The sheet closing marks the field
 * touched.
 */
@Component({
  selector: 'ui-select',
  imports: [LYNX_ELEMENTS, UiSelectSheet],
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
      <text [class]="labelClass()" accessibility-elements-hidden="true">{{
        label()
      }}</text>
    }
    <view [class]="fieldClass()">
      <!-- The trigger fills the field: the row stretches it to its height.
           It's one accessibility element, a button: a <view> isn't one by
           default, so VoiceOver and TalkBack read only the text inside it,
           with nothing to say it opens anything. Its label names the field,
           and its value is what the field shows, so VoiceOver says "Country,
           Germany, button". Without a name, the text it shows is its label.
           A disabled select is dimmed to VoiceOver too. Content the app
           marks leading, such as the chosen item's icon, goes before the
           text.

           The trigger draws the field, and dims under a finger, from the
           touch's start: a phone's controls answer the touch, not the tap
           that follows it. Touch events for native and mouse events for the
           web preview, which sends no touches for a cursor; a canceled
           touch (a scroll taking over) and a cursor leaving release too.
           CSS can't do it: :active rules didn't apply in these builds. -->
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
        <ng-content select="[leading]" />
        <text [class]="valueTextClass()" [text-maxline]="1">{{
          displayText()
        }}</text>
        <svg
          class="shrink-0"
          [attr.content]="chevronSvg()"
          style="width: 20px; height: 20px;"
        />
      </view>
      <ui-select-sheet
        [title]="label()"
        [open]="sheetOpen()"
        (openChange)="setOpen($event)"
        [searchable]="searchable()"
        [query]="query()"
        (queryChange)="query.set($event)"
        [searchPlaceholder]="searchPlaceholder()"
        [emptyText]="emptyText()"
        [empty]="noneShown()"
      >
        <ng-content />
      </ui-select-sheet>
    </view>
  `,
})
export class UiSelect implements FormValueControl<string> {
  readonly value = model<string>('');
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
   * Turn it off to show results of the app's own for `query` instead, such
   * as suggestions fetched from a server as the user types.
   */
  readonly filter = input(true, { transform: booleanAttribute });
  readonly searchPlaceholder = input('Search');
  /** Shown in a searchable sheet while no item is. */
  readonly emptyText = input('No results');

  readonly changed = output<string>();
  /**
   * The sheet closed, for forms, which mark the field as touched
   * (FormUiControl's `touch`), as a web select is once it loses focus.
   */
  readonly touch = output<void>();

  readonly #resolveColor = injectIconColor();

  /**
   * The chevron in the muted foreground: it says the field opens a list,
   * and shouldn't weigh as much as what the field holds.
   */
  protected readonly chevronSvg = computed(() =>
    drawnIn(CHEVRON_SVG, this.#resolveColor('var(--muted-foreground)')),
  );

  // Drives the select sheet's `open` model. All the overlay/animation/drag
  // behavior lives in ui-bottom-sheet, and the search in ui-select-sheet;
  // select only decides when the sheet is open.
  protected readonly sheetOpen = signal(false);

  /** A finger (or the mouse) is down on the trigger. */
  protected readonly pressing = signal(false);

  // The projected items, so the trigger can show the chosen one's label.
  readonly itemRefs = contentChildren(selectItem());

  /** Whether the search hides every item, for the sheet's empty text. */
  protected readonly noneShown = computed(
    () => !this.itemRefs().some((item) => this.shows(item.label())),
  );

  protected readonly displayText = computed(() => {
    const val = this.value();
    if (!val) return this.placeholder();
    const item = this.itemRefs().find((i) => i.itemValue() === val);
    return item?.label() ?? val;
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

  protected readonly labelClass = computed(() =>
    cn('text-base font-medium text-foreground'),
  );

  /**
   * 48px tall: Android's 48dp touch target, which covers iOS's 44pt, as
   * ui-input's field and a default ui-button are. The trigger fills it.
   */
  protected readonly fieldClass = computed(() =>
    cn('h-12 flex-row flex', this.disabled() && 'opacity-50'),
  );

  /**
   * The field as ui-input draws its own: the same fill, corners and 16px
   * sides, so a form's fields are one shape whether they're typed in or
   * chosen from. It was an outlined box beside ui-input's filled one. It
   * dims under a finger while it can be opened.
   */
  protected readonly triggerClass = computed(() =>
    cn(
      'flex-1 flex-row items-center gap-2 rounded-lg bg-muted px-4 flex',
      this.pressing() && !this.disabled() && 'opacity-70',
    ),
  );

  /**
   * The chosen item's label as the field's text, or the placeholder in the
   * muted foreground, the color ui-input gives its own placeholder.
   */
  protected readonly valueTextClass = computed(() => {
    const val = this.value();
    return cn(
      // One line ([text-maxline]="1"), ending with "…": without the ellipsis,
      // Android draws a long value's second line below the field.
      'flex-1 text-ellipsis text-base',
      val ? 'text-foreground' : 'text-muted-foreground',
    );
  });

  /**
   * Whether an item with this label shows for the search text: always while
   * `filter` is off.
   */
  shows(label: string): boolean {
    return !this.filter() || matchesQuery(label, this.query());
  }

  protected press(down: boolean): void {
    this.pressing.set(down);
  }

  select(value: string): void {
    this.value.set(value);
    this.changed.emit(value);
    this.close();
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
 * Each item is its host, styled through `host` (see UiSelect). The host is
 * one accessibility element, a button named by its label: VoiceOver and
 * TalkBack read it as something to tap rather than as plain text. The
 * accessibility attributes are attribute bindings: a property binding on a
 * component's host is checked against the DOM schema, which has no
 * `accessibility-label`. Content projected into the item, such as an icon,
 * goes before its label.
 *
 * An item the search hides takes no room (`hidden`) and draws nothing: on
 * iOS, `display: none` shrinks an element to nothing but its children still
 * paint, so every hidden item's label piled up at the top of the list.
 * `overflow-hidden` clips them to that nothing. Its content stays: removed
 * with an `@if`, the projected content didn't come back on iOS when the item
 * showed again. It's hidden from screen readers meanwhile.
 */
@Component({
  selector: 'ui-select-item',
  imports: [LYNX_ELEMENTS],
  encapsulation: ViewEncapsulation.None,
  host: {
    '[class]': 'containerClass()',
    '[attr.accessibility-element]': "'true'",
    '[attr.accessibility-traits]': "'button'",
    '[attr.accessibility-label]': 'label()',
    '[attr.accessibility-elements-hidden]': 'shown() ? null : true',
    // The row fills under a finger, from the touch's start (see the
    // trigger's events).
    '(bindtouchstart)': 'press(true)',
    '(bindtouchend)': 'press(false)',
    '(bindtouchcancel)': 'press(false)',
    '(bindmousedown)': 'press(true)',
    '(bindmouseup)': 'press(false)',
    '(bindmouseleave)': 'press(false)',
    '(bindtap)': 'onTap()',
  },
  template: `
    <ng-content />
    <text [class]="labelClass()">{{ label() }}</text>
    @if (isSelected()) {
      <svg
        class="shrink-0"
        [attr.content]="checkSvg()"
        style="width: 20px; height: 20px;"
      />
    }
  `,
})
export class UiSelectItem {
  readonly #select = inject(UiSelect);
  readonly #host: BaseLynxElement = inject(ElementRef).nativeElement;
  readonly #resolveColor = injectIconColor();

  readonly itemValue = input.required<string>({ alias: 'value' });
  readonly label = input.required<string>();
  readonly userClass = input<string>('', { alias: 'class' });

  /**
   * The check in the primary color, resolved and written into the markup
   * (see drawnIn), so it follows the theme, such as in dark mode. The check
   * alone marks the chosen item, as a native list's does: a filled row as
   * well read as a second, pressed state.
   */
  protected readonly checkSvg = computed(() =>
    drawnIn(CHECK_SVG, this.#resolveColor('var(--primary)')),
  );

  protected readonly isSelected = computed(
    () => this.#select.value() === this.itemValue(),
  );

  /** A finger (or the mouse) is down on the row. */
  protected readonly pressing = signal(false);

  /** Whether the item shows for the search text (see UiSelect.shows). */
  protected readonly shown = computed(() => this.#select.shows(this.label()));

  /**
   * The chosen item is `selected` to a screen reader, as its check mark
   * shows. The trait is added to the host's own `button`, as
   * lynxAccessibilityTraits does on an element in a template, which a host
   * can't take: on iOS it reads `button,selected`, and Android, which reads
   * one trait, keeps `button`.
   */
  protected readonly markingSelected = effect(() => {
    this.#host.setAccessibilityTrait('selected', this.isSelected());
  });

  protected readonly containerClass = computed(() =>
    cn(
      // At least 48px tall: Android's 48dp touch target, which covers
      // iOS's 44pt.
      'min-h-12 flex-row items-center gap-3 px-4 py-3 flex',
      this.pressing() && 'bg-muted',
      !this.shown() && 'hidden overflow-hidden',
      this.userClass(),
    ),
  );

  protected readonly labelClass = computed(() =>
    cn('flex-1 text-base text-foreground', this.isSelected() && 'font-medium'),
  );

  protected press(down: boolean): void {
    this.pressing.set(down);
  }

  protected onTap(): void {
    this.#select.select(this.itemValue());
  }
}
