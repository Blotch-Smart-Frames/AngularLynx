import { describe, expect, it } from 'vitest';
import {
  longhandsOf,
  type PageVariables,
  resolveTiming,
  substituteVariables,
} from './animation-timing';

/** The places of the properties, as in ANIMATION_TIMING_PROPERTIES. */
const NAME = 0;
const DURATION = 1;
const DELAY = 2;
const COUNT = 3;
const TRANSITION_PROPERTY = 4;
const TRANSITION_DURATION = 5;

/**
 * A page with these classes.
 */
const page =
  (...classes: string[]) =>
  (name: string): boolean =>
    classes.includes(name);

describe('resolveTiming', () => {
  // As the build writes them (see its style-index.ts): `page`, then its
  // variants, as a theme that times each platform its own way does.
  const theme: PageVariables = {
    '--ds-duration-quick': [
      ['200ms', 1, 0],
      ['150ms', 1001, 0, ['platform-android']],
    ],
    '--ds-ease-enter': [
      ['ease-out', 1, 0],
      ['linear', 1001, 0, ['dark']],
    ],
  };
  const rise = [
    'rise var(--ds-duration-quick) var(--ds-ease-enter) both',
    1,
  ] as const;

  it("reads a shorthand's longhands from the page's variables", () => {
    expect(resolveTiming(NAME, rise, theme, page())).toBe('rise');
    expect(resolveTiming(DURATION, rise, theme, page())).toBe('200ms');
    expect(resolveTiming(DELAY, rise, theme, page())).toBe('0s');
    expect(resolveTiming(COUNT, rise, theme, page())).toBe('1');
  });

  it('reads a longhand, as a comma list', () => {
    expect(
      resolveTiming(
        DURATION,
        ['var(--ds-duration-quick),var(--ds-duration-quick)'],
        theme,
        page(),
      ),
    ).toBe('200ms, 200ms');
  });

  it('takes a platform’s value only while the page has its class', () => {
    expect(resolveTiming(DURATION, rise, theme, page('platform-android'))).toBe(
      '150ms',
    );
    expect(resolveTiming(DURATION, rise, theme, page('platform-ios'))).toBe(
      '200ms',
    );
  });

  it('takes page.dark’s value while the page is dark', () => {
    const transition = ['opacity var(--d)', 1] as const;
    const variables: PageVariables = {
      '--d': [
        ['300ms', 1, 0],
        ['500ms', 1001, 0, ['dark']],
        ['100ms', 1001, 0, ['!dark']],
      ],
    };
    expect(
      resolveTiming(TRANSITION_DURATION, transition, variables, page('dark')),
    ).toBe('500ms');
    expect(
      resolveTiming(TRANSITION_DURATION, transition, variables, page()),
    ).toBe('100ms');
    expect(
      resolveTiming(TRANSITION_PROPERTY, transition, variables, page()),
    ).toBe('opacity');
  });

  // Equal rank: the later rule wins, as in the cascade; `!important` or a
  // more specific selector beats a later one.
  it('takes the value of the rule that wins the cascade', () => {
    const variables: PageVariables = {
      '--d': [
        ['1s', 1, 0],
        ['2s', 1, 0],
        ['3s', 1 + 1e9, 0],
        ['4s', 1, 0],
      ],
      '--e': [
        ['5s', 1001, 0, ['dark']],
        ['6s', 1, 0],
      ],
    };
    expect(resolveTiming(DURATION, ['var(--d)'], variables, page())).toBe('3s');
    expect(resolveTiming(DURATION, ['var(--e)'], variables, page('dark'))).toBe(
      '5s',
    );
  });

  it('reads a variable that reads another, and a fallback', () => {
    const variables: PageVariables = {
      '--quick': [['200ms', 1, 0]],
      '--enter': [['var(--quick)', 1, 0]],
      '--broken': [['var(--missing)', 1, 0]],
    };
    expect(resolveTiming(DURATION, ['var(--enter)'], variables, page())).toBe(
      '200ms',
    );
    expect(
      resolveTiming(
        DURATION,
        ['var(--missing, var(--quick))'],
        variables,
        page(),
      ),
    ).toBe('200ms');
    // A variable whose own var() has nothing to read is unset, so the
    // fallback stands in for it.
    expect(
      resolveTiming(DURATION, ['var(--broken, 1s)'], variables, page()),
    ).toBe('1s');
  });

  // Tailwind 4's `animate-spin`: `animation: var(--animate-spin)`, with the
  // theme's value on `:root`.
  it("reads Tailwind's animate-spin from its theme", () => {
    const variables: PageVariables = {
      '--animate-spin': [['spin 1s linear infinite', 1000, 0]],
    };
    const spin = ['var(--animate-spin)', 1] as const;
    expect(resolveTiming(NAME, spin, variables, page())).toBe('spin');
    expect(resolveTiming(DURATION, spin, variables, page())).toBe('1s');
    expect(resolveTiming(COUNT, spin, variables, page())).toBe('infinite');
  });

  it("can't tell a timing whose variable it can't resolve", () => {
    const variables: PageVariables = {
      '--elsewhere': null,
      '--a': [['var(--b)', 1, 0]],
      '--b': [['var(--a, 1s)', 1, 0]],
      '--disagree': [
        ['1s', 1, 0],
        ['2s', 1, 1],
      ],
      '--agree': [
        ['1s', 1, 0],
        ['1s', 1, 1],
      ],
      '--inherit': [['inherit', 1, 0]],
      '--empty': [[' ', 1, 0]],
      '--two-names': [['fade slide 1s', 1, 0]],
      '--dark-only': [['1s', 1001, 0, ['dark']]],
    };
    const resolve = (value: string, shorthand?: 1) =>
      resolveTiming(
        DURATION,
        shorthand ? [value, shorthand] : [value],
        variables,
        page(),
      );
    // Not set on the page at all.
    expect(resolve('var(--missing)')).toBeNull();
    // Set on another element too, which may be the one read: even a
    // fallback doesn't stand in for it.
    expect(resolve('var(--elsewhere, 1s)')).toBeNull();
    // A cycle.
    expect(resolve('var(--a, 2s)')).toBeNull();
    // Stylesheets whose order the runtime can't tell, that disagree.
    expect(resolve('var(--disagree)')).toBeNull();
    expect(resolve('var(--agree)')).toBe('1s');
    expect(resolve('var(--inherit)')).toBeNull();
    expect(resolve('var(--empty)')).toBeNull();
    expect(resolve('fade var(--two-names)', 1)).toBeNull();
    // Set only on a variant the page isn't in.
    expect(resolve('var(--dark-only)')).toBeNull();
    // An index without the table.
    expect(resolveTiming(DURATION, ['var(--x)'], undefined, page())).toBeNull();
  });

  // The build leaves the table out when no rule sets a variable a timing
  // reads, which then has none to read: a fallback stands in.
  it('reads a fallback where the index has no table', () => {
    expect(
      resolveTiming(DURATION, ['var(--unset, 200ms)'], undefined, page()),
    ).toBe('200ms');
    const fade = ['fade var(--unset, 200ms) both', 1] as const;
    expect(resolveTiming(DURATION, fade, undefined, page())).toBe('200ms');
  });

  // CSS applies a CSS-wide keyword to the variable itself, so `inherit`
  // never stands in for var(--d).
  it("can't tell a variable whose value is a CSS-wide keyword", () => {
    const variables: PageVariables = { '--d': [['inherit', 1, 0]] };
    expect(
      resolveTiming(DURATION, ['var(--d), 1s'], variables, page()),
    ).toBeNull();
    expect(
      resolveTiming(DURATION, ['var(--d) 1s', 1], variables, page()),
    ).toBeNull();
  });

  // CSS counts what a fallback reads in a cycle, even where the variable
  // it falls back from is set.
  it("can't tell a variable in a cycle through a fallback it doesn't use", () => {
    const variables: PageVariables = {
      '--a': [['200ms', 1, 0]],
      '--b': [['var(--a, var(--b))', 1, 0]],
      '--c': [['var(--a, var(--d))', 1, 0]],
      '--d': [['var(--c)', 1, 0]],
      '--loop': [['var(--loop)', 1, 0]],
      '--e': [['var(--a, var(--loop))', 1, 0]],
    };
    const resolve = (value: string) =>
      resolveTiming(DURATION, [value], variables, page());
    expect(resolve('var(--b)')).toBeNull();
    expect(
      resolveTiming(DURATION, ['fade var(--b) both', 1], variables, page()),
    ).toBeNull();
    expect(resolve('var(--c)')).toBeNull();
    expect(resolve('var(--d)')).toBeNull();
    // A variable that reads one in a cycle isn't in it.
    expect(resolve('var(--e)')).toBe('200ms');
  });

  // CSS substitutes tokens: `var(--n)ms` is a number and a name.
  it("doesn't run a variable's value into what follows it", () => {
    const variables: PageVariables = {
      '--n': [['200', 1, 0]],
      '--t': [['200ms', 1, 0]],
    };
    const resolve = (value: string, shorthand?: 1) =>
      resolveTiming(
        DURATION,
        shorthand ? [value, shorthand] : [value],
        variables,
        page(),
      );
    expect(resolve('fade var(--n)ms both', 1)).toBeNull();
    expect(resolve('var(--n)ms')).toBeNull();
    expect(resolve('var(--n)var(--n)')).toBeNull();
    expect(resolve('fade var(--t) both', 1)).toBe('200ms');
    expect(resolve('var(--t),var(--t)')).toBe('200ms, 200ms');
  });

  // The values are kept for each set of the page's classes the table names,
  // so a page that turns dark reads its dark values.
  it('reads the values again when the page’s classes change', () => {
    const variables: PageVariables = {
      '--d': [
        ['300ms', 1, 0],
        ['500ms', 1001, 0, ['dark']],
      ],
    };
    const classes: string[] = [];
    const has = (name: string) => classes.includes(name);
    expect(resolveTiming(DURATION, ['var(--d)'], variables, has)).toBe('300ms');
    classes.push('dark');
    expect(resolveTiming(DURATION, ['var(--d)'], variables, has)).toBe('500ms');
    classes.length = 0;
    expect(resolveTiming(DURATION, ['var(--d)'], variables, has)).toBe('300ms');
  });
});

describe('longhandsOf', () => {
  // The build plugin's animation-timing.test.ts has the same code's cases;
  // these cover the runtime's copy.
  it.each<[string, boolean, string[] | null]>([
    [
      'fade 300ms cubic-bezier(0, 0, 1, 1) 100ms 2 both, spin 1s linear infinite',
      false,
      ['fade, spin', '300ms, 1s', '100ms, 0s', '2, infinite'],
    ],
    ['3s none backwards', false, ['backwards', '3s', '0s', '1']],
    ['250ms ease-in forwards none', false, ['none', '250ms', '0s', '1']],
    ['fade', false, ['fade', '0s', '0s', '1']],
    ['1s ease', false, ['none', '1s', '0s', '1']],
    ['fade 1s,', false, ['fade', '1s', '0s', '1']],
    ['fade 1s 2 3', false, null],
    ['fade slide 1s', false, null],
    ['fade 1s 2s 3s', false, null],
    [
      'opacity , transform 1s  2s',
      true,
      ['opacity, transform', '0s, 1s', '0s, 2s'],
    ],
    ['300ms steps(4) normal', true, ['all', '300ms', '0s']],
  ])('reads %s', (value, transition, longhands) => {
    expect(longhandsOf(value, transition)).toEqual(longhands);
  });

  it("gives each longhand's comma list, or null for an invalid layer", () => {
    expect(longhandsOf('rise 200ms ease-out both', false)).toEqual([
      'rise',
      '200ms',
      '0s',
      '1',
    ]);
    expect(longhandsOf('opacity ease-out allow-discrete 1s', true)).toEqual([
      'opacity',
      '1s',
      '0s',
    ]);
    expect(longhandsOf('opacity 1s 2s 3s', true)).toBeNull();
    expect(longhandsOf('opacity transform 1s', true)).toBeNull();
  });
});

describe('substituteVariables', () => {
  it('substitutes, falls back, and tells unset apart from unknown', () => {
    const lookup = (name: string) =>
      ({ '--d': '1s', '--u': null })[name] as string | null | undefined;
    expect(substituteVariables('a var(--d) b', lookup)).toBe('a 1s b');
    expect(substituteVariables('var(--x, 2s)', lookup)).toBe('2s');
    expect(substituteVariables('var(--x)', lookup)).toBeUndefined();
    expect(substituteVariables('var(--u, 2s)', lookup)).toBeNull();
    expect(substituteVariables('rise var(--x, 1s', lookup)).toBe('rise 1s');
    expect(substituteVariables('_var(--d) var(--d)', lookup)).toBe(
      '_var(--d) 1s',
    );
    // Apart from what's next to it, as CSS's tokens are.
    expect(substituteVariables('var(--d)var(--d)', lookup)).toBe('1s 1s');
    // A `.` and then a number isn't a number either.
    expect(substituteVariables('.var(--d)', lookup)).toBe('. 1s');
    expect(substituteVariables('f(var(--d),var(--d))', lookup)).toBe(
      'f(1s,1s)',
    );
  });
});
