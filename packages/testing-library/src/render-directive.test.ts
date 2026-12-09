/**
 * renderDirective(): a directive on a Lynx element, rendered by the Lynx
 * renderer, as Angular 22.2's `TestBed.createDirective()` renders one on the
 * DOM.
 *
 * These specs compile just in time under plain Vitest, where Angular doesn't
 * register input() or model() as inputs, so the directives here declare theirs
 * in `inputs` metadata (see render-inputs.test.ts). `ng test` covers signal
 * inputs.
 */

import {
  Component,
  Directive,
  ErrorHandler,
  InjectionToken,
  type Injector,
  type OnDestroy,
  type OnInit,
  forwardRef,
  inject,
  signal,
  ɵɵdefineDirective,
  ɵɵHostDirectivesFeature,
} from '@angular/core';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type RenderDirectiveResult,
  fireEvent,
  render,
  renderDirective,
  waitForUpdate,
} from './index.js';

/** Each ngOnDestroy Highlight ran, by its color. */
const destroyed: string[] = [];

@Directive({
  selector: '[appHighlight]',
  inputs: ['color', 'label: highlightLabel'],
  host: {
    '[style.background-color]': 'color',
    '[class.lit]': 'lit()',
    '[attr.accessibility-label]': 'label',
    '(bindtap)': 'toggle()',
  },
})
class Highlight implements OnInit, OnDestroy {
  color = 'yellow';
  label = 'Highlighted';
  readonly lit = signal(false);
  colorOnInit = '';

  ngOnInit(): void {
    this.colorOnInit = this.color;
  }

  ngOnDestroy(): void {
    destroyed.push(this.color);
  }

  toggle(): void {
    this.lit.update((lit) => !lit);
  }
}

/**
 * A directive whose selector names the element it goes on.
 */
@Directive({
  selector: 'text[appBold]',
  host: { class: 'bold' },
})
class Bold {}

@Directive({
  selector: 'view[appSome], text[appSome]',
})
class OnSeveralTags {}

@Directive({
  selector: 'view[appWide], view.wide',
})
class OnOneTagTwice {}

/**
 * The element the directive is on: the only child of the `<page>`.
 */
const host = (result: { container: Element }): Element =>
  result.container.firstElementChild!;

/**
 * Directives that expose another's inputs through hostDirectives: Composed
 * exposes Color's `color` as `tone` and none of Tint's.
 */
@Directive({
  selector: '[appColor]',
  inputs: ['color'],
  host: { '[style.color]': 'color' },
})
class Color {
  color = 'black';
}

@Directive({ selector: '[appTint]', inputs: ['tint'] })
class Tint {
  tint = 'none';
}

@Directive({
  selector: '[appComposed]',
  hostDirectives: [{ directive: Color, inputs: ['color: tone'] }, Tint],
})
class Composed {}

/**
 * Lists its host directives as the Angular compiler emits them when one is
 * written with forwardRef(): a function that returns the configs, with each
 * config's inputs in pairs. It's written out because only ahead-of-time
 * compilation emits it; JIT resolves forwardRef() at once.
 */
class Lazy {
  static ɵfac = (): Lazy => new Lazy();
  static ɵdir = ɵɵdefineDirective({
    type: Lazy,
    selectors: [['', 'appLazy', '']],
    features: [
      ɵɵHostDirectivesFeature(() => [
        { directive: Color, inputs: ['color', 'color'] },
        Tint,
        { directive: Bold },
      ]),
    ],
  });
}

/**
 * A class without @Directive, which Broken lists to reach Angular's error.
 */
class Undecorated {}

@Directive({
  selector: '[appBroken]',
  hostDirectives: [forwardRef(() => Undecorated)],
})
class Broken {}

describe('renderDirective()', () => {
  it('renders the directive on the element options.tagName names, with its inputs and host bindings', async () => {
    const result = await renderDirective(Highlight, {
      tagName: 'view',
      inputs: { color: 'red' },
    });

    expect(result.container.tagName).toBe('PAGE');
    expect(host(result).tagName).toBe('VIEW');
    expect(result.container.children).toHaveLength(1);
    expect(host(result).getAttribute('style')).toContain(
      'background-color: red',
    );
    expect(result.directiveInstance).toBeInstanceOf(Highlight);
    expect(result.directiveInstance.colorOnInit).toBe('red');
  });

  it('takes the tag name from the selector when options.tagName is left out', async () => {
    const { container, asFragment } = await renderDirective(Bold);

    expect(container.querySelector('text')).not.toBeNull();
    expect(asFragment()).toMatchInlineSnapshot(`
      <DocumentFragment>
        <page
          class="platform-ios"
          ng-version="0.0.0-PLACEHOLDER"
        >
          <text
            class="bold"
          />
        </page>
      </DocumentFragment>
    `);
  });

  it("puts the directive on options.tagName's element rather than its selector's", async () => {
    const result = await renderDirective(Bold, { tagName: 'view' });

    expect(host(result).tagName).toBe('VIEW');
    expect(host(result).getAttribute('class')).toBe('bold');
  });

  it('takes a tag name the selector repeats', async () => {
    const result = await renderDirective(OnOneTagTwice);

    expect(host(result).tagName).toBe('VIEW');
  });

  it('refuses a selector with no tag name, as Angular does', async () => {
    await expect(renderDirective(Highlight)).rejects.toThrowError(
      'Cannot determine tag name for Highlight, because one was not set in the options object and the selector for Highlight does not include a tag name. Specify which tag name should be used via the `tagName` key in the options parameter.',
    );
  });

  it('refuses a selector with several tag names, as Angular does', async () => {
    await expect(renderDirective(OnSeveralTags)).rejects.toThrowError(
      'Directive OnSeveralTags specifies multiple tag names in its selector (view, text). Specify which tag name should be used via the `tagName` key in the options parameter.',
    );
  });

  it('takes a tag name from options for a selector with several', async () => {
    const result = await renderDirective(OnSeveralTags, { tagName: 'text' });

    expect(host(result).tagName).toBe('TEXT');
  });

  it('runs a host listener when fireEvent fires its event', async () => {
    const result = await renderDirective(Highlight, { tagName: 'view' });

    fireEvent.tap(host(result));
    await waitForUpdate();

    expect(host(result).getAttribute('class')).toBe('lit');
  });

  it('binds the queries to the page', async () => {
    const { getByAccessibilityLabel } = await renderDirective(Highlight, {
      tagName: 'view',
      inputs: { highlightLabel: 'Warning' },
    });

    expect(getByAccessibilityLabel('Warning').tagName).toBe('VIEW');
  });

  it('gives the directive options.providers', async () => {
    const TONE = new InjectionToken<string>('tone');

    @Directive({ selector: '[appTone]' })
    class Tone {
      readonly tone = inject(TONE);
    }

    const { directiveInstance, injector } = await renderDirective(Tone, {
      tagName: 'view',
      providers: [{ provide: TONE, useValue: 'warm' }],
    });

    expect(directiveInstance.tone).toBe('warm');
    expect(injector.get(TONE)).toBe('warm');
    expect(injector.get(Tone)).toBe(directiveInstance);
  });

  it('reports an error in the first change detection to the ErrorHandler, as bootstrap does', async () => {
    const reported: unknown[] = [];

    @Directive({
      selector: '[appFlaky]',
      host: { '[attr.flaky]': 'value()' },
    })
    class Flaky {
      value(): string {
        throw new Error('Not ready');
      }
    }

    const result = await renderDirective(Flaky, {
      tagName: 'view',
      providers: [
        {
          provide: ErrorHandler,
          useValue: { handleError: (error: unknown) => reported.push(error) },
        },
      ],
    });

    // As for a component render() bootstraps: the view isn't marked for
    // another check, so the error isn't reported again.
    expect(reported).toEqual([new Error('Not ready')]);
    expect(host(result).tagName).toBe('VIEW');
  });

  it('destroys the directive with the app, as cleanup() runs after each test', async () => {
    destroyed.length = 0;
    const { unmount } = await renderDirective(Highlight, {
      tagName: 'view',
      inputs: { color: 'blue' },
    });

    unmount();

    expect(destroyed).toEqual(['blue']);
  });

  it('replaces the app a render() left', async () => {
    @Component({ selector: 'test-left', template: `<text>Left</text>` })
    class Left {}
    await render(Left);

    const result = await renderDirective(Bold);

    expect(result.container.querySelector('text')!.textContent).toBe('');
    expect(document.body.querySelectorAll('page')).toHaveLength(1);
  });

  it('is replaced by a later render()', async () => {
    destroyed.length = 0;
    await renderDirective(Highlight, {
      tagName: 'view',
      inputs: { color: 'green' },
    });

    @Component({ selector: 'test-after', template: `<text>After</text>` })
    class After {}
    const { container } = await render(After);

    expect(destroyed).toEqual(['green']);
    expect(container.querySelector('text')!.textContent).toBe('After');
  });

  it('types directiveInstance and the inputs with the directive', async () => {
    const result = await renderDirective(Highlight, {
      tagName: 'view',
      inputs: { color: 'red' },
    });

    expectTypeOf(result.directiveInstance).toEqualTypeOf<Highlight>();
    expectTypeOf(result.injector).toEqualTypeOf<Injector>();
    expectTypeOf(result).toExtend<RenderDirectiveResult>();
    // Awaited, so the render ends before the test's cleanup runs.
    // @ts-expect-error: color is a string.
    await renderDirective(Highlight, { tagName: 'view', inputs: { color: 3 } });
  });
});

describe('renderDirective() inputs', () => {
  it('sets an aliased input by its alias', async () => {
    const result = await renderDirective(Highlight, {
      tagName: 'view',
      inputs: { highlightLabel: 'Note' },
    });

    expect(result.directiveInstance.label).toBe('Note');
  });

  it("refuses a name that isn't an input, listing the inputs", async () => {
    await expect(
      renderDirective(Highlight, { tagName: 'view', inputs: { size: 2 } }),
    ).rejects.toThrowError(
      `renderDirective() can't set "size": Highlight has no input by that name. Its inputs are "color", "highlightLabel".`,
    );
  });

  it('sets an input a host directive exposes, by the name it exposes it as', async () => {
    const { container, injector } = await renderDirective(Composed, {
      tagName: 'view',
      inputs: { tone: 'red' },
    });

    expect(injector.get(Color).color).toBe('red');
    expect(container.firstElementChild!.getAttribute('style')).toContain(
      'color: red',
    );
  });

  it('sets an input a host directive listed with forwardRef() exposes', async () => {
    const { injector } = await renderDirective(Lazy, {
      tagName: 'view',
      inputs: { color: 'green' },
    });

    expect(injector.get(Color).color).toBe('green');
  });

  it("refuses a host directive's input it doesn't expose, listing the ones it does", async () => {
    await expect(
      renderDirective(Composed, { tagName: 'view', inputs: { tint: 'x' } }),
    ).rejects.toThrowError(
      `renderDirective() can't set "tint": Composed has no input by that name. Its inputs are "tone".`,
    );
  });

  it("leaves a host directive that isn't one to Angular's error", async () => {
    await expect(
      renderDirective(Broken, { tagName: 'view' }),
    ).rejects.toThrowError(/Undecorated/);
  });

  it("refuses an aliased input's property name, naming the alias", async () => {
    await expect(
      renderDirective(Highlight, { tagName: 'view', inputs: { label: 'x' } }),
    ).rejects.toThrowError(
      `renderDirective() can't set "label": it's the property of Highlight's "highlightLabel" input. Use "highlightLabel", the name a template binds.`,
    );
  });
});

describe('renderDirective() rerender({ inputs })', () => {
  it('changes an input in place, keeping the directive', async () => {
    const result = await renderDirective(Highlight, {
      tagName: 'view',
      inputs: { color: 'red' },
    });
    const { directiveInstance } = result;

    const rerendered = await result.rerender({ inputs: { color: 'blue' } });

    expect(rerendered).toBe(result);
    expect(directiveInstance.color).toBe('blue');
    expect(host(result).getAttribute('style')).toContain(
      'background-color: blue',
    );
  });

  it("refuses an input renderDirective() didn't set", async () => {
    const { rerender } = await renderDirective(Highlight, {
      tagName: 'view',
      inputs: { color: 'red' },
    });

    await expect(
      rerender({ inputs: { highlightLabel: 'Note' } }),
    ).rejects.toThrowError(
      `rerender({ inputs }) can only change inputs renderDirective() set, and renderDirective() didn't set "highlightLabel".`,
    );
  });

  it('refuses once the directive is unmounted', async () => {
    const { rerender, unmount } = await renderDirective(Highlight, {
      tagName: 'view',
      inputs: { color: 'red' },
    });
    unmount();

    await expect(rerender({ inputs: { color: 'blue' } })).rejects.toThrowError(
      'rerender({ inputs }) has no directive to change: it was unmounted, or a later render() replaced it.',
    );
  });
});

describe('renderDirective() of something it cannot render', () => {
  it("refuses a class that isn't a directive", async () => {
    class NotADirective {}

    await expect(renderDirective(NotADirective)).rejects.toThrowError(
      "renderDirective() can't render NotADirective: it isn't an Angular directive. Give it the @Directive decorator.",
    );
  });

  it('refuses a component, pointing at render()', async () => {
    @Component({ selector: 'test-card', template: `<view></view>` })
    class Card {}

    await expect(renderDirective(Card)).rejects.toThrowError(
      "renderDirective() can't render Card: it's a component. Render it with render().",
    );
  });

  it("refuses a directive that isn't standalone", async () => {
    @Directive({ selector: 'view[appOld]', standalone: false })
    class Old {}

    await expect(renderDirective(Old)).rejects.toThrowError(
      "renderDirective() can't render Old: it isn't standalone, and Angular applies only standalone directives to an element it creates. Remove standalone: false.",
    );
  });

  it('render() points a directive at renderDirective()', async () => {
    await expect(render(Bold)).rejects.toThrowError(
      "render() can't render Bold: it's a directive. Render it with renderDirective().",
    );
  });
});
