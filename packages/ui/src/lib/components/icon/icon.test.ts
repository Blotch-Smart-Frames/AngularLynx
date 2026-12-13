import { Component, ErrorHandler, signal } from '@angular/core';
import { render, waitForUpdate } from '@blotch/angular-lynx-testing-library';
import { describe, expect, it, vi } from 'vitest';
import { UiIcon } from './icon';
import {
  ICON_DARK_COLORS,
  ICON_LIGHT_COLORS,
  type IconSize,
  UI_ICON_COLOR,
  UI_ICON_SIZE,
  provideIconTheme,
} from './icon-theme';
import { provideAllIcons } from './all-icons';
import * as iconSet from './icon-set';
import { checkIcon, chevronRightIcon, searchIcon, xIcon } from './icon-set';
import {
  type IconName,
  type UiIconDefinition,
  iconSvg,
  paintIcon,
  provideIcons,
} from './icons';

@Component({
  imports: [UiIcon],
  providers: [provideIcons({ checkIcon, xIcon })],
  template: `
    <ui-icon
      [name]="name()"
      [size]="size()"
      [color]="color()"
      [class]="className()"
    />
  `,
})
class IconHost {
  readonly name = signal<IconName>('check');
  readonly size = signal<IconSize | undefined>(undefined);
  readonly color = signal<string | undefined>(undefined);
  readonly className = signal('');
}

const renderIcon = async (providers: Parameters<typeof render>[1] = {}) => {
  const result = await render(IconHost, providers);
  return {
    ...result,
    host: result.componentRef.instance as IconHost,
    svg: () => result.container.querySelector('svg')!,
  };
};

describe('UiIcon', () => {
  it('draws the named icon at the default size', async () => {
    const { svg } = await renderIcon();
    expect(svg().getAttribute('style')).toContain('24px');
    expect(svg().getAttribute('content')).toContain('<svg');
  });

  it('draws another icon when the name changes', async () => {
    const { host, svg } = await renderIcon();
    const check = svg().getAttribute('content');
    host.name.set('x');
    await waitForUpdate();
    expect(svg().getAttribute('content')).not.toBe(check);
  });

  it('applies the size input to the width/height style', async () => {
    const { host, svg } = await renderIcon();
    host.size.set('xs');
    await waitForUpdate();
    expect(svg().getAttribute('style')).toContain('16px');
  });

  it("takes its container's size when it sets none", async () => {
    // A button provides the icon size that suits its own, so the app doesn't
    // have to know it.
    const inherited = signal<IconSize | undefined>('sm');
    const { host, svg } = await renderIcon({
      providers: [{ provide: UI_ICON_SIZE, useValue: inherited }],
    });
    expect(svg().getAttribute('style')).toContain('20px');

    // The icon's own size still wins.
    host.size.set('lg');
    await waitForUpdate();
    expect(svg().getAttribute('style')).toContain('32px');

    // A container that sets no size leaves the default.
    host.size.set(undefined);
    inherited.set(undefined);
    await waitForUpdate();
    expect(svg().getAttribute('style')).toContain('24px');
  });

  it('substitutes currentColor with the color input value', async () => {
    // Lynx's SVG parser reads neither `currentColor` nor CSS variables.
    const { host, svg } = await renderIcon();
    host.color.set('rgb(255, 0, 0)');
    await waitForUpdate();
    expect(svg().getAttribute('content')).toContain('rgb(255, 0, 0)');
    expect(svg().getAttribute('content')).not.toContain('currentColor');
  });

  it("draws in the light theme's foreground when no color is set", async () => {
    const { svg } = await renderIcon();
    const content = svg().getAttribute('content');
    expect(content).toContain(ICON_LIGHT_COLORS['foreground']);
    expect(content).not.toContain('currentColor');
  });

  it('resolves a theme token against the active color scheme', async () => {
    const { host, svg } = await renderIcon({
      providers: [provideIconTheme({ colorScheme: 'dark' })],
    });
    host.color.set('var(--primary)');
    await waitForUpdate();
    expect(svg().getAttribute('content')).toContain(
      ICON_DARK_COLORS['primary'],
    );
  });

  it("takes its container's color when it sets none", async () => {
    const { svg } = await renderIcon({
      providers: [
        { provide: UI_ICON_COLOR, useValue: signal('var(--destructive)') },
      ],
    });
    expect(svg().getAttribute('content')).toContain(
      ICON_LIGHT_COLORS['destructive'],
    );
  });

  // An icon's host bindings run each time the view it's in is checked, which
  // a screen of icons in rows and buttons is, many times a second while
  // something on it moves. Built in a method, the markup was painted again
  // every time.
  it('paints its markup again only when what it draws changes', async () => {
    const { host, svg } = await renderIcon();
    // paintIcon writes the color over each `currentColor` with split/join.
    const strings: { split(separator: string): string[] } = String.prototype;
    const split = vi.spyOn(strings, 'split');
    const paints = () =>
      split.mock.calls.filter(([separator]) => separator === 'currentColor')
        .length;

    for (const className of ['mr-1', 'mr-2', 'mr-3']) {
      host.className.set(className);
      await waitForUpdate();
    }
    expect(svg().getAttribute('class')).toContain('mr-3');
    expect(paints()).toBe(0);

    host.color.set('rgb(255, 0, 0)');
    await waitForUpdate();
    expect(svg().getAttribute('content')).toContain('rgb(255, 0, 0)');
    expect(paints()).toBe(1);
    split.mockRestore();
  });

  it('applies the class input to the svg', async () => {
    const { host, svg } = await renderIcon();
    host.className.set('mr-2');
    await waitForUpdate();
    // Next to the `_ngtag-` class the renderer gives a component's host, so
    // type selectors naming the component match it.
    expect(svg().getAttribute('class')?.split(' ')).toContain('mr-2');
  });
});

@Component({
  imports: [UiIcon],
  providers: [provideIcons({ searchIcon })],
  template: `<ui-icon name="search" class="mb-3" />`,
})
class StaticClassHost {}

describe('UiIcon on its own', () => {
  // A class on a component lands on its host too (issue #181): the host is
  // the <svg>, so the margin applies once.
  it('is one svg, with the class written on it', async () => {
    const { container } = await render(StaticClassHost);
    const svgs = [...container.querySelectorAll('svg')];
    expect(svgs).toHaveLength(1);
    expect([...container.querySelectorAll('.mb-3')]).toEqual(svgs);
  });
});

/** A one-color mark, written as an app would: no namespace. */
const ONE_COLOR_MARK =
  '<svg viewBox="0 0 16 16"><path fill="currentColor" d="M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0Z"/></svg>';

/** A multi-color mark, which already has the namespace. */
const TWO_COLOR_MARK =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 1"><path fill="#4285f4" d="M0 0h1v1H0z"/><path fill="#34a853" d="M1 0h1v1H1z"/></svg>';

@Component({
  imports: [UiIcon],
  template: `<ui-icon [svg]="svg()" [color]="color()" size="lg" />`,
})
class SvgHost {
  readonly svg = signal(ONE_COLOR_MARK);
  readonly color = signal<string | undefined>(undefined);
}

const renderSvg = async (providers: Parameters<typeof render>[1] = {}) => {
  const result = await render(SvgHost, providers);
  return {
    ...result,
    host: result.componentRef.instance as SvgHost,
    content: () =>
      result.container.querySelector('svg')!.getAttribute('content')!,
  };
};

describe("UiIcon with an app's own svg", () => {
  it('draws the markup at the size given, with currentColor in the theme foreground', async () => {
    const { container, content } = await renderSvg();
    expect(container.querySelector('svg')!.getAttribute('style')).toContain(
      '32px',
    );
    expect(content()).toContain('d="M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0Z"');
    expect(content()).toContain(`fill="${ICON_LIGHT_COLORS['foreground']}"`);
    expect(content()).not.toContain('currentColor');
  });

  it('follows the color scheme and the color input, as the set does', async () => {
    const { host, content } = await renderSvg({
      providers: [provideIconTheme({ colorScheme: 'dark' })],
    });
    expect(content()).toContain(ICON_DARK_COLORS['foreground']);

    host.color.set('var(--primary)');
    await waitForUpdate();
    expect(content()).toContain(ICON_DARK_COLORS['primary']);
  });

  it('keeps the colors a multi-color mark writes out', async () => {
    const { host, content } = await renderSvg();
    host.svg.set(TWO_COLOR_MARK);
    host.color.set('rgb(255, 0, 0)');
    await waitForUpdate();
    expect(content()).toBe(TWO_COLOR_MARK);
  });

  // The web preview draws the markup as an image, which a browser leaves
  // blank without the namespace.
  it('adds the SVG namespace when the markup has none, and only then', async () => {
    const { host, content } = await renderSvg();
    expect(content()).toMatch(
      /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 16 16">/,
    );

    host.svg.set(TWO_COLOR_MARK);
    await waitForUpdate();
    expect(content().match(/xmlns=/g)).toHaveLength(1);
  });
});

@Component({
  imports: [UiIcon],
  providers: [provideIcons({ checkIcon })],
  template: `<ui-icon [name]="name()" [svg]="svg()" />`,
})
class NameAndSvgHost {
  readonly name = signal<IconName | undefined>(undefined);
  readonly svg = signal<string | undefined>(undefined);
}

/**
 * Renders the host, keeping the errors Angular reports: an error in change
 * detection goes to the app's ErrorHandler rather than out of render().
 */
const renderNameAndSvg = async () => {
  const handleError = vi.fn();
  const result = await render(NameAndSvgHost, {
    providers: [{ provide: ErrorHandler, useValue: { handleError } }],
  });
  return {
    host: result.componentRef.instance as NameAndSvgHost,
    handleError,
  };
};

const NAME_OR_SVG = new Error('<ui-icon> needs a name or an svg, not both.');

describe('UiIcon without exactly one of name and svg', () => {
  it('reports an error with neither', async () => {
    const { handleError } = await renderNameAndSvg();
    expect(handleError).toHaveBeenCalledWith(NAME_OR_SVG);
  });

  it('reports an error with both', async () => {
    const { host, handleError } = await renderNameAndSvg();
    host.name.set('check');
    await waitForUpdate();
    handleError.mockClear();

    host.svg.set(ONE_COLOR_MARK);
    await waitForUpdate();
    expect(handleError).toHaveBeenCalledWith(NAME_OR_SVG);
  });
});

@Component({
  imports: [UiIcon],
  template: `<ui-icon [name]="name()" />`,
})
class NamedIcon {
  readonly name = signal<IconName>('check');
}

const renderNamed = async (providers: Parameters<typeof render>[1] = {}) => {
  const handleError = vi.fn();
  const result = await render(NamedIcon, {
    ...providers,
    providers: [
      { provide: ErrorHandler, useValue: { handleError } },
      ...(providers.providers ?? []),
    ],
  });
  return {
    host: result.componentRef.instance as NamedIcon,
    content: () =>
      result.container.querySelector('svg')?.getAttribute('content'),
    handleError,
  };
};

const notRegistered = (name: string, exported: string) =>
  new Error(
    `No icon named "${name}" is registered. Register it with provideIcons({ ${exported} }) in the app's config or a component's providers.`,
  );

describe('provideIcons', () => {
  it('draws an icon by name once it is registered', async () => {
    const { content, handleError } = await renderNamed({
      providers: [provideIcons({ checkIcon })],
    });
    expect(handleError).not.toHaveBeenCalled();
    expect(content()).toContain('d="M20 6 9 17l-5-5"');
  });

  // An icon nobody registered isn't in the app's scripts, so it can't draw:
  // the error names the export to register, rather than leaving a blank box.
  it('reports an icon nobody registered, naming its export', async () => {
    const { host, handleError } = await renderNamed({
      providers: [provideIcons({ checkIcon })],
    });
    host.name.set('chevron-right');
    await waitForUpdate();
    expect(handleError).toHaveBeenCalledWith(
      notRegistered('chevron-right', 'chevronRightIcon'),
    );
  });

  it('reports an icon by name in an app that registers none', async () => {
    const { handleError } = await renderNamed();
    expect(handleError).toHaveBeenCalledWith(
      notRegistered('check', 'checkIcon'),
    );
  });

  it('names the export of an icon whose name has a digit', async () => {
    const { host, handleError } = await renderNamed();
    host.name.set('undo-2');
    await waitForUpdate();
    expect(handleError).toHaveBeenCalledWith(
      notRegistered('undo-2', 'undo2Icon'),
    );
  });

  it('adds the icons of each call in one place', async () => {
    const { host, content, handleError } = await renderNamed({
      providers: [provideIcons({ checkIcon }), provideIcons({ xIcon })],
    });
    expect(content()).toContain('d="M20 6 9 17l-5-5"');
    host.name.set('x');
    await waitForUpdate();
    expect(handleError).not.toHaveBeenCalled();
    expect(content()).toContain('d="M18 6 6 18"');
  });

  it('lets the last call win for a name two calls register', async () => {
    const mine: UiIconDefinition = { name: 'check', body: '<path d="M1 1"/>' };
    const { content } = await renderNamed({
      providers: [provideIcons({ checkIcon }), provideIcons({ mine })],
    });
    expect(content()).toContain('d="M1 1"');
  });

  // A component's registrations add to the app's: what it shows finds both.
  it("adds a component's icons to those registered above it", async () => {
    const name = signal<IconName>('chevron-right');
    @Component({
      selector: 'app-named-icon-in-section',
      imports: [UiIcon],
      template: `<ui-icon [name]="name()" />`,
    })
    class InSection {
      readonly name = name;
    }
    @Component({
      imports: [InSection],
      providers: [provideIcons({ chevronRightIcon })],
      template: `<app-named-icon-in-section />`,
    })
    class SectionHost {}

    const handleError = vi.fn();
    const { container } = await render(SectionHost, {
      providers: [
        { provide: ErrorHandler, useValue: { handleError } },
        provideIcons({ checkIcon, xIcon }),
      ],
    });
    const content = () =>
      container.querySelector('svg')!.getAttribute('content');
    expect(content()).toContain('d="m9 18 6-6-6-6"');

    name.set('check');
    await waitForUpdate();
    expect(content()).toContain('d="M20 6 9 17l-5-5"');

    name.set('search');
    await waitForUpdate();
    expect(handleError).toHaveBeenCalledWith(
      notRegistered('search', 'searchIcon'),
    );
  });
});

describe('provideAllIcons', () => {
  it('registers every icon in the set', async () => {
    const { host, content, handleError } = await renderNamed({
      providers: [provideAllIcons()],
    });
    for (const icon of Object.values(iconSet)) {
      host.name.set(icon.name);
      await waitForUpdate();
      // In the theme's foreground, as every icon without a color.
      expect(content()).toContain(
        paintIcon(icon.body, ICON_LIGHT_COLORS['foreground']),
      );
    }
    expect(handleError).not.toHaveBeenCalled();
  });
});

/**
 * The shortest stroke standing on its own that the device was seen to paint,
 * in the set's 24-unit view box. One unit was left out on iOS, though a
 * browser painted it.
 */
const SHORTEST_PAINTED_STROKE = 1.5;

/**
 * The length of a path that is one run of straight segments, however it's
 * written: absolute or relative, with explicit commands or the pairs that
 * follow a moveto. Undefined for a path with curves, arcs, a close or a second
 * moveto, which the device paints by its other parts.
 */
const straightLength = (d: string): number | undefined => {
  if (/[^MmLlHhVv\d\s,.-]/.test(d)) return undefined;
  const commands = [...d.matchAll(/([MmLlHhVv])([^MmLlHhVv]*)/g)];
  const moves = commands.filter(([, command]) => /[Mm]/.test(command ?? ''));
  if (moves.length !== 1 || commands[0] !== moves[0]) return undefined;
  let x = 0;
  let y = 0;
  let length = 0;
  for (const [, command = '', args = ''] of commands) {
    const numbers = (args.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
    const relative = command === command.toLowerCase();
    const kind = command.toUpperCase();
    const step = kind === 'H' || kind === 'V' ? 1 : 2;
    for (let i = 0; i < numbers.length; i += step) {
      const a = numbers[i] ?? 0;
      const b = numbers[i + 1] ?? 0;
      const toX = kind === 'V' ? x : relative ? x + a : a;
      const toY =
        kind === 'H'
          ? y
          : kind === 'V'
            ? relative
              ? y + a
              : a
            : relative
              ? y + b
              : b;
      // A moveto's first pair only moves; the pairs after it are linetos.
      if (kind !== 'M' || i > 0) length += Math.hypot(toX - x, toY - y);
      x = toX;
      y = toY;
    }
  }
  return length;
};

describe('the icon set', () => {
  const icons = Object.entries(iconSet);

  it('holds each icon in an export named for it', () => {
    expect(icons.length).toBeGreaterThan(0);
    for (const [exported, icon] of icons) {
      expect(exported).toBe(
        `${icon.name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase())}Icon`,
      );
    }
  });

  // The native SVG engine skips a <line> (see icon-set.ts).
  it('draws no icon with a <line>', () => {
    for (const [, icon] of icons) expect(icon.body).not.toContain('<line');
  });

  // Nor does it paint a stroke too short on its own (see icon-set.ts): a dot
  // drawn as a zero-length path, which Lucide relies on a round cap for, or a
  // cog's tooth. A dot is a filled <circle>, and a stroke that stands alone is
  // at least as long as the shortest the device was seen to paint.
  it('draws no stroke too short for the device to paint', () => {
    for (const [, icon] of icons) {
      for (const [, path] of icon.body.matchAll(/<path d="([^"]+)"/g)) {
        const length = straightLength(path);
        if (length === undefined) continue;
        expect(length, `${icon.name}: ${path}`).toBeGreaterThanOrEqual(
          SHORTEST_PAINTED_STROKE,
        );
      }
    }
  });

  it("puts an icon's body in the set's root <svg>", () => {
    expect(iconSvg(checkIcon)).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    );
  });
});
