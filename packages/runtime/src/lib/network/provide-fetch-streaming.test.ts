// @vitest-environment jsdom
import '@angular/compiler';
import { createEnvironmentInjector, EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { provideFetchStreaming } from './provide-fetch-streaming';
import { shouldStream } from './streaming';

const request = (url: string) => ({
  url,
  method: 'GET',
  headers: { get: () => null },
});

const streams = (url = 'https://example.com/data.json') =>
  shouldStream(request(url), undefined);

describe('provideFetchStreaming', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  const app = (...providers: Parameters<typeof provideFetchStreaming>[0][]) =>
    createEnvironmentInjector(
      providers.map((streaming) => provideFetchStreaming(streaming)),
      TestBed.inject(EnvironmentInjector),
    );

  it("streams only what asks for its chunks without it ('auto')", () => {
    expect(streams()).toBe(false);
  });

  it('sets which requests stream for as long as the app runs', () => {
    const injector = app('always');

    expect(streams()).toBe(true);

    injector.destroy();

    expect(streams()).toBe(false);
  });

  it('streams the requests a function picks', () => {
    const injector = app((r) => r.url.endsWith('/live'));

    expect(streams('https://example.com/live')).toBe(true);
    expect(streams()).toBe(false);

    injector.destroy();
  });

  it('puts back what it replaced when its injector is destroyed', () => {
    const outer = app('never');
    const inner = app('always');

    expect(streams()).toBe(true);

    inner.destroy();

    expect(
      shouldStream(
        {
          ...request('https://example.com/'),
          headers: { get: () => 'text/event-stream' },
        },
        undefined,
      ),
    ).toBe(false);

    outer.destroy();

    expect(
      shouldStream(
        {
          ...request('https://example.com/'),
          headers: { get: () => 'text/event-stream' },
        },
        undefined,
      ),
    ).toBe(true);
  });
});
