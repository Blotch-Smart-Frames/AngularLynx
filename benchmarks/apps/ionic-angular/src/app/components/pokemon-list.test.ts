import { TestBed } from '@angular/core/testing';
import { provideIonicAngular } from '@ionic/angular';
import {
  QueryClient,
  provideTanStackQuery,
} from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pokemon } from '../data/pokemon';
import { PokemonApi } from '../data/pokemon-api';
import { PokemonList } from './pokemon-list';

const ROW = 106;
const SCREEN = 795;
const PAGE = Array.from({ length: 50 }, (_, i): Pokemon => ({
  id: `${i + 1}`,
  name: `pokemon-${i + 1}`,
  imageUrl: '',
}));

/** jsdom lays nothing out, so the tests say how tall the viewport is, and when that changes. */
let height = 0;
let resized: (() => void)[] = [];

function layOut(to: number): void {
  height = to;
  for (const callback of resized) callback();
}

describe('PokemonList', () => {
  beforeEach(() => {
    height = 0;
    resized = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized.push(callback);
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(
      () => height,
    );
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(
      PAGE.length * ROW,
    );
    TestBed.configureTestingModule({
      providers: [
        provideIonicAngular(),
        provideTanStackQuery(new QueryClient()),
        // The rows' own requests aren't what's tested: they never answer.
        {
          provide: PokemonApi,
          useValue: {
            detailQuery: (id: string) => ({
              queryKey: [id],
              queryFn: () => new Promise(() => undefined),
            }),
          },
        },
      ],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function render() {
    const fixture = TestBed.createComponent(PokemonList);
    fixture.componentRef.setInput('data', PAGE);
    fixture.componentRef.setInput('headerText', 'Pokédex');
    const endReached = vi.fn();
    fixture.componentInstance.endReached.subscribe(endReached);
    // The CDK measures the viewport in a microtask of its first render.
    await Promise.resolve();
    fixture.detectChanges();
    await Promise.resolve();
    const viewport: HTMLElement = fixture.nativeElement.querySelector(
      'cdk-virtual-scroll-viewport',
    );
    const scrollTo = (top: number) => {
      viewport.scrollTop = top;
      viewport.dispatchEvent(new Event('scroll'));
    };
    return { fixture, endReached, scrollTo };
  }

  // Ionic gives <ion-content> its height only once it has hydrated, after the CDK has measured
  // (#1687): the list then took the screen for 0px tall, and its end was never "within half of it".
  it('asks for the next page within half a screen of the end, when it gets its height after its first render', async () => {
    const { endReached, scrollTo } = await render();
    layOut(SCREEN);

    const end = PAGE.length * ROW - SCREEN;
    scrollTo(end - SCREEN / 2 - 1);
    expect(endReached).not.toHaveBeenCalled();
    scrollTo(end - SCREEN / 2 + 1);
    expect(endReached).toHaveBeenCalledTimes(1);
  });

  it('measures the viewport again whenever its height changes', async () => {
    const { fixture } = await render();
    const { viewport } = fixture.componentInstance;

    layOut(SCREEN);
    expect(viewport().getViewportSize()).toBe(SCREEN);
    layOut(400);
    expect(viewport().getViewportSize()).toBe(400);
  });
});
