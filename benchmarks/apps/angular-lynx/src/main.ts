// First, so it runs before the runtime's modules: in a rows build it wraps
// Lynx's element functions to time Angular Native's benchmark (see
// screens/rows.ts), and does nothing in any other.
import './app/data/rows-instrument';
import { bootstrapApplication } from '@blotch/angular-lynx';
import { App } from './app/app';
import { appConfig } from './app/app.config';

bootstrapApplication(App, appConfig);
