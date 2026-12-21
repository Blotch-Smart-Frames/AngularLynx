// The global props the shell sends (LynxViewController.globalProps() in
// packages/native's iOS template) that this app reads: its safe-area insets,
// and the screen the benchmark's probe adds for a launch that names one
// (App.tsx).
// Augmented on both of the interfaces: ReactLynx's useGlobalProps() returns
// its own, and lynx.__globalProps is @lynx-js/types'.
interface ShellGlobalProps {
  safeAreaTop?: number;
  safeAreaBottom?: number;
  benchScreen?: string;
}

declare module '@lynx-js/types' {
  interface GlobalProps extends ShellGlobalProps {}
}

declare module '@lynx-js/react' {
  interface GlobalProps extends ShellGlobalProps {}
}

export {};
