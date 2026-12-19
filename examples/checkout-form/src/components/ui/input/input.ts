import {
  Component,
  ElementRef,
  ViewEncapsulation,
  booleanAttribute,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { type FormValueControl } from '@angular/forms/signals';
import {
  type BaseLynxElement,
  LYNX_ELEMENTS,
  type LynxAutocapitalize,
  type LynxAutocomplete,
} from '@blotch/angular-lynx';

import { type AnimationHandle, shake } from '@blotch/dolan/utils/animate';
import { cn } from '@blotch/dolan/utils/cn';
import { injectIconColor } from '../icon/icon-theme';

@Component({
  selector: 'ui-input',
  imports: [LYNX_ELEMENTS],
  encapsulation: ViewEncapsulation.None,
  // The host is the field's column. Angular gives a component's host every
  // static attribute the app writes on it, so a class on <ui-input> lands
  // there whatever the component does: a column inside the host applied it
  // twice. A placeholder, an accessibility label, an autocomplete and an
  // autocapitalize land there too, and go: they belong to the <input>, and a second element with
  // a placeholder or a label is a second match for getByPlaceholderText or
  // getByLabelText.
  host: {
    '[class]': 'containerClass()',
    '[attr.placeholder]': 'null',
    '[attr.accessibility-label]': 'null',
    '[attr.autocomplete]': 'null',
    '[attr.autocapitalize]': 'null',
  },
  template: `
    <!-- The <input> below carries the label as its accessibility-label, so
         screen readers read it with the field. Hidden here, or VoiceOver and
         TalkBack would stop on it a second time. -->
    @if (label()) {
      <text [class]="labelClass()" accessibility-elements-hidden="true">{{
        label()
      }}</text>
    }
    <!-- Focus ring is an inline box-shadow on a dedicated overlay layer, not a
         Tailwind ring-* class (the Lynx preset doesn't wire up --tw-ring-*, so
         ring-* renders nothing on device). It rides its OWN layer so it can
         fade: box-shadow is animatable:no on Lynx (the core rejects a
         transition: box-shadow), but opacity is animatable, so we transition
         the layer's opacity instead. The overlay is the FIRST child so Lynx,
         which paints in strict source order, keeps the <input> on top and
         tappable. Source order alone is NOT enough on web: CSS paints a
         positioned (absolute) sibling above a static one regardless of source
         order, so this transparent overlay would swallow every tap — no focus,
         no typing. The <input> below therefore carries position:relative +
         z-index:1 so it sits above the overlay on BOTH platforms (required on
         web). On Lynx, though, a z-indexed element is stacked against its
         nearest stacking context, and a scroll-view isn't one unless it sets
         z-index itself — so the native input would stay fixed on screen while
         the page scrolled (only its placeholder visibly floats). The wrapper's
         z-0 makes it that stacking context, keeping the input's z-index local
         so it scrolls with the field. pointer-events is avoided — it errors
         the Lynx build. The shadow is OUTSET only: Lynx doesn't render inset box-shadows,
         so the crisp 1px "border" is an outset ring hugging the edge, not a
         real inset border. -->
    <view [class]="inputWrapperClass()">
      <view
        class="rounded-lg opacity-0 absolute bottom-0 left-0 right-0 top-0"
        [style.transition]="'opacity 150ms ease'"
        [style.box-shadow]="ringShadow()"
        [style.opacity]="ringVisible() ? 1 : 0"
      ></view>
      <!-- [attr.disabled]="disabled() || undefined": passing 'undefined'
           removes the attribute entirely; passing 'false' would set
           disabled="false" which Lynx still treats as disabled. -->
      <!-- [value] not [attr.value]: [attr.value] calls renderer.setAttribute()
           which routes to __SetAttribute — a no-op for live text on Lynx native
           inputs. [value] is an Angular input binding that triggers
           LynxInput.ngOnChanges, where the setValue UIMethod override lives.
           Without this, form model resets would update the signal but the
           native input would keep showing the user's old typed text. -->
      <!-- accessibility-element: on iOS, Lynx makes only <text> and <image>
           accessibility elements by default, so the UITextField under an
           <input> isn't one. VoiceOver then read the placeholder inside it,
           or nothing once it held text. As one, it reads its
           accessibility-label, the label (or the accessibility label when
           there's none), then its text. -->
      <!-- The placeholder's color is given twice: iOS reads only the
           -x-placeholder-color style, and the web preview only the
           attribute (see ui-search-field). -->
      <!-- text-base: 16px, a phone's body size, which is also what keeps
           iOS Safari from zooming the page when a field in the web preview
           takes the focus. -->
      <input
        #field
        accessibility-element="true"
        [attr.accessibility-label]="label() || accessibilityLabel() || null"
        [attr.placeholder]="placeholder()"
        [attr.placeholder-color]="placeholderColor()"
        [style.-x-placeholder-color]="placeholderColor()"
        [attr.type]="type()"
        [autocomplete]="autocomplete()"
        [autocapitalize]="autocapitalize()"
        [value]="value()"
        [attr.disabled]="disabled() || undefined"
        [maxlength]="maxLength()"
        [readonly]="readonly()"
        class="text-base text-foreground"
        style="border: none; background: transparent; height: 100%; width: 100%; position: relative; z-index: 1;"
        (bindinput)="onInput($event)"
        (bindfocus)="onFocus()"
        (bindblur)="onBlur()"
      />
    </view>
    @if (error()) {
      <text [class]="errorClass()">{{ error() }}</text>
    } @else if (helperText()) {
      <text [class]="helperClass()">{{ helperText() }}</text>
    }
  `,
})
export class UiInput implements FormValueControl<string> {
  readonly value = model<string>('');
  readonly label = input<string>('');
  /**
   * What a screen reader calls the field when it's shown without a label,
   * such as one of several fields under a label of the app's own. `label`
   * wins when both are set.
   */
  readonly accessibilityLabel = input<string>('', {
    alias: 'accessibility-label',
  });
  readonly placeholder = input<string>('');
  readonly type = input<string>('text');
  /**
   * What the field holds, for the phone's password manager, in the web's
   * `autocomplete` tokens: `username` and `current-password` on a sign-in
   * screen, `new-password` on a sign-up, `one-time-code` for a code sent by
   * text message. It reaches the native `<input>`, which sets Android's
   * autofill hints and iOS's `textContentType` (see `<input>`'s
   * `autocomplete`).
   */
  readonly autocomplete = input<LynxAutocomplete | (string & {}) | undefined>(
    undefined,
  );
  /**
   * How the keyboard capitalizes what's typed, in the web's
   * `autocapitalize` values: `none` for a username or a password a Show
   * button turns into text, `words` for a name. It reaches the native
   * `<input>`, which sets iOS's `autocapitalizationType` and Android's
   * `TYPE_TEXT_FLAG_CAP_*` flag (see `<input>`'s `autocapitalize`).
   */
  readonly autocapitalize = input<
    LynxAutocapitalize | (string & {}) | undefined
  >(undefined);
  readonly helperText = input<string>('');
  readonly error = input<string>('');
  readonly disabled = input(false, { transform: booleanAttribute });
  /**
   * The text can be read and selected but not changed. Signal Forms sets it
   * from the form's `readonly()` rule.
   */
  readonly readonly = input(false, { transform: booleanAttribute });
  /**
   * The most characters the field takes: the keyboard stops there. Signal
   * Forms sets it from the form's `maxLength()` rule.
   */
  readonly maxLength = input<number | undefined>(undefined);
  readonly userClass = input<string>('', { alias: 'class' });

  readonly changed = output<string>();
  readonly focused = output<void>();
  readonly blurred = output<void>();
  /**
   * The field lost focus, for forms, which mark it as touched as they do a
   * native input (FormUiControl's `touch`). Signal Forms, reactive forms and
   * template-driven forms all listen for it; a `touched` model's change
   * isn't read by any of them.
   */
  readonly touch = output<void>();

  /** The native field, always in the template. */
  readonly fieldRef = viewChild.required<ElementRef<BaseLynxElement>>('field');

  readonly #host = inject(ElementRef).nativeElement;
  readonly #resolveColor = injectIconColor();
  readonly #isFocused = signal(false);
  #shakeAnim?: AnimationHandle;
  #previousError = '';

  /**
   * The placeholder's color, the theme's muted foreground, resolved to its
   * value: neither the attribute nor the style can read a CSS variable (see
   * icon-theme.ts). Each platform's own placeholder gray differs, and from
   * the placeholder ui-select and ui-date-picker draw as text, so a form's
   * empty fields didn't match.
   */
  protected readonly placeholderColor = computed(() =>
    this.#resolveColor('var(--muted-foreground)'),
  );

  /**
   * Shakes the field when an error appears (a change from no error to one). A
   * field rather than a constructor: Angular's test build keeps a function for
   * a constructor that nothing calls, which an app's coverage report would show
   * as uncovered.
   */
  protected readonly shakeOnError = effect(() => {
    const err = this.error();
    if (err && !this.#previousError) {
      this.#shakeAnim?.cancel();
      this.#shakeAnim = shake(this.#host);
    }
    this.#previousError = err;
  });

  protected readonly containerClass = computed(() =>
    // 8px between the label, the field and the text under it.
    cn('flex-col gap-2 flex', this.userClass()),
  );

  protected readonly labelClass = computed(() =>
    cn('text-base font-medium text-foreground'),
  );

  protected readonly inputWrapperClass = computed(() =>
    // z-0: stacking context for the input's z-index (see the template comment).
    // 48px tall: Android's 48dp touch target, which covers iOS's 44pt. Every
    // field is this shape (ui-select, ui-multi-select, ui-date-picker), and
    // a default ui-button is as tall, so a form's controls line up.
    cn('z-0 h-12 rounded-lg bg-muted px-4', this.disabled() && 'opacity-50'),
  );

  /**
   * Focus ring, drawn as an OUTSET box-shadow on a dedicated overlay layer (see
   * the template comment for why it can't be a Tailwind ring-* class and why it
   * needs its own layer). Focus is two stacked outset shadows: a solid 1px ring
   * hugging the edge (reads as a crisp border) and a softer 3px ring around it,
   * var(--ring) and the translucent var(--ring-subtle), both following the
   * wrapper's corners. An error is one 1.5px ring in var(--destructive): the
   * message under the field says what's wrong, so the field only has to be
   * findable, and a 3px solid red frame shouted over the form around it. The
   * value is always set (never null) so the shadow
   * stays painted while the layer fades OUT — visibility is driven by
   * ringVisible()/opacity, not by adding/removing the shadow. Colors resolve at
   * runtime and track dark mode.
   */
  protected readonly ringShadow = computed(() =>
    this.error()
      ? '0 0 0 1.5px var(--destructive)'
      : '0 0 0 1px var(--ring), 0 0 0 3px var(--ring-subtle)',
  );

  /**
   * Whether the focus ring is shown. The overlay's opacity transitions between 0
   * and 1 on this, fading the ring in/out (opacity is animatable on Lynx;
   * box-shadow is not). Shown while focused, or while an error is present so an
   * invalid field always carries the destructive ring.
   */
  protected readonly ringVisible = computed(
    () => this.#isFocused() || this.error() !== '',
  );

  protected readonly helperClass = computed(() =>
    cn('text-sm text-muted-foreground'),
  );

  protected readonly errorClass = computed(() =>
    cn('text-sm text-destructive'),
  );

  /**
   * Gives the field the focus, which opens the keyboard. Signal Forms calls
   * it for `focusBoundControl()` (FormUiControl's `focus`): the host is a
   * view, which has no focus to take.
   */
  focus(): void {
    this.fieldRef().nativeElement.focus();
  }

  protected onFocus(): void {
    this.#isFocused.set(true);
    this.focused.emit();
  }

  protected onBlur(): void {
    this.#isFocused.set(false);
    this.blurred.emit();
    this.touch.emit();
  }

  /**
   * Lynx input events carry the updated value in `event.detail.value`,
   * not in `event.target.value` as on the web — hence the custom type.
   */
  protected onInput(event: { detail: { value: string } }): void {
    if (this.disabled()) return;
    this.value.set(event.detail.value);
    this.changed.emit(event.detail.value);
  }
}
