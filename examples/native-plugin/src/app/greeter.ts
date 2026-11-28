// This export makes the file a module, so the block below adds to
// @blotch/angular-lynx's types instead of replacing them.
export {};

declare module '@blotch/angular-lynx' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- interface required for module augmentation
  interface NativeModuleMap {
    /** The plugin in native/greeter's module. */
    Greeter: {
      greet(name: string): string;
    };
  }
}
