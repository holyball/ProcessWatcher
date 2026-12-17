import type { ProcessWatcherAPI } from '../shared/types';

declare global {
  interface Window {
    processWatcher: ProcessWatcherAPI;
  }
}

export {};
