import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElementRef, ViewElementRef } from '../../types/lynx';
import { createMapViewElement } from './create-map-view-element';

const map = { map: true } as unknown as ElementRef;
const view = { view: true } as unknown as ViewElementRef;

/**
 * What the shell's `lynx.module()` gives for each module.
 */
const shellModule = (module: unknown) => {
  const find = vi.fn(() => module);
  vi.stubGlobal('lynx', { module: find });
  return find;
};

beforeEach(() => {
  vi.stubGlobal(
    '__CreateElement',
    vi.fn(() => map),
  );
  vi.stubGlobal(
    '__CreateView',
    vi.fn(() => view),
  );
});

afterEach(() => vi.unstubAllGlobals());

describe('createMapViewElement', () => {
  it('makes the shell’s map where its module says there is one', () => {
    const invoke = vi.fn(() => ({ available: true }));
    const find = shellModule({ invoke });
    expect(createMapViewElement(1)).toBe(map);
    expect(__CreateElement).toHaveBeenCalledWith('map-view', 1);
    expect(find).toHaveBeenCalledWith('AngularLynxMap');
    expect(invoke).toHaveBeenCalledWith('element');
  });

  // An element nothing is registered for stops the ones after it rendering on
  // Android, so anything short of a clear yes is a view.
  it.each([
    ['a host without the module', null],
    ['a module without invoke', {}],
    ['a module whose calls answer nothing', { invoke: () => undefined }],
    ['a module that answers null', { invoke: () => null }],
    ['a module that says no', { invoke: () => ({ available: false }) }],
    [
      'a module that throws',
      {
        invoke: () => {
          throw new Error('no such method');
        },
      },
    ],
  ])('makes an empty view on %s', (_, module) => {
    shellModule(module);
    expect(createMapViewElement(1)).toBe(view);
    expect(__CreateView).toHaveBeenCalledWith(1);
    expect(__CreateElement).not.toHaveBeenCalled();
  });

  it.each([
    ['without lynx', undefined],
    ['without lynx.module, such as an old Lynx', {}],
  ])('makes an empty view on a host %s', (_, lynx) => {
    vi.stubGlobal('lynx', lynx);
    expect(createMapViewElement(1)).toBe(view);
  });

  it('makes an empty view on Lynx for Web, whatever the module says', () => {
    shellModule({ invoke: () => ({ available: true }) });
    vi.stubGlobal('__WEB__', true);
    expect(createMapViewElement(1)).toBe(view);
  });
});
