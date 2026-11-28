import { Directive } from '@angular/core';
import {
  LynxElementAttributes,
  type LynxEvent,
  type LynxTagElement,
  type WithPrefixes,
  registerNativeElement,
} from '@blotch/angular-lynx';

/**
 * `<native-sheet>`'s attributes, for the template checker: the plugin in
 * native/greeter shows the element's children in UIKit's sheet on iOS and
 * Material's BottomSheetDialog on Android while `open` is true.
 */
@Directive({ selector: 'native-sheet', inputs: ['open'] })
export class NativeSheet extends LynxElementAttributes {
  /** Whether the sheet is showing. */
  declare open?: boolean;
}

registerNativeElement('native-sheet');

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- interface required for global augmentation
  interface HTMLElementTagNameMap {
    'native-sheet': LynxTagElement<
      WithPrefixes<{ bindclose: LynxEvent<Record<string, never>> }>
    >;
  }
}
