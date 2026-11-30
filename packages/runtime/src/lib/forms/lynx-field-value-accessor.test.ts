// @vitest-environment jsdom
//
// What LynxInputValueAccessor and LynxTextareaValueAccessor share beyond
// their text: number fields, their parse error and a form's maxLength. Their
// own specs cover the text, the touch and the disabled state. Rendered with
// each form API in the testing library's forms.test.ts.
import '@angular/compiler';
import { ElementRef, Renderer2 } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InputDetail } from '../types/element-events';
import type { LynxEvent } from '../types/lynx-event';
import { LynxFieldValueAccessor } from './lynx-field-value-accessor';
import { LynxInputValueAccessor } from './lynx-input-value-accessor';
import { LynxTextareaValueAccessor } from './lynx-textarea-value-accessor';

/**
 * The fields the accessor reads from Lynx's bindinput event.
 */
const inputEvent = (value: string) =>
  ({ detail: { value } }) as LynxEvent<InputDetail>;

describe('LynxFieldValueAccessor', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  let renderer: {
    setAttribute: ReturnType<typeof vi.fn>;
    removeAttribute: ReturnType<typeof vi.fn>;
    setProperty: ReturnType<typeof vi.fn>;
  };
  let nativeElement: {
    setAttribute: ReturnType<typeof vi.fn>;
    removeAttribute: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    renderer = {
      setAttribute: vi.fn(),
      removeAttribute: vi.fn(),
      setProperty: vi.fn(),
    };
    nativeElement = { setAttribute: vi.fn(), removeAttribute: vi.fn() };
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: Renderer2, useValue: renderer },
        { provide: ElementRef, useValue: { nativeElement } },
      ],
    });
  });

  /**
   * An accessor with its form's callbacks, as a form registers them.
   */
  const accessor = (type?: string) => {
    const dir = TestBed.runInInjectionContext(
      () => new LynxInputValueAccessor(),
    );
    dir.type = type;
    const onChange = vi.fn();
    const onValidatorChange = vi.fn();
    dir.registerOnChange(onChange);
    dir.registerOnValidatorChange(onValidatorChange);
    return { dir, onChange, onValidatorChange };
  };

  it('is the base of both field accessors', () => {
    expect(
      TestBed.runInInjectionContext(() => new LynxInputValueAccessor()),
    ).toBeInstanceOf(LynxFieldValueAccessor);
    expect(
      TestBed.runInInjectionContext(() => new LynxTextareaValueAccessor()),
    ).toBeInstanceOf(LynxFieldValueAccessor);
  });

  describe('a number field', () => {
    it.each(['number', 'digit'])(
      'gives a type="%s" field\'s text as a number',
      (type) => {
        const { dir, onChange } = accessor(type);

        dir.onInput(inputEvent('42'));
        dir.onInput(inputEvent(' -1.5 '));

        expect(onChange.mock.calls).toEqual([[42], [-1.5]]);
      },
    );

    it('gives null while the field is empty', () => {
      const { dir, onChange } = accessor('number');
      dir.writeValue(3);

      dir.onInput(inputEvent(''));
      dir.onInput(inputEvent('  '));

      expect(onChange.mock.calls).toEqual([[null], [null]]);
    });

    it('gives numbers to a form that gave it null', () => {
      const { dir, onChange } = accessor('number');
      dir.writeValue(null);

      dir.onInput(inputEvent('7'));

      expect(onChange).toHaveBeenCalledWith(7);
    });

    it('keeps giving strings to a form that gave it a string', () => {
      const { dir, onChange } = accessor('number');
      dir.writeValue('');

      dir.onInput(inputEvent('7'));
      dir.onInput(inputEvent('abc'));

      expect(onChange.mock.calls).toEqual([['7'], ['abc']]);
      expect(dir.validate()).toBeNull();
    });

    it('gives a text field strings, number-like or not', () => {
      const { dir, onChange } = accessor('text');

      dir.onInput(inputEvent('7'));

      expect(onChange).toHaveBeenCalledWith('7');
    });

    it("leaves the form's value and reports a parse error for text that isn't a number", () => {
      const { dir, onChange, onValidatorChange } = accessor('number');
      dir.writeValue(1);
      onValidatorChange.mockClear();

      dir.onInput(inputEvent('1,5'));

      expect(onChange).not.toHaveBeenCalled();
      expect(dir.validate()).toEqual({ parse: { text: '1,5' } });
      expect(onValidatorChange).toHaveBeenCalledTimes(1);

      // The same text again is the same error: nothing to validate again.
      dir.onInput(inputEvent('1,5'));
      expect(onValidatorChange).toHaveBeenCalledTimes(1);

      dir.onInput(inputEvent('1.5'));

      expect(onChange).toHaveBeenCalledWith(1.5);
      expect(dir.validate()).toBeNull();
      expect(onValidatorChange).toHaveBeenCalledTimes(2);
    });

    it.each([
      '0x10',
      'Infinity',
      '-Infinity',
      '1e999',
      '+5',
      '1_000',
      '1e',
      '.',
    ])(
      "takes %s for text that isn't a number, as a web number field does",
      (text) => {
        const { dir, onChange } = accessor('number');
        dir.writeValue(1);

        dir.onInput(inputEvent(text));

        expect(onChange).not.toHaveBeenCalled();
        expect(dir.validate()).toEqual({ parse: { text } });
      },
    );

    it('takes decimals, exponents and a point on one side', () => {
      const { dir, onChange } = accessor('number');

      // A point with no digits on one side too, as Chromium's number field
      // takes them typed: `1.` is on the way to `1.5`.
      for (const text of ['0', '-0.25', '1e3', '2.5E-2', '.5', '1.', '1.e2']) {
        dir.onInput(inputEvent(text));
      }

      expect(onChange.mock.calls).toEqual([
        [0],
        [-0.25],
        [1000],
        [0.025],
        [0.5],
        [1],
        [100],
      ]);
      expect(dir.validate()).toBeNull();
    });

    it('drops the parse error when the field stops giving numbers, and keeps it between number and digit', () => {
      const { dir, onValidatorChange } = accessor('number');
      dir.onInput(inputEvent('-'));

      dir.type = 'digit';
      expect(dir.validate()).toEqual({ parse: { text: '-' } });

      onValidatorChange.mockClear();
      dir.type = 'text';

      expect(dir.validate()).toBeNull();
      expect(onValidatorChange).toHaveBeenCalledTimes(1);
    });

    it("drops the parse error when the form sets the field's value", () => {
      const { dir, onValidatorChange } = accessor('number');
      dir.onInput(inputEvent('-'));
      onValidatorChange.mockClear();

      dir.writeValue(5);

      expect(dir.validate()).toBeNull();
      expect(onValidatorChange).toHaveBeenCalledTimes(1);
    });

    it('validates nothing until a form registers for it', () => {
      const dir = TestBed.runInInjectionContext(
        () => new LynxInputValueAccessor(),
      );
      dir.type = 'number';

      expect(() => dir.onInput(inputEvent('x'))).not.toThrow();
      expect(dir.validate()).toEqual({ parse: { text: 'x' } });
    });
  });

  describe('writeValue', () => {
    it.each([
      [42, '42'],
      [0, '0'],
      [Number.NaN, ''],
      [null, ''],
      [undefined, ''],
      ['text', 'text'],
    ])('shows %s as %j', (value, text) => {
      const { dir } = accessor('number');

      dir.writeValue(value);

      expect(renderer.setProperty).toHaveBeenCalledWith(
        nativeElement,
        'value',
        text,
      );
    });
  });

  describe('maxLength', () => {
    it("sets the field's maxlength as a number", () => {
      const { dir } = accessor();

      dir.maxLength = 10;

      expect(nativeElement.setAttribute).toHaveBeenCalledWith('maxlength', 10);
    });

    it('takes the limit away when it becomes undefined', () => {
      const { dir } = accessor();

      dir.maxLength = undefined;

      expect(nativeElement.removeAttribute).toHaveBeenCalledWith('maxlength');
    });
  });
});
