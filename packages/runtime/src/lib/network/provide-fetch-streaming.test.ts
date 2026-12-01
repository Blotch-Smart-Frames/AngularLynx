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
import { registerFetchStreaming, shouldStream } from './streaming';

const request = (url: string) => ({
  url,
  method: 'GET',
  headers: { get: () => null },
});

const streams = (url = 'https://example.com/data.json') =>
  shouldStream(request(url), undefined);

/**
 * Whether a request for server-sent events streams, which 'auto' does.
 */
const streamsEvents = () =>
  shouldStream(
    {
      ...request('https://example.com/'),
      headers: { get: () => 'text/event-stream' },
    },
    undefined,
  );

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

    expect(streamsEvents()).toBe(false);

    outer.destroy();

    expect(streamsEvents()).toBe(true);
  });

  it('keeps each setting until its own injector is destroyed, whatever the order', () => {
    const first = app('never');

    expect(streamsEvents()).toBe(false);

    const second = app('always');

    expect(streams()).toBe(true);

    // The first injector goes first: the second's 'always' still holds, and
    // the first's 'never' doesn't come back when the second goes.
    first.destroy();

    expect(streams()).toBe(true);

    second.destroy();

    expect(streams()).toBe(false);
    expect(streamsEvents()).toBe(true);
  });

  it('ends a registration once, however often its end is called', () => {
    const endNever = registerFetchStreaming('never');
    const endAlways = registerFetchStreaming('always');

    endNever();
    endNever();

    expect(streams()).toBe(true);

    endAlways();

    expect(streams()).toBe(false);
  });
});
