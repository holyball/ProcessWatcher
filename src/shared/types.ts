export type PlatformId = 'darwin' | 'win32' | 'linux' | 'other';

export type MemoryPressureLevel = 'normal' | 'warning' | 'critical' | 'unknown';

export type LagSeverity = 'low' | 'moderate' | 'high' | 'critical';

export type ImpactDimension = 'cpu' | 'memory' | 'diskIO' | 'responsiveness';

export type ScoringPreset =
  | 'adaptive'
  | 'balanced'
  | 'cpuFocus'
  | 'memoryFocus'
  | 'ioFocus'
  | 'custom';

export type ProcessState =
  | 'running'
  | 'sleeping'
  | 'uninterruptible'
  | 'stopped'
  | 'zombie'
  | 'unknown';

export type ProcessSortKey =
  | 'impactScore'
  | 'cpu'
  | 'memory'
  | 'diskIO'
  | 'wakeups'
  | 'childCount'
  | 'name';

export type MetricScope = 'subtree' | 'selfOnly';

export type ProcessViewMode = 'tree' | 'flat';

export type OrphanConfidence = 'high' | 'uncertain';

export interface ImpactWeights {
  cpu: number;
  memory: number;
  diskIO: number;
  responsiveness: number;
}

export interface ImpactBreakdown {
  cpuScore: number;            // 0..100
  memoryScore: number;         // 0..100
  diskIOScore: number;         // 0..100
  responsivenessScore: number; // 0..100
  effectiveWeights: ImpactWeights;
  weightedMean: number;        // 0..100
  peakBottleneck: number;      // 0..100
  totalScore: number;          // 0..100
  dominantDimension: ImpactDimension;
  severity: LagSeverity;
}

export type HistoryWindowSeconds = 0 | 15 | 30 | 60 | 180;

export interface SystemSnapshot {
  timestamp: number;
  platform: PlatformId;
  hostname: string;
  osRelease: string;
  logicalCoreCount: number;
  physicalCoreCount: number;

  /** Active historical aggregation window in seconds (0 = realtime instantaneous). */
  windowSeconds?: HistoryWindowSeconds;
  /** Number of raw samples aggregated inside the current window. */
  windowSampleCount?: number;

  cpuUserPercent: number;
  cpuSystemPercent: number;
  cpuIdlePercent: number;
  cpuTotalPercent: number;
  /** Raw latest-tick CPU % before historical window smoothing. */
  instantCpuTotalPercent?: number;

  totalMemoryBytes: number;
  usedMemoryBytes: number;
  activeMemoryBytes: number;
  wiredMemoryBytes: number;
  compressedMemoryBytes: number;
  freeMemoryBytes: number;
  swapUsedBytes: number;
  swapTotalBytes: number;
  memoryUsedRatio: number;
  memoryPressure: MemoryPressureLevel;

  loadAverage1m: number;
  loadAverage5m: number;
  loadAverage15m: number;

  totalDiskReadBytesPerSec: number;
  totalDiskWriteBytesPerSec: number;
  processCount: number;

  systemLagScore: number;
  /** Raw latest-tick lag score before historical window smoothing. */
  instantSystemLagScore?: number;
  severity: LagSeverity;
}

export interface ProcessSample {
  pid: number;
  ppid: number;
  user: string;
  name: string;
  command: string;
  executablePath: string;
  tty?: string;
  /** Whether the OS init supervisor (macOS launchd / Linux systemd) officially owns this process. */
  managedByInit?: boolean;
  state: ProcessState;
  isSystemProcess: boolean;

  cpuPercent: number;               // Windowed effective CPU% (100% = 1 logical core)
  memoryFootprintBytes: number;     // Windowed effective memory footprint
  residentMemoryBytes: number;      // RSS
  diskReadBytesPerSec: number;
  diskWriteBytesPerSec: number;
  idleWakeupsPerSec: number;        // Wakeups/s (macOS) or context switches/s (Linux) or page faults/s (Win)
  pageInsPerSec: number;
  threadCount: number;
  /** Raw latest-tick values preserved for inspection alongside windowed metrics. */
  instantCpuPercent?: number;
  instantMemoryFootprintBytes?: number;
  /** Number of samples this PID was observed in the current window. */
  sampleCountInWindow?: number;
}

export interface ProcessNode {
  sample: ProcessSample;
  selfImpact: ImpactBreakdown;
  treeImpact: ImpactBreakdown;
  isOrphan: boolean;
  orphanConfidence?: OrphanConfidence;
  orphanReason?: string;
  treeOrphanCount: number;

  treeCPUPercent: number;
  treeMemoryBytes: number;
  treeDiskReadBytesPerSec: number;
  treeDiskWriteBytesPerSec: number;
  treeWakeupsPerSec: number;
  treePageInsPerSec: number;
  treeThreadCount: number;
  descendantCount: number;

  children: ProcessNode[];
}

export interface HistoryPoint {
  timestamp: number;
  impactScore: number;
  cpuPercent: number;
  memoryMB: number;
  diskMBPerSec: number;
}

export interface MonitorPayload {
  system: SystemSnapshot;
  processes: ProcessSample[];
}

export interface MonitorConfig {
  refreshIntervalMs: number;
  isPaused: boolean;
  preset: ScoringPreset;
  customWeights: ImpactWeights;
  trayTopCount: number;
  historyWindowSeconds: HistoryWindowSeconds;
}

export interface TerminateResult {
  ok: boolean;
  message: string;
}

export interface BatchTerminateResult {
  ok: boolean;
  succeededPids: number[];
  failed: Array<{ pid: number; reason: string }>;
  message: string;
}

export type RestartResult = TerminateResult;

export interface RestartProcessPayload {
  pid: number;
  name: string;
  executablePath: string;
  command: string;
  isSystemProcess: boolean;
  force: boolean;
}

export type PermissionStatus = 'granted' | 'limited' | 'denied';

export interface PermissionCheckItem {
  id: 'processCollection' | 'detailedMetrics' | 'fullDiskAccess' | 'elevatedControl';
  title: string;
  status: PermissionStatus;
  required: boolean;
  summary: string;
  guidance: string;
  settingsTarget?: 'macFullDiskAccess' | 'macPrivacy' | 'macLoginItems';
}

export interface PermissionReport {
  platform: PlatformId;
  checkedAt: number;
  hasCriticalIssue: boolean;
  hasOptionalLimit: boolean;
  isElevated: boolean;
  items: PermissionCheckItem[];
}

export interface ProcessWatcherAPI {
  getSnapshot: () => Promise<MonitorPayload>;
  onSnapshot: (callback: (payload: MonitorPayload) => void) => () => void;
  getConfig: () => Promise<MonitorConfig>;
  onConfigChanged: (callback: (config: MonitorConfig) => void) => () => void;
  updateConfig: (partial: Partial<MonitorConfig>) => Promise<MonitorConfig>;
  refreshNow: () => Promise<MonitorPayload>;
  terminateProcess: (pid: number, force: boolean) => Promise<TerminateResult>;
  terminateProcessesBatch: (pids: number[], force: boolean) => Promise<BatchTerminateResult>;
  restartProcess: (payload: RestartProcessPayload) => Promise<RestartResult>;
  revealInExplorer: (targetPath: string) => Promise<boolean>;
  copyToClipboard: (text: string) => Promise<void>;
  checkPermissions: () => Promise<PermissionReport>;
  openSystemPermissionSettings: (
    target: 'macFullDiskAccess' | 'macPrivacy' | 'macLoginItems'
  ) => Promise<boolean>;
  openMainWindow: (focusPid?: number) => Promise<void>;
  quitApp: () => Promise<void>;
  onSelectPidFromTray: (callback: (pid: number) => void) => () => void;
  getPlatform: () => PlatformId;
}
