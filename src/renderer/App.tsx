import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  HistoryPoint,
  HistoryWindowSeconds,
  ImpactWeights,
  MetricScope,
  MonitorPayload,
  PermissionReport,
  ProcessNode,
  ProcessSortKey,
  ProcessViewMode,
  ScoringPreset,
  SystemSnapshot
} from '../shared/types';
import {
  buildProcessTree,
  compareProcessNodes,
  filterProcessTree,
  flattenVisibleTree,
  generateDiagnosisText,
  getAncestryChain,
  type VisibleTreeRow
} from '../shared/processTree';
import { PRESET_WEIGHTS, resolveEffectiveWeights, severityLabel } from '../shared/scoring';
import { formatBytes, formatBytesPerSec, formatCPU } from '../shared/format';
import { SystemHealthHeader } from './components/SystemHealthHeader';
import { ProcessTreeTable } from './components/ProcessTreeTable';
import { ProcessInspector } from './components/ProcessInspector';
import { ScoringSettingsModal } from './components/ScoringSettingsModal';
import { OrphanCleanupModal } from './components/OrphanCleanupModal';
import { PermissionGuideModal } from './components/PermissionGuideModal';

const MAX_HISTORY = 60;
const PERMISSION_GUIDE_SEEN_KEY = 'pw_permission_guide_seen_v1';

const EMPTY_SYSTEM: SystemSnapshot = {
  timestamp: Date.now(),
  platform: typeof window !== 'undefined' && window.processWatcher ? window.processWatcher.getPlatform() : 'darwin',
  hostname: 'localhost',
  osRelease: '',
  logicalCoreCount: 8,
  physicalCoreCount: 8,
  cpuUserPercent: 0,
  cpuSystemPercent: 0,
  cpuIdlePercent: 100,
  cpuTotalPercent: 0,
  totalMemoryBytes: 16 * 1024 * 1024 * 1024,
  usedMemoryBytes: 0,
  activeMemoryBytes: 0,
  wiredMemoryBytes: 0,
  compressedMemoryBytes: 0,
  freeMemoryBytes: 0,
  swapUsedBytes: 0,
  swapTotalBytes: 0,
  memoryUsedRatio: 0,
  memoryPressure: 'normal',
  loadAverage1m: 0,
  loadAverage5m: 0,
  loadAverage15m: 0,
  totalDiskReadBytesPerSec: 0,
  totalDiskWriteBytesPerSec: 0,
  processCount: 0,
  systemLagScore: 0,
  severity: 'low'
};

export const App: React.FC = () => {
  const [payload, setPayload] = useState<MonitorPayload>({
    system: EMPTY_SYSTEM,
    processes: []
  });

  // View & Filter State
  const [viewMode, setViewMode] = useState<ProcessViewMode>('tree');
  const [metricScope, setMetricScope] = useState<MetricScope>('subtree');
  const [sortKey, setSortKey] = useState<ProcessSortKey>('impactScore');
  const [sortAscending, setSortAscending] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [onlyHighImpact, setOnlyHighImpact] = useState<boolean>(false);
  const [onlyOrphans, setOnlyOrphans] = useState<boolean>(false);
  const [hideSystemProcesses, setHideSystemProcesses] = useState<boolean>(false);
  const [flattenInitRoot, setFlattenInitRoot] = useState<boolean>(true);
  const [expandedPids, setExpandedPids] = useState<Set<number>>(new Set());
  const [selectedPid, setSelectedPid] = useState<number | null>(null);

  // Scoring & Sampling Config
  const [preset, setPreset] = useState<ScoringPreset>('adaptive');
  const [customWeights, setCustomWeights] = useState<ImpactWeights>({ ...PRESET_WEIGHTS.balanced });
  const [refreshIntervalMs, setRefreshIntervalMs] = useState<number>(2000);
  const [historyWindowSeconds, setHistoryWindowSeconds] = useState<HistoryWindowSeconds>(30);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [showOrphanCleanup, setShowOrphanCleanup] = useState<boolean>(false);
  const [showPermissionGuide, setShowPermissionGuide] = useState<boolean>(false);
  const [isFirstLaunchGuide, setIsFirstLaunchGuide] = useState<boolean>(false);
  const [permissionReport, setPermissionReport] = useState<PermissionReport | null>(null);
  const [isCheckingPermissions, setIsCheckingPermissions] = useState<boolean>(false);
  const [toast, setToast] = useState<{ message: string; showPermissionLink?: boolean } | null>(null);

  const historyMapRef = useRef<Map<number, HistoryPoint[]>>(new Map());
  const [historyVersion, setHistoryVersion] = useState<number>(0);
  const selectAndRevealRef = useRef<(pid: number) => void>(() => {});

  const showToast = useCallback((message: string, showPermissionLink = false) => {
    setToast({ message, showPermissionLink });
  }, []);

  const runPermissionCheck = useCallback(async (allowAutoOpen = false) => {
    const api = window.processWatcher;
    if (!api) return;
    setIsCheckingPermissions(true);
    try {
      const report = await api.checkPermissions();
      setPermissionReport(report);
      if (allowAutoOpen) {
        const seen = window.localStorage.getItem(PERMISSION_GUIDE_SEEN_KEY) === '1';
        if (report.hasCriticalIssue || !seen) {
          setIsFirstLaunchGuide(!seen);
          setShowPermissionGuide(true);
        }
      }
    } finally {
      setIsCheckingPermissions(false);
    }
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(id);
  }, [toast]);

  // Subscribe to Electron main process monitor stream
  useEffect(() => {
    const api = window.processWatcher;
    if (!api) return;

    void api.getSnapshot().then((snap) => {
      if (snap) setPayload(snap);
      void runPermissionCheck(true);
    });
    void api.getConfig().then((cfg) => {
      if (!cfg) return;
      setRefreshIntervalMs(cfg.refreshIntervalMs);
      setHistoryWindowSeconds(cfg.historyWindowSeconds);
      setIsPaused(cfg.isPaused);
      setPreset(cfg.preset);
      setCustomWeights(cfg.customWeights);
    });

    const offSnap = api.onSnapshot((snap) => {
      setPayload(snap);
    });

    const offCfg = api.onConfigChanged((cfg) => {
      setRefreshIntervalMs(cfg.refreshIntervalMs);
      setHistoryWindowSeconds(cfg.historyWindowSeconds);
      setIsPaused(cfg.isPaused);
      setPreset(cfg.preset);
      setCustomWeights(cfg.customWeights);
    });

    const offTray = api.onSelectPidFromTray((pid) => {
      selectAndRevealRef.current(pid);
    });

    return () => {
      offSnap();
      offCfg();
      offTray();
    };
  }, []);

  // Build scored process tree
  const treeResult = useMemo(
    () =>
      buildProcessTree({
        samples: payload.processes,
        system: payload.system,
        preset,
        customWeights,
        flattenInitRoot,
        sortBy: sortKey,
        scope: metricScope,
        ascending: sortAscending
      }),
    [payload, preset, customWeights, flattenInitRoot, sortKey, metricScope, sortAscending]
  );

  // Top culprits (always ranked by subtree impact score for diagnosis banner)
  const topCulprits = useMemo(() => {
    return [...treeResult.roots]
      .sort((a, b) => b.treeImpact.totalScore - a.treeImpact.totalScore)
      .slice(0, 8);
  }, [treeResult.roots]);

  const orphanNodes = useMemo(() => {
    return Array.from(treeResult.nodesByPid.values())
      .filter((n) => n.isOrphan)
      .sort((a, b) => b.treeImpact.totalScore - a.treeImpact.totalScore);
  }, [treeResult.nodesByPid]);

  const diagnosisText = useMemo(
    () => generateDiagnosisText(payload.system, topCulprits),
    [payload.system, topCulprits]
  );

  const effectiveWeights = useMemo(
    () => resolveEffectiveWeights(preset, customWeights, payload.system),
    [preset, customWeights, payload.system]
  );

  // Record per-PID rolling history on each snapshot tick
  useEffect(() => {
    if (payload.processes.length === 0) return;
    const map = historyMapRef.current;
    const livePids = new Set(payload.processes.map((p) => p.pid));

    for (const key of map.keys()) {
      if (!livePids.has(key)) map.delete(key);
    }

    const trackPids = new Set<number>(topCulprits.map((n) => n.sample.pid));
    if (selectedPid !== null) trackPids.add(selectedPid);
    for (const existing of map.keys()) trackPids.add(existing);

    for (const pid of trackPids) {
      const node = treeResult.nodesByPid.get(pid);
      if (!node) continue;
      const list = map.get(pid) ?? [];
      list.push({
        timestamp: payload.system.timestamp,
        impactScore: node.treeImpact.totalScore,
        cpuPercent: node.treeCPUPercent,
        memoryMB: node.treeMemoryBytes / 1_048_576,
        diskMBPerSec: (node.treeDiskReadBytesPerSec + node.treeDiskWriteBytesPerSec) / 1_048_576
      });
      if (list.length > MAX_HISTORY) {
        list.splice(0, list.length - MAX_HISTORY);
      }
      map.set(pid, list);
    }
    setHistoryVersion((v) => v + 1);

    // Auto-select top culprit initially
    if (selectedPid === null && topCulprits[0]) {
      setSelectedPid(topCulprits[0].sample.pid);
    }
  }, [payload.system.timestamp]);

  // Filter & flatten visible rows for tree or flat list
  const visibleRows: VisibleTreeRow[] = useMemo(() => {
    const filtered = filterProcessTree({
      roots: treeResult.roots,
      searchQuery,
      hideSystemProcesses,
      onlyHighImpact,
      onlyOrphans,
      scope: metricScope
    });

    if (viewMode === 'flat') {
      const all: ProcessNode[] = [];
      const walk = (nodes: ProcessNode[]) => {
        for (const n of nodes) {
          all.push(n);
          walk(n.children);
        }
      };
      walk(filtered.roots);

      const q = searchQuery.trim().toLowerCase();
      const matched = all.filter((n) => {
        if (hideSystemProcesses && n.sample.isSystemProcess) return false;
        if (onlyOrphans && !n.isOrphan) return false;
        if (onlyHighImpact) {
          const score =
            metricScope === 'subtree' ? n.treeImpact.totalScore : n.selfImpact.totalScore;
          if (score < 15) return false;
        }
        if (q) {
          return (
            n.sample.name.toLowerCase().includes(q) ||
            String(n.sample.pid).includes(q) ||
            n.sample.command.toLowerCase().includes(q)
          );
        }
        return true;
      });

      matched.sort((a, b) => compareProcessNodes(a, b, sortKey, metricScope, sortAscending));
      return matched.map((node) => ({
        node,
        depth: 0,
        isExpanded: false,
        hasVisibleChildren: false,
        ancestorHasNextSibling: [],
        isLastSibling: true
      }));
    }

    const effectiveExpanded = new Set<number>(expandedPids);
    for (const pid of filtered.autoExpandedPids) {
      effectiveExpanded.add(pid);
    }
    return flattenVisibleTree(filtered.roots, effectiveExpanded);
  }, [
    treeResult.roots,
    searchQuery,
    hideSystemProcesses,
    onlyHighImpact,
    onlyOrphans,
    metricScope,
    viewMode,
    sortKey,
    sortAscending,
    expandedPids
  ]);

  const selectedNode = useMemo(
    () => (selectedPid !== null ? treeResult.nodesByPid.get(selectedPid) ?? null : null),
    [selectedPid, treeResult.nodesByPid]
  );

  const selectedAncestry = useMemo(
    () =>
      selectedPid !== null
        ? getAncestryChain(selectedPid, treeResult.nodesByPid, treeResult.parentByPid)
        : [],
    [selectedPid, treeResult.nodesByPid, treeResult.parentByPid]
  );

  const selectedHistory = useMemo(() => {
    void historyVersion;
    if (selectedPid === null) return [];
    return [...(historyMapRef.current.get(selectedPid) ?? [])];
  }, [selectedPid, historyVersion]);

  // Handlers
  const handleToggleSort = useCallback(
    (key: ProcessSortKey) => {
      if (sortKey === key) {
        setSortAscending((prev) => !prev);
      } else {
        setSortKey(key);
        setSortAscending(key === 'name');
      }
    },
    [sortKey]
  );

  const handleToggleExpandPid = useCallback((pid: number) => {
    setExpandedPids((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid);
      else next.add(pid);
      return next;
    });
  }, []);

  const handleExpandAll = useCallback(() => {
    const parents = new Set<number>();
    const collect = (nodes: ProcessNode[]) => {
      for (const n of nodes) {
        if (n.children.length > 0) {
          parents.add(n.sample.pid);
          collect(n.children);
        }
      }
    };
    collect(treeResult.roots);
    setExpandedPids(parents);
  }, [treeResult.roots]);

  const handleCollapseAll = useCallback(() => {
    setExpandedPids(new Set());
  }, []);

  const handleSelectAndReveal = useCallback(
    (pid: number) => {
      setSelectedPid(pid);
      if (viewMode === 'tree') {
        const chain = getAncestryChain(pid, treeResult.nodesByPid, treeResult.parentByPid);
        setExpandedPids((prev) => {
          const next = new Set(prev);
          for (const anc of chain) {
            if (anc.sample.pid !== pid) next.add(anc.sample.pid);
          }
          return next;
        });
      }
    },
    [viewMode, treeResult.nodesByPid, treeResult.parentByPid]
  );

  selectAndRevealRef.current = handleSelectAndReveal;

  const handleRefresh = useCallback(async () => {
    if (!window.processWatcher) return;
    setIsRefreshing(true);
    try {
      const snap = await window.processWatcher.refreshNow();
      setPayload(snap);
    } finally {
      setTimeout(() => setIsRefreshing(false), 300);
    }
  }, []);

  const handleTerminate = useCallback(
    async (pid: number, force: boolean) => {
      if (!window.processWatcher) return;
      const res = await window.processWatcher.terminateProcess(pid, force);
      const isPermErr = !res.ok && /EPERM|权限|denied|Access/i.test(res.message);
      showToast(res.message, isPermErr);
    },
    [showToast]
  );

  const handleBatchCleanupOrphans = useCallback(
    async (pids: number[], force: boolean) => {
      if (!window.processWatcher) return;
      const res = await window.processWatcher.terminateProcessesBatch(pids, force);
      const isPermErr = !res.ok && /EPERM|权限|denied|Access/i.test(res.message);
      showToast(res.message, isPermErr);
    },
    [showToast]
  );

  const handleRestart = useCallback(
    async (node: ProcessNode, force: boolean) => {
      if (!window.processWatcher) return;
      const s = node.sample;
      showToast(`正在${force ? '强制' : ''}重启 ${s.name}…`);
      const res = await window.processWatcher.restartProcess({
        pid: s.pid,
        name: s.name,
        executablePath: s.executablePath,
        command: s.command,
        isSystemProcess: s.isSystemProcess,
        force
      });
      const isPermErr = !res.ok && /EPERM|权限|denied|Access/i.test(res.message);
      showToast(res.message, isPermErr);
    },
    [showToast]
  );

  const handleRevealPath = useCallback(async (targetPath: string) => {
    if (!window.processWatcher) return;
    await window.processWatcher.revealInExplorer(targetPath);
  }, []);

  const handleCopyReport = useCallback(
    async (node: ProcessNode) => {
      if (!window.processWatcher) return;
      const s = node.sample;
      const anc = getAncestryChain(s.pid, treeResult.nodesByPid, treeResult.parentByPid)
        .map((n) => `${n.sample.name}(${n.sample.pid})`)
        .join(' → ');
      const report = [
        `[ProcessWatcher 诊断报告]`,
        `进程: ${s.name} (PID: ${s.pid}, PPID: ${s.ppid}, 用户: ${s.user})`,
        `命令: ${s.command || '未知'}`,
        `进程链: ${anc}`,
        `子进程数: ${node.descendantCount}`,
        `---`,
        `子树汇总影响分: ${node.treeImpact.totalScore.toFixed(1)} (${severityLabel(node.treeImpact.severity)})`,
        `- CPU: ${formatCPU(node.treeCPUPercent)} (分项 ${node.treeImpact.cpuScore.toFixed(1)})`,
        `- 内存: ${formatBytes(node.treeMemoryBytes)} (分项 ${node.treeImpact.memoryScore.toFixed(1)})`,
        `- 磁盘 I/O: ${formatBytesPerSec(node.treeDiskReadBytesPerSec + node.treeDiskWriteBytesPerSec)} (分项 ${node.treeImpact.diskIOScore.toFixed(1)})`,
        `- 唤醒/切换: ${Math.round(node.treeWakeupsPerSec)}/s | 线程: ${node.treeThreadCount} (分项 ${node.treeImpact.responsivenessScore.toFixed(1)})`
      ].join('\n');

      await window.processWatcher.copyToClipboard(report);
      showToast(`已复制 ${s.name} 的诊断报告到剪贴板`);
    },
    [treeResult.nodesByPid, treeResult.parentByPid, showToast]
  );

  return (
    <div className="h-screen flex flex-col bg-slate-950 text-slate-100 overflow-hidden">
      <SystemHealthHeader
        system={payload.system}
        effectiveWeights={effectiveWeights}
        preset={preset}
        historyWindowSeconds={historyWindowSeconds}
        permissionReport={permissionReport}
        diagnosisText={diagnosisText}
        topCulprit={topCulprits[0]}
        isPaused={isPaused}
        isRefreshing={isRefreshing}
        onChangeHistoryWindow={(sec) => {
          setHistoryWindowSeconds(sec);
          void window.processWatcher?.updateConfig({ historyWindowSeconds: sec });
        }}
        onTogglePause={() => {
          const next = !isPaused;
          setIsPaused(next);
          void window.processWatcher?.updateConfig({ isPaused: next });
        }}
        onRefresh={() => void handleRefresh()}
        onLocateTop={handleSelectAndReveal}
        onOpenSettings={() => setShowSettings(true)}
        onOpenPermissions={() => {
          setIsFirstLaunchGuide(false);
          setShowPermissionGuide(true);
          void runPermissionCheck(false);
        }}
      />

      <main className="flex-1 min-h-0 flex overflow-hidden">
        <div className="flex-1 min-w-0 min-h-0 h-full flex flex-col overflow-hidden">
          <ProcessTreeTable
            rows={visibleRows}
            viewMode={viewMode}
            metricScope={metricScope}
            sortKey={sortKey}
            sortAscending={sortAscending}
            searchQuery={searchQuery}
            onlyHighImpact={onlyHighImpact}
            onlyOrphans={onlyOrphans}
            totalOrphanCount={treeResult.totalOrphanCount}
            hideSystemProcesses={hideSystemProcesses}
            flattenInitRoot={flattenInitRoot}
            selectedPid={selectedPid}
            platform={payload.system.platform}
            onChangeViewMode={setViewMode}
            onChangeMetricScope={setMetricScope}
            onToggleSort={handleToggleSort}
            onChangeSearch={setSearchQuery}
            onToggleOnlyHighImpact={setOnlyHighImpact}
            onToggleOnlyOrphans={setOnlyOrphans}
            onOpenOrphanCleanup={() => setShowOrphanCleanup(true)}
            onToggleHideSystem={setHideSystemProcesses}
            onToggleFlattenInit={setFlattenInitRoot}
            onExpandAll={handleExpandAll}
            onCollapseAll={handleCollapseAll}
            onSelectPid={setSelectedPid}
            onToggleExpandPid={handleToggleExpandPid}
          />
        </div>

        <div className="w-[370px] shrink-0 min-h-0 h-full flex flex-col overflow-hidden">
          <ProcessInspector
            node={selectedNode}
            ancestry={selectedAncestry}
            history={selectedHistory}
            metricScope={metricScope}
            system={payload.system}
            onSelectPid={handleSelectAndReveal}
            onRevealPath={(p) => void handleRevealPath(p)}
            onCopyReport={(n) => void handleCopyReport(n)}
            onTerminate={(pid, force) => void handleTerminate(pid, force)}
            onRestart={handleRestart}
          />
        </div>
      </main>

      <ScoringSettingsModal
        open={showSettings}
        preset={preset}
        customWeights={customWeights}
        effectiveWeights={effectiveWeights}
        refreshIntervalMs={refreshIntervalMs}
        historyWindowSeconds={historyWindowSeconds}
        onClose={() => setShowSettings(false)}
        onChangePreset={(next) => {
          setPreset(next);
          const nextWeights =
            next !== 'custom' && next !== 'adaptive' ? { ...PRESET_WEIGHTS[next] } : customWeights;
          if (next !== 'custom' && next !== 'adaptive') {
            setCustomWeights(nextWeights);
          }
          void window.processWatcher?.updateConfig({
            preset: next,
            customWeights: nextWeights
          });
        }}
        onChangeCustomWeights={(w) => {
          setCustomWeights(w);
          void window.processWatcher?.updateConfig({ preset: 'custom', customWeights: w });
        }}
        onChangeRefreshInterval={(ms) => {
          setRefreshIntervalMs(ms);
          void window.processWatcher?.updateConfig({ refreshIntervalMs: ms });
        }}
        onChangeHistoryWindow={(sec) => {
          setHistoryWindowSeconds(sec);
          void window.processWatcher?.updateConfig({ historyWindowSeconds: sec });
        }}
      />

      <OrphanCleanupModal
        open={showOrphanCleanup}
        orphans={orphanNodes}
        onClose={() => setShowOrphanCleanup(false)}
        onConfirmCleanup={handleBatchCleanupOrphans}
      />

      <PermissionGuideModal
        open={showPermissionGuide}
        isFirstLaunch={isFirstLaunchGuide}
        report={permissionReport}
        isChecking={isCheckingPermissions}
        onRecheck={() => void runPermissionCheck(false)}
        onOpenSettings={(target) => {
          void window.processWatcher?.openSystemPermissionSettings(target);
        }}
        onClose={() => {
          window.localStorage.setItem(PERMISSION_GUIDE_SEEN_KEY, '1');
          setShowPermissionGuide(false);
          setIsFirstLaunchGuide(false);
        }}
      />

      {toast && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2.5 px-4 py-2 rounded-full bg-slate-800/95 border border-slate-700 text-xs text-slate-100 shadow-xl backdrop-blur">
          <span>{toast.message}</span>
          {toast.showPermissionLink && (
            <button
              onClick={() => {
                setToast(null);
                setIsFirstLaunchGuide(false);
                setShowPermissionGuide(true);
                void runPermissionCheck(false);
              }}
              className="text-sky-400 hover:text-sky-300 font-medium underline cursor-pointer shrink-0"
            >
              查看权限引导
            </button>
          )}
        </div>
      )}
    </div>
  );
};
