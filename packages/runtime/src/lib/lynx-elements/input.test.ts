// @vitest-environment jsdom
import '@angular/compiler';
import {
  Component,
  ElementRef,
  type SimpleChange,
  type SimpleChanges,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { By } from '@angular/platform-browser';
import { LynxInput, LynxTextarea } from './input';

const change = (currentValue: unknown): SimpleChange =>
  ({
    currentValue,
    previousValue: undefined,
    firstChange: true,
    isFirstChange: () => true,
  }) as SimpleChange;

/**
 * A binding's change after its first, from `previousValue`.
 */
const laterChange = (
  previousValue: unknown,
  currentValue: unknown,
): SimpleChange =>
  ({
    currentValue,
    previousValue,
    firstChange: false,
    isFirstChange: () => false,
  }) as SimpleChange;

/** The largest `int`, which both platforms' fields take as no limit. */
const NO_LENGTH_LIMIT = 2_147_483_647;

// initTestEnvironment must run exactly once per file — nesting it inside
// describe.each's beforeAll would call it once per case and throw ("base
// providers already set"), so it lives in an outer beforeAll instead.
beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

describe.each([
  { name: 'LynxInput', Cls: LynxInput },
  { name: 'LynxTextarea', Cls: LynxTextarea },
])('$name', ({ Cls }) => {
  let fakeEl: {
    setAttribute: ReturnType<typeof vi.fn>;
    removeAttribute: ReturnType<typeof vi.fn>;
    setProperty: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    TestBed.resetTestingModule();
    fakeEl = {
      setAttribute: vi.fn(),
      removeAttribute: vi.fn(),
      setProperty: vi.fn(),
    };
    TestBed.configureTestingModule({
      providers: [{ provide: ElementRef, useValue: { nativeElement: fakeEl } }],
    });
  });

  it("sets a value-only change as the field's value property, not an attribute", () => {
    const dir = TestBed.runInInjectionContext(() => new Cls());
    const changes: SimpleChanges = { value: change('hello') };

    dir.ngOnChanges(changes);

    // The element turns it into the field's text (see LynxElement's
    // setProperty): Lynx fields have no attribute for it.
    expect(fakeEl.setProperty).toHaveBeenCalledWith('value', 'hello');
    expect(fakeEl.setAttribute).not.toHaveBeenCalled();
    expect(fakeEl.removeAttribute).not.toHaveBeenCalled();
  });

  it('passes a null value on for the element to turn into no text', () => {
    const dir = TestBed.runInInjectionContext(() => new Cls());
    const changes: SimpleChanges = { value: change(null) };

    dir.ngOnChanges(changes);

    expect(fakeEl.setProperty).toHaveBeenCalledWith('value', null);
    expect(fakeEl.removeAttribute).not.toHaveBeenCalled();
  });

  it('forwards other keys to the base class while still setting the value', () => {
    const dir = TestBed.runInInjectionContext(() => new Cls());
    const changes: SimpleChanges = {
      value: change('hi'),
      placeholder: change('type here'),
    };

    dir.ngOnChanges(changes);

    expect(fakeEl.setProperty).toHaveBeenCalledWith('value', 'hi');
    expect(fakeEl.setAttribute).toHaveBeenCalledWith(
      'placeholder',
      'type here',
    );
    // "value" itself must never reach setAttribute — it's stripped before super call.
    expect(fakeEl.setAttribute).not.toHaveBeenCalledWith(
      'value',
      expect.anything(),
    );
  });

  it('uses the base setAttribute/removeAttribute path when "value" is absent', () => {
    const dir = TestBed.runInInjectionContext(() => new Cls());
    const changes: SimpleChanges = {
      disabled: change(true),
      readonly: change(null),
    };

    dir.ngOnChanges(changes);

    expect(fakeEl.setProperty).not.toHaveBeenCalled();
    expect(fakeEl.setAttribute).toHaveBeenCalledWith('disabled', true);
    expect(fakeEl.removeAttribute).toHaveBeenCalledWith('readonly');
  });

  it('takes disabled and readonly away when they turn false, as Signal Forms sets them', () => {
    const dir = TestBed.runInInjectionContext(() => new Cls());
    const changes: SimpleChanges = {
      disabled: change(false),
      readonly: change(false),
    };

    dir.ngOnChanges(changes);

    // The web preview's field reads disabled="false" as disabled.
    expect(fakeEl.removeAttribute).toHaveBeenCalledWith('disabled');
    expect(fakeEl.removeAttribute).toHaveBeenCalledWith('readonly');
    expect(fakeEl.setAttribute).not.toHaveBeenCalled();
  });

  it('sets a maxlength the field is bound to', () => {
    const dir = TestBed.runInInjectionContext(() => new Cls());

    dir.ngOnChanges({ maxlength: change(64) });

    expect(fakeEl.setAttribute).toHaveBeenCalledWith('maxlength', 64);
  });

  it.each([undefined, null, -1])(
    'leaves the platform its own limit when the field is first bound to a maxlength of %s',
    (maxlength) => {
      const dir = TestBed.runInInjectionContext(() => new Cls());

      dir.ngOnChanges({
        maxlength: change(maxlength),
        placeholder: change('Password'),
      });

      // Taking it away resets the native prop, which iOS reads as a limit of
      // 0: the field then refuses every character, and shows no text.
      expect(fakeEl.removeAttribute).not.toHaveBeenCalled();
      expect(fakeEl.setAttribute).not.toHaveBeenCalledWith(
        'maxlength',
        expect.anything(),
      );
      expect(fakeEl.setAttribute).toHaveBeenCalledWith(
        'placeholder',
        'Password',
      );
    },
  );

  it.each([undefined, null, -1, '-1'])(
    'lifts the limit when a maxlength turns %s',
    (maxlength) => {
      const dir = TestBed.runInInjectionContext(() => new Cls());

      dir.ngOnChanges({ maxlength: laterChange(8, maxlength) });

      // Android keeps the limit it had on a reset, and refuses everything
      // under a negative one.
      expect(fakeEl.setAttribute).toHaveBeenCalledWith(
        'maxlength',
        NO_LENGTH_LIMIT,
      );
      expect(fakeEl.removeAttribute).not.toHaveBeenCalled();
    },
  );
});

// Issue #1383: the fields' true/false inputs failed a strict template when
// written as a static attribute, `<input readonly>` or
// `ios-auto-correct="false"`, as Angular's own boolean inputs take them.
describe.each([
  { tag: 'input', end: '', Cls: LynxInput, own: [] },
  // `<textarea>` isn't a void element, so it has a closing tag.
  {
    tag: 'textarea',
    end: '</textarea>',
    Cls: LynxTextarea,
    own: ['bounces', 'enable-scroll-bar'],
  },
] as const)('<$tag> true/false attributes', ({ tag, end, Cls, own }) => {
  const SWITCHES = [
    'readonly',
    'disabled',
    'show-soft-input-on-focus',
    'ios-auto-correct',
    'ios-spell-check',
    'android-fullscreen-mode',
    ...own,
  ];

  /**
   * The field's directive and element, from `attributes` on the field, with
   * `on` as the host's `on` for a binding to read.
   */
  const render = (
    attributes: string,
    on?: boolean,
  ): { field: Record<string, unknown>; element: HTMLElement } => {
    @Component({
      imports: [Cls],
      template: `<${tag} ${attributes}>${end}`,
    })
    class Host {
      on = on;
    }
    TestBed.resetTestingModule();
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const debug = fixture.debugElement.query(By.directive(Cls));
    return {
      // One token of the two kinds, as `get()` takes a token of one type.
      field: debug.injector.get<object>(Cls) as Record<string, unknown>,
      element: debug.nativeElement as HTMLElement,
    };
  };

  it.each(SWITCHES)('reads a bare %s as true', (name) => {
    const { field, element } = render(name);

    expect(field[name]).toBe(true);
    expect(element.getAttribute(name)).toBe('true');
  });

  it.each(SWITCHES)('reads %s="true" as true', (name) => {
    expect(render(`${name}="true"`).field[name]).toBe(true);
  });

  it.each(['readonly', 'disabled'])(
    'takes %s="false" away, as a field that is neither',
    (name) => {
      const { field, element } = render(`${name}="false"`);

      expect(field[name]).toBe(false);
      // The web preview's field reads any value of the attribute as on.
      expect(element.hasAttribute(name)).toBe(false);
    },
  );

  it.each(
    SWITCHES.filter((name) => name !== 'readonly' && name !== 'disabled'),
  )('sets %s="false" as false', (name) => {
    const { field, element } = render(`${name}="false"`);

    expect(field[name]).toBe(false);
    expect(element.getAttribute(name)).toBe('false');
  });

  // Bound, each takes the boolean or undefined as it did before the
  // transform: true and false as they are, undefined for no attribute.
  it.each(SWITCHES)('keeps %s bound to a boolean, or undefined', (name) => {
    expect(render(`[${name}]="on"`, true).field[name]).toBe(true);
    expect(render(`[${name}]="on"`, false).field[name]).toBe(false);
    const { field, element } = render(`[${name}]="on"`);
    expect(field[name]).toBeUndefined();
    expect(element.hasAttribute(name)).toBe(false);
  });
});

describe('LynxInput autocomplete', () => {
  let fakeEl: {
    setAttribute: ReturnType<typeof vi.fn>;
    removeAttribute: ReturnType<typeof vi.fn>;
    setProperty: ReturnType<typeof vi.fn>;
  };
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    TestBed.resetTestingModule();
    fakeEl = {
      setAttribute: vi.fn(),
      removeAttribute: vi.fn(),
      setProperty: vi.fn(),
    };
    TestBed.configureTestingModule({
      providers: [{ provide: ElementRef, useValue: { nativeElement: fakeEl } }],
    });
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
    vi.unstubAllGlobals();
  });

  const field = () => TestBed.runInInjectionContext(() => new LynxInput());

  it.each([
    'on',
    'off',
    'username',
    'email',
    'current-password',
    'new-password',
    'one-time-code',
  ])('hands %s to the field as its attribute, without a warning', (token) => {
    field().ngOnChanges({ autocomplete: change(token) });

    // The shells' InputUI read it on Android and iOS, and the web preview's
    // <x-input> passes it to its <input>.
    expect(fakeEl.setAttribute).toHaveBeenCalledWith('autocomplete', token);
    expect(warn).not.toHaveBeenCalled();
  });

  it('reads a token as the web does, whatever its case and spaces', () => {
    field().ngOnChanges({ autocomplete: change(' Current-Password ') });

    expect(warn).not.toHaveBeenCalled();
  });

  // On the web the attribute is a list of tokens: sections, address scopes
  // and a trailing webauthn around the field name, which comes last.
  it.each([
    'username webauthn',
    'section-login current-password',
    'work email',
    ' Shipping\tEMAIL ',
  ])(
    'reads the field name in the token list %j, without a warning',
    (token) => {
      field().ngOnChanges({ autocomplete: change(token) });

      expect(fakeEl.setAttribute).toHaveBeenCalledWith('autocomplete', token);
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('splits a token list on the ASCII whitespace HTML splits on', () => {
    field().ngOnChanges({
      autocomplete: change('section-a\fwork\r\nemail\twebauthn'),
    });

    expect(warn).not.toHaveBeenCalled();
  });

  // HTML's token lists split on ASCII whitespace only: a no-break space, a
  // byte order mark or a vertical tab is part of a token.
  it.each([
    'username\u00A0webauthn',
    'username\uFEFFwebauthn',
    'username\vwebauthn',
  ])(
    'warns about %j, one token rather than a field name and webauthn',
    (token) => {
      field().ngOnChanges({ autocomplete: change(token) });

      expect(warn).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['given-name webauthn', 'webauthn', 'username street-address'])(
    'warns about the token list %j, whose field name the app builds ignore',
    (token) => {
      field().ngOnChanges({ autocomplete: change(token) });

      expect(warn).toHaveBeenCalledTimes(1);
    },
  );

  it('takes the attribute away, without a warning, when it turns undefined', () => {
    field().ngOnChanges({ autocomplete: laterChange('username', undefined) });

    expect(fakeEl.removeAttribute).toHaveBeenCalledWith('autocomplete');
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns in development about a token the app builds ignore, and still sets it', () => {
    field().ngOnChanges({ autocomplete: change('street-address') });

    // The web preview's browser may still read it.
    expect(fakeEl.setAttribute).toHaveBeenCalledWith(
      'autocomplete',
      'street-address',
    );
    expect(warn).toHaveBeenCalledTimes(1);
    const [message] = warn.mock.calls[0] as [string];
    expect(message).toContain('"street-address"');
    expect(message).toContain('current-password');
    expect(message).toContain('one-time-code');
  });

  it('says nothing about an unknown token in a production build', () => {
    vi.stubGlobal('ngDevMode', false);

    field().ngOnChanges({ autocomplete: change('street-address') });

    expect(fakeEl.setAttribute).toHaveBeenCalledWith(
      'autocomplete',
      'street-address',
    );
    expect(warn).not.toHaveBeenCalled();
  });
});

describe.each([
  { name: 'LynxInput', Field: LynxInput, tag: 'input' },
  { name: 'LynxTextarea', Field: LynxTextarea, tag: 'textarea' },
])('$name autocapitalize', ({ Field, tag }) => {
  let fakeEl: {
    setAttribute: ReturnType<typeof vi.fn>;
    removeAttribute: ReturnType<typeof vi.fn>;
    setProperty: ReturnType<typeof vi.fn>;
  };
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    TestBed.resetTestingModule();
    fakeEl = {
      setAttribute: vi.fn(),
      removeAttribute: vi.fn(),
      setProperty: vi.fn(),
    };
    TestBed.configureTestingModule({
      providers: [{ provide: ElementRef, useValue: { nativeElement: fakeEl } }],
    });
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
    vi.unstubAllGlobals();
  });

  const field = () => TestBed.runInInjectionContext(() => new Field());

  it.each(['none', 'off', 'sentences', 'on', 'words', 'characters'])(
    'hands %s to the field as its attribute, without a warning',
    (value) => {
      field().ngOnChanges({ autocapitalize: change(value) });

      // The shells' InputUI and TextAreaUI read it on Android and iOS.
      expect(fakeEl.setAttribute).toHaveBeenCalledWith('autocapitalize', value);
      expect(warn).not.toHaveBeenCalled();
    },
  );

  // The web matches an enumerated attribute's keywords ASCII
  // case-insensitively, and so do the shells.
  it('reads a value as the web does, whatever its case', () => {
    field().ngOnChanges({ autocapitalize: change('None') });

    expect(warn).not.toHaveBeenCalled();
  });

  // An empty value is the attribute's default state, as a missing one is:
  // the platform's own capitalization, with nothing to warn about.
  it('leaves an empty value to the platform, without a warning', () => {
    field().ngOnChanges({ autocapitalize: change('') });

    expect(fakeEl.setAttribute).toHaveBeenCalledWith('autocapitalize', '');
    expect(warn).not.toHaveBeenCalled();
  });

  it('takes the attribute away, without a warning, when it turns undefined', () => {
    field().ngOnChanges({ autocapitalize: laterChange('none', undefined) });

    expect(fakeEl.removeAttribute).toHaveBeenCalledWith('autocapitalize');
    expect(warn).not.toHaveBeenCalled();
  });

  // Keywords aren't trimmed on the web: ' none' is no keyword.
  it.each(['shout', ' none', 'word'])(
    'warns in development about %j, which the app builds ignore, and still sets it',
    (value) => {
      field().ngOnChanges({ autocapitalize: change(value) });

      expect(fakeEl.setAttribute).toHaveBeenCalledWith('autocapitalize', value);
      expect(warn).toHaveBeenCalledTimes(1);
      const [message] = warn.mock.calls[0] as [string];
      // It names the element the value is on.
      expect(message).toContain(`<${tag} autocapitalize="${value}">`);
      expect(message).toContain('characters');
    },
  );

  it('says nothing about an unknown value in a production build', () => {
    vi.stubGlobal('ngDevMode', false);

    field().ngOnChanges({ autocapitalize: change('shout') });

    expect(fakeEl.setAttribute).toHaveBeenCalledWith('autocapitalize', 'shout');
    expect(warn).not.toHaveBeenCalled();
  });
});
