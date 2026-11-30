import { Directive, forwardRef } from '@angular/core';
import { NG_VALIDATORS, NG_VALUE_ACCESSOR } from '@angular/forms';
import { LynxFieldValueAccessor } from './lynx-field-value-accessor';

/**
 * ControlValueAccessor for <input> elements. Bridges Angular's form model
 * (reactive forms, template-driven NgModel, Signal Forms [formField]) to Lynx's
 * native events (bindinput, bindblur) instead of the standard DOM input/change
 * events. A `type="number"` field gives numbers, and a form's `maxLength`
 * reaches the field (see LynxFieldValueAccessor).
 *
 * Activated only when a form directive is present (formControl, formControlName,
 * ngModel, or formField) — bare <input> elements continue to use LynxInput alone.
 */
@Directive({
  selector:
    'input[formControlName],input[formControl],input[ngModel],input[formField]',
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      /* v8 ignore next -- Angular metadata: the forwardRef arrow is only invoked by Angular's directive DI resolution, which happens inside a full template render — the accessor's runtime behavior is covered by direct unit tests below. */
      useExisting: forwardRef(() => LynxInputValueAccessor),
      multi: true,
    },
    {
      // The parse error of a number field whose text isn't a number.
      provide: NG_VALIDATORS,
      /* v8 ignore next -- Angular metadata, as above. */
      useExisting: forwardRef(() => LynxInputValueAccessor),
      multi: true,
    },
  ],
  host: {
    // Host listeners go through renderer.listen(), Lynx's event path.
    '(bindinput)': 'onInput($event)',
    '(bindblur)': 'onBlur()',
  },
})
export class LynxInputValueAccessor extends LynxFieldValueAccessor {}
