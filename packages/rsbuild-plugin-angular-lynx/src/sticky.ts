import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RsbuildPluginAPI } from '@lynx-js/rspeedy';
import type { PluginCreator } from 'postcss';

/**
 * The rule that makes every `scroll-view` and `list-item` a stacking context,
 * so the `z-index` a sticky element gets keeps it in them (see the file and
 * `stickyForLynx`). Only the native bundle gets it, ahead of the app's own
 * stylesheets, so an app's own rule for them wins a tie.
 */
export const STACKING_CONTEXTS_STYLESHEET = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  './styles/stacking-contexts.css',
);

/**
 * The `z-index` a sticky element gets when its rule sets none. A copy of
 * `STICKY_Z_INDEX` in the runtime's lynx-element/sticky.ts, which gives it
 * to inline styles and which this package can't import (it runs in Node, the
 * runtime in Lynx), kept the same by a test.
 */
export const STICKY_Z_INDEX = '1';

/** A `position` value that makes the element sticky, `!important` or not. */
const STICKY = /^\s*sticky\s*(?:!\s*important\s*)?$/i;

/**
 * A PostCSS plugin that gives each rule setting `position: sticky` a
 * `z-index` when it sets none, so that what comes after the sticky element
 * draws on Android (issue #1291).
 *
 * Lynx moves a sticky element's view into the scroll view it sticks in
 * (`enableNewSticky`, which every bundle turns on), but still counts it among
 * its old parent's views when it works out where the next sibling's view
 * goes, so it asks for a place past the end. Android then throws
 * (`IndexOutOfBoundsException` in `UIGroup.onInsertChild`) and drops the view:
 * nothing after the sticky element in the same parent draws. iOS draws them.
 *
 * Lynx's count skips an element with a `z-index` other than 0
 * (`GetUIIndexForChildForFiber` in core/renderer/dom/element_container.cc,
 * Lynx 4.1.0, and still on its main branch), and puts its view in the
 * nearest stacking context instead. That's the page unless something closer
 * is one, and in the page the element neither scrolls nor sticks: it stays
 * where it was drawn. So the native bundle also makes every `scroll-view` and
 * `list-item` a stacking context (styles/stacking-contexts.css), and the
 * element's view stays in its scroll view, where it sticks as before, or in
 * its list item, where Lynx has no sticky and it scrolls with the item.
 * Checked on an API 34 emulator and the iOS Simulator: sticky headers, the
 * scroll view's children or nested deeper, stick and hand over to the next
 * one as before, and the rows after them draw.
 *
 * Lynx already draws a sticky element over the scroll view's other content,
 * since its view is the scroll view's last, so `1` keeps that. A rule that
 * sets its own `z-index` keeps it. One set in another rule for the same
 * element still loses to this one where this rule wins the cascade, so set it
 * in the rule that sets `position: sticky`.
 *
 * It applies in every environment, so the web preview stacks the element as
 * the app does: on the web a sticky element without a `z-index` draws under
 * the positioned elements after it.
 */
export const stickyForLynx: PluginCreator<void> = () => ({
  postcssPlugin: 'angular-lynx-sticky',
  Declaration: {
    position(declaration) {
      const rule = declaration.parent;
      if (rule?.type !== 'rule' || !STICKY.test(declaration.value)) return;
      let zIndex = false;
      rule.each((node) => {
        if (node.type === 'decl' && node.prop.toLowerCase() === 'z-index') {
          zIndex = true;
        }
      });
      if (!zIndex) {
        declaration.cloneAfter({
          prop: 'z-index',
          value: STICKY_Z_INDEX,
          // A rule's `!important` z-index would beat the app's own in
          // another rule, which a plain one leaves to the cascade.
          important: false,
        });
      }
    },
  },
});
stickyForLynx.postcss = true;

/**
 * Adds `stickyForLynx` to every environment's PostCSS plugins.
 */
export const applySticky = (api: RsbuildPluginAPI): void => {
  api.modifyRsbuildConfig((config, { mergeRsbuildConfig }) =>
    mergeRsbuildConfig(config, {
      tools: {
        postcss: (_options, { addPlugins }) => {
          addPlugins(stickyForLynx());
        },
      },
    }),
  );
};
