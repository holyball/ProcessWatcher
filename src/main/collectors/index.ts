import type { MonitorPayload, PlatformId } from '../../shared/types';
import { DarwinCollector } from './darwin';
import { LinuxCollector } from './linux';
import { Win32Collector } from './win32';

export interface PlatformCollector {
  collect(): Promise<MonitorPayload>;
}

export function getPlatformId(): PlatformId {
  if (process.platform === 'darwin') return 'darwin';
  if (process.platform === 'win32') return 'win32';
  if (process.platform === 'linux') return 'linux';
  return 'other';
}

export function createPlatformCollector(): PlatformCollector {
  switch (process.platform) {
    case 'darwin':
      return new DarwinCollector();
    case 'win32':
      return new Win32Collector();
    default:
      return new LinuxCollector();
  }
}
