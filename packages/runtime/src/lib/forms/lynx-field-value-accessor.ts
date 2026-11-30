import { Directive, ElementRef, Renderer2, inject } from '@angular/core';
import type {
  ControlValueAccessor,
  ValidationErrors,
  Validator,
} from '@angular/forms';
import type { BaseLynxElement } from '../lynx-element/types';
import type { InputDetail } from '../types/element-events';
import type { LynxEvent } from '../types/lynx-event';

/**
 * What a field gives its form: its text, or for a number field a number, or
 * `null` while it's empty.
 */
export type LynxFieldValue = string | number | null;

/**
 * The text of a field whose text isn't a number, as its form reads it in the
 * `parse` error: `{ parse: { text: 'abc' } }`.
 */
export type LynxFieldParseError = { readonly text: string };

/**
 * The `type`s whose keyboard types numbers: their fields give a number (see
 * LynxFieldValueAccessor).
 */
const NUMBER_TYPES: ReadonlySet<string> = new Set(['number', 'digit']);

/**
 * A decimal number as a web number field takes one typed: an optional minus,
 * then digits with an optional decimal point, and an optional exponent. HTML's
 * valid floating-point number wants a digit after a point, but Chromium's
 * field takes typed `'1.'` as 1 and `'1.e2'` as 100, with no bad input, and
 * `'.5'` as 0.5. Taking them matters more here: the accessor sees every
 * keystroke, and a person typing `1.5` passes through `1.`, which would
 * otherwise flash a parse error. No sign of `+`, hex (`'0x10'`), `'Infinity'`
 * or digit separators, which `Number()` takes or reads otherwise.
 */
const DECIMAL = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

/**
 * The text as a number, or `undefined` when it isn't one: decimal and
 * finite, as a web number field's text has to be for its `valueAsNumber`.
 * Not `parseFloat()`, which reads `'12abc'` as 12.
 */
const parseNumber = (text: string): number | undefined => {
  if (!DECIMAL.test(text)) return undefined;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : undefined;
};

/**
 * The ControlValueAccessor of a Lynx `<input>` and `<textarea>`, which
 * LynxInputValueAccessor and LynxTextareaValueAccessor are with their own
 * selectors. It bridges Angular's form model (reactive forms, template-driven
 * NgModel, Signal Forms' [formField]) to Lynx's events (bindinput, bindblur)
 * instead of the DOM's input and change events.
 *
 * **Numbers.** A `type="number"` or `type="digit"` field gives its form a
 * number, and `null` while it's empty, as Signal Forms' own number fields do
 * on the web: unless the value the form gave it is a string, in which case
 * it keeps giving strings. So a field bound to a `number | null` gives
 * numbers, and one bound to a string, as every form bound to a number field
 * had to be before, keeps its strings. Reactive forms' NumberValueAccessor
 * gives numbers on the web whatever the control started with; here a control
 * that starts as a string stays one. Text that isn't a number (`'1,5'`,
 * `'-'`) leaves the form's value as it was and puts a `parse` error on the
 * field, as a web number field's bad input does in Signal Forms: through
 * NG_VALIDATORS, which Signal Forms reads as parse errors and reactive and
 * template forms as one more validator.
 *
 * **Constraints.** A form's `maxLength` reaches the field's `maxlength`, so
 * the keyboard stops at it, as a web field's does: Signal Forms sets it on
 * the accessor (its CVA path hands the field's state to every directive input
 * of that name, and a Lynx element isn't a native form element it would set
 * the DOM property on), and a template can bind `[maxLength]` as on the web.
 * `readonly` reaches LynxInput's own input the same way, and `disabled` comes
 * through setDisabledState. Lynx's fields have no `min`, `max`, `minLength`,
 * `pattern` or `required` attribute, on any platform, so those only validate.
 */
@Directive({
  // The host listeners are each subclass's, whose selector types `$event`
  // as the field's (see types/element-events.ts).
  inputs: ['type', 'maxLength'],
})
export class LynxFieldValueAccessor implements ControlValueAccessor, Validator {
  readonly #renderer = inject(Renderer2);
  readonly #el = inject(ElementRef);
  #onChange: (value: LynxFieldValue) => void = () => {};
  #onTouched: () => void = () => {};
  #onValidatorChange: () => void = () => {};
  #type: string | undefined;
  /**
   * What the form gave the field last, whose type numbers follow.
   */
  #written: unknown;
  /**
   * The text, when it isn't a number in a number field.
   */
  #unparsed: string | null = null;

  /**
   * The field's `type`, as LynxInput takes it too: a number field gives
   * numbers.
   */
  set type(type: string | undefined) {
    this.#type = type;
    // A field that no longer gives numbers takes any text: it has no parse
    // error. Between number and digit, the error stays.
    if (!this.#givesNumbers()) this.#setUnparsed(null);
  }

  /**
   * The most characters the field takes, as the DOM's `maxLength` property:
   * the field's `maxlength`. Signal Forms sets it from the form's
   * `maxLength()` rule; `undefined` takes the limit away.
   */
  set maxLength(length: number | undefined) {
    // Set on the element rather than through the renderer, whose
    // setAttribute takes a string: Lynx reads `maxlength` as a number, and
    // Android's field ignores a string, as LynxInput's own input hands it one.
    const field: BaseLynxElement = this.#el.nativeElement;
    if (length == null) field.removeAttribute('maxlength');
    else field.setAttribute('maxlength', length);
  }

  onInput(event: LynxEvent<InputDetail>): void {
    // Lynx bindinput carries the typed value in event.detail.value, not
    // event.target.value. A test can fire the event with no detail, which
    // shouldn't throw, hence the `?.`.
    const text = event.detail?.value ?? '';
    if (!this.#givesNumbers()) {
      this.#onChange(text);
      return;
    }
    const trimmed = text.trim();
    const parsed = trimmed === '' ? null : parseNumber(trimmed);
    this.#setUnparsed(parsed === undefined ? text : null);
    if (parsed !== undefined) this.#onChange(parsed);
  }

  onBlur(): void {
    this.#onTouched();
  }

  writeValue(value: unknown): void {
    this.#written = value;
    // A value from the form replaces text that wasn't a number.
    this.#setUnparsed(null);
    // The text the field shows, set as Angular's DefaultValueAccessor sets
    // a DOM field's. A Lynx field has no attribute for it (see LynxElement's
    // setProperty), and a form's first value comes as the field is created,
    // before native has made its UI. NaN shows as an empty field, as in a
    // web number field.
    const text =
      value == null || (typeof value === 'number' && Number.isNaN(value))
        ? ''
        : String(value);
    this.#renderer.setProperty(this.#el.nativeElement, 'value', text);
  }

  registerOnChange(fn: (value: LynxFieldValue) => void): void {
    this.#onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.#onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    if (isDisabled) {
      this.#renderer.setAttribute(this.#el.nativeElement, 'disabled', 'true');
    } else {
      this.#renderer.removeAttribute(this.#el.nativeElement, 'disabled');
    }
  }

  /**
   * The `parse` error of a number field whose text isn't a number, and
   * nothing otherwise.
   */
  validate(): ValidationErrors | null {
    return this.#unparsed === null
      ? null
      : { parse: { text: this.#unparsed } satisfies LynxFieldParseError };
  }

  registerOnValidatorChange(fn: () => void): void {
    this.#onValidatorChange = fn;
  }

  /**
   * Whether the field gives numbers: a number field whose form didn't give
   * it a string.
   */
  #givesNumbers(): boolean {
    return (
      this.#type !== undefined &&
      NUMBER_TYPES.has(this.#type) &&
      typeof this.#written !== 'string'
    );
  }

  /**
   * Notes text that isn't a number, and has the form validate again.
   */
  #setUnparsed(text: string | null): void {
    if (text === this.#unparsed) return;
    this.#unparsed = text;
    this.#onValidatorChange();
  }
}
