import { describe, expect, it } from 'vitest';
import { fromHundredths, toHundredths } from './amounts';

const written = (amount: string, currency: string) =>
  fromHundredths(toHundredths(amount, currency, 'amount'), currency);

describe('amounts', () => {
  it.each([
    ['24.99', 'GBP', '24.99'],
    ['24.9', 'GBP', '24.90'],
    ['24', 'GBP', '24.00'],
    ['0.05', 'USD', '0.05'],
    ['007.50', 'EUR', '7.50'],
    ['-5', 'EUR', '-5.00'],
    ['-0.05', 'EUR', '-0.05'],
    ['-0.00', 'EUR', '0.00'],
    ['0', 'GBP', '0.00'],
    ['999999999999.99', 'USD', '999999999999.99'],
    // No decimals: a unit is a unit, not a hundredth.
    ['500', 'JPY', '500'],
    ['-20', 'JPY', '-20'],
    ['0', 'JPY', '0'],
    ['120000', 'KRW', '120000'],
    // Three decimals, whose last is always 0 on a card.
    ['1.250', 'KWD', '1.25'],
    ['24.9', 'KWD', '24.90'],
    ['3', 'BHD', '3.00'],
  ])('writes %s %s as %s', (amount, currency, expected) => {
    expect(written(amount, currency)).toBe(expected);
  });

  it('adds up exactly, where decimals would not', () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(
      toHundredths('0.10', 'GBP', 'a') + toHundredths('0.20', 'GBP', 'b'),
    ).toBe(toHundredths('0.30', 'GBP', 'c'));
  });

  it.each([24.99, undefined, null, '', '£5', '1,000', '1.', '.5', '1e3', ' 1'])(
    'refuses %j, which is not a decimal string',
    (amount) => {
      expect(() => toHundredths(amount, 'GBP', 'amount')).toThrow(TypeError);
      expect(() => toHundredths(amount, 'GBP', 'amount')).toThrow(
        /^amount .* is not an amount of money/,
      );
    },
  );

  it('refuses more digits than add up exactly', () => {
    expect(() => toHundredths('1000000000000', 'GBP', 'amount')).toThrow(
      TypeError,
    );
  });

  it.each([
    ['500.00', 'JPY', 'has more decimals than JPY, which has none.'],
    ['24.999', 'GBP', 'has more decimals than GBP, which has 2.'],
    ['1.2500', 'KWD', 'has more decimals than KWD, which has 3.'],
    ['1.255', 'KWD', 'the last of the three decimals must be 0.'],
  ])('refuses %s in %s', (amount, currency, why) => {
    expect(() => toHundredths(amount, currency, 'items[0].amount')).toThrow(
      TypeError,
    );
    expect(() => toHundredths(amount, currency, 'items[0].amount')).toThrow(
      why,
    );
    expect(() => toHundredths(amount, currency, 'items[0].amount')).toThrow(
      /^items\[0\]\.amount /,
    );
  });
});
