import type { LynxElement } from '../lynx-element';
import type { ElementRef } from '../types/lynx';

/**
 * @internal `element` and the elements above it, up to the page, as native has
 * them.
 */
export const upFrom = (element: ElementRef): ElementRef[] => {
  const path: ElementRef[] = [];
  for (let el: ElementRef | null = element; el; el = __GetParent(el)) {
    path.push(el);
  }
  return path;
};

/**
 * @internal Whether `element` is `outer`, or under it. By id, as an element
 * can have more than one native reference.
 */
export const isWithin = (outer: LynxElement, element: ElementRef): boolean => {
  const id = outer.uniqueId;
  return upFrom(element).some((el) => __GetElementUniqueID(el) === id);
};
