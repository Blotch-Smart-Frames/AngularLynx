/**
 * render() gives the app the providers of TestBed's test environment.
 *
 * `ng test` with angular.json's `providersFile` hands that file's providers to
 * TestBed: Angular's unit-test builder declares them in an NgModule and passes
 * it to `initTestEnvironment()` next to BrowserTestingModule (see
 * `createTestBedInitVirtualFile` in @angular/build). These specs set the
 * environment up the same way, since plain Vitest doesn't run the builder.
 */

import {
  Component,
  inject,
  InjectionToken,
  makeEnvironmentProviders,
  NgModule,
  provideEnvironmentInitializer,
} from '@angular/core';
import { getTestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { render } from './index.js';

const GREETING = new InjectionToken<string>('GREETING');
const environmentStarts: string[] = [];

@Component({
  selector: 'test-greeting',
  template: `<view><text>{{ greeting }}</text></view>`,
})
class Greeting {
  readonly greeting = inject(GREETING, { optional: true }) ?? 'no greeting';
}

/**
 * What Angular's builder makes of a providersFile's default export.
 */
@NgModule({
  providers: [
    { provide: GREETING, useValue: 'from providersFile' },
    makeEnvironmentProviders([
      provideEnvironmentInitializer(() => {
        environmentStarts.push('providersFile');
      }),
    ]),
  ],
})
class TestModule {}

describe('render() with a TestBed test environment', () => {
  afterEach(() => {
    getTestBed().resetTestEnvironment();
    environmentStarts.length = 0;
  });

  it("gives the app the environment's providers, as TestBed gives a TestBed test", async () => {
    getTestBed().initTestEnvironment(
      [BrowserTestingModule, TestModule],
      platformBrowserTesting(),
    );

    const { getByText } = await render(Greeting);

    expect(getByText('from providersFile')).toBeTruthy();
    expect(environmentStarts).toEqual(['providersFile']);
  });

  it("lets a spec's own providers override them", async () => {
    getTestBed().initTestEnvironment(
      [BrowserTestingModule, TestModule],
      platformBrowserTesting(),
    );

    const { getByText } = await render(Greeting, {
      providers: [{ provide: GREETING, useValue: 'from the spec' }],
    });

    expect(getByText('from the spec')).toBeTruthy();
  });

  it('still renders through Lynx, leaving out BrowserTestingModule', async () => {
    getTestBed().initTestEnvironment(
      [BrowserTestingModule, TestModule],
      platformBrowserTesting(),
    );

    const { container } = await render(Greeting);

    // BrowserTestingModule brings BrowserModule's DOM renderer, which would
    // draw <test-greeting> into the page in place of Lynx's elements.
    expect(container.tagName.toLowerCase()).toBe('page');
    expect(container.querySelector('test-greeting')).toBeNull();
    expect(container.querySelector('view > text')?.textContent).toBe(
      'from providersFile',
    );
  });

  it('takes an environment of one module', async () => {
    getTestBed().initTestEnvironment(TestModule, platformBrowserTesting());

    const { getByText } = await render(Greeting);

    expect(getByText('from providersFile')).toBeTruthy();
  });

  it('renders without them once the environment is reset', async () => {
    getTestBed().initTestEnvironment(
      [BrowserTestingModule, TestModule],
      platformBrowserTesting(),
    );
    getTestBed().resetTestEnvironment();

    const { getByText } = await render(Greeting);

    expect(getByText('no greeting')).toBeTruthy();
    expect(environmentStarts).toEqual([]);
  });
});
