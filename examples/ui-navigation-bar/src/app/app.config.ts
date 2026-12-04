import {
  type ApplicationConfig,
  provideZonelessChangeDetection,
} from '@angular/core';
import { withComponentInputBinding } from '@angular/router';
import { provideRenderer, provideRouter } from '@blotch/angular-lynx';
import { routes } from './app.routes';
import {
  cameraIcon,
  ellipsisIcon,
  folderIcon,
  heartIcon,
  listChecksIcon,
  pencilIcon,
  searchIcon,
  share2Icon,
  trashIcon,
  provideIcons,
} from '../components/ui/icon';

export const appConfig: ApplicationConfig = {
  providers: [
    provideIcons({
      cameraIcon,
      ellipsisIcon,
      folderIcon,
      heartIcon,
      listChecksIcon,
      pencilIcon,
      searchIcon,
      share2Icon,
      trashIcon,
    }),
    provideZonelessChangeDetection(),
    provideRenderer(),
    // provideRouter from @blotch/angular-lynx, not @angular/router: it keeps
    // the history in memory, which the navigation bar's Back button goes
    // back through. withComponentInputBinding() hands the note screen the
    // route's :id as an input.
    provideRouter(routes, withComponentInputBinding()),
  ],
};
