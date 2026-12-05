import { type ApplicationConfig } from '@angular/core';
import { provideRenderer } from '@blotch/angular-lynx';
import { checkIcon, provideIcons } from '../components/ui/icon';

export const appConfig: ApplicationConfig = {
  providers: [provideIcons({ checkIcon }), provideRenderer()],
};
