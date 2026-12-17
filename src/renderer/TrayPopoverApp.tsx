import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ExternalLink,
  Ghost,
  OctagonX,
  Pause,
  Play,
  Power,
  RefreshCw,
  RotateCw,
  Trash2,
  XCircle
} from 'lucide-react';
import type { MonitorConfig, MonitorPayload, ProcessNode } from '../shared/types';
import { buildProcessTree } from '../shared/processTree';
import {
  dimensionShortTag,
  memoryPressureLabel,
  PRESET_WEIGHTS,
  severityLabel
} from '../shared/scoring';
import { HISTORY_WINDOW_OPTIONS } from '../shared/historyAggregator';
import { formatBytes, formatCPU } from '../shared/format';
import {
  scoreColorHex,
  scoreTextClass
} from './components/SystemHealthHeader';

const TOP_COUNT_OPTIONS = [5, 6, 8, 10];

export const TrayPopoverApp: React.FC = () => {
  const [payload, setPayload] = useState<MonitorPayload | null>(null);
  const [config, setConfig] = useState<MonitorConfig>({
    refreshIntervalMs: 2000,
    isPaused: false,
    preset: 'adaptive',
    customWeights: { ...PRESET_WEIGHTS.balanced },
    trayTopCount: 6,
    historyWindowSeconds: 30
  });
  const [onlyOrphans, setOnlyOrphans] = useState<boolean>(false);
  const [confirmAction, setConfirmAction] = useState<
    { pid: number; name: string; kind: 'kill'; force: boolean }
    | { pid: number; name: string; kind: 'restart' }
    | null
  >(null);
  const [restartingPid, setRestartingPid] = useState<number | null>(null);
  const [confirmCleanOrphans, setConfirmCleanOrphans] = useState<boolean>(false);
  const [isCleaningOrphans, setIsCleaningOrphans] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  useEffect(() => {
    const api = window.processWatcher;
    if (!api) return;

    void api.getSnapshot().then((snap) => {
      if (snap) setPayload(snap);
    });
    void api.getConfig().then((cfg) => {
      if (cfg) setConfig(cfg);
    });

    const offSnap = api.onSnapshot((snap) => setPayload(snap));
    const offCfg = api.onConfigChanged((cfg) => setConfig(cfg));
    return () => {
      offSnap();
      offCfg();
    };
  }, []);

  useEffect(() => {
    if (!feedback) return;
    const t = setTimeout(() => setFeedback(null), 2800);
    return () => clearTimeout(t);
  }, [feedback]);

  const treeResult = useMemo(() => {
    if (!payload) return null;
    return buildProcessTree({
      samples: payload.processes,
      system: payload.system,
      preset: config.preset,
      customWeights: config.customWeights,
      flattenInitRoot: true,
      sortBy: 'impactScore',
      scope: 'subtree',
      ascending: false
    });
  }, [payload, config.preset, config.customWeights]);

  const orphanNodes = useMemo(() => {
    if (!treeResult) return [];
    return Array.from(treeResult.nodesByPid.values())
      .filter((n) => n.isOrphan)
      .sort((a, b) => b.treeImpact.totalScore - a.treeImpact.totalScore);
  }, [treeResult]);

  const highConfidenceOrphans = useMemo(
    () => orphanNodes.filter((n) => n.orphanConfidence !== 'uncertain'),
    [orphanNodes]
  );

  const topList: ProcessNode[] = useMemo(() => {
    if (!treeResult) return [];
    const source = onlyOrphans ? orphanNodes : treeResult.roots;
    return source.slice(0, config.trayTopCount);
  }, [treeResult, onlyOrphans, orphanNodes, config.trayTopCount]);

  const handleUpdateTopCount = (count: number) => {
    setConfig((prev) => ({ ...prev, trayTopCount: count }));
    void window.processWatcher?.updateConfig({ trayTopCount: count });
  };

  const handleTogglePause = () => {
    const next = !config.isPaused;
    setConfig((prev) => ({ ...prev, isPaused: next }));
    void window.processWatcher?.updateConfig({ isPaused: next });
  };

  const handleRefresh = async () => {
    if (!window.processWatcher) return;
    setIsRefreshing(true);
    try {
      const snap = await window.processWatcher.refreshNow();
      setPayload(snap);
    } finally {
      setTimeout(() => setIsRefreshing(false), 260);
    }
  };

  const handleTerminate = async (pid: number, force: boolean) => {
    if (!window.processWatcher) return;
    const res = await window.processWatcher.terminateProcess(pid, force);
    setConfirmAction(null);
    setFeedback(res.message);
  };

  const handleRestart = async (node: ProcessNode, force: boolean) => {
    if (!window.processWatcher) return;
    const s = node.sample;
    setConfirmAction(null);
    setRestartingPid(s.pid);
    setFeedback(`正在${force ? '强制' : ''}重启 ${s.name}…`);
    try {
      const res = await window.processWatcher.restartProcess({
        pid: s.pid,
        name: s.name,
        executablePath: s.executablePath,
        command: s.command,
        isSystemProcess: s.isSystemProcess,
        force
      });
      setFeedback(res.message);
    } finally {
      setRestartingPid(null);
    }
  };

  const handleCleanAllOrphans = async (force: boolean) => {
    if (!window.processWatcher || highConfidenceOrphans.length === 0) return;
    setIsCleaningOrphans(true);
    setConfirmCleanOrphans(false);
    try {
      const res = await window.processWatcher.terminateProcessesBatch(
        highConfidenceOrphans.map((n) => n.sample.pid),
        force
      );
      setFeedback(res.message);
    } finally {
      setIsCleaningOrphans(false);
    }
  };

  const sys = payload?.system;
  const lagScore = Math.round(sys?.systemLagScore ?? 0);
  const totalOrphans = treeResult?.totalOrphanCount ?? 0;
  const windowLabel =
    HISTORY_WINDOW_OPTIONS.find((o) => o.seconds === config.historyWindowSeconds)?.label ?? '30秒';

  return (
    <div className="h-screen flex flex-col bg-slate-900 text-slate-100 border border-slate-700/80 overflow-hidden select-none">
      {/* Header Summary */}
      <div className="px-3.5 py-2.5 bg-slate-950/90 border-b border-slate-800 shrink-0 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Activity className="w-4 h-4 text-sky-400" />
            <span className="text-xs font-semibold text-slate-100">ProcessWatcher</span>
            <span className="text-[9.5px] px-1.5 py-0.2 rounded bg-sky-500/15 text-sky-300 border border-sky-500/25">
              {config.historyWindowSeconds > 0 ? `${windowLabel}窗口` : '实时'}
            </span>
          </div>
          {sys && (
            <div className="flex items-center gap-1.5">
              <span
                className={`text-xs font-bold tabular-nums ${scoreTextClass(sys.systemLagScore)}`}
              >
                {lagScore} 分
              </span>
              <span
                className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
                style={{
                  backgroundColor: `${scoreColorHex(sys.systemLagScore)}20`,
                  color: scoreColorHex(sys.systemLagScore)
                }}
              >
                {severityLabel(sys.severity)}
              </span>
            </div>
          )}
        </div>

        {sys && (
          <div className="grid grid-cols-4 gap-1.5 text-[10px] tabular-nums">
            <div className="px-2 py-1 rounded-md bg-slate-900 border border-slate-800/80">
              <div className="text-slate-500">CPU</div>
              <div className="font-semibold text-slate-200">{sys.cpuTotalPercent.toFixed(0)}%</div>
            </div>
            <div className="px-2 py-1 rounded-md bg-slate-900 border border-slate-800/80">
              <div className="text-slate-500">内存</div>
              <div className="font-semibold text-slate-200 truncate">
                {formatBytes(sys.usedMemoryBytes)}
              </div>
            </div>
            <div className="px-2 py-1 rounded-md bg-slate-900 border border-slate-800/80">
              <div className="text-slate-500">压力</div>
              <div
                className={`font-semibold truncate ${
                  sys.memoryPressure === 'critical'
                    ? 'text-rose-400'
                    : sys.memoryPressure === 'warning'
                      ? 'text-orange-400'
                      : 'text-emerald-400'
                }`}
              >
                {memoryPressureLabel(sys.memoryPressure)}
              </div>
            </div>
            <div className="px-2 py-1 rounded-md bg-slate-900 border border-slate-800/80">
              <div className="text-slate-500">Swap</div>
              <div className="font-semibold text-slate-200 truncate">
                {formatBytes(sys.swapUsedBytes)}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Controls Sub-header (Top X & Orphan toggle) */}
      <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-slate-800/80 bg-slate-900/70 shrink-0">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-semibold text-slate-300">
            {onlyOrphans ? '孤儿进程 Top' : '卡顿影响 Top'}
          </span>
          <div className="flex items-center bg-slate-950 rounded-md p-0.5 border border-slate-800">
            {TOP_COUNT_OPTIONS.map((cnt) => (
              <button
                key={cnt}
                onClick={() => handleUpdateTopCount(cnt)}
                className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums transition cursor-pointer ${
                  config.trayTopCount === cnt
                    ? 'bg-sky-500/25 text-sky-300 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {cnt}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setOnlyOrphans((v) => !v)}
            className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium border transition cursor-pointer ${
              onlyOrphans
                ? 'bg-fuchsia-500/20 text-fuchsia-300 border-fuchsia-500/50'
                : totalOrphans > 0
                  ? 'bg-fuchsia-500/10 text-fuchsia-300/90 border-fuchsia-500/30 hover:bg-fuchsia-500/20'
                  : 'bg-slate-800/70 text-slate-400 border-slate-700/70'
            }`}
            title="筛选并展示孤儿进程"
          >
            <Ghost className="w-3 h-3" />
            孤儿 ({totalOrphans})
          </button>

          {highConfidenceOrphans.length > 0 && (
            <button
              disabled={isCleaningOrphans}
              onClick={() => setConfirmCleanOrphans((v) => !v)}
              className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-fuchsia-600/85 hover:bg-fuchsia-500 text-white transition cursor-pointer disabled:opacity-50"
              title="一键清理高置信孤儿进程（常驻后台服务需在主窗口确认）"
            >
              <Trash2 className="w-2.5 h-2.5" />
              {isCleaningOrphans ? '清理中' : '一键清理'}
            </button>
          )}
        </div>
      </div>

      {confirmCleanOrphans && highConfidenceOrphans.length > 0 && (
        <div className="flex items-center justify-between gap-2 px-3.5 py-2 bg-fuchsia-950/60 border-b border-fuchsia-500/35 text-[11px] shrink-0">
          <span className="text-fuchsia-200 truncate">
            清理 {highConfidenceOrphans.length} 个高置信孤儿进程？
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => setConfirmCleanOrphans(false)}
              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
            >
              取消
            </button>
            <button
              onClick={() => void handleCleanAllOrphans(false)}
              className="px-2 py-0.5 rounded bg-fuchsia-600 hover:bg-fuchsia-500 text-white font-medium cursor-pointer"
            >
              正常清理
            </button>
            <button
              onClick={() => void handleCleanAllOrphans(true)}
              className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white font-medium cursor-pointer"
            >
              强制清理
            </button>
          </div>
        </div>
      )}

      {/* Scrollable Top X List */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
        {topList.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-xs text-slate-500 py-8">
            {onlyOrphans ? '当前未检测到孤儿进程' : '正在采集进程数据…'}
          </div>
        ) : (
          topList.map((node, idx) => {
            const s = node.sample;
            const score = node.treeImpact.totalScore;
            const color = scoreColorHex(score);
            const canKill = s.pid > 1 && !(sys?.platform === 'win32' && s.pid === 4);
            const canRestart = canKill && !s.isSystemProcess && Boolean(s.executablePath || s.command);
            const isConfirming = confirmAction?.pid === s.pid;
            const isRestarting = restartingPid === s.pid;

            return (
              <div
                key={s.pid}
                className="p-2.5 rounded-xl bg-slate-950/80 border border-slate-800/90 hover:border-slate-700 transition space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[10px] font-bold text-slate-500 tabular-nums w-4 shrink-0">
                        #{idx + 1}
                      </span>
                      <span className="text-xs font-semibold text-slate-100 truncate" title={s.command}>
                        {s.name}
                      </span>
                      {node.descendantCount > 0 && (
                        <span className="shrink-0 text-[9px] font-semibold px-1.5 py-0.2 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30 tabular-nums">
                          +{node.descendantCount}
                        </span>
                      )}
                      {node.isOrphan && (
                        <span
                          className={`shrink-0 flex items-center gap-0.5 text-[9px] font-semibold px-1.5 py-0.2 rounded-full border ${
                            node.orphanConfidence === 'uncertain'
                              ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                              : 'bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/35'
                          }`}
                          title={node.orphanReason}
                        >
                          <Ghost className="w-2.5 h-2.5" />
                          {node.orphanConfidence === 'uncertain' ? '常驻' : '孤儿'}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 mt-0.5 pl-5 text-[10px] text-slate-400 tabular-nums">
                      <span>PID {s.pid}</span>
                      <span>CPU {formatCPU(node.treeCPUPercent)}</span>
                      <span>内存 {formatBytes(node.treeMemoryBytes)}</span>
                      <span className="text-slate-500">
                        瓶颈:{dimensionShortTag(node.treeImpact.dominantDimension)}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-col items-end shrink-0">
                    <span className={`text-sm font-bold tabular-nums leading-none ${scoreTextClass(score)}`}>
                      {score.toFixed(1)}
                    </span>
                    <div className="w-12 h-1 rounded-full bg-slate-800 overflow-hidden mt-1">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(4, Math.min(100, score))}%`,
                          backgroundColor: color
                        }}
                      />
                    </div>
                  </div>
                </div>

                {/* Quick Actions Row */}
                {isConfirming && confirmAction?.kind === 'kill' ? (
                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-rose-500/30 text-[11px]">
                    <span className="text-rose-300 truncate">
                      确认{confirmAction.force ? '强杀 (SIGKILL)' : '退出 (SIGTERM)'}？
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => setConfirmAction(null)}
                        className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        onClick={() => void handleTerminate(s.pid, confirmAction.force)}
                        className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white font-medium cursor-pointer"
                      >
                        确认
                      </button>
                    </div>
                  </div>
                ) : isConfirming && confirmAction?.kind === 'restart' ? (
                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-sky-500/30 text-[11px]">
                    <span className="text-sky-200 truncate">重启「{s.name}」？</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => setConfirmAction(null)}
                        className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        onClick={() => void handleRestart(node, false)}
                        className="px-2 py-0.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-medium cursor-pointer"
                      >
                        正常重启
                      </button>
                      <button
                        onClick={() => void handleRestart(node, true)}
                        className="px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-500 text-white font-medium cursor-pointer"
                      >
                        强制重启
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between pt-1.5 border-t border-slate-800/70">
                    <button
                      onClick={() => void window.processWatcher?.openMainWindow(s.pid)}
                      className="flex items-center gap-1 text-[10.5px] text-sky-400 hover:text-sky-300 transition cursor-pointer"
                    >
                      <ExternalLink className="w-3 h-3" />
                      在进程树中定位
                    </button>

                    {canKill && (
                      <div className="flex items-center gap-1.5">
                        {canRestart && (
                          <button
                            disabled={isRestarting}
                            onClick={() => setConfirmAction({ pid: s.pid, name: s.name, kind: 'restart' })}
                            className="flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 transition cursor-pointer disabled:opacity-50"
                          >
                            <RotateCw className={`w-2.5 h-2.5 ${isRestarting ? 'animate-spin' : ''}`} />
                            {isRestarting ? '重启中' : '重启'}
                          </button>
                        )}
                        <button
                          disabled={isRestarting}
                          onClick={() =>
                            setConfirmAction({ pid: s.pid, name: s.name, kind: 'kill', force: false })
                          }
                          className="flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] bg-slate-800 hover:bg-amber-500/20 text-amber-300 border border-amber-500/25 transition cursor-pointer disabled:opacity-50"
                        >
                          <Power className="w-2.5 h-2.5" />
                          退出
                        </button>
                        <button
                          disabled={isRestarting}
                          onClick={() =>
                            setConfirmAction({ pid: s.pid, name: s.name, kind: 'kill', force: true })
                          }
                          className="flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 transition cursor-pointer disabled:opacity-50"
                        >
                          <OctagonX className="w-2.5 h-2.5" />
                          强杀
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {feedback && (
        <div className="px-3 py-1.5 bg-sky-500/15 border-t border-sky-500/30 text-[11px] text-sky-200 truncate shrink-0">
          {feedback}
        </div>
      )}

      {/* Footer Quick Controls */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-950/90 border-t border-slate-800 shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            onClick={handleTogglePause}
            className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700/80 transition cursor-pointer"
          >
            {config.isPaused ? (
              <Play className="w-3 h-3 text-emerald-400" />
            ) : (
              <Pause className="w-3 h-3 text-amber-400" />
            )}
            {config.isPaused ? '恢复' : '暂停'}
          </button>

          <button
            onClick={() => void handleRefresh()}
            className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700/80 transition cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${isRefreshing ? 'animate-spin text-sky-400' : ''}`} />
            刷新
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => void window.processWatcher?.openMainWindow()}
            className="flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/35 transition cursor-pointer"
          >
            <ExternalLink className="w-3 h-3" />
            主窗口
          </button>
          <button
            onClick={() => void window.processWatcher?.quitApp()}
            title="退出 ProcessWatcher"
            className="p-1.5 rounded-md bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 border border-slate-700/80 transition cursor-pointer"
          >
            <XCircle className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
