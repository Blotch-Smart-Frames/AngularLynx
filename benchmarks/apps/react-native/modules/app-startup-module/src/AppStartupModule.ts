import { NativeModule, requireNativeModule } from 'expo';

declare class AppStartupModule extends NativeModule<{}> {
  /** The screen the launch asked for. The web has no such module. */
  readonly benchScreen?: string;
  reportInitiallyDrawn(): void;
  reportFullyDrawn(): void;
  reportMountStart(): void;
  reportMountEnd(): void;
}

export default requireNativeModule<AppStartupModule>('AppStartupModule');
