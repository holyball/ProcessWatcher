import React from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Cpu,
  Ghost,
  GitFork,
  List,
  Search,
  Shield,
  Trash2,
  X
} from 'lucide-react';
import type {
  ImpactDimension,
  MetricScope,
  ProcessSortKey,
  ProcessViewMode
} from '../../shared/types';
import type { VisibleTreeRow } from '../../shared/processTree';
import { formatBytes, formatBytesPerSec, formatCPU } from '../../shared/format';
import { dimensionShortTag } from '../../shared/scoring';
import { scoreColorHex, scoreTextClass } from './SystemHealthHeader';

function dimensionBadgeClass(dim: ImpactDimension): string {
  switch (dim) {
    case 'cpu':
      return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
    case 'memory':
      return 'bg-violet-500/15 text-violet-300 border-violet-500/30';
    case 'diskIO':
      return 'bg-teal-500/15 text-teal-300 border-teal-500/30';
    case 'responsiveness':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  }
}

interface ProcessTreeTableProps {
  rows: VisibleTreeRow[];
  viewMode: ProcessViewMode;
  metricScope: MetricScope;
  sortKey: ProcessSortKey;
  sortAscending: boolean;
  searchQuery: string;
  onlyHighImpact: boolean;
  onlyOrphans: boolean;
  totalOrphanCount: number;
  hideSystemProcesses: boolean;
  flattenInitRoot: boolean;
  selectedPid: number | null;
  platform: string;
  onChangeViewMode: (mode: ProcessViewMode) => void;
  onChangeMetricScope: (scope: MetricScope) => void;
  onToggleSort: (key: ProcessSortKey) => void;
  onChangeSearch: (q: string) => void;
  onToggleOnlyHighImpact: (v: boolean) => void;
  onToggleOnlyOrphans: (v: boolean) => void;
  onOpenOrphanCleanup: () => void;
  onToggleHideSystem: (v: boolean) => void;
  onToggleFlattenInit: (v: boolean) => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  onSelectPid: (pid: number) => void;
  onToggleExpandPid: (pid: number) => void;
}

export const ProcessTreeTable: React.FC<ProcessTreeTableProps> = ({
  rows,
  viewMode,
  metricScope,
  sortKey,
  sortAscending,
  searchQuery,
  onlyHighImpact,
  onlyOrphans,
  totalOrphanCount,
  hideSystemProcesses,
  flattenInitRoot,
  selectedPid,
  platform,
  onChangeViewMode,
  onChangeMetricScope,
  onToggleSort,
  onChangeSearch,
  onToggleOnlyHighImpact,
  onToggleOnlyOrphans,
  onOpenOrphanCleanup,
  onToggleHideSystem,
  onToggleFlattenInit,
  onExpandAll,
  onCollapseAll,
  onSelectPid,
  onToggleExpandPid
}) => {
  const initRootLabel =
    platform === 'darwin' ? '展开 launchd' : platform === 'win32' ? '展开 System' : '展开 systemd';

  const renderSortHeader = (label: string, key: ProcessSortKey, align: 'left' | 'right') => {
    const active = sortKey === key;
    return (
      <button
        onClick={() => onToggleSort(key)}
        className={`flex items-center gap-1 text-[11px] font-semibold transition cursor-pointer ${
          align === 'right' ? 'justify-end w-full' : 'justify-start'
        } ${active ? 'text-sky-400' : 'text-slate-400 hover:text-slate-200'}`}
      >
        <span>{label}</span>
        {active && (
          <span className="text-[10px] leading-none">{sortAscending ? '▲' : '▼'}</span>
        )}
      </button>
    );
  };

  return (
    <div className="flex flex-col flex-1 h-full min-h-0 min-w-0 overflow-hidden bg-slate-950">
      {/* Filter & Controls Toolbar */}
      <div className="shrink-0 flex flex-wrap items-center gap-2.5 px-3.5 py-2.5 border-b border-slate-800/80 bg-slate-900/50">
        {/* View Mode Segmented Control */}
        <div className="flex items-center p-0.5 rounded-lg bg-slate-900 border border-slate-800">
          <button
            onClick={() => onChangeViewMode('tree')}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
              viewMode === 'tree'
                ? 'bg-sky-500/20 text-sky-300 shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <GitFork className="w-3.5 h-3.5" />
            进程树
          </button>
          <button
            onClick={() => onChangeViewMode('flat')}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
              viewMode === 'flat'
                ? 'bg-sky-500/20 text-sky-300 shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <List className="w-3.5 h-3.5" />
            扁平排行
          </button>
        </div>

        {/* Metric Scope Selector */}
        <select
          value={metricScope}
          onChange={(e) => onChangeMetricScope(e.target.value as MetricScope)}
          className="px-2.5 py-1 rounded-lg text-xs bg-slate-900 text-slate-200 border border-slate-800 focus:outline-none focus:border-sky-500/60 cursor-pointer"
          title="选择按「自身 + 所有子孙进程汇总」还是「仅当前单进程」进行排序与展示"
        >
          <option value="subtree">口径：含子进程总计</option>
          <option value="selfOnly">口径：仅当前进程</option>
        </select>

        {/* Search Input */}
        <div className="relative flex-1 min-w-[180px] max-w-[270px]">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onChangeSearch(e.target.value)}
            placeholder="搜索进程名、PID 或路径…"
            className="w-full pl-8 pr-7 py-1 rounded-lg text-xs bg-slate-900 text-slate-100 placeholder-slate-500 border border-slate-800 focus:outline-none focus:border-sky-500/60"
          />
          {searchQuery && (
            <button
              onClick={() => onChangeSearch('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-3 ml-auto text-xs text-slate-300">
          <button
            onClick={() => onToggleOnlyOrphans(!onlyOrphans)}
            className={`flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium border transition cursor-pointer ${
              onlyOrphans
                ? 'bg-fuchsia-500/20 text-fuchsia-300 border-fuchsia-500/55'
                : totalOrphanCount > 0
                  ? 'bg-fuchsia-500/10 text-fuchsia-300/90 border-fuchsia-500/30 hover:bg-fuchsia-500/20'
                  : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
            }`}
            title="只看疑似孤儿进程（如父进程退出后挂在 PID 1 下的 Java / Node / 辅助子进程）"
          >
            <Ghost className="w-3.5 h-3.5" />
            <span>孤儿 ({totalOrphanCount})</span>
          </button>

          {totalOrphanCount > 0 && (
            <button
              onClick={onOpenOrphanCleanup}
              className="flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-fuchsia-600/85 hover:bg-fuchsia-500 text-white transition cursor-pointer shadow-sm"
              title="批量查看并一键清理当前检测到的所有孤儿进程"
            >
              <Trash2 className="w-3 h-3" />
              <span>一键清理孤儿</span>
            </button>
          )}

          <label className="flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={onlyHighImpact}
              onChange={(e) => onToggleOnlyHighImpact(e.target.checked)}
              className="rounded border-slate-700 bg-slate-900 accent-sky-500"
            />
            <span>仅高影响</span>
          </label>

          <label className="flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={hideSystemProcesses}
              onChange={(e) => onToggleHideSystem(e.target.checked)}
              className="rounded border-slate-700 bg-slate-900 accent-sky-500"
            />
            <span>隐藏系统</span>
          </label>

          {viewMode === 'tree' && (
            <>
              <label
                className="flex items-center gap-1.5 cursor-pointer select-none"
                title="将系统顶层 init 守护进程（launchd / systemd / System）的直接子进程提升为顶层节点"
              >
                <input
                  type="checkbox"
                  checked={flattenInitRoot}
                  onChange={(e) => onToggleFlattenInit(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-900 accent-sky-500"
                />
                <span>{initRootLabel}</span>
              </label>

              <div className="flex items-center gap-1">
                <button
                  onClick={onExpandAll}
                  title="展开全部进程树"
                  className="p-1.5 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 transition cursor-pointer"
                >
                  <ChevronsUpDown className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={onCollapseAll}
                  title="折叠全部进程树"
                  className="p-1.5 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 transition cursor-pointer"
                >
                  <ChevronsDownUp className="w-3.5 h-3.5" />
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Column Headers */}
      <div className="grid grid-cols-[minmax(220px,1fr)_50px_112px_70px_86px_84px_66px] items-center gap-2 px-3.5 py-2 border-b border-slate-800/80 bg-slate-900/35 shrink-0">
        <div>{renderSortHeader('进程名称 / 进程树', 'name', 'left')}</div>
        <div className="text-center text-[11px] font-semibold text-slate-400">瓶颈</div>
        <div>{renderSortHeader('影响分', 'impactScore', 'right')}</div>
        <div>{renderSortHeader('CPU', 'cpu', 'right')}</div>
        <div>{renderSortHeader('内存', 'memory', 'right')}</div>
        <div>{renderSortHeader('磁盘 I/O', 'diskIO', 'right')}</div>
        <div>{renderSortHeader('唤醒/s', 'wakeups', 'right')}</div>
      </div>

      {/* Rows List */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain divide-y divide-slate-800/40">
        {rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-slate-500 gap-2 py-12">
            <Cpu className="w-8 h-8 opacity-40" />
            <p className="text-sm">
              {onlyOrphans
                ? '当前未检测到孤儿进程'
                : searchQuery
                  ? `未找到匹配「${searchQuery}」的进程`
                  : '暂无符合筛选条件的进程'}
            </p>
          </div>
        ) : (
          rows.map((row) => {
            const { node } = row;
            const pid = node.sample.pid;
            const isSelected = selectedPid === pid;
            const impact = metricScope === 'subtree' ? node.treeImpact : node.selfImpact;
            const cpu = metricScope === 'subtree' ? node.treeCPUPercent : node.sample.cpuPercent;
            const mem =
              metricScope === 'subtree' ? node.treeMemoryBytes : node.sample.memoryFootprintBytes;
            const disk =
              metricScope === 'subtree'
                ? node.treeDiskReadBytesPerSec + node.treeDiskWriteBytesPerSec
                : node.sample.diskReadBytesPerSec + node.sample.diskWriteBytesPerSec;
            const wakeups =
              metricScope === 'subtree' ? node.treeWakeupsPerSec : node.sample.idleWakeupsPerSec;
            const scoreColor = scoreColorHex(impact.totalScore);

            return (
              <div
                key={pid}
                onClick={() => onSelectPid(pid)}
                onDoubleClick={() => {
                  if (row.hasVisibleChildren) onToggleExpandPid(pid);
                }}
                className={`grid grid-cols-[minmax(220px,1fr)_50px_112px_70px_86px_84px_66px] items-center gap-2 px-3.5 py-1.5 text-xs transition-colors cursor-pointer select-none ${
                  node.isOrphan ? 'border-l-2 border-l-fuchsia-500/80' : 'border-l-2 border-l-transparent'
                } ${
                  isSelected
                    ? 'bg-sky-500/20 text-white'
                    : node.isOrphan
                      ? 'bg-fuchsia-500/[0.06] hover:bg-fuchsia-500/[0.12]'
                      : impact.totalScore >= 55
                        ? 'bg-rose-500/[0.06] hover:bg-slate-800/60'
                        : 'hover:bg-slate-800/50'
                }`}
              >
                {/* 1. Process Tree Name Cell */}
                <div className="flex items-center min-w-0">
                  {row.depth > 0 && (
                    <div className="flex items-center shrink-0">
                      {row.ancestorHasNextSibling.map((hasNext, idx) => (
                        <div key={idx} className="w-4 h-7 relative shrink-0">
                          {hasNext && (
                            <span className="absolute left-1/2 top-0 bottom-0 w-px bg-slate-700/80" />
                          )}
                        </div>
                      ))}
                      {/* Current L / T connector */}
                      <div className="w-4 h-7 relative shrink-0">
                        <span
                          className="absolute left-1/2 top-0 w-px bg-slate-700/80"
                          style={{ bottom: row.isLastSibling ? '50%' : '0' }}
                        />
                        <span className="absolute left-1/2 right-0 top-1/2 h-px bg-slate-700/80" />
                      </div>
                    </div>
                  )}

                  {/* Expand / Collapse Chevron */}
                  <div className="w-5 h-5 flex items-center justify-center shrink-0">
                    {row.hasVisibleChildren ? (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleExpandPid(pid);
                        }}
                        className="p-0.5 rounded hover:bg-slate-700/70 text-slate-400 hover:text-slate-100 cursor-pointer"
                      >
                        {row.isExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                      </button>
                    ) : null}
                  </div>

                  {/* Process Name + Child Badge + PID */}
                  <div className="min-w-0 flex-1 ml-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`truncate ${
                          row.depth === 0 ? 'font-medium text-slate-100' : 'text-slate-200'
                        }`}
                        title={node.sample.command || node.sample.name}
                      >
                        {node.sample.name}
                      </span>

                      {node.descendantCount > 0 && (
                        <span
                          className="shrink-0 text-[10px] font-semibold px-1.5 py-0.2 rounded-full bg-sky-500/18 text-sky-300 border border-sky-500/30 tabular-nums"
                          title={`包含 ${node.descendantCount} 个子孙进程`}
                        >
                          +{node.descendantCount}
                        </span>
                      )}

                      {node.isOrphan && (
                        <span
                          className={`shrink-0 inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.2 rounded-full border ${
                            node.orphanConfidence === 'uncertain'
                              ? 'bg-amber-500/18 text-amber-300 border-amber-500/40'
                              : 'bg-fuchsia-500/18 text-fuchsia-300 border-fuchsia-500/40'
                          }`}
                          title={node.orphanReason ?? '疑似孤儿进程'}
                        >
                          <Ghost className="w-2.5 h-2.5" />
                          {node.orphanConfidence === 'uncertain' ? '常驻' : '孤儿'}
                        </span>
                      )}

                      {!node.isOrphan && node.treeOrphanCount > 0 && (
                        <span
                          className="shrink-0 text-[10px] font-medium px-1.5 py-0.2 rounded-full bg-fuchsia-500/10 text-fuchsia-300/80 border border-fuchsia-500/25 tabular-nums"
                          title={`子树中包含 ${node.treeOrphanCount} 个孤儿进程`}
                        >
                          含 {node.treeOrphanCount} 孤儿
                        </span>
                      )}

                      {node.sample.isSystemProcess && (
                        <span title="系统权限进程">
                          <Shield className="w-3 h-3 shrink-0 text-slate-500" />
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-400 tabular-nums truncate">
                      PID {pid} · {node.sample.user}
                    </div>
                  </div>
                </div>

                {/* 2. Dominant Bottleneck */}
                <div className="flex justify-center">
                  {impact.totalScore >= 8 ? (
                    <span
                      className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${dimensionBadgeClass(impact.dominantDimension)}`}
                    >
                      {dimensionShortTag(impact.dominantDimension)}
                    </span>
                  ) : (
                    <span className="text-slate-600">—</span>
                  )}
                </div>

                {/* 3. Impact Score Bar + Numeric */}
                <div className="flex items-center justify-end gap-2">
                  <div className="w-14 h-1.5 rounded-full bg-slate-800 overflow-hidden shrink-0">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${Math.max(3, Math.min(100, impact.totalScore))}%`,
                        backgroundColor: scoreColor
                      }}
                    />
                  </div>
                  <span
                    className={`w-9 text-right font-semibold tabular-nums ${scoreTextClass(impact.totalScore)}`}
                  >
                    {impact.totalScore.toFixed(1)}
                  </span>
                </div>

                {/* 4. CPU */}
                <div
                  className={`text-right tabular-nums ${
                    cpu >= 80 ? 'text-orange-400 font-medium' : 'text-slate-200'
                  }`}
                >
                  {formatCPU(cpu)}
                </div>

                {/* 5. Memory */}
                <div className="text-right tabular-nums text-slate-200">{formatBytes(mem)}</div>

                {/* 6. Disk I/O */}
                <div
                  className={`text-right tabular-nums ${
                    disk > 5_242_880 ? 'text-teal-300 font-medium' : 'text-slate-400'
                  }`}
                >
                  {formatBytesPerSec(disk)}
                </div>

                {/* 7. Wakeups */}
                <div className="text-right tabular-nums text-slate-400">
                  {wakeups >= 1 ? Math.round(wakeups) : 0}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
