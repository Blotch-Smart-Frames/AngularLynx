import { describe, expect, it } from 'vitest';
import { LynxListItemsPipe } from './list-items-pipe';

describe('LynxListItemsPipe', () => {
  const pipe = new LynxListItemsPipe();

  it('gives an array back as it is', () => {
    const items = [1, 2];
    expect(pipe.transform(items)).toBe(items);
  });

  it("gives another iterable's items as an array, as they are now", () => {
    const items = new Set([1]);
    expect(pipe.transform(items)).toEqual([1]);
    items.add(2);
    expect(pipe.transform(items)).toEqual([1, 2]);
  });

  it('gives no items for null or undefined', () => {
    expect(pipe.transform(null)).toEqual([]);
    expect(pipe.transform(undefined)).toEqual([]);
  });
});
