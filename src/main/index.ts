import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  shell,
  Tray
} from 'electron';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import type {
  MonitorConfig,
  MonitorPayload,
  RestartProcessPayload,
  TerminateResult
} from '../shared/types';
import { PRESET_WEIGHTS, severityLabel } from '../shared/scoring';
import { SlidingWindowAggregator } from '../shared/historyAggregator';
import { createPlatformCollector, getPlatformId } from './collectors';
import { restartProcessSafe, terminateProcessesBatchSafe } from './processControl';
import { probePlatformPermissions, resolveMacSettingsURL } from './permissions';

const execFileAsync = promisify(execFile);

let mainWindow: BrowserWindow | null = null;
let popoverWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let lastPopoverBlurTime = 0;

const collector = createPlatformCollector();
const historyAggregator = new SlidingWindowAggregator();
let samplingTimer: NodeJS.Timeout | null = null;
let isSampling = false;
let latestPayload: MonitorPayload | null = null;

let config: MonitorConfig = {
  refreshIntervalMs: 2000,
  isPaused: false,
  preset: 'adaptive',
  customWeights: { ...PRESET_WEIGHTS.balanced },
  trayTopCount: 6,
  historyWindowSeconds: 30
};

/**
 * Generates a crisp Retina (36x36 @2x = 18x18pt) gauge icon directly as raw BGRA/RGBA pixels
 * using `nativeImage.createFromBitmap`, guaranteeing visibility across macOS/Windows/Linux
 * without relying on SVG data URL decoding.
 */
function createTrayIcon(severity: 'low' | 'moderate' | 'high' | 'critical' = 'low'): Electron.NativeImage {
  const size = 36;
  const buf = Buffer.alloc(size * size * 4, 0);

  // On macOS, template images use black pixels + alpha and auto-adapt to light/dark menu bars.
  // On Windows/Linux, tint by severity color.
  const isMac = process.platform === 'darwin';
  let r = 0;
  let g = 0;
  let b = 0;
  if (!isMac) {
    if (severity === 'critical') {
      r = 239; g = 68; b = 68;
    } else if (severity === 'high') {
      r = 249; g = 115; b = 22;
    } else if (severity === 'moderate') {
      r = 234; g = 179; b = 8;
    } else {
      r = 56; g = 189; b = 248;
    }
  }

  const setPixel = (x: number, y: number, alpha: number) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= size || iy < 0 || iy >= size) return;
    const idx = (iy * size + ix) * 4;
    const a = Math.min(255, Math.max(0, Math.round(alpha * 255)));
    if (a > buf[idx + 3]) {
      // Electron createFromBitmap expects BGRA on macOS/Windows and RGBA on Linux;
      // for macOS black template (0,0,0) B==R==0 so both match, and on Windows swap R/B:
      if (process.platform === 'win32') {
        buf[idx] = b;
        buf[idx + 1] = g;
        buf[idx + 2] = r;
      } else {
        buf[idx] = r;
        buf[idx + 1] = g;
        buf[idx + 2] = b;
      }
      buf[idx + 3] = a;
    }
  };

  const drawThickPoint = (cx: number, cy: number, radius: number) => {
    const minX = Math.floor(cx - radius - 1);
    const maxX = Math.ceil(cx + radius + 1);
    const minY = Math.floor(cy - radius - 1);
    const maxY = Math.ceil(cy + radius + 1);
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const d = Math.hypot(x - cx, y - cy);
        if (d <= radius) {
          setPixel(x, y, 1);
        } else if (d < radius + 1) {
          setPixel(x, y, 1 - (d - radius));
        }
      }
    }
  };

  const cx = size / 2;
  const cy = size / 2 + 1.5;
  const arcRadius = 12.5;

  // Draw speedometer arc from 140deg to 400deg (leaving open bottom gap)
  for (let deg = 140; deg <= 400; deg += 1.2) {
    const rad = (deg * Math.PI) / 180;
    const x = cx + Math.cos(rad) * arcRadius;
    const y = cy + Math.sin(rad) * arcRadius;
    drawThickPoint(x, y, 1.85);
  }

  // Draw needle angled by severity
  const needleAngleDeg =
    severity === 'critical' ? 355 : severity === 'high' ? 320 : severity === 'moderate' ? 275 : 225;
  const nRad = (needleAngleDeg * Math.PI) / 180;
  for (let t = 0; t <= 9.5; t += 0.5) {
    drawThickPoint(cx + Math.cos(nRad) * t, cy + Math.sin(nRad) * t, 1.55);
  }

  // Center pivot dot
  drawThickPoint(cx, cy, 2.7);

  const img = nativeImage.createFromBitmap(buf, {
    width: size,
    height: size,
    scaleFactor: 2.0
  });
  if (isMac) {
    img.setTemplateImage(true);
  }
  return img;
}

function loadRendererRoute(win: BrowserWindow, hashRoute?: string): void {
  if (process.env.VITE_DEV_SERVER_URL) {
    const url = hashRoute
      ? `${process.env.VITE_DEV_SERVER_URL}#${hashRoute}`
      : process.env.VITE_DEV_SERVER_URL;
    void win.loadURL(url);
  } else {
    void win.loadFile(path.join(__dirname, '../../dist/index.html'), {
      hash: hashRoute
    });
  }
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1340,
    height: 840,
    minWidth: 1080,
    minHeight: 660,
    title: 'ProcessWatcher — 跨平台卡顿进程监控',
    backgroundColor: '#020617',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? { x: 14, y: 12 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  loadRendererRoute(win);

  win.on('close', (event) => {
    if (!isQuitting && process.platform === 'darwin') {
      event.preventDefault();
      win.hide();
    }
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  return win;
}

function createPopoverWindow(): BrowserWindow {
  const pop = new BrowserWindow({
    width: 430,
    height: 540,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#0f172a',
    hasShadow: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  if (process.platform === 'darwin') {
    pop.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }

  loadRendererRoute(pop, 'popover');

  pop.on('blur', () => {
    lastPopoverBlurTime = Date.now();
    if (pop.isVisible()) {
      pop.hide();
    }
  });

  pop.on('closed', () => {
    popoverWindow = null;
  });

  return pop;
}

function positionAndShowPopover(): void {
  if (!popoverWindow) {
    popoverWindow = createPopoverWindow();
  }

  const popBounds = popoverWindow.getBounds();
  const trayBounds = tray?.getBounds();
  const display = trayBounds
    ? screen.getDisplayMatching(trayBounds)
    : screen.getPrimaryDisplay();
  const workArea = display.workArea;

  let x = Math.round(workArea.x + workArea.width - popBounds.width - 12);
  let y = Math.round(workArea.y + 8);

  if (trayBounds && trayBounds.width > 0 && trayBounds.height > 0) {
    x = Math.round(trayBounds.x + trayBounds.width / 2 - popBounds.width / 2);
    // If tray is near bottom (typical Windows taskbar), open above tray; else open below tray
    const isBottomTaskbar = trayBounds.y > workArea.y + workArea.height / 2;
    if (isBottomTaskbar) {
      y = Math.round(trayBounds.y - popBounds.height - 6);
    } else {
      y = Math.round(trayBounds.y + trayBounds.height + 6);
    }
  }

  // Clamp inside screen workArea
  x = Math.max(workArea.x + 8, Math.min(x, workArea.x + workArea.width - popBounds.width - 8));
  y = Math.max(workArea.y + 8, Math.min(y, workArea.y + workArea.height - popBounds.height - 8));

  popoverWindow.setPosition(x, y, false);
  popoverWindow.show();
  popoverWindow.focus();
}

function togglePopover(): void {
  if (!popoverWindow) {
    popoverWindow = createPopoverWindow();
  }
  if (popoverWindow.isVisible()) {
    popoverWindow.hide();
    return;
  }
  // Prevent immediate reopen when user clicked the tray icon to dismiss an open popover
  if (Date.now() - lastPopoverBlurTime < 180) {
    return;
  }
  positionAndShowPopover();
  if (latestPayload) {
    popoverWindow.webContents.send('monitor:snapshot', latestPayload);
  }
}

function showMainWindow(focusPid?: number): void {
  if (popoverWindow?.isVisible()) {
    popoverWindow.hide();
  }
  if (!mainWindow) {
    mainWindow = createMainWindow();
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();

  if (focusPid !== undefined) {
    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once('did-finish-load', () => {
        mainWindow?.webContents.send('tray:selectPid', focusPid);
      });
    } else {
      mainWindow.webContents.send('tray:selectPid', focusPid);
    }
  }
}

function broadcastSnapshot(payload: MonitorPayload): void {
  for (const win of [mainWindow, popoverWindow]) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('monitor:snapshot', payload);
    }
  }
}

function broadcastConfig(nextConfig: MonitorConfig): void {
  for (const win of [mainWindow, popoverWindow]) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('monitor:configChanged', nextConfig);
    }
  }
}

function updateTrayAppearance(payload: MonitorPayload): void {
  if (!tray) return;
  const score = Math.round(payload.system.systemLagScore);
  const sev = severityLabel(payload.system.severity);

  tray.setImage(createTrayIcon(payload.system.severity));
  if (process.platform === 'darwin') {
    tray.setTitle(` ${score}`, { fontType: 'monospacedDigit' });
  }
  tray.setToolTip(`ProcessWatcher · 卡顿指数 ${score} (${sev}) — 点击打开快捷面板`);
}

function setupTray(): void {
  try {
    tray = new Tray(createTrayIcon('low'));
    if (process.platform === 'darwin') {
      tray.setTitle(' --', { fontType: 'monospacedDigit' });
    }
    tray.setToolTip('ProcessWatcher — 点击打开快捷操作面板');

    tray.on('click', () => {
      togglePopover();
    });

    tray.on('right-click', () => {
      const menu = Menu.buildFromTemplate([
        { label: '打开快捷操作面板', click: () => positionAndShowPopover() },
        { label: '打开主监控窗口', click: () => showMainWindow() },
        { type: 'separator' },
        {
          label: config.isPaused ? '恢复实时采样' : '暂停实时采样',
          click: () => {
            config = { ...config, isPaused: !config.isPaused };
            restartSamplingLoop();
            broadcastConfig(config);
            if (!config.isPaused) void sampleOnce();
          }
        },
        { type: 'separator' },
        {
          label: '退出 ProcessWatcher',
          click: () => {
            isQuitting = true;
            app.quit();
          }
        }
      ]);
      tray?.popUpContextMenu(menu);
    });
  } catch {
    tray = null;
  }
}

async function sampleOnce(): Promise<MonitorPayload> {
  if (isSampling && latestPayload) {
    return latestPayload;
  }
  isSampling = true;
  try {
    const raw = await collector.collect();
    historyAggregator.push(raw);
    const payload = historyAggregator.aggregate(config.historyWindowSeconds) ?? raw;
    latestPayload = payload;
    broadcastSnapshot(payload);
    updateTrayAppearance(payload);
    return payload;
  } finally {
    isSampling = false;
  }
}

function restartSamplingLoop(): void {
  if (samplingTimer) {
    clearInterval(samplingTimer);
    samplingTimer = null;
  }
  if (config.isPaused) return;
  samplingTimer = setInterval(() => {
    void sampleOnce();
  }, Math.max(800, config.refreshIntervalMs));
}

async function terminateProcessSafe(pid: number, force: boolean): Promise<TerminateResult> {
  if (pid <= 1 || pid === process.pid || (process.platform === 'win32' && pid === 4)) {
    return { ok: false, message: '无法终止关键系统进程或监控程序自身。' };
  }

  try {
    if (process.platform === 'win32') {
      const args = force ? ['/PID', String(pid), '/F'] : ['/PID', String(pid)];
      await execFileAsync('taskkill', args);
    } else {
      process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
    }
    setTimeout(() => void sampleOnce(), 350);
    return {
      ok: true,
      message: force
        ? `已向 PID ${pid} 发送强制结束信号。`
        : `已向 PID ${pid} 发送正常退出信号。`
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      message: `结束 PID ${pid} 失败：${msg}（可能需要管理员权限）`
    };
  }
}

function registerIPC(): void {
  ipcMain.handle('monitor:getSnapshot', async () => {
    if (latestPayload) return latestPayload;
    return sampleOnce();
  });

  ipcMain.handle('monitor:refreshNow', async () => {
    return sampleOnce();
  });

  ipcMain.handle('monitor:getConfig', async () => config);

  ipcMain.handle('monitor:updateConfig', async (_event, partial: Partial<MonitorConfig>) => {
    const prevWindow = config.historyWindowSeconds;
    config = {
      ...config,
      ...partial,
      customWeights: partial.customWeights
        ? { ...partial.customWeights }
        : config.customWeights
    };
    restartSamplingLoop();
    broadcastConfig(config);

    // Recompute immediately from buffered history if time window changed
    if (partial.historyWindowSeconds !== undefined && partial.historyWindowSeconds !== prevWindow) {
      const recomputed = historyAggregator.aggregate(config.historyWindowSeconds);
      if (recomputed) {
        latestPayload = recomputed;
        broadcastSnapshot(recomputed);
        updateTrayAppearance(recomputed);
      }
    }

    if (!config.isPaused && partial.isPaused === false) {
      void sampleOnce();
    }
    return config;
  });

  ipcMain.handle('process:terminate', async (_event, pid: number, force: boolean) => {
    return terminateProcessSafe(pid, force);
  });

  ipcMain.handle('process:terminateBatch', async (_event, pids: number[], force: boolean) => {
    const res = await terminateProcessesBatchSafe(pids, force, getPlatformId());
    if (res.succeededPids.length > 0) {
      setTimeout(() => void sampleOnce(), 350);
    }
    return res;
  });

  ipcMain.handle('process:restart', async (_event, payload: RestartProcessPayload) => {
    const res = await restartProcessSafe(payload, getPlatformId());
    if (res.ok) {
      setTimeout(() => void sampleOnce(), 600);
    }
    return res;
  });

  ipcMain.handle('process:revealInExplorer', async (_event, targetPath: string) => {
    if (!targetPath) return false;
    try {
      const appIdx = targetPath.indexOf('.app/');
      const resolved = appIdx !== -1 ? targetPath.slice(0, appIdx + 4) : targetPath;
      shell.showItemInFolder(resolved);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('process:copyToClipboard', async (_event, text: string) => {
    clipboard.writeText(text);
  });

  ipcMain.handle('permissions:check', async () => {
    const count = latestPayload?.processes.length ?? 0;
    return probePlatformPermissions(getPlatformId(), count);
  });

  ipcMain.handle(
    'permissions:openSettings',
    async (_event, target: 'macFullDiskAccess' | 'macPrivacy' | 'macLoginItems') => {
      if (process.platform !== 'darwin') return false;
      try {
        await shell.openExternal(resolveMacSettingsURL(target));
        return true;
      } catch {
        return false;
      }
    }
  );

  ipcMain.handle('window:openMain', async (_event, focusPid?: number) => {
    showMainWindow(focusPid);
  });

  ipcMain.handle('app:quit', async () => {
    isQuitting = true;
    app.quit();
  });
}

app.whenReady().then(() => {
  registerIPC();
  mainWindow = createMainWindow();
  popoverWindow = createPopoverWindow();
  setupTray();

  void sampleOnce();
  restartSamplingLoop();

  app.on('activate', () => {
    showMainWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  if (samplingTimer) {
    clearInterval(samplingTimer);
    samplingTimer = null;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

export { getPlatformId };
