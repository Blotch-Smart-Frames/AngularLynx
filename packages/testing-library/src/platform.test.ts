/**
 * The platform under the testing library: render()'s `platform` and
 * setPlatform() make the phone report another platform, as SystemInfo does on
 * a device, so a spec can render both of a screen's designs. The page's
 * platform class, LynxSystemInfo and the background thread all agree.
 */

import { Component, Directive, inject } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxSystemInfo,
  backgroundFn,
} from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import { render, renderDirective, setPlatform } from './index.js';

@Component({
  selector: 'app-platform-label',
  imports: [LYNX_ELEMENTS],
  template: `<text>{{ info.platform }}</text>`,
})
class PlatformLabel {
  readonly info = inject(LynxSystemInfo);
}

@Directive({ selector: 'view[appPlatform]' })
class PlatformDirective {
  readonly info = inject(LynxSystemInfo);
}

const backgroundPlatform = backgroundFn(() => SystemInfo.platform);

/**
 * The platform the background thread's SystemInfo reports.
 */
const onBackground = (): Promise<unknown> =>
  runOnBackground(backgroundPlatform);

describe("render()'s platform", () => {
  it('renders the page with the platform class and LynxSystemInfo reports it', async () => {
    const { container, getByText } = await render(PlatformLabel, {
      platform: 'Android',
    });

    expect(container).toHaveClass('platform-android');
    expect(container).not.toHaveClass('platform-ios');
    expect(getByText('Android')).toBeTruthy();
  });

  it('gives the background thread the same platform', async () => {
    await render(PlatformLabel, { platform: 'Android' });

    await expect(onBackground()).resolves.toBe('Android');
  });

  it('keeps the rest of SystemInfo', async () => {
    const { componentRef } = await render(PlatformLabel, {
      platform: 'Android',
    });
    const info = componentRef.injector.get(LynxSystemInfo);

    expect(info.pixelRatio).toBe(3);
    expect(info.osVersion).not.toBe('');
  });

  it('takes a platform name Lynx may add later', async () => {
    const { container, getByText } = await render(PlatformLabel, {
      platform: 'Linux',
    });

    expect(container).toHaveClass('platform-linux');
    expect(getByText('Linux')).toBeTruthy();
  });

  it('is iOS when left out', async () => {
    const { container, getByText } = await render(PlatformLabel);

    expect(container).toHaveClass('platform-ios');
    expect(getByText('iOS')).toBeTruthy();
    await expect(onBackground()).resolves.toBe('iOS');
  });

  it('holds for a later render() in the same test that leaves it out', async () => {
    await render(PlatformLabel, { platform: 'Android' });

    const { container, getByText } = await render(PlatformLabel);

    expect(container).toHaveClass('platform-android');
    expect(getByText('Android')).toBeTruthy();
    await expect(onBackground()).resolves.toBe('Android');
  });

  it('holds over what setPlatform() set, for a later render() that leaves it out', async () => {
    setPlatform('Android');
    await render(PlatformLabel, { platform: 'Harmony' });

    const { container } = await render(PlatformLabel);

    expect(container).toHaveClass('platform-harmony');
  });

  it("rejects 'web', which would send services to jsdom's browser APIs", async () => {
    await expect(render(PlatformLabel, { platform: 'web' })).rejects.toThrow(
      /'web' isn't a platform the testing library can fake/,
    );
  });

  it('keeps the platform for a rerender() with another component', async () => {
    const { rerender } = await render(PlatformLabel, { platform: 'Android' });

    const { container } = await rerender(PlatformLabel);

    expect(container).toHaveClass('platform-android');
  });

  it("sets renderDirective()'s platform", async () => {
    const { container, directiveInstance } = await renderDirective(
      PlatformDirective,
      { platform: 'Harmony' },
    );

    expect(container).toHaveClass('platform-harmony');
    expect(directiveInstance.info.platform).toBe('Harmony');
  });

  describe('between tests', () => {
    // These two run in order: the first renders Android, so the second sees
    // whether that reaches the next test.
    it('renders Android', async () => {
      const { container } = await render(PlatformLabel, {
        platform: 'Android',
      });

      expect(container).toHaveClass('platform-android');
    });

    it('starts the next test on iOS', async () => {
      const { container } = await render(PlatformLabel);

      expect(container).toHaveClass('platform-ios');
      await expect(onBackground()).resolves.toBe('iOS');
    });
  });
});

describe('setPlatform()', () => {
  it('sets the platform the next render() starts on', async () => {
    setPlatform('Android');

    const { container, getByText } = await render(PlatformLabel);

    expect(container).toHaveClass('platform-android');
    expect(getByText('Android')).toBeTruthy();
    await expect(onBackground()).resolves.toBe('Android');
  });

  it("is overridden by render()'s platform", async () => {
    setPlatform('Android');

    const { container } = await render(PlatformLabel, { platform: 'iOS' });

    expect(container).toHaveClass('platform-ios');
  });

  it('is what a service reads, with no render()', () => {
    setPlatform('Android');

    expect(new LynxSystemInfo().platform).toBe('Android');
  });

  it('throws while an app is rendered, which read the platform as it started', async () => {
    await render(PlatformLabel);

    expect(() => setPlatform('Android')).toThrow(
      /setPlatform\(\) can't change the platform of the app render\(\) started/,
    );
  });

  it('works again once the app is unmounted', async () => {
    const { unmount } = await render(PlatformLabel);
    unmount();

    setPlatform('Android');
    const { container } = await render(PlatformLabel);

    expect(container).toHaveClass('platform-android');
  });

  it("rejects 'web', which would send services to jsdom's browser APIs", () => {
    expect(() => setPlatform('web')).toThrow(
      /'web' isn't a platform the testing library can fake/,
    );
    expect(new LynxSystemInfo().platform).toBe('iOS');
  });

  describe('between tests', () => {
    it('sets Android', () => {
      setPlatform('Android');

      expect(new LynxSystemInfo().platform).toBe('Android');
    });

    it('starts the next test on iOS', () => {
      expect(new LynxSystemInfo().platform).toBe('iOS');
    });
  });
});
