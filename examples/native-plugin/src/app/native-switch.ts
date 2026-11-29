import { Directive } from '@angular/core';
import {
  LynxElementAttributes,
  type LynxEvent,
  type LynxTagElement,
  type WithPrefixes,
  registerNativeElement,
} from '@blotch/angular-lynx';

/** What `<native-switch>` sends when it's flipped. */
export type NativeSwitchChange = { readonly checked: boolean };

/**
 * `<native-switch>`'s attributes, for the template checker: the plugin in
 * native/greeter draws it with a UISwitch on iOS and a Switch on Android.
 */
@Directive({ selector: 'native-switch', inputs: ['checked'] })
export class NativeSwitch extends LynxElementAttributes {
  /** Whether the switch is on. */
  declare checked?: boolean;
}

// The runtime creates the plugin's element for the tag, rather than the
// <view> it makes of a tag it doesn't know.
registerNativeElement('native-switch');

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- interface required for global augmentation
  interface HTMLElementTagNameMap {
    'native-switch': LynxTagElement<
      WithPrefixes<{ bindchange: LynxEvent<NativeSwitchChange> }>
    >;
  }
}
