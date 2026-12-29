/**
 * The currencies whose smallest coin or note is the whole unit, by ISO 4217:
 * an amount in one has no decimals.
 */
const WHOLE_CURRENCIES: ReadonlySet<string> = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'ISK',
  'JPY',
  'KMF',
  'KRW',
  'PYG',
  'RWF',
  'UGX',
  'UYI',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);

/** The currencies divided into a thousand, by ISO 4217. */
const THOUSANDTHS_CURRENCIES: ReadonlySet<string> = new Set([
  'BHD',
  'IQD',
  'JOD',
  'KWD',
  'LYD',
  'OMR',
  'TND',
]);

/**
 * A decimal amount: no currency sign, no separator but the point, and no more
 * digits than a number holds exactly in hundredths.
 */
const AMOUNT = /^-?\d{1,12}(?:\.\d+)?$/;

/**
 * An amount of money as a whole number of hundredths, which adds up exactly
 * where decimals wouldn't. `name` is what the errors call it.
 *
 * Throws a TypeError for anything but a decimal string the currency can have:
 * a number (`0.1 + 0.2` isn't `0.3`), or more decimals than its coins, which
 * is usually an amount meant for another currency.
 */
export const toHundredths = (
  amount: unknown,
  currency: string,
  name: string,
): number => {
  if (typeof amount !== 'string' || !AMOUNT.test(amount)) {
    throw new TypeError(
      `${name} ${JSON.stringify(amount)} is not an amount of money. Use a decimal string, such as '24.99', not a number: those can't hold every amount exactly.`,
    );
  }
  const [, sign, whole, fraction = ''] = /^(-?)(\d+)\.?(\d*)$/.exec(amount)!;
  const decimals = WHOLE_CURRENCIES.has(currency)
    ? 0
    : THOUSANDTHS_CURRENCIES.has(currency)
      ? 3
      : 2;
  if (fraction.length > decimals) {
    throw new TypeError(
      `${name} ${JSON.stringify(amount)} has more decimals than ${currency}, which has ${decimals || 'none'}.`,
    );
  }
  // Google Pay takes two decimals at most, and payment providers commonly ask
  // for a 0 as the third. Refusing any other digit says so while the screen is
  // written, where rounding would change what the person pays.
  if (fraction.length === 3 && !fraction.endsWith('0')) {
    throw new TypeError(
      `${name} ${JSON.stringify(amount)} can't be paid: in ${currency} the last of the three decimals must be 0.`,
    );
  }
  const hundredths =
    Number(whole) * 100 + Number(fraction.slice(0, 2).padEnd(2, '0'));
  return sign && hundredths ? -hundredths : hundredths;
};

/**
 * Writes hundredths as both platforms' sheets take them: two decimals, or
 * none in a currency without any.
 */
export const fromHundredths = (
  hundredths: number,
  currency: string,
): string => {
  const sign = hundredths < 0 ? '-' : '';
  const digits = String(Math.abs(hundredths)).padStart(3, '0');
  const whole = `${sign}${digits.slice(0, -2)}`;
  return WHOLE_CURRENCIES.has(currency)
    ? whole
    : `${whole}.${digits.slice(-2)}`;
};
