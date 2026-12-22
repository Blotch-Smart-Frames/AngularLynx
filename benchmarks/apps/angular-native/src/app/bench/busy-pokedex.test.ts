import { expect, test } from 'vitest';
import { parsePokedexBench } from './busy-pokedex.ts';

test('reads the busy slices and when they start from a pokedex screen', () => {
  expect(parsePokedexBench('pokedex?busy=100&from=launch')).toEqual({
    busy: 100,
    from: 'launch',
  });
});

test('draws the markers alone, busy from fully drawn, by default', () => {
  expect(parsePokedexBench('pokedex')).toEqual({ busy: 0, from: 'drawn' });
});

test('takes no slices for a busy that is not a positive number', () => {
  expect(parsePokedexBench('pokedex?busy=-5')?.busy).toBe(0);
  expect(parsePokedexBench('pokedex?busy=lots')?.busy).toBe(0);
});

test('is null for any other screen', () => {
  expect(parsePokedexBench('')).toBeNull();
  expect(parsePokedexBench('mount?kind=view&count=1500')).toBeNull();
});
