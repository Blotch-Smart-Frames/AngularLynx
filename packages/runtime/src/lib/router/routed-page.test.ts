import type { Renderer2 } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LynxElement } from '../lynx-element';
import type { ElementRef } from '../types/lynx';
import { putInFrame, ROUTED_PAGE_CLASS } from './routed-page';

describe('putInFrame', () => {
  let classes: WeakMap<object, string[]>;
  const classesOf = (element: LynxElement): string[] =>
    classes.get(element.element) ?? [];
  const renderer = (): Renderer2 =>
    ({ addClass: vi.fn(), appendChild: vi.fn() }) as unknown as Renderer2;

  beforeEach(() => {
    let nextId = 1;
    const ids = new WeakMap<object, number>();
    classes = new WeakMap();
    globalThis.__GetElementUniqueID = vi.fn((ref: object) => {
      if (!ids.has(ref)) ids.set(ref, nextId++);
      return ids.get(ref)!;
    });
    globalThis.__AddClass = vi.fn((ref: object, name: string) => {
      classes.set(ref, [...(classes.get(ref) ?? []), name]);
    });
    globalThis.__GetClasses = vi.fn((ref: object) => classes.get(ref) ?? []);
    globalThis.__SetClasses = vi.fn((ref: object, value?: string) => {
      classes.set(ref, (value ?? '').split(' ').filter(Boolean));
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // A host class binding ('[attr.class]': 'classes()') writes the whole
  // class string, and the page still fills its frame.
  it("keeps a Lynx host's class when the app writes its class string", () => {
    const host = new LynxElement({} as ElementRef);
    const frame = {};
    const into = renderer();

    putInFrame(into, frame, host);
    host.setAttribute('class', 'mine');

    expect(classesOf(host).sort()).toEqual([ROUTED_PAGE_CLASS, 'mine']);
    expect(into.addClass).not.toHaveBeenCalled();
    expect(into.appendChild).toHaveBeenCalledWith(frame, host);
  });

  // Lynx for Web's and the tests' DOM elements take the renderer's class.
  it('gives any other host the class through the renderer', () => {
    const host = {};
    const frame = {};
    const into = renderer();

    putInFrame(into, frame, host);

    expect(into.addClass).toHaveBeenCalledWith(host, ROUTED_PAGE_CLASS);
    expect(into.appendChild).toHaveBeenCalledWith(frame, host);
  });
});
