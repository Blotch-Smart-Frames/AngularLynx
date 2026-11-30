/**
 * ARIA attributes in a template, which the renderer gives as Lynx's
 * accessibility attributes on iOS and Android, found as a screen reader
 * finds them.
 */

import { Component, signal } from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import { render } from './index.js';

@Component({
  selector: 'test-aria',
  imports: [LYNX_ELEMENTS],
  template: `
    <view role="tablist">
      @for (tab of tabs; track tab) {
        <view
          role="tab button"
          [aria-label]="tab"
          [aria-selected]="tab === current()"
        ></view>
      }
    </view>
    <view role="button" aria-label="Close"></view>
    <view aria-hidden="true">
      <view role="button" aria-label="Decoration"></view>
    </view>
    <view role="heading" aria-label="Settings"></view>
    <view role="switch" aria-label="Wi-Fi" aria-valuetext="On"></view>
  `,
})
class AriaTemplate {
  readonly tabs = ['Home', 'Search'];
  readonly current = signal('Home');
}

describe('ARIA attributes', () => {
  it('gives a role="button" with an aria-label what VoiceOver and TalkBack read', async () => {
    // Testing Library reads role and aria-label itself, so the query alone
    // found it before a device did.
    const { getByRole } = await render(AriaTemplate);
    const button = getByRole('button', { name: 'Close' });

    expect(button.getAttribute('accessibility-label')).toBe('Close');
    expect(button.getAttribute('accessibility-traits')).toBe('button');
    expect(button.getAttribute('accessibility-element')).toBe('true');
  });

  it('reads aria-selected as the selected state', async () => {
    const { getByRole, getAllByRole } = await render(AriaTemplate);

    expect(
      getByRole('button', { selected: true }).getAttribute('aria-label'),
    ).toBe('Home');
    expect(getAllByRole('tablist')).toHaveLength(1);
  });

  it('hides what aria-hidden hides', async () => {
    const { queryByRole } = await render(AriaTemplate);

    expect(queryByRole('button', { name: 'Decoration' })).toBeNull();
    expect(
      queryByRole('button', {
        name: 'Decoration',
        hidden: true,
      })!.parentElement!.getAttribute('accessibility-elements-hidden'),
    ).toBe('true');
  });

  it('gives a heading and a switch their roles, and the switch its value', async () => {
    const { getByRole } = await render(AriaTemplate);

    expect(getByRole('heading', { name: 'Settings' })).toBeTruthy();
    expect(
      getByRole('switch', { name: 'Wi-Fi', value: { text: 'On' } }),
    ).toBeTruthy();
  });
});
