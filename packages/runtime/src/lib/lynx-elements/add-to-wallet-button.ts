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
 * own: 48 tall, and 240 wide or more. It takes no children, and has no options
 * for its look, as Google allows only one.
 *
 * On Android a screen reader says `accessibility-label`, or "Add to Google
 * Wallet" in English without one: Google's button is a picture, with no words
 * to read. Apple's says its own.
 */
@Directive({ selector: 'add-to-wallet-button' })
export class LynxAddToWalletButton extends LynxElementBase {}
