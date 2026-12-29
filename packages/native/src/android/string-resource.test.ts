import { describe, expect, it } from 'vitest';

import { stringResource } from './string-resource.ts';

describe('stringResource', () => {
  it('escapes what Android would read as quoting, an escape, a reference or markup', () => {
    expect(stringResource(`Don't "go" back\\`)).toBe(
      `Don\\'t \\"go\\" back\\\\`,
    );
    expect(stringResource('@home')).toBe('\\@home');
    expect(stringResource('?why')).toBe('\\?why');
    expect(stringResource('Q&A <now>')).toBe('Q&amp;A &lt;now&gt;');
    expect(stringResource('mail@home?')).toBe('mail@home?');
  });
});
