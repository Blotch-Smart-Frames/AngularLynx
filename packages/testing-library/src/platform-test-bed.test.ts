/**
 * setPlatform() in a spec that creates its services with TestBed.inject(), as
 * angular.dev's service specs do. LynxSystemInfo keeps the SystemInfo it read
 * as it was created, so setPlatform() after TestBed has created its module
 * throws, as TestBed.overrideProvider() does, rather than leave the service
 * on iOS. Its own file: TestBed's environment needs a platform of its own,
 * which another file's render() would already have created.
 */

import { Component, inject } from '@angular/core';
import { TestBed, getTestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { LYNX_ELEMENTS, LynxSystemInfo } from '@blotch/angular-lynx';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { render, setPlatform } from './index.js';

@Component({
  selector: 'app-platform-label',
  imports: [LYNX_ELEMENTS],
  template: `<text>{{ info.platform }}</text>`,
})
class PlatformLabel {
  readonly info = inject(LynxSystemInfo);
}

describe('setPlatform() with TestBed', () => {
  beforeAll(() => {
    getTestBed().initTestEnvironment(
      BrowserTestingModule,
      platformBrowserTesting(),
    );
  });

  afterAll(() => {
    getTestBed().resetTestEnvironment();
  });

  it('is what TestBed.inject() creates, when set first', () => {
    setPlatform('Android');

    expect(TestBed.inject(LynxSystemInfo).platform).toBe('Android');
  });

  it('throws after TestBed.inject(), whose services read the platform as they were created', () => {
    const info = TestBed.inject(LynxSystemInfo);

    expect(() => setPlatform('Android')).toThrow(
      /Call setPlatform\(\) before TestBed\.inject\(\)/,
    );
    expect(info.platform).toBe('iOS');
  });

  it('works again once TestBed resets the test module', () => {
    TestBed.inject(LynxSystemInfo);
    TestBed.resetTestingModule();

    setPlatform('Android');

    expect(TestBed.inject(LynxSystemInfo).platform).toBe('Android');
  });

  it("doesn't throw after a render(), which leaves TestBed's module alone", async () => {
    const { unmount } = await render(PlatformLabel);
    unmount();

    expect(() => setPlatform('Android')).not.toThrow();
  });

  describe('between tests', () => {
    // These two run in order: the first creates TestBed's module, so the
    // second sees whether Angular's reset after each test lets it set the
    // platform again.
    it('injects a service', () => {
      expect(TestBed.inject(LynxSystemInfo).platform).toBe('iOS');
    });

    it('sets the platform in the next test', () => {
      setPlatform('Android');

      expect(TestBed.inject(LynxSystemInfo).platform).toBe('Android');
    });
  });
});
