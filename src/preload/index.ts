import { contextBridge, ipcRenderer } from 'electron';
import type {
  MonitorConfig,
  MonitorPayload,
  PlatformId,
  ProcessWatcherAPI,
  RestartProcessPayload
} from '../shared/types';

const platform: PlatformId =
  process.platform === 'darwin'
    ? 'darwin'
    : process.platform === 'win32'
      ? 'win32'
      : process.platform === 'linux'
        ? 'linux'
        : 'other';

const api: ProcessWatcherAPI = {
  getSnapshot: () => ipcRenderer.invoke('monitor:getSnapshot'),
  onSnapshot: (callback: (payload: MonitorPayload) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: MonitorPayload) => {
      callback(payload);
    };
    ipcRenderer.on('monitor:snapshot', listener);
    return () => ipcRenderer.removeListener('monitor:snapshot', listener);
  },
  getConfig: () => ipcRenderer.invoke('monitor:getConfig'),
  onConfigChanged: (callback: (config: MonitorConfig) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, cfg: MonitorConfig) => {
      callback(cfg);
    };
    ipcRenderer.on('monitor:configChanged', listener);
    return () => ipcRenderer.removeListener('monitor:configChanged', listener);
  },
  updateConfig: (partial: Partial<MonitorConfig>) =>
    ipcRenderer.invoke('monitor:updateConfig', partial),
  refreshNow: () => ipcRenderer.invoke('monitor:refreshNow'),
  terminateProcess: (pid: number, force: boolean) =>
    ipcRenderer.invoke('process:terminate', pid, force),
  terminateProcessesBatch: (pids: number[], force: boolean) =>
    ipcRenderer.invoke('process:terminateBatch', pids, force),
  restartProcess: (payload: RestartProcessPayload) =>
    ipcRenderer.invoke('process:restart', payload),
  revealInExplorer: (targetPath: string) =>
    ipcRenderer.invoke('process:revealInExplorer', targetPath),
  copyToClipboard: (text: string) => ipcRenderer.invoke('process:copyToClipboard', text),
  checkPermissions: () => ipcRenderer.invoke('permissions:check'),
  openSystemPermissionSettings: (target: 'macFullDiskAccess' | 'macPrivacy' | 'macLoginItems') =>
    ipcRenderer.invoke('permissions:openSettings', target),
  openMainWindow: (focusPid?: number) => ipcRenderer.invoke('window:openMain', focusPid),
  quitApp: () => ipcRenderer.invoke('app:quit'),
  onSelectPidFromTray: (callback: (pid: number) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, pid: number) => {
      callback(pid);
    };
    ipcRenderer.on('tray:selectPid', listener);
    return () => ipcRenderer.removeListener('tray:selectPid', listener);
  },
  getPlatform: () => platform
};

contextBridge.exposeInMainWorld('processWatcher', api);
