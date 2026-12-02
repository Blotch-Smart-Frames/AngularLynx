import { Pipe, type PipeTransform } from '@angular/core';
import type { LynxListForOf } from './list-for';

const NONE: readonly never[] = [];

/**
 * @internal The items of an `@for` in a `<list recycle>`, as an array. The
 * build rewrites such an `@for` into `*lynxListFor`, and an `@empty` into an
 * `@if` beside it that reads the array's length, with the items in an `@let`
 * so the collection is read once (list-recycle-template.ts in
 * rsbuild-plugin-angular-lynx). An array stays itself, and null or undefined
 * is no items.
 *
 * Impure, as `@for` reads its collection on every check: a `Set` changed in
 * place shows its new items. For an array it costs a check of its type.
 */
@Pipe({ name: 'lynxListItems', pure: false })
export class LynxListItemsPipe implements PipeTransform {
  transform<T>(items: LynxListForOf<T>): readonly T[] {
    if (items == null) return NONE;
    return Array.isArray(items) ? (items as readonly T[]) : Array.from(items);
  }
}
