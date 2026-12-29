import type { ElementRef } from '../../types/lynx';
import { shellHasButton } from './shell-button';

/**
 * The shells' wallet passes module (`WalletPassesModule.swift`,
 * `WalletPassesModule.kt`), the same one `LynxWalletPasses` calls from the
 * background thread. The generator keeps it, and the `<add-to-wallet-button>`
 * element beside it, only in an app whose angular.json sets `walletPasses`.
 */
const WALLET_PASSES_MODULE = 'AngularLynxWalletPasses';

/**
 * `<add-to-wallet-button>`, the button that offers a pass: Apple's
 * (`AddToWalletButton.swift`) in an iOS app built with angular.json's
 * `walletPasses`, and Google's (`AddToWalletButtonUI.kt`) in an Android one.
 *
 * Elsewhere (the web preview, Lynx Explorer, an app without the option) it's
 * an empty view. Unlike `<apple-sign-in-button>`, the runtime draws none of
 * its own: both companies allow only the button they supply, and there's no
 * wallet for it to add to.
 */
export const createAddToWalletButtonElement = (pageId: number): ElementRef =>
  !__WEB__ && shellHasButton(WALLET_PASSES_MODULE)
    ? __CreateElement('add-to-wallet-button', pageId)
    : __CreateView(pageId);
