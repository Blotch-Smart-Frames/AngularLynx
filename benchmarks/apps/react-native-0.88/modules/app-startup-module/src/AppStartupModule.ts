import { NativeModule, requireNativeModule } from 'expo';

declare class AppStartupModule extends NativeModule<{}> {
  /** iOS only: the screen the launch asked for (ios/AppStartupModule.swift). */
  readonly benchScreen?: string;
  reportInitiallyDrawn(): void;
  reportFullyDrawn(): void;
  reportMountStart(): void;
  reportMountEnd(): void;
}

export default requireNativeModule<AppStartupModule>('AppStartupModule');
