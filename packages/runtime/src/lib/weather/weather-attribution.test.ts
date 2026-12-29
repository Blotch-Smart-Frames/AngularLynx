// @vitest-environment jsdom
import '@angular/compiler';
import {
  ErrorHandler,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { LynxLinking } from '../linking/linking';
import { LynxTheme } from '../theme/theme';
import { LynxWeatherAttribution } from './weather-attribution';

const attribution = {
  serviceName: 'Apple Weather',
  legalUrl: 'https://weatherkit.apple.com/legal-attribution.html',
  logoLight: 'https://weatherkit.apple.com/light.png',
  logoDark: 'https://weatherkit.apple.com/dark.png',
};

/**
 * Sets a signal input, which JIT, as these specs compile, doesn't wire up.
 */
const setInput = (input: unknown, value: unknown): void => {
  const key = Object.getOwnPropertySymbols(input).find(
    (symbol) => symbol.toString() === 'Symbol(SIGNAL)',
  )!;
  const node = (input as Record<symbol, object>)[key]!;
  Object.getPrototypeOf(node).applyValueToInputSignal(node, value);
};

const appearance = signal<'light' | 'dark'>('light');
const openInApp = vi.fn<(url: string) => Promise<void>>();
const handleError = vi.fn();

const create = (given: object = attribution) => {
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxTheme, useValue: { appearance } },
      { provide: LynxLinking, useValue: { openInApp } },
      { provide: ErrorHandler, useValue: { handleError } },
    ],
  });
  const fixture = TestBed.createComponent(LynxWeatherAttribution);
  setInput(fixture.componentInstance.forecast, { attribution: given });
  fixture.detectChanges();
  return fixture;
};

/**
 * An event on an element, with a Lynx event's `detail`.
 */
const send = (element: Element, type: string, detail: object = {}) =>
  element.dispatchEvent(new CustomEvent(type, { detail }));

const textsOf = (host: Element) =>
  [...host.querySelectorAll('text')].map((text) => text.textContent.trim());

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

afterEach(() => {
  TestBed.resetTestingModule();
  appearance.set('light');
  openInApp.mockReset().mockResolvedValue(undefined);
  handleError.mockReset();
});

describe('LynxWeatherAttribution', () => {
  it("draws the service's logo and the link's text", () => {
    const { nativeElement: host } = create();
    const image = host.querySelector('image');
    expect(image.getAttribute('src')).toBe(attribution.logoLight);
    expect(image.style.height).toBe('14px');
    expect(textsOf(host)).toEqual(['Other data sources']);
  });

  it('follows the appearance the app is drawn in', () => {
    const fixture = create();
    const host: HTMLElement = fixture.nativeElement;
    const text = host.querySelector<HTMLElement>('text')!;
    expect(text.style.color).toBe('rgb(0, 0, 0)');
    appearance.set('dark');
    fixture.detectChanges();
    expect(host.querySelector('image')!.getAttribute('src')).toBe(
      attribution.logoDark,
    );
    expect(text.style.color).toBe('rgb(255, 255, 255)');
  });

  it("is as wide as the logo's own shape, once it's known", () => {
    const fixture = create();
    const image: HTMLElement = fixture.nativeElement.querySelector('image');
    expect(image.style.width).toBe('77px');
    send(image, 'bindload', { width: 126, height: 42 });
    fixture.detectChanges();
    expect(image.style.width).toBe('42px');
    for (const size of [
      { width: 0, height: 42 },
      { width: 126, height: 0 },
    ]) {
      send(image, 'bindload', size);
      fixture.detectChanges();
      expect(image.style.width).toBe('42px');
    }
  });

  it("shows the service's name where a logo can't be", () => {
    const { serviceName, legalUrl } = attribution;
    const { nativeElement } = create({ serviceName, legalUrl });
    expect(nativeElement.querySelector('image')).toBeNull();
    expect(textsOf(nativeElement)).toEqual([
      'Apple Weather',
      'Other data sources',
    ]);
  });

  it("shows the service's name once the logo didn't load, and tries the other one", () => {
    const fixture = create();
    const host: HTMLElement = fixture.nativeElement;
    send(host.querySelector('image')!, 'binderror');
    fixture.detectChanges();
    expect(host.querySelector('image')).toBeNull();
    expect(textsOf(host)).toEqual(['Apple Weather', 'Other data sources']);
    appearance.set('dark');
    fixture.detectChanges();
    expect(host.querySelector('image')).not.toBeNull();
  });

  it('is one link for a screen reader, in the language of its label', () => {
    const fixture = create();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.getAttribute('accessibility-element')).toBe('true');
    expect(host.getAttribute('accessibility-traits')).toBe('link');
    expect(host.getAttribute('accessibility-label')).toBe(
      'Apple Weather, Other data sources',
    );
    for (const child of host.children) {
      expect(child.getAttribute('accessibility-element')).toBe('false');
    }
    setInput(fixture.componentInstance.label, 'More sources');
    fixture.detectChanges();
    expect(textsOf(host)).toEqual(['More sources']);
    expect(host.getAttribute('accessibility-label')).toBe(
      'Apple Weather, More sources',
    );
  });

  it('has a view of its own on Android, which carries its label', () => {
    // Android decides when it first draws the element, so it has to be there
    // before the first change detection.
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    const { nativeElement } = TestBed.createComponent(LynxWeatherAttribution);
    expect(nativeElement.getAttribute('flatten')).toBe('false');
  });

  it("leaves the text's look to the app's classes", () => {
    const { serviceName, legalUrl } = attribution;
    const fixture = create({ serviceName, legalUrl });
    setInput(fixture.componentInstance.textClass, 'text-muted');
    fixture.detectChanges();
    const texts: HTMLElement[] = [
      ...fixture.nativeElement.querySelectorAll('text'),
    ];
    expect(texts.map(({ className }) => className)).toEqual([
      'text-muted',
      'text-muted',
    ]);
    expect(texts.map(({ style }) => style.length)).toEqual([0, 0]);
  });

  it("opens the service's page over the app", () => {
    const { nativeElement } = create();
    send(nativeElement, 'bindtap');
    expect(openInApp).toHaveBeenCalledExactlyOnceWith(attribution.legalUrl);
    expect(handleError).not.toHaveBeenCalled();
  });

  it("hands the app's ErrorHandler a page that can't be opened", async () => {
    const error = new Error('No browser');
    openInApp.mockRejectedValue(error);
    send(create().nativeElement, 'bindtap');
    await vi.waitFor(() => expect(handleError).toHaveBeenCalledWith(error));
  });
});
