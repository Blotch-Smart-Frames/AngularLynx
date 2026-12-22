import { QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { Colors } from '@/constants/colors';
import { queryClient } from '@/lib/queryClient';
import { startBusy } from '@/lib/bench';
import {
  launchPokedexBench,
  reportInitiallyDrawn,
} from '@/modules/app-startup-module';

// The busy Pokédex from the launch on (lib/bench.ts): the JavaScript
// thread's first slice runs as the root layout's module loads, before
// anything renders.
const bench = launchPokedexBench();
if (bench?.from === 'launch') startBusy(bench.busy, true);

export default function RootLayout() {
  useEffect(() => {
    requestAnimationFrame(() => {
      reportInitiallyDrawn();
    });
  }, []);

  return (
    <GestureHandlerRootView>
      <QueryClientProvider client={queryClient}>
        <Stack>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen
            name="pokemon/[id]"
            options={{
              presentation: 'formSheet',
              sheetAllowedDetents: [0.75],
              headerShown: false,
              sheetCornerRadius: 16,
              contentStyle: { backgroundColor: Colors.white },
            }}
          />
          {/* The benchmark's deep-link screens: no header, so only what they mount is on screen. */}
          <Stack.Screen name="bench/mount" options={{ headerShown: false }} />
          <Stack.Screen name="bench/tap" options={{ headerShown: false }} />
          <Stack.Screen name="bench/update" options={{ headerShown: false }} />
          <Stack.Screen name="bench/busy" options={{ headerShown: false }} />
        </Stack>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
