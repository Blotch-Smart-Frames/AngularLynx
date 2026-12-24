// @vitest-environment jsdom
import '@angular/compiler';
import {
  CUSTOM_ELEMENTS_SCHEMA,
  Component,
  ElementRef,
  type SimpleChange,
  type SimpleChanges,
  ɵgetDirectiveDef as getDirectiveDef,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { By } from '@angular/platform-browser';
import { LynxElementBase, templateAttributeValue } from './base';
import { LYNX_ELEMENTS } from './index';
import { LynxInput, LynxTextarea } from './input';
import { LynxList, LynxListItem } from './list';
import { LynxText } from './text';

describe('LynxElementBase', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  let fakeEl: {
    setAttribute: ReturnType<typeof vi.fn>;
    removeAttribute: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    TestBed.resetTestingModule();
    fakeEl = { setAttribute: vi.fn(), removeAttribute: vi.fn() };
    TestBed.configureTestingModule({
      providers: [{ provide: ElementRef, useValue: { nativeElement: fakeEl } }],
    });
  });

  const change = (currentValue: unknown): SimpleChange =>
    ({
      currentValue,
      previousValue: undefined,
      firstChange: true,
      isFirstChange: () => true,
    }) as SimpleChange;

  it('forwards a non-null currentValue to setAttribute', () => {
    const dir = TestBed.runInInjectionContext(() => new LynxElementBase());
    const changes: SimpleChanges = { id: change('foo') };

    dir.ngOnChanges(changes);

    expect(fakeEl.setAttribute).toHaveBeenCalledWith('id', 'foo');
    expect(fakeEl.removeAttribute).not.toHaveBeenCalled();
  });

  it('calls removeAttribute when currentValue is null', () => {
    const dir = TestBed.runInInjectionContext(() => new LynxElementBase());
    const changes: SimpleChanges = { name: change(null) };

    dir.ngOnChanges(changes);

    expect(fakeEl.removeAttribute).toHaveBeenCalledWith('name');
    expect(fakeEl.setAttribute).not.toHaveBeenCalled();
  });

  it('calls removeAttribute when currentValue is undefined', () => {
    const dir = TestBed.runInInjectionContext(() => new LynxElementBase());
    const changes: SimpleChanges = { name: change(undefined) };

    dir.ngOnChanges(changes);

    expect(fakeEl.removeAttribute).toHaveBeenCalledWith('name');
    expect(fakeEl.setAttribute).not.toHaveBeenCalled();
  });

  it('processes multiple keys in a single call, each on its own branch', () => {
    const dir = TestBed.runInInjectionContext(() => new LynxElementBase());
    const changes: SimpleChanges = {
      id: change('abc'),
      name: change(null),
      'accessibility-label': change('hello'),
    };

    dir.ngOnChanges(changes);

    expect(fakeEl.setAttribute).toHaveBeenCalledWith('id', 'abc');
    expect(fakeEl.setAttribute).toHaveBeenCalledWith(
      'accessibility-label',
      'hello',
    );
    expect(fakeEl.removeAttribute).toHaveBeenCalledWith('name');
    expect(fakeEl.setAttribute).toHaveBeenCalledTimes(2);
    expect(fakeEl.removeAttribute).toHaveBeenCalledTimes(1);
  });
});

describe('LynxElementBase static attributes', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
  });

  /**
   * Renders `template` and returns the `<text>` directive on its first element.
   */
  const textDirective = (template: string): LynxText => {
    @Component({
      imports: [LynxText],
      schemas: [CUSTOM_ELEMENTS_SCHEMA],
      template,
    })
    class Host {
      readonly unset = undefined;
    }
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    return fixture.debugElement
      .query(By.directive(LynxText))
      .injector.get(LynxText);
  };

  it('holds the inputs a template sets, and no others', () => {
    const text = textDirective(
      '<text [flatten]="false" accessibility-label="Hello">a</text>',
    );

    // Angular's own keys (`__ngContext__`) aside.
    const own = Object.keys(text).filter((key) => !key.startsWith('__ng'));
    expect(own.sort()).toEqual(['accessibility-label', 'flatten']);
  });

  it('reads true/false attributes written as strings as booleans', () => {
    const text = textDirective(
      '<text flatten="false" ignore-focus event-through="true">a</text>',
    );

    expect(text.flatten).toBe(false);
    expect(text['ignore-focus']).toBe(true);
    expect(text['event-through']).toBe(true);
  });

  // Issue #456: none of these were inputs, so a binding to one failed ng
  // test's template check, and a static one reached Lynx as a string.
  it('takes the accessibility attributes Lynx reads on one platform or both', () => {
    const text = textDirective(`
      <text
        accessibility-status="Unread"
        accessibility-heading
        accessibility-role-description="switch"
        accessibility-enable-tap="true"
        accessibility-auto-scroll-if-focused="false"
        android-accessibility-keep-focused
      >a</text>
    `);

    expect(text['accessibility-status']).toBe('Unread');
    expect(text['accessibility-heading']).toBe(true);
    expect(text['accessibility-role-description']).toBe('switch');
    expect(text['accessibility-enable-tap']).toBe(true);
    expect(text['accessibility-auto-scroll-if-focused']).toBe(false);
    expect(text['android-accessibility-keep-focused']).toBe(true);
  });

  it('keeps bound booleans, and undefined so the attribute can be removed', () => {
    const text = textDirective(
      '<text [flatten]="false" [user-interaction-enabled]="unset">a</text>',
    );

    expect(text.flatten).toBe(false);
    expect(text['user-interaction-enabled']).toBeUndefined();
  });

  it('reads pan-intercept attributes written as strings as numbers', () => {
    const text = textDirective(
      '<text pan-intercept-direction="1" pan-intercept-scope="5">a</text>',
    );

    expect(text['pan-intercept-direction']).toBe(1);
    expect(text['pan-intercept-scope']).toBe(5);
  });

  it('keeps bound pan-intercept numbers, and undefined', () => {
    const text = textDirective(
      '<text [pan-intercept-direction]="0" [pan-intercept-scope]="unset">a</text>',
    );

    expect(text['pan-intercept-direction']).toBe(0);
    expect(text['pan-intercept-scope']).toBeUndefined();
  });
});

describe('templateAttributeValue', () => {
  const samples = [
    'false',
    'true',
    '',
    '0',
    '1',
    '5',
    'x',
    true,
    false,
    0,
    5,
    null,
    undefined,
  ];

  // Under the Lynx renderer the renderer reads these values, in place of the
  // directive (see declaration-only.ts), so it must read them the same way.
  it('reads each input as LynxElementBase declares it, with its transform or as it is', () => {
    const inputs = Object.entries(getDirectiveDef(LynxElementBase)!.inputs);
    expect(inputs.length).toBeGreaterThan(30);
    let transformed = 0;
    for (const [name, [, , transform]] of inputs as [
      string,
      [string, number, ((value: unknown) => unknown) | null],
    ][]) {
      if (transform) transformed++;
      for (const value of samples) {
        expect(templateAttributeValue('view', name, value)).toBe(
          transform ? transform(value) : value,
        );
      }
    }
    expect(transformed).toBe(18);
  });

  it("reads the input's android-incognito as LynxInput declares it", () => {
    const inputs = getDirectiveDef(LynxInput)!.inputs as Record<
      string,
      [string, number, ((value: unknown) => unknown) | null]
    >;
    const transform = inputs['android-incognito']![2]!;
    for (const value of samples) {
      expect(templateAttributeValue('input', 'android-incognito', value)).toBe(
        transform(value),
      );
    }
    expect(templateAttributeValue('input', 'android-incognito', '')).toBe(true);
    expect(templateAttributeValue('input', 'android-incognito', 'false')).toBe(
      false,
    );
    expect(templateAttributeValue('input', 'android-incognito', false)).toBe(
      false,
    );
    expect(
      templateAttributeValue('input', 'android-incognito', undefined),
    ).toBe(undefined);
  });

  // Issue #1383. The renderer reads the fields' keyboard settings as their
  // directives do. Not `readonly` and `disabled`, which the field's
  // directive reads itself (see input.ts's FIELD_SWITCH_INPUTS).
  const SHARED_NAMES = new Set(['readonly', 'disabled']);
  it.each([
    { name: 'LynxInput', Cls: LynxInput, tag: 'input' },
    { name: 'LynxTextarea', Cls: LynxTextarea, tag: 'textarea' },
  ])("reads $name's true/false inputs as it declares them", ({ Cls, tag }) => {
    const inputs = getDirectiveDef(Cls)!.inputs as Record<
      string,
      [string, number, ((value: unknown) => unknown) | null]
    >;
    // Its own, not those it has from LynxElementBase, checked above.
    const inherited = getDirectiveDef(LynxElementBase)!.inputs;
    const transformed = Object.keys(inputs).filter(
      (name) => inputs[name]![2] && !(name in inherited),
    );
    expect(transformed.sort()).toEqual(
      [
        'android-fullscreen-mode',
        ...(Cls === LynxInput
          ? ['android-incognito']
          : ['bounces', 'enable-scroll-bar']),
        'disabled',
        'ios-auto-correct',
        'ios-spell-check',
        'readonly',
        'show-soft-input-on-focus',
      ].sort(),
    );
    for (const name of transformed) {
      const transform = inputs[name]![2]!;
      for (const value of samples) {
        expect(templateAttributeValue(tag, name, value)).toBe(
          SHARED_NAMES.has(name) ? value : transform(value),
        );
      }
      expect(transform('')).toBe(true);
      expect(transform('false')).toBe(false);
      expect(transform(undefined)).toBeUndefined();
    }
  });

  /**
   * Each element directive's tag, and its own inputs with their transforms.
   */
  const elementInputs = (): {
    tag: string;
    inputs: [string, ((value: unknown) => unknown) | null][];
  }[] => {
    const inherited = getDirectiveDef(LynxElementBase)!.inputs;
    return LYNX_ELEMENTS.flatMap((directive) => {
      const definition = getDirectiveDef(directive)!;
      const [selector] = definition.selectors;
      // The directives that select by attribute (the value accessors,
      // `*lynxListFor`) take no element's attributes.
      if (definition.selectors.length !== 1 || selector!.length !== 1) {
        return [];
      }
      const inputs = definition.inputs as Record<
        string,
        [string, number, ((value: unknown) => unknown) | null]
      >;
      return [
        {
          tag: selector![0] as string,
          inputs: Object.entries(inputs)
            .filter(([name]) => !(name in inherited) && !SHARED_NAMES.has(name))
            .map(([name, [, , transform]]) => [name, transform]),
        },
      ];
    });
  };

  // Issue #1385. Under the Lynx renderer no declaration-only directive runs,
  // so the renderer reads each element's static attributes with this alone:
  // a bare `<scroll-view bounces>` is true, `<video muted="false">` false.
  // Every element directive's own inputs, so a transform added to one
  // without the map fails here.
  it("reads every element directive's own inputs as it declares them", () => {
    let transformed = 0;
    for (const { tag, inputs } of elementInputs()) {
      for (const [name, transform] of inputs) {
        if (transform) transformed++;
        for (const value of samples) {
          expect(
            templateAttributeValue(tag, name, value),
            `<${tag}>'s ${name} given ${String(value)}`,
          ).toBe(transform ? transform(value) : value);
        }
      }
    }
    // The ones #1385 gave a transform, on the elements the issue names
    // among others, besides the fields' and the list's earlier ones.
    expect(transformed).toBeGreaterThan(70);
  });

  // As only the directives that declare one match: `<view loop="preview">`
  // or an app's `<app-player loop="preview">` keeps its string, which a
  // `[loop="preview"]` selector matches, as Angular leaves it.
  it("keeps an element's own attribute as written on an element that doesn't declare it", () => {
    const elements = elementInputs();
    const tags = [...elements.map(({ tag }) => tag), 'app-player'];
    let kept = 0;
    for (const { inputs } of elements) {
      for (const [name, transform] of inputs) {
        if (!transform) continue;
        for (const tag of tags) {
          const declared = elements.some(
            (element) =>
              element.tag === tag &&
              element.inputs.some(([other]) => other === name),
          );
          if (declared) continue;
          kept++;
          for (const value of samples) {
            expect(
              templateAttributeValue(tag, name, value),
              `<${tag}>'s ${name} given ${String(value)}`,
            ).toBe(value);
          }
        }
      }
    }
    expect(kept).toBeGreaterThan(0);
    expect(templateAttributeValue('view', 'loop', 'preview')).toBe('preview');
    expect(templateAttributeValue('video', 'loop', '')).toBe(true);
  });

  it.each([
    ['scroll-view', 'bounces'],
    ['list', 'enable-scroll'],
    ['list-item', 'full-span'],
    ['video', 'muted'],
    ['overlay', 'visible'],
    ['text', 'text-selection'],
  ])("reads <%s>'s %s written bare as true and as false", (tag, name) => {
    expect(templateAttributeValue(tag, name, '')).toBe(true);
    expect(templateAttributeValue(tag, name, 'true')).toBe(true);
    expect(templateAttributeValue(tag, name, 'false')).toBe(false);
    expect(templateAttributeValue(tag, name, false)).toBe(false);
    expect(templateAttributeValue(tag, name, undefined)).toBeUndefined();
  });

  it("reads the list's numbers as LynxList declares them", () => {
    const inputs = getDirectiveDef(LynxList)!.inputs as Record<
      string,
      [string, number, ((value: unknown) => unknown) | null]
    >;
    for (const name of [
      'lower-threshold-item-count',
      'upper-threshold-item-count',
      'preload-buffer-count',
      'span-count',
      'initial-scroll-index',
      'sticky-offset',
      'layout-id',
      'experimental-search-ref-anchor-strategy',
    ]) {
      const transform = inputs[name]![2]!;
      for (const value of samples) {
        expect(templateAttributeValue('list', name, value)).toBe(
          transform(value),
        );
      }
      expect(templateAttributeValue('list', name, '5')).toBe(5);
      expect(templateAttributeValue('list', name, 3)).toBe(3);
      expect(templateAttributeValue('list', name, 'x')).toBeUndefined();
      expect(templateAttributeValue('list', name, '')).toBeUndefined();
    }
  });

  // A static attribute (`scroll-event-throttle="50"`) is a string, which a
  // number input without a transform would reject in a strict template.
  // scroll-event-throttle.test.ts renders both elements.
  it('reads scroll-event-throttle as a number, a numeric string included', () => {
    expect(
      templateAttributeValue('scroll-view', 'scroll-event-throttle', '50'),
    ).toBe(50);
    expect(
      templateAttributeValue('scroll-view', 'scroll-event-throttle', 16),
    ).toBe(16);
    expect(
      templateAttributeValue('scroll-view', 'scroll-event-throttle', 'x'),
    ).toBeUndefined();
    expect(
      templateAttributeValue('scroll-view', 'scroll-event-throttle', undefined),
    ).toBeUndefined();
  });

  it("reads a list item's key as LynxListItem declares it, a number as a string", () => {
    const inputs = getDirectiveDef(LynxListItem)!.inputs as Record<
      string,
      [string, number, ((value: unknown) => unknown) | null]
    >;
    const transform = inputs['item-key']![2]!;
    for (const value of samples) {
      expect(templateAttributeValue('list-item', 'item-key', value)).toBe(
        transform(value),
      );
    }
    expect(templateAttributeValue('list-item', 'item-key', 42)).toBe('42');
    expect(templateAttributeValue('list-item', 'item-key', 'a')).toBe('a');
  });

  it('passes an attribute no element directive declares as it is', () => {
    expect(templateAttributeValue('view', 'class', 'a b')).toBe('a b');
    expect(templateAttributeValue('view', 'data-index', '0')).toBe('0');
  });
});
