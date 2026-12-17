import type { RsbuildPluginAPI } from '@rsbuild/core';

/** Which thread's script a setup list is for, as Lynx's plugin passes it. */
type SetupListContext = { isMainThread: boolean };

/**
 * The options of Lynx's `LynxCacheEventsPlugin` this reads: its transformer
 * of the setup list, each entry of which is the source of one cache. Lynx
 * calls it once per thread, with the thread in `context`.
 */
type CacheEventsOptions = {
  setupListTransformer?: (
    setupList: string[],
    context: SetupListContext,
  ) => string[];
};

/** The id `@lynx-js/rsbuild-plugin` registers Lynx's cache-events plugin by. */
const CACHE_EVENTS_PLUGIN = 'lynx:cache-events';

/** The main-thread entry of the setup list that caches `renderPage`. */
const RENDER_PAGE_CACHE = /\bname:\s*'renderPage'/;

/**
 * The setup list without the main thread's `renderPage` cache. A background
 * script's list holds none, so it's left as it is.
 *
 * @param setupList - The setup list, as Lynx's plugin writes it.
 * @returns The setup list without the `renderPage` cache.
 */
export const withoutRenderPageCache = (setupList: string[]): string[] =>
  setupList.filter((setup) => !RENDER_PAGE_CACHE.test(setup));

/**
 * Lets the app's entry use a top-level `await`, as in
 * `await bootstrapApplication(App, appConfig)`, by taking the main thread's
 * `renderPage` cache out of Lynx's cache-events plugin.
 *
 * A top-level `await` makes the entry an async module, and for one of those
 * Lynx's plugin holds the engine's `renderPage()` call back until the entry's
 * promise settles, then replays it. That's there for ReactLynx, which installs
 * its `renderPage` late. But the entry's promise is the bootstrap's, and
 * `bootstrapApplication()` waits for `renderPage()` before it draws (`pageReady`
 * in the runtime), so neither ever came: the app drew a blank page, with no
 * error.
 *
 * The runtime doesn't need the cache: it defines `renderPage` as the main
 * thread's script loads, ahead of the entry's first `await`, and `pageReady`
 * keeps the call for a bootstrap that comes later. So the call now reaches it
 * as it does for an entry without a top-level `await`, within the engine's
 * call and its first-screen flush. The `processData` passthrough the plugin
 * installs beside it stays: the runtime replaces it as it loads.
 *
 * @param api - The plugin API.
 */
export const applyRenderPageWithoutCache = (api: RsbuildPluginAPI): void => {
  api.modifyBundlerChain({
    // After `@lynx-js/rsbuild-plugin` registers its plugins.
    order: 'post',
    handler: (chain) => {
      if (!chain.plugins.has(CACHE_EVENTS_PLUGIN)) return;
      chain.plugin(CACHE_EVENTS_PLUGIN).tap((args: unknown[]) => {
        const [options = {}] = args as [CacheEventsOptions?];
        const transform = options.setupListTransformer;
        return [
          {
            ...options,
            // The context goes on to a transformer already set, which may
            // read it (Lynx documents per-thread transformers), and only the
            // main thread's list loses its renderPage cache.
            setupListTransformer: (
              setupList: string[],
              context: SetupListContext,
            ) => {
              const list = transform
                ? transform(setupList, context)
                : setupList;
              return context.isMainThread ? withoutRenderPageCache(list) : list;
            },
          },
        ];
      });
    },
  });
};
