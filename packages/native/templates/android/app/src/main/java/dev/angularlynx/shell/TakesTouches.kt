package dev.angularlynx.shell

import com.lynx.tasm.behavior.ui.LynxBaseUI

/**
 * Whether Lynx would give the element a touch: neither it nor an element around
 * it has `user-interaction-enabled` off. Only Lynx knows of that attribute, so
 * TalkBack and a keyboard press a native button in it all the same, and an
 * element that sends its own `tap` for such a press asks this first.
 *
 * What's shown apart from the page gets its touches without asking the elements
 * around it, and `<overlay>` always says that it takes none.
 *
 * `<pay-button>` and `<add-to-wallet-button>` ask it, so the generator keeps
 * this file only in an app whose angular.json sets `pay` or `walletPasses`.
 */
internal fun LynxBaseUI.takesTouches(): Boolean =
    generateSequence(this) { it.parentBaseUI }
        .takeWhile { !it.isOverlay && (it as? HostElementUI)?.isShowingChildrenElsewhere != true }
        .all { it.isUserInteractionEnabled }
