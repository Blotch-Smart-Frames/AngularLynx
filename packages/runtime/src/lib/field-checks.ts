/**
 * Checks of what an app describes to a shell in plain objects, such as a
 * widget. Each throws at a mistake, and names its place in the object.
 */

/** An object that hasn't been checked yet. */
export type Fields = Readonly<Record<string, unknown>>;

/** The longest route, which the shells' readers know too. */
const MOST_ROUTE_CHARACTERS = 500;

export const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The fields of the object at `place`, which may have no others. A field
 * this version doesn't know would otherwise be left out without a word.
 */
export const fieldsOf = (
  value: unknown,
  place: string,
  names: readonly string[],
): Fields => {
  if (!isObject(value)) {
    throw new TypeError(`${place} has to be an object.`);
  }
  for (const name of Object.keys(value)) {
    if (value[name] !== undefined && !names.includes(name)) {
      throw new TypeError(
        `${place}.${name} is not something it can have. It has ${names.join(', ')}.`,
      );
    }
  }
  return value;
};

export const numberAt = (
  value: unknown,
  place: string,
  least: number,
  most: number,
): number => {
  if (typeof value !== 'number') {
    throw new TypeError(`${place} has to be a number.`);
  }
  if (!(value >= least && value <= most)) {
    throw new RangeError(
      `${place} has to be from ${least} to ${most}, not ${value}.`,
    );
  }
  return value;
};

export const textAt = (value: unknown, place: string): string => {
  if (typeof value !== 'string') {
    throw new TypeError(`${place} has to be text.`);
  }
  return value;
};

export const oneOf = <T extends string>(
  value: unknown,
  place: string,
  values: readonly T[],
): T => {
  if (!values.includes(value as T)) {
    throw new TypeError(
      `${place} has to be ${values.map((each) => `'${each}'`).join(' or ')}, not ${JSON.stringify(value)}.`,
    );
  }
  return value as T;
};

/**
 * A route is a path in the app. One that starts with two slashes is another
 * site's address, and what follows a control character is easy to miss.
 */
export const routeAt = (value: unknown, place: string): string => {
  const route = textAt(value, place);
  if (route.length > MOST_ROUTE_CHARACTERS) {
    throw new RangeError(
      `${place} has ${route.length} characters. A route has ${MOST_ROUTE_CHARACTERS} at most.`,
    );
  }
  if (!/^\/(?![/\\])[^\p{Cc}]*$/u.test(route)) {
    throw new TypeError(
      `${place} ${JSON.stringify(route)} is not a route. Give a path in the app that starts with one slash, such as '/walks/today'.`,
    );
  }
  return route;
};
