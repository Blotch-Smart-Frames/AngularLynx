import { Directive } from '@angular/core';
import { LynxElementBase } from './base';

/**
 * The button that offers a pass for the phone's wallet, as both companies
 * supply it: "Add to Apple Wallet" on iOS, and "Add to Google Wallet" on
 * Android, in the phone's language. Tap it to call `LynxWalletPasses.add()`.
 *
 * It's there in an app built with angular.json's `walletPasses`. Elsewhere
 * (the web preview, Lynx Explorer) it's empty, so show it only where
 * `LynxWalletPasses.canAdd()` is true. Give it a size, as it has none of its
 * own; it takes no children.
 *
 * On Android a screen reader says `accessibility-label`, or "Add to Google
 * Wallet" in English without one: Google's button is a picture, with no words
 * to read. Apple's says its own.
 */
@Directive({
  selector: 'add-to-wallet-button',
  inputs: ['button-style'],
})
export class LynxAddToWalletButton extends LynxElementBase {
  /**
   * Apple's two looks: `black`, or `black-outline`, with a light line around
   * it for a dark background. Google has one, black with a line, so Android
   * draws that for both. @default 'black'
   */
  declare 'button-style'?: 'black' | 'black-outline';
}
