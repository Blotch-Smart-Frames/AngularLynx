import { useEffect, useState } from '@lynx-js/react';
import { QueryClientProvider } from '@tanstack/react-query';

import './App.css';
import { TabBar } from './components/TabBar';
import { HandlerContext, handlerOf } from './lib/bench';
import { queryClient } from './lib/queryClient';
import { shell } from './lib/shell';
import { useNavigation } from './navigation';
import BenchBusy from './screens/BenchBusy';
import BenchMount from './screens/BenchMount';
import BenchTap from './screens/BenchTap';
import BenchUpdate from './screens/BenchUpdate';
import Favorites from './screens/Favorites';
import Index from './screens/Index';
import PokemonScreen from './screens/PokemonScreen';

/**
 * A benchmark screen and its query, e.g. `mount?kind=view&count=1500`.
 * Parsed by hand: URLSearchParams isn't on Lynx's threads.
 */
const parseBenchScreen = (value: string) => {
  if (!value) return null;
  const [name = '', query = ''] = value.split('?');
  const params: Record<string, string> = {};
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const [key = '', param = ''] = pair.split('=');
    params[decodeURIComponent(key)] = decodeURIComponent(param);
  }
  return { name, params };
};

/**
 * The screen to open on instead of the tabs, or null for them; one with no
 * name, such as `?handler=main-thread`, opens the tabs with those handlers
 * (HandlerContext). The launch's comes first: the harnesses name it as they
 * launch the app (BENCH_SCREEN in its environment on iOS, the
 * `debug.bench.screen` system property on Android), and the benchmark's probe
 * hands it to the page as the `benchScreen` global prop
 * (harness/probe/BenchProbe.m and .java, "Screen"), so one build opens on
 * every screen. Without it, the build's (BENCH_SCREEN in lynx.config.ts), for
 * a launch with nothing to say which. Read as the app first renders, on each
 * thread: both have the global props by then, and render the same screen.
 */
const launchScreen = () =>
  parseBenchScreen(lynx.__globalProps.benchScreen || process.env.BENCH_SCREEN);

export function App() {
  const [benchScreen] = useState(launchScreen);
  // The shell keeps a copy of the launch screen over the page until the app
  // says its first screen is drawn, as AngularLynx's LynxSplashScreen does
  // after its first flush. ReactLynx's first screen is drawn by the main
  // thread before this runs, so the first effect is that moment. The
  // original's equivalent is its TTID report from the root layout.
  useEffect(() => {
    shell().AngularLynxShell?.hideSplashScreen();
  }, []);

  if (benchScreen?.name === 'mount') {
    return <BenchMount params={benchScreen.params} />;
  }
  if (benchScreen?.name === 'tap') {
    return <BenchTap params={benchScreen.params} />;
  }
  if (benchScreen?.name === 'update') {
    return <BenchUpdate params={benchScreen.params} />;
  }
  if (benchScreen?.name === 'busy') {
    return <BenchBusy params={benchScreen.params} />;
  }
  // `pokedex` is the Pokédex itself, with the benchmark's row markers and
  // busy slices (lib/bench.ts, pokedexBench): the tabs, below.

  return (
    <HandlerContext.Provider value={handlerOf(benchScreen?.params ?? {})}>
      <QueryClientProvider client={queryClient}>
        <Tabs />
      </QueryClientProvider>
    </HandlerContext.Provider>
  );
}

function Tabs() {
  const tab = useNavigation((state) => state.tab);
  const detailId = useNavigation((state) => state.detailId);
  // React Navigation's tabs mount a screen the first time it's shown and
  // keep it mounted after, hidden while another tab is shown.
  const [favoritesMounted, setFavoritesMounted] = useState(false);
  if (tab === 'favorites' && !favoritesMounted) {
    setFavoritesMounted(true);
  }

  return (
    <view className="app">
      <view className="screens">
        <view
          className="fill"
          style={tab === 'index' ? undefined : { display: 'none' }}
        >
          <Index />
        </view>
        {(favoritesMounted || tab === 'favorites') && (
          <view
            className="fill"
            style={tab === 'favorites' ? undefined : { display: 'none' }}
          >
            <Favorites />
          </view>
        )}
      </view>
      <TabBar />
      {detailId && <PokemonScreen key={detailId} id={detailId} />}
    </view>
  );
}
