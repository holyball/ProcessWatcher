import React from 'react';
import {
  Activity,
  AlertTriangle,
  Clock,
  Cpu,
  HardDrive,
  MemoryStick,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Stethoscope
} from 'lucide-react';
import type {
  HistoryWindowSeconds,
  ImpactWeights,
  MemoryPressureLevel,
  PermissionReport,
  ProcessNode,
  ScoringPreset,
  SystemSnapshot
} from '../../shared/types';
import { HISTORY_WINDOW_OPTIONS } from '../../shared/historyAggregator';
import { formatBytes, formatBytesPerSec, formatPlatformName } from '../../shared/format';
import { memoryPressureLabel, SCORING_PRESETS, severityLabel } from '../../shared/scoring';

export function scoreColorHex(score: number): string {
  if (score < 20) return '#22c55e';
  if (score < 45) return '#eab308';
  if (score < 70) return '#f97316';
  return '#ef4444';
}

export function scoreTextClass(score: number): string {
  if (score < 20) return 'text-emerald-400';
  if (score < 45) return 'text-amber-400';
  if (score < 70) return 'text-orange-400';
  return 'text-rose-400';
}

export function pressureBadgeClass(pressure: MemoryPressureLevel): string {
  switch (pressure) {
    case 'normal':
      return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30';
    case 'warning':
      return 'bg-orange-500/15 text-orange-400 border-orange-500/30';
    case 'critical':
      return 'bg-rose-500/15 text-rose-400 border-rose-500/30';
    default:
      return 'bg-slate-500/15 text-slate-300 border-slate-500/30';
  }
}

interface SystemHealthHeaderProps {
  system: SystemSnapshot;
  effectiveWeights: ImpactWeights;
  preset: ScoringPreset;
  historyWindowSeconds: HistoryWindowSeconds;
  permissionReport: PermissionReport | null;
  diagnosisText: string;
  topCulprit?: ProcessNode;
  isPaused: boolean;
  isRefreshing: boolean;
  onChangeHistoryWindow: (seconds: HistoryWindowSeconds) => void;
  onTogglePause: () => void;
  onRefresh: () => void;
  onLocateTop: (pid: number) => void;
  onOpenSettings: () => void;
  onOpenPermissions: () => void;
}

export const SystemHealthHeader: React.FC<SystemHealthHeaderProps> = ({
  system,
  effectiveWeights,
  preset,
  historyWindowSeconds,
  permissionReport,
  diagnosisText,
  topCulprit,
  isPaused,
  isRefreshing,
  onChangeHistoryWindow,
  onTogglePause,
  onRefresh,
  onLocateTop,
  onOpenSettings,
  onOpenPermissions
}) => {
  const lagScore = Math.round(system.systemLagScore);
  const ringColor = scoreColorHex(system.systemLagScore);
  const circumference = 2 * Math.PI * 21;
  const dashOffset = circumference * (1 - Math.min(1, system.systemLagScore / 100));
  const presetLabel = SCORING_PRESETS.find((p) => p.id === preset)?.label ?? preset;
  const windowLabel =
    HISTORY_WINDOW_OPTIONS.find((o) => o.seconds === historyWindowSeconds)?.label ?? '30秒';
  const isMac = system.platform === 'darwin';

  return (
    <header className="border-b border-slate-800/80 bg-slate-900/90 backdrop-blur">
      {/* Top Title / Action Bar */}
      <div
        className={`app-drag-region flex items-center justify-between px-4 py-2 border-b border-slate-800/60 ${
          isMac ? 'pl-20' : ''
        }`}
      >
        <div className="flex items-center gap-2.5">
          <Activity className="w-4 h-4 text-sky-400" />
          <span className="font-semibold text-sm tracking-tight text-slate-100">
            ProcessWatcher
          </span>
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700/70">
            {formatPlatformName(system.platform)} · {system.hostname}
          </span>
        </div>

        <div className="app-no-drag flex items-center gap-2">
          {/* Sliding History Window Selector */}
          <div
            className="flex items-center gap-1 bg-slate-950/80 px-1.5 py-0.5 rounded-lg border border-slate-800"
            title="选择卡顿评估的历史滑动时间窗口（时间衰减均值 + P90 峰值融合），避免单次瞬时抖动误报"
          >
            <Clock className="w-3 h-3 text-slate-400 ml-1" />
            {HISTORY_WINDOW_OPTIONS.map((opt) => (
              <button
                key={opt.seconds}
                onClick={() => onChangeHistoryWindow(opt.seconds)}
                className={`px-2 py-0.5 rounded text-[11px] transition cursor-pointer ${
                  historyWindowSeconds === opt.seconds
                    ? 'bg-sky-500/20 text-sky-300 font-medium'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            onClick={onTogglePause}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700/80 transition cursor-pointer"
          >
            {isPaused ? <Play className="w-3.5 h-3.5 text-emerald-400" /> : <Pause className="w-3.5 h-3.5 text-amber-400" />}
            {isPaused ? '恢复' : '暂停'}
          </button>

          <button
            onClick={onRefresh}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700/80 transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-sky-400' : ''}`} />
            刷新
          </button>

          <button
            onClick={onOpenPermissions}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border transition cursor-pointer ${
              permissionReport?.hasCriticalIssue
                ? 'bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border-rose-500/45'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700/80'
            }`}
            title="查看当前系统权限自检结果与授权引导"
          >
            {permissionReport?.hasCriticalIssue ? (
              <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            )}
            {permissionReport?.hasCriticalIssue ? '权限受限' : '权限引导'}
          </button>

          <button
            onClick={onOpenSettings}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 transition cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            权重与公式
          </button>
        </div>
      </div>

      {/* 4 Metric Cards */}
      <div className="px-4 pt-3 pb-2.5 space-y-2.5">
        <div className="grid grid-cols-12 gap-3">
          {/* Lag Score Card */}
          <div className="col-span-3 flex items-center gap-3 p-3 rounded-xl bg-slate-950/70 border border-slate-800/80">
            <div className="relative w-12 h-12 shrink-0">
              <svg viewBox="0 0 50 50" className="w-full h-full -rotate-90">
                <circle
                  cx="25"
                  cy="25"
                  r="21"
                  fill="none"
                  stroke="rgba(148,163,184,0.15)"
                  strokeWidth="5"
                />
                <circle
                  cx="25"
                  cy="25"
                  r="21"
                  fill="none"
                  stroke={ringColor}
                  strokeWidth="5"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={dashOffset}
                  style={{ transition: 'stroke-dashoffset 0.35s ease' }}
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-sm font-bold tabular-nums leading-none">{lagScore}</span>
                <span className="text-[9px] text-slate-400 mt-0.5">指数</span>
              </div>
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <span>设备卡顿状态</span>
                {historyWindowSeconds > 0 && (
                  <span className="text-[9.5px] px-1.5 py-0.2 rounded bg-sky-500/15 text-sky-300 tabular-nums">
                    {windowLabel}
                  </span>
                )}
              </div>
              <div className="flex items-baseline gap-2">
                <span className={`text-sm font-semibold ${scoreTextClass(system.systemLagScore)}`}>
                  {severityLabel(system.severity)}
                </span>
                {historyWindowSeconds > 0 && system.instantSystemLagScore !== undefined && (
                  <span className="text-[10px] text-slate-500 tabular-nums">
                    瞬时 {Math.round(system.instantSystemLagScore)}
                  </span>
                )}
              </div>
              <div className="text-[10px] text-slate-400 truncate mt-0.5 tabular-nums">
                {historyWindowSeconds > 0
                  ? `${presetLabel} · ${system.windowSampleCount ?? 1} 次采样`
                  : `策略: ${presetLabel}`}
              </div>
            </div>
          </div>

          {/* CPU Card */}
          <div className="col-span-3 flex flex-col justify-between p-3 rounded-xl bg-slate-950/70 border border-slate-800/80">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs text-slate-400">
                <Cpu className="w-3.5 h-3.5 text-sky-400" />
                CPU 负载
              </span>
              <span className="text-sm font-semibold tabular-nums text-slate-100">
                {system.cpuTotalPercent.toFixed(1)}%
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden flex my-1.5">
              <div
                className="bg-sky-500 h-full transition-all duration-300"
                style={{ width: `${Math.min(100, system.cpuUserPercent)}%` }}
              />
              <div
                className="bg-rose-500/85 h-full transition-all duration-300"
                style={{
                  width: `${Math.min(100 - Math.min(100, system.cpuUserPercent), system.cpuSystemPercent)}%`
                }}
              />
            </div>
            <div className="flex items-center justify-between text-[10px] text-slate-400 tabular-nums">
              <span>
                用户 {Math.round(system.cpuUserPercent)}% · 系统 {Math.round(system.cpuSystemPercent)}%
              </span>
              <span>
                {system.logicalCoreCount} 核
                {system.loadAverage1m > 0 ? ` · Load ${system.loadAverage1m.toFixed(1)}` : ''}
              </span>
            </div>
          </div>

          {/* Memory & Pressure Card */}
          <div className="col-span-3 flex flex-col justify-between p-3 rounded-xl bg-slate-950/70 border border-slate-800/80">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs text-slate-400">
                <MemoryStick className="w-3.5 h-3.5 text-violet-400" />
                内存与压力
              </span>
              <span
                className={`text-[10px] font-medium px-2 py-0.5 rounded-full border ${pressureBadgeClass(system.memoryPressure)}`}
              >
                压力: {memoryPressureLabel(system.memoryPressure)}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden my-1.5">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${Math.min(100, system.memoryUsedRatio * 100)}%`,
                  backgroundColor:
                    system.memoryPressure === 'critical'
                      ? '#ef4444'
                      : system.memoryPressure === 'warning'
                        ? '#f97316'
                        : '#8b5cf6'
                }}
              />
            </div>
            <div className="flex items-center justify-between text-[10px] text-slate-400 tabular-nums gap-2">
              <span className="truncate">
                {formatBytes(system.usedMemoryBytes)} / {formatBytes(system.totalMemoryBytes)}
              </span>
              <span
                className={`shrink-0 ${system.swapUsedBytes > 1_073_741_824 ? 'text-orange-400' : ''}`}
              >
                Swap {formatBytes(system.swapUsedBytes)}
              </span>
            </div>
          </div>

          {/* Disk I/O & Active Weights Card */}
          <div className="col-span-3 flex flex-col justify-between p-3 rounded-xl bg-slate-950/70 border border-slate-800/80">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs text-slate-400">
                <HardDrive className="w-3.5 h-3.5 text-teal-400" />
                磁盘 I/O 与进程
              </span>
              <span className="text-[11px] text-slate-300 tabular-nums font-medium">
                {system.processCount} 进程
              </span>
            </div>
            <div className="flex items-center gap-4 my-1">
              <div>
                <div className="text-[9px] text-slate-500">读取</div>
                <div className="text-xs font-semibold tabular-nums text-slate-200">
                  {formatBytesPerSec(system.totalDiskReadBytesPerSec)}
                </div>
              </div>
              <div>
                <div className="text-[9px] text-slate-500">写入</div>
                <div className="text-xs font-semibold tabular-nums text-slate-200">
                  {formatBytesPerSec(system.totalDiskWriteBytesPerSec)}
                </div>
              </div>
            </div>
            <div className="text-[10px] text-slate-400 tabular-nums truncate">
              权重: CPU {Math.round(effectiveWeights.cpu * 100)}% · 内存{' '}
              {Math.round(effectiveWeights.memory * 100)}% · I/O{' '}
              {Math.round(effectiveWeights.diskIO * 100)}% · 唤醒{' '}
              {Math.round(effectiveWeights.responsiveness * 100)}%
            </div>
          </div>
        </div>

        {/* Live Diagnosis Banner */}
        <div
          className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border text-xs"
          style={{
            backgroundColor: `${ringColor}14`,
            borderColor: `${ringColor}38`
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            {system.systemLagScore >= 45 ? (
              <AlertTriangle className="w-4 h-4 shrink-0 text-orange-400" />
            ) : (
              <Stethoscope className="w-4 h-4 shrink-0 text-emerald-400" />
            )}
            <span className="text-slate-200 truncate">{diagnosisText}</span>
          </div>
          {topCulprit && (
            <button
              onClick={() => onLocateTop(topCulprit.sample.pid)}
              className="shrink-0 px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-900/80 hover:bg-slate-800 text-slate-100 border border-slate-700/80 transition cursor-pointer"
            >
              定位进程
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
